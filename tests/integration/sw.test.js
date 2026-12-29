'use strict';
// Service Worker（需求 15、設計 5.5、5.7）：以子路徑 /songde-sun-chasers/ 提供 docs/，搭配真後端程式。
// 此檔的瀏覽器不封鎖 Service Worker；config.js 由本機伺服器改寫，因為 SW 安裝時的抓取不經 page.route。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startShim, routeContext, chromium, ROOT } = require('../helpers/web');

const BASE = '/songde-sun-chasers/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const swSource = fs.readFileSync(path.join(ROOT, 'docs/sw.js'), 'utf8');
const VERSION = swSource.match(/const VERSION = '([^']+)'/)[1];
const FILES = [...swSource.match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
const overrides = new Map();
const missing = new Set();
let backend; let shim; let server; let origin; let browser; let context; let page;
const errors = [];

const read = (file) => fs.readFileSync(path.join(ROOT, 'docs', file), 'utf8');
before(async () => {
  backend = createBackend();
  shim = await startShim(backend);
  server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const file = pathname.startsWith(BASE) ? pathname.slice(BASE.length) || 'index.html' : '';
    const full = path.join(ROOT, 'docs', file);
    if (!file || file.includes('..') || missing.has(file) || !fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404).end(); return; }
    let body = overrides.get(file) ?? fs.readFileSync(full);
    if (file === 'js/config.js') body = `export const APPS_SCRIPT_URL = '${shim.execUrl}';\nexport const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';\n`;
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
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
});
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
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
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
  page.off('response', listener);
  assert.ok(shim.requests.length > from, 'API 有送到後端');
  const api = seen.filter((r) => r.url.startsWith(shim.origin));
  assert.ok(api.some((r) => r.method === 'POST'));
  assert.ok(api.every((r) => !r.fromSw), JSON.stringify(api));
  const own = seen.filter((r) => r.url.startsWith(`${origin}${BASE}`));
  assert.ok(own.length > 5 && own.every((r) => r.fromSw), JSON.stringify(own.filter((r) => !r.fromSw)));
  const all = Object.values(await cacheState()).flat();
  assert.ok(all.every((u) => u.startsWith(`${origin}${BASE}`)));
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

test('離線且是全新分頁（登入憑證不在了）：以快取顯示並提示重新登入', async () => {
  const other = await context.newPage();
  other.setDefaultTimeout(10000);
  await context.setOffline(true);
  await other.goto(`${origin}${BASE}relay.html`);
  await other.locator('table.legs tbody tr').nth(29).waitFor();
  await other.getByText('登入已過期', { exact: false }).first().waitFor();
  const stored = await other.evaluate(() => JSON.stringify({ ...localStorage }));
  assert.doesNotMatch(stored, /idToken|eyJhbGciOi|shareLinks|myLink/);
  await other.close();
  await context.setOffline(false);
});

test('新版安裝中任一檔案失敗：舊版快取繼續服務', async () => {
  overrides.set('sw.js', swSource.replace(VERSION, 'bbbbbbbbbbbb'));
  missing.add('js/ui.js');
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg.update().catch(() => {});
    const worker = reg.installing;
    if (worker) await new Promise((r) => worker.addEventListener('statechange', () => worker.state === 'redundant' && r()));
  });
  const caches = await cacheState();
  assert.ok(caches[`songde-${VERSION}`].length === FILES.length);
  await context.setOffline(true);
  await page.reload();
  await page.locator('table.legs tbody tr').nth(29).waitFor();
  await context.setOffline(false);
  missing.clear();
});

test('換版：新快取建立、舊 songde- 快取刪除、其他快取保留、提示更新並拿到新檔', async () => {
  await page.reload();
  await page.locator('table.legs tbody tr').nth(29).waitFor();
  await page.evaluate(() => caches.open('other-app'));
  overrides.set('sw.js', swSource.replace(VERSION, 'cccccccccccc'));
  overrides.set('css/style.css', `${read('css/style.css')}\n/* NEW-VERSION */`);
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await until(async () => {
    const names = Object.keys(await cacheState());
    return names.includes('songde-cccccccccccc') && !names.includes(`songde-${VERSION}`) && !names.includes('songde-bbbbbbbbbbbb');
  }, '汰換舊快取');
  assert.ok(Object.keys(await cacheState()).includes('other-app'));
  await page.locator('#sw-update').getByRole('button', { name: '更新' }).click();
  await page.locator('table.legs tbody tr').nth(29).waitFor();
  assert.match(await page.evaluate(async () => (await fetch('./css/style.css')).text()), /NEW-VERSION/);
  assert.deepEqual(errors, []);
});
