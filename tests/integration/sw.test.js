'use strict';
// Service Worker（需求 15、設計 5.5、5.7）：以子路徑 /songde-sun-chasers/ 提供 docs/，搭配真後端程式。
// 此檔的瀏覽器不封鎖 Service Worker；config.js 由本機伺服器改寫，因為 SW 安裝時的抓取不經 page.route。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startShim, routeContext, chromium, ROOT } = require('../helpers/web');

const BASE = '/songde-sun-chasers/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const swSource = fs.readFileSync(path.join(ROOT, 'docs/sw.js'), 'utf8');
const SOURCE_VERSION = swSource.match(/const VERSION = '([^']+)'/)[1];
const FILES = [...swSource.match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
const overrides = new Map();
const missing = new Set();
let backend; let shim; let server; let origin; let browser; let context; let page;
const errors = [];
const CONFIG = () => `export const APPS_SCRIPT_URL = '${shim.execUrl}';\nexport const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';\n`;
/** 伺服器目前送出的檔案內容（config.js 換成測試值；overrides 模擬發布新版）。 */
const content = (file) => (file === 'js/config.js' ? CONFIG() : overrides.get(file) ?? fs.readFileSync(path.join(ROOT, 'docs', file)));
/** 依實際送出的內容計算 VERSION（算法見 docs/sw.js 檔頭），等同發布時的必做步驟。 */
function versionOf() {
  const hash = crypto.createHash('sha256');
  for (const f of FILES) hash.update(`${f}\n`).update(content(f)).update('\n');
  return hash.digest('hex').slice(0, 12);
}
const swWith = (version) => swSource.replace(SOURCE_VERSION, version);
let pinned = null; // 非 null 時 sw.js 固定宣告這個版本
let VERSION;

const read = (file) => fs.readFileSync(path.join(ROOT, 'docs', file), 'utf8');
before(async () => {
  backend = createBackend();
  shim = await startShim(backend);
  server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const file = pathname.startsWith(BASE) ? pathname.slice(BASE.length) || 'index.html' : '';
    const full = path.join(ROOT, 'docs', file);
    if (!file || file.includes('..') || missing.has(file) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404).end(); return; }
    const body = file === 'sw.js' ? swWith(pinned ?? versionOf()) : content(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  backend.setSetting('allowedOrigins', origin);
  backend.admin();
  backend.call('me', backend.admin());
  backend.call('setUser', backend.admin(), { email: ADMIN, status: 'approved', role: 'admin', nickname: '隊長' });
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await routeContext(context, { external: [] }); // 只擋外部請求
  await context.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({ contentType: 'text/javascript', body:
    `window.google={accounts:{id:{initialize(o){this.cb=o.callback},renderButton(el){const b=document.createElement('button');b.textContent='FAKE-GOOGLE-LOGIN';b.onclick=async()=>this.cb(await (await fetch('${shim.origin}/fake-token?email=${ADMIN}&name=Boss')).json());el.append(b)},disableAutoSelect(){}}}};` }));
  page = await newPage();
  VERSION = versionOf();
}, { timeout: 60000 });
async function newPage() {
  const p = await context.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  return p;
}
after(async () => {
  await browser?.close();
  await shim?.close();
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r()));
});

const cacheState = () => page.evaluate(async () => Object.fromEntries(await Promise.all((await caches.keys()).map(async (name) => [name, (await (await caches.open(name)).keys()).map((r) => r.url)]))));
async function until(check, label) {
  const end = Date.now() + 15000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('在子路徑註冊：scope 與快取路徑都在 /songde-sun-chasers/，清單全部快取且不帶版本參數', async () => {
  await page.goto(`${origin}${BASE}relay.html`);
  await page.getByText('FAKE-GOOGLE-LOGIN').click();
  await page.locator('table.legs tbody tr').nth(29).waitFor();
  const scope = await page.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then((r) => r.scope),
    new Promise((resolve) => setTimeout(() => resolve('Service Worker 沒有啟用'), 10000)),
  ]));
  assert.equal(scope, `${origin}${BASE}`);
  await until(() => page.evaluate(() => !!navigator.serviceWorker.controller), '接手');
  const caches = await cacheState();
  assert.deepEqual(Object.keys(caches), [`songde-${VERSION}`]);
  assert.deepEqual(caches[`songde-${VERSION}`].sort(), FILES.map((f) => `${origin}${BASE}${f}`).sort());
});

