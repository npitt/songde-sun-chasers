'use strict';
// 橫幅圖檔的離線快取（首頁橫幅設計第 5、8 節）：看過的離線可用、沒看過的離線失敗但頁面正常、
// 改版後清掉名單以外的舊圖、圖片 404 不影響 Service Worker 安裝。
// 開不放大橫幅的 privacy.html，由測試自己載圖，快取裡有什麼才說得準。圖檔名一律從清單讀，不寫死。
// 示範模式不註冊 Service Worker，所以用正式模式；config.js 由伺服器換成打不到的本機位址。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { routeContext, chromium, ROOT } = require('../helpers/web');

const BASE = '/songde-sun-chasers/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const swSource = fs.readFileSync(path.join(ROOT, 'docs/sw.js'), 'utf8');
const SOURCE_VERSION = swSource.match(/const VERSION = '([^']+)'/)[1];
const FILES = [...swSource.match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

const CONFIG = `export const APPS_SCRIPT_URL = 'http://127.0.0.1:9/exec';\nexport const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';\n`;
// 首頁固定關掉新版橫幅：開著的話首頁會自己抓圖進快取，快取裡有什麼就說不準了（這裡只測 Service Worker）
const INDEX = fs.readFileSync(path.join(ROOT, 'docs/index.html'), 'utf8');
assert.match(INDEX, /data-scene="(sea|off)"/, '找不到橫幅開關');
const OFF = INDEX.replace(/data-scene="(sea|off)"/, 'data-scene="off"');
const overrides = new Map([['js/config.js', CONFIG], ['index.html', OFF]]); // 之後用來模擬發布新版
const extra = new Map(); // 只在伺服器上的舊圖
const types = new Map(); // 個別檔案改用的 Content-Type
const missing = new Set();
const hits = []; // 伺服器收到的圖片請求
let down = false; // 伺服器斷線（保險：就算瀏覽器的離線模擬沒套用到 Service Worker，也拿不到）
let server; let origin; let browser; let context; let page; let A; let B; let C;
const errors = [];
const content = (file) => overrides.get(file) ?? extra.get(file) ?? fs.readFileSync(path.join(ROOT, 'docs', file));
function versionOf() {
  const hash = crypto.createHash('sha256');
  for (const f of FILES) hash.update(`${f}\n`).update(content(f)).update('\n');
  return hash.digest('hex').slice(0, 12);
}

before(async () => {
  const { IMAGES } = await import('../../docs/js/hero-images.js');
  [A, B, C] = ['sea-mobile', 'ridge-far-mobile', 'dog'].map((name) => IMAGES[name].file);
  server = http.createServer((req, res) => {
    if (down) { res.destroy(); return; }
    const { pathname } = new URL(req.url, 'http://x');
    const file = pathname.startsWith(BASE) ? pathname.slice(BASE.length) || 'index.html' : '';
    const full = path.join(ROOT, 'docs', file);
    const exists = extra.has(file) || (fs.existsSync(full) && fs.statSync(full).isFile());
    if (file.startsWith('img/')) hits.push(file);
    if (!file || file.includes('..') || missing.has(file) || !exists) { res.writeHead(404).end(); return; }
    const body = file === 'sw.js' ? swSource.replace(SOURCE_VERSION, versionOf()) : content(file);
    // 圖片不讓瀏覽器的 HTTP 快取留著，離線拿得到就一定是 Service Worker 的快取
    res.writeHead(200, { 'Content-Type': types.get(file) || TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': file.startsWith('img/') ? 'no-store' : 'max-age=600' }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await routeContext(context, { external: [] });
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
}, { timeout: 60000 });
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r()));
});

async function until(check, label) {
  const end = Date.now() + 15000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
/** 像橫幅那樣用 <img> 載入並解碼；成功回傳 true。 */
const load = (file) => page.evaluate(async (src) => {
  const img = new Image();
  img.src = src;
  try { await img.decode(); return true; } catch { return false; }
}, `./${file}`);
const cacheNames = () => page.evaluate(() => caches.keys());
const cached = (name = 'songde-img') => page.evaluate(async (n) => ((await caches.has(n)) ? (await (await caches.open(n)).keys()).map((r) => r.url) : []), name);
const url = (file) => `${origin}${BASE}${file}`;
const offline = async (on) => { down = on; await context.setOffline(on); };
async function open() {
  await page.goto(`${origin}${BASE}privacy.html`);
  await until(() => page.evaluate(() => !!navigator.serviceWorker.controller), '接手');
}

test('安裝時不抓圖片；此時圖檔全部 404 也裝得起來', async () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'docs/img/hero'))) missing.add(`img/hero/${f}`);
  await open();
  assert.deepEqual(await cacheNames(), [`songde-${versionOf()}`]);
  assert.equal((await cached(`songde-${versionOf()}`)).length, FILES.length);
  assert.deepEqual(hits, []);
});

