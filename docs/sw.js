// 離線快取：只快取本站的頁面、樣式與程式，不碰 API、登入、地圖、Drive 等任何其他請求。
//
// VERSION 是 FILES 全部檔案的內容雜湊。改了任何一個檔案都要更新，否則使用者會停在舊版。
// 重算方式：在 repo 根目錄執行下列指令，把印出的值填到 VERSION。
//   node -e "const f=require('fs'),h=require('crypto').createHash('sha256');for(const p of f.readFileSync('docs/sw.js','utf8').match(/FILES = \[([^\]]*)\]/)[1].match(/[\w./-]+(?=')/g))h.update(p+'\n').update(f.readFileSync('docs/'+p)).update('\n');console.log(h.digest('hex').slice(0,12))"
//
// 緊急停用：把整個檔案換成下面這段再發布，使用者下次開頁就會清掉快取並改回從網路載入。
//   self.addEventListener('install', () => self.skipWaiting());
//   self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.map((n) => caches.delete(n)))).then(() => self.registration.unregister())));
const VERSION = '44d3487cbf32';
const FILES = [
  'index.html', 'info.html', 'route.html', 'prep.html', 'relay.html', 'gallery.html', 'admin.html', 'privacy.html',
  'css/style.css',
  'js/admin.js', 'js/api.js', 'js/auth.js', 'js/car-view.js', 'js/config.js', 'js/gallery.js', 'js/home.js', 'js/legs.js',
  'js/media.js', 'js/mock.js', 'js/page.js', 'js/prep.js', 'js/race-store.js', 'js/relay-calc.js', 'js/relay-edit.js',
  'js/relay-plan.js', 'js/relay-queue.js', 'js/relay-seed.js', 'js/relay-sheet.js', 'js/relay.js', 'js/route-data.js',
  'js/session.js', 'js/sw-register.js', 'js/track-core.js', 'js/track.js', 'js/ui.js', 'js/upload.js',
];

const PREFIX = 'songde-';
const CACHE = PREFIX + VERSION;
const SCOPE = new URL('./', self.location.href); // 部署在子路徑，一律以本檔所在目錄為準
const KNOWN = new Set(FILES);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 帶版本參數並略過 HTTP 快取，避免拿到 CDN 上的舊檔；任何一個失敗就整次放棄，舊版繼續服務
    await Promise.all(FILES.map(async (file) => {
      const response = await fetch(new URL(`${file}?v=${VERSION}`, SCOPE), { cache: 'reload' });
      if (!response.ok) throw new Error(`${file} ${response.status}`);
      // 轉址過的回應不能用來回應頁面導覽，所以只留內容
      await cache.put(new URL(file, SCOPE), response.redirected ? new Response(await response.blob(), { headers: response.headers }) : response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // 以下一律不攔截：非 GET、跨來源、scope 以外、不在清單內的檔案
  if (request.method !== 'GET' || url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const file = url.pathname.slice(SCOPE.pathname.length) || 'index.html';
  if (!KNOWN.has(file) || (url.search && request.mode !== 'navigate')) return;
  // 同一版本內只用快取，不混用新舊檔；快取被瀏覽器清掉時才回到網路
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(new URL(file, SCOPE)) || fetch(request);
  })());
});