test('API POST 與跨來源請求不經 Service Worker；本站檔案由快取回應', async () => {
  const seen = [];
  const listener = (r) => seen.push({ url: r.url(), method: r.request().method(), fromSw: r.fromServiceWorker() });
  page.on('response', listener);
  const from = shim.requests.length;
  await page.reload();
  await page.locator('table.legs tbody tr').nth(29).waitFor();
  await page.getByText(/已同步/).waitFor();
  const forecast = await page.evaluate(async () => (await import('./js/weather.js')).weatherFor([{ point: [22.76, 121.04], time: Date.now() }]));
  assert.equal(forecast[0].temperature, 23.4);
  page.off('response', listener);
  assert.ok(shim.requests.length > from, 'API 有送到後端');
  const api = seen.filter((r) => r.url.startsWith(shim.origin));
  assert.ok(api.some((r) => r.method === 'POST'));
  assert.ok(api.every((r) => !r.fromSw), JSON.stringify(api));
  const weather = seen.filter((r) => r.url.startsWith('https://api.open-meteo.com/'));
  assert.ok(weather.length > 0 && weather.every((r) => !r.fromSw), '天氣查詢不經 Service Worker');
  const own = seen.filter((r) => r.url.startsWith(`${origin}${BASE}`));
  assert.ok(own.length > 5 && own.every((r) => r.fromSw), JSON.stringify(own.filter((r) => !r.fromSw)));
  const all = Object.values(await cacheState()).flat();
  assert.ok(all.every((u) => u.startsWith(`${origin}${BASE}`)));
});

test('天氣與地點清單的請求不被攔截、不進快取；兩個新模組在預快取清單內', async () => {
  assert.ok(['js/places.js', 'js/weather.js'].every((f) => FILES.includes(f)));
  const seen = [];
  const listener = (r) => seen.push({ url: r.url(), method: r.request().method(), body: r.request().postData() || '', fromSw: r.fromServiceWorker() });
  page.on('response', listener);
  await page.goto(`${origin}${BASE}index.html`); // 首頁橫幅一定會查起點天氣
  await until(() => seen.some((r) => r.url.startsWith('https://api.open-meteo.com/')), '天氣查詢');
  await page.goto(`${origin}${BASE}route.html`);
  await until(() => seen.some((r) => r.body.includes('"listPlaces"')), '地點清單');
  page.off('response', listener);
  const outside = seen.filter((r) => !r.url.startsWith(origin));
  assert.ok(outside.length >= 2 && outside.every((r) => !r.fromSw), JSON.stringify(outside.filter((r) => r.fromSw)));
  const cached = Object.values(await cacheState()).flat();
  assert.deepEqual(cached.filter((u) => !u.startsWith(`${origin}${BASE}`)), []);
  await page.goto(`${origin}${BASE}relay.html`);
  await page.locator('table.legs tbody tr').nth(29).waitFor();
});

test('離線重新開頁：仍看得到棒次表、標示離線、可下載離線棒次表、按交棒進佇列，恢復後送出', async () => {
  await context.setOffline(true);
  await page.reload();
  await page.locator('table.legs tbody tr').nth(29).waitFor();
  await page.locator('.track').getByText(/^離線/).waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下載離線棒次表' }).click()]);
  const html = fs.readFileSync(await download.path(), 'utf8');
  assert.equal((html.match(/<tr/g) || []).length >= 31, true);
  assert.doesNotMatch(html, /@example\.com|<script/i);
  await page.locator('.track .track-main').click();
  await page.locator('.track').getByText(/尚未同步 1 筆/).waitFor();
  assert.equal(backend.table('TrackEvents').length, 0);
  await page.reload(); // 重開頁面後佇列仍在
  await page.locator('.track').getByText(/尚未同步 1 筆/).waitFor();
  await context.setOffline(false);
  await until(() => backend.table('TrackEvents').length === 1, '重送');
});

test('離線可開：外人與身分判斷、須知、公開進度的新檔案都在快取裡', async () => {
  await context.setOffline(true);
  const offline = await newPage();
  const before = errors.length;
  try {
    for (const file of ['index', 'info', 'route', 'prep']) {
      await offline.goto(`${origin}${BASE}${file}.html`);
      await offline.locator('.site-header nav a', { hasText: '須知' }).waitFor({ state: 'attached' });
    }
    const loaded = await offline.evaluate(async () => Promise.all(['audience', 'public-progress', 'info', 'anchors']
      .map(async (name) => [name, (await fetch(`./js/${name}.js`)).ok])));
    assert.deepEqual(loaded.filter(([, ok]) => !ok), []);
    await offline.goto(`${origin}${BASE}info.html#night`);
    await offline.locator('#night').waitFor();
  } finally {
    await offline.close();
    await context.setOffline(false);
  }
  assert.deepEqual(errors.slice(before), []);
});

