// 離線快取：只快取本站的頁面、樣式、程式與橫幅圖檔，不碰 API、登入、地圖、Drive 等任何其他請求。
//
// VERSION 是 FILES 全部檔案的內容雜湊。改了任何一個檔案都要更新，否則使用者會停在舊版。
// 重算方式：在 repo 根目錄執行下列指令，把印出的值填到 VERSION。
//   node -e "const f=require('fs'),h=require('crypto').createHash('sha256');for(const p of f.readFileSync('docs/sw.js','utf8').match(/FILES = \[([^\]]*)\]/)[1].match(/[\w./-]+(?=')/g))h.update(p+'\n').update(f.readFileSync('docs/'+p)).update('\n');console.log(h.digest('hex').slice(0,12))"
//
// 橫幅圖檔（img/hero/）不在 FILES 裡：用到才快取。換圖、或改了任何橫幅檔（js/hero-*.js、css/hero-banner.css）都要執行
// node experiments/blender-sea/tools/publish.cjs：它會一併更新橫幅各檔互相核對的版本標記，只手算 VERSION 不夠。
//
// 緊急停用：把整個檔案換成下面這段再發布，使用者下次開頁就會清掉快取並改回從網路載入。
//   self.addEventListener('install', () => self.skipWaiting());
//   self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.map((n) => caches.delete(n)))).then(() => self.registration.unregister())));
const VERSION = '35b693478daf';
const FILES = [
  'index.html', 'info.html', 'route.html', 'prep.html', 'relay.html', 'gallery.html', 'admin.html', 'privacy.html',
  'css/hero-banner.css', 'css/style.css',
  'js/admin.js', 'js/anchors.js', 'js/api.js', 'js/audience.js', 'js/auth.js', 'js/car-view.js', 'js/chat.js', 'js/config.js', 'js/gallery.js', 'js/hero-art.js', 'js/hero-images.js', 'js/hero-plan.js', 'js/hero-scene.js', 'js/home.js', 'js/info.js', 'js/legs.js',
  'js/media.js', 'js/mock.js', 'js/moon.js', 'js/page.js', 'js/phase.js', 'js/places.js', 'js/prep.js', 'js/public-progress.js', 'js/race-store.js', 'js/relay-answer.js', 'js/relay-calc.js', 'js/relay-edit.js',
  'js/relay-plan.js', 'js/relay-queue.js', 'js/relay-seed.js', 'js/relay-sheet.js', 'js/relay.js', 'js/route-data.js',
  'js/session.js', 'js/sky-clock.js', 'js/sky.js', 'js/sw-register.js', 'js/track-core.js', 'js/track.js', 'js/ui.js', 'js/upload.js',
  'js/weather.js',
];

const PREFIX = 'songde-';
const CACHE = PREFIX + VERSION;
const SCOPE = new URL('./', self.location.href); // 部署在子路徑，一律以本檔所在目錄為準
const KNOWN = new Set(FILES);
// 橫幅圖檔另放一個跨版本保留的快取；檔名含內容雜湊，同名就是同內容
const IMAGES = PREFIX + 'img';
const IMAGE = /^img\/hero\/[\w-]+\.[0-9a-f]{8}\.(webp|svg)$/;

/** 與檔頭的指令同一個算法：每個檔案依序為「檔名、換行、內容、換行」。 */
async function digest(bodies) {
  const text = new TextEncoder();
  const all = new Blob(FILES.flatMap((file, i) => [text.encode(`${file}\n`), bodies[i], '\n']));
  const hash = await crypto.subtle.digest('SHA-256', await all.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, VERSION.length);
}

// 安裝完不立刻接手（不呼叫 skipWaiting）：載入到一半的頁面才不會混用新舊模組
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // 帶版本參數並略過 HTTP 快取，避免拿到 CDN 上的舊檔；任何一個失敗就整次放棄，舊版繼續服務
    const responses = await Promise.all(FILES.map(async (file) => {
      const response = await fetch(new URL(`${file}?v=${VERSION}`, SCOPE), { cache: 'reload' });
      if (!response.ok) throw new Error(`${file} ${response.status}`);
      return response;
    }));
    const bodies = await Promise.all(responses.map((response) => response.arrayBuffer()));
    // 全部抓完先核對內容，才寫進快取：拿到任何一個舊檔，雜湊就對不上
    const actual = await digest(bodies);
    if (actual !== VERSION) throw new Error(`內容與版本不符：${actual}`);
    const cache = await caches.open(CACHE);
    await Promise.all(FILES.map((file, i) => cache.put(new URL(file, SCOPE), new Response(bodies[i], {
      headers: { 'Content-Type': responses[i].headers.get('Content-Type') || 'application/octet-stream' },
    }))));
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'takeover') self.skipWaiting();
});

/** 刪掉這一版 hero-images.js 沒有列出的舊圖；讀不到名單就全部留著。 */
async function pruneImages() {
  if (!await caches.has(IMAGES)) return;
  const list = await (await caches.open(CACHE)).match(new URL('js/hero-images.js', SCOPE));
  if (!list) return;
  const keep = new Set((await list.text()).match(/[\w-]+\.[0-9a-f]{8}\.(webp|svg)/g));
  const cache = await caches.open(IMAGES);
  const stale = (await cache.keys()).filter((request) => !keep.has(new URL(request.url).pathname.split('/').pop()));
  await Promise.all(stale.map((request) => cache.delete(request)));
}

const isImage = (response) => (response.headers.get('Content-Type') || '').startsWith('image/');

/** 快取優先；沒有才上網抓，成功且確實是圖才存。快取出任何狀況都不影響回應。 */
async function image(request, url) {
  const cache = await caches.open(IMAGES).catch(() => null);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit && isImage(hit)) return hit;
  const response = await fetch(request);
  // 200 但不是圖（例如登入牆的網頁）照樣回傳，只是不存
  if (response.ok && isImage(response)) await cache?.put(url, response.clone()).catch(() => {});
  return response;
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== CACHE && name !== IMAGES).map((name) => caches.delete(name)));
    await pruneImages().catch(() => {});
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // 以下一律不攔截：非 GET、跨來源、scope 以外、不在清單內的檔案
  if (request.method !== 'GET' || url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const file = url.pathname.slice(SCOPE.pathname.length) || 'index.html';
  if (IMAGE.test(file) && !url.search) {
    event.respondWith(image(request, new URL(file, SCOPE)));
    return;
  }
  if (!KNOWN.has(file) || (url.search && request.mode !== 'navigate')) return;
  // 同一版本內只用快取，不混用新舊檔；快取被瀏覽器清掉時才回到網路
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(new URL(file, SCOPE)) || fetch(request);
  })());
});