test('404 的圖不寫入快取，之後抓得到就正常存起來', async () => {
  assert.equal(await load(A), false);
  assert.deepEqual(await cached(), []);
  missing.clear();
  assert.equal(await load(A), true);
  await until(async () => (await cached()).includes(url(A)), '寫入圖片快取');
});

test('快取優先：看過的圖不再向伺服器要；另放在 songde-img，不混進版本快取', async () => {
  assert.equal(await load(C), true);
  await until(async () => (await cached()).length === 2, '兩張');
  hits.length = 0;
  await page.reload();
  assert.equal(await load(A), true);
  assert.equal(await load(C), true);
  assert.deepEqual(hits, []);
  assert.deepEqual((await cached()).sort(), [url(A), url(C)].sort());
  assert.ok((await cached(`songde-${versionOf()}`)).every((u) => !u.includes('/img/')));
});

test('帶查詢字串的圖片請求不攔截、不快取', async () => {
  assert.equal(await load(`${B}?v=1`), true);
  assert.deepEqual((await cached()).sort(), [url(A), url(C)].sort());
});

test('離線：看過的圖可用，沒看過的失敗，頁面照常開', async () => {
  await offline(true);
  try {
    await page.reload();
    await page.locator('main h1, main h2').first().waitFor();
    assert.equal(await load(A), true, '看過的 webp');
    assert.equal(await load(C), true, '看過的 svg');
    assert.equal(await load(B), false, '沒看過的');
    // 首頁也要照常運作：沒看過的圖不影響倒數與舊橫幅
    await page.goto(`${origin}${BASE}index.html`);
    await page.locator('main .hero .count-value, main .hero .count-done').first().waitFor();
    assert.ok(await page.locator('main .hero').isVisible());
  } finally { await offline(false); }
  assert.deepEqual(errors, []);
});

test('改版啟用後：名單以外的舊圖刪掉，仍有效的留下', async () => {
  const old = 'img/hero/retired.0123abcd.webp';
  extra.set(old, fs.readFileSync(path.join(ROOT, 'docs', A)));
  await open();
  assert.equal(await load(old), true);
  assert.equal(await load(B), true);
  await until(async () => (await cached()).includes(url(old)) && (await cached()).includes(url(B)), '舊圖進快取');

  // 新版：B 換掉了（不在名單內），A、C 不變
  const list = fs.readFileSync(path.join(ROOT, 'docs/js/hero-images.js'), 'utf8');
  const next = list.replace(path.basename(B), 'ridge-far-mobile.89abcdef.webp');
  assert.notEqual(next, list);
  overrides.set('js/hero-images.js', next);
  const version = versionOf();
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg.update();
    for (let i = 0; i < 100 && !reg.waiting; i += 1) await new Promise((r) => setTimeout(r, 100));
    reg.waiting.postMessage('takeover');
  });
  await until(async () => (await cacheNames()).filter((n) => n !== 'songde-img').join() === `songde-${version}`, '換版');
  await until(async () => !(await cached()).includes(url(old)), '清除舊圖');
  assert.deepEqual((await cached()).sort(), [url(A), url(C)].sort());
  assert.deepEqual(errors, []);
});

test('200 但 Content-Type 不是 image/*（例如登入牆網頁）：照樣回傳，但不存進快取', async () => {
  const wall = 'img/hero/wall.0123abcd.webp';
  extra.set(wall, '<!doctype html><title>login</title>');
  types.set(wall, 'text/html; charset=utf-8');
  await open();
  const got = await page.evaluate(async (src) => { const r = await fetch(src); return { status: r.status, body: await r.text() }; }, `./${wall}`);
  assert.deepEqual(got, { status: 200, body: '<!doctype html><title>login</title>' });
  assert.ok(!(await cached()).includes(url(wall)));
});

test('快取裡已有的非圖片不採用：改向伺服器要，拿到的圖蓋掉它', async () => {
  await page.evaluate(async (src) => {
    await (await caches.open('songde-img')).put(src, new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }));
  }, url(B));
  hits.length = 0;
  assert.equal(await load(B), true);
  assert.deepEqual(hits, [B]);
  await until(() => page.evaluate(async (src) => (await (await caches.open('songde-img')).match(src))?.headers.get('Content-Type') === 'image/webp', url(B)), '換成圖片');
});

test('寫入快取失敗（空間不足）：圖片仍載得出來', async () => {
  const [worker] = context.serviceWorkers().slice(-1);
  await worker.evaluate(() => {
    self.__put = Cache.prototype.put;
    self.__failed = 0;
    Cache.prototype.put = () => { self.__failed += 1; return Promise.reject(new DOMException('quota', 'QuotaExceededError')); };
  });
  try {
    const { IMAGES } = await import('../../docs/js/hero-images.js');
    const fresh = IMAGES.umbrella.file; // 前面的測試沒載過的圖
    assert.equal(await load(fresh), true);
    assert.ok(await worker.evaluate(() => self.__failed) > 0, '有嘗試寫入');
    assert.ok(!(await cached()).includes(url(fresh)));
  } finally {
    await worker.evaluate(() => { Cache.prototype.put = self.__put; });
  }
});