test('離線且是全新分頁：仍是登入狀態；登入憑證過期後以快取顯示並提示重新登入', async () => {
  const other = await context.newPage();
  other.setDefaultTimeout(10000);
  await context.setOffline(true);
  await other.goto(`${origin}${BASE}relay.html`);
  await other.locator('.track').getByText(/^離線/).waitFor();
  assert.equal(await other.getByText('登入已過期', { exact: false }).count(), 0);
  const session = await other.evaluate(() => {
    const saved = localStorage.getItem('session');
    localStorage.setItem('session', JSON.stringify({ ...JSON.parse(saved), expiresAt: new Date(Date.now() - 1000).toISOString() }));
    return saved;
  });
  await other.goto(`${origin}${BASE}relay.html`);
  await other.locator('table.legs tbody tr').nth(29).waitFor();
  await other.getByText('登入已過期', { exact: false }).first().waitFor();
  const stored = await other.evaluate(() => JSON.stringify({ ...localStorage }));
  assert.doesNotMatch(stored, /idToken|eyJhbGciOi|shareLinks|myLink|meetUrl|meet\.google/);
  await other.evaluate((saved) => localStorage.setItem('session', saved), session); // 還給後面的測試
  await other.close();
  await context.setOffline(false);
});

/** 要求檢查更新，並等這次安裝結束（installed 或 redundant）。回傳結束狀態。 */
const update = () => page.evaluate(async () => {
  const limit = (promise) => Promise.race([promise, new Promise((r) => setTimeout(() => r('timeout'), 8000))]);
  const reg = await navigator.serviceWorker.getRegistration();
  const found = limit(new Promise((resolve) => reg.addEventListener('updatefound', () => {
    const worker = reg.installing;
    const done = () => { if (['installed', 'redundant', 'activated'].includes(worker.state)) resolve(worker.state); };
    worker.addEventListener('statechange', done);
    done();
  }, { once: true })));
  await limit(reg.update().catch(() => {}));
  return found;
});
const css = () => page.evaluate(async () => (await fetch('./css/style.css')).text());
const loaded = () => page.locator('table.legs tbody tr').nth(29).waitFor();
const publish = (marker) => { overrides.set('css/style.css', `${read('css/style.css')}\n/* ${marker} */`); return versionOf(); };

async function assertOldStillServes() {
  assert.ok((await cacheState())[`songde-${VERSION}`].length === FILES.length);
  await context.setOffline(true);
  await page.reload();
  await loaded();
  assert.doesNotMatch(await css(), /NEW-/);
  await context.setOffline(false);
}

test('新版安裝中任一檔案抓不到：放棄安裝，舊版繼續服務', async () => {
  publish('NEW-A');
  missing.add('js/ui.js');
  assert.equal(await update(), 'redundant');
  missing.clear();
  await assertOldStillServes();
});

test('拿到和 VERSION 不符的內容（CDN 舊檔）：放棄安裝，不留下混雜的快取', async () => {
  const next = publish('NEW-B');
  overrides.delete('css/style.css'); // sw.js 宣告新版本，伺服器卻還給舊的 style.css
  pinned = next;
  assert.equal(await update(), 'redundant');
  pinned = null;
  assert.equal(((await cacheState())[`songde-${next}`] || []).length, 0);
  await assertOldStillServes();
});

test('新版裝好後不在載入途中接手；按「更新」才換版、刪舊快取、保留別人的快取', async () => {
  await page.reload();
  await loaded();
  await page.evaluate(() => caches.open('other-app'));
  const next = publish('NEW-C');
  assert.equal(await update(), 'installed');
  await page.locator('#sw-update').waitFor();
  assert.doesNotMatch(await css(), /NEW-C/);
  await page.reload(); // 重新整理不等於按更新
  await loaded();
  assert.doesNotMatch(await css(), /NEW-C/);
  assert.ok(`songde-${VERSION}` in await cacheState());
  // 按下後頁面會自己重新載入；等它發生，不要在期間一直送請求（會讓舊版一直忙碌）
  const reloaded = page.waitForEvent('load', { timeout: 15000 });
  await page.locator('#sw-update').getByRole('button', { name: '更新' }).click();
  await reloaded;
  await loaded();
  assert.match(await css(), /NEW-C/);
  await until(async () => !(`songde-${VERSION}` in await cacheState()), '刪除舊快取');
  // 橫幅圖檔快取跨版本保留（有沒有出現視前面開過哪些頁），另由 sw-images.test.js 檢查
  const names = Object.keys(await cacheState()).filter((name) => name !== 'songde-img').sort();
  assert.deepEqual(names, ['other-app', `songde-${next}`].sort());
  VERSION = next;
});

test('不按更新、把分頁全部關掉再開：換成新版', async () => {
  const next = publish('NEW-D');
  assert.equal(await update(), 'installed');
  await page.close();
  page = await newPage();
  await page.goto(`${origin}${BASE}relay.html`);
  await until(async () => {
    const names = Object.keys(await cacheState());
    if (names.includes(`songde-${next}`) && !names.includes(`songde-${VERSION}`)) return true;
    await page.reload();
    return false;
  }, '換版');
  assert.match(await css(), /NEW-D/);
  assert.deepEqual(errors, []);
});
