'use strict';
// 本機伺服器與瀏覽器路由：靜態站（repo 根目錄）、假 Apps Script Web App、假 Drive、假 GIS。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

/**
 * 測試不連外部網路。route() 攔不到全部連線（例如頁面關閉的瞬間還沒處理完的圖片與 iframe），
 * 所以瀏覽器層再擋一次：本機以外一律走一個不存在的代理，連線必定失敗。
 */
const NO_NETWORK = { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' };
const chromium = { launch: (options = {}) => playwright.chromium.launch({ proxy: NO_NETWORK, ...options }) };

const ROOT = path.join(__dirname, '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const close = (server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });

async function startStatic() {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(path.join(ROOT, 'docs') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  const origin = await listen(server);
  return { origin, close: () => close(server) };
}

const GIS = (shim) => `
window.google = { accounts: { id: {
  initialize(o) { this.cb = o.callback; },
  renderButton(el) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = 'FAKE-GOOGLE-LOGIN';
    b.onclick = async () => {
      const who = JSON.parse(localStorage.getItem('__who'));
      const r = await fetch('${shim}/fake-token?' + new URLSearchParams(who));
      this.cb(await r.json());
    };
    el.append(b);
  },
  disableAutoSelect() {},
} } };`;

/** backend 為 createBackend() 的實例。direct: 'ok' | 'refuse' | 'no-cors'。 */
async function startShim(backend) {
  // hook(info) 可回傳 Promise 以延遲回應；回傳 'drop' 則斷線（模擬網路中斷）。
  const shim = { direct: 'ok', requests: [], puts: [], hook: null };
  const echoes = new Map();
  let seq = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      const cors = { 'Access-Control-Allow-Origin': '*' };
      if (shim.hook && ['/macros/s/FAKE/exec', '/drive-upload'].includes(url.pathname)) {
        const info = url.pathname === '/drive-upload' ? { kind: 'put' } : { kind: 'exec', ...JSON.parse(body.toString('utf8')) };
        if (await shim.hook(info) === 'drop') { res.destroy(); return; }
      }
      if (url.pathname === '/macros/s/FAKE/exec' && req.method === 'POST') {
        const request = JSON.parse(body.toString('utf8'));
        const output = backend.raw(body.toString('utf8'));
        shim.requests.push({ request, response: JSON.parse(output), contentType: req.headers['content-type'] });
        const key = String(++seq);
        echoes.set(key, output);
        // 比照 Apps Script：POST 後 302 到另一個網址取回內容
        res.writeHead(302, { ...cors, Location: `/macros/echo?k=${key}` }).end();
      } else if (url.pathname === '/macros/echo') {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }).end(echoes.get(url.searchParams.get('k')));
      } else if (url.pathname === '/drive-upload' && req.method === 'PUT') {
        const sessionUrl = url.searchParams.get('session');
        const session = backend.state.sessions.get(sessionUrl);
        shim.puts.push({ mode: shim.direct, bytes: body.length });
        const bad = { 'Access-Control-Allow-Origin': 'http://rejected.invalid' };
        if (shim.direct === 'refuse' || !session) { res.writeHead(403, bad).end(); return; }
        const r = backend.sessionPut(sessionUrl, req.headers['content-range'], body);
        const headers = shim.direct === 'no-cors' || session.origin !== req.headers['x-page-origin']
          ? bad : { 'Access-Control-Allow-Origin': session.origin };
        res.writeHead(r.status, { ...headers, ...r.headers }).end(r.body);
      } else if (url.pathname === '/fake-token') {
        const email = url.searchParams.get('email');
        const name = url.searchParams.get('name') || email.split('@')[0];
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
          .end(JSON.stringify({ credential: backend.token(email, { name }) }));
      } else {
        res.writeHead(405).end(); // 例如 CORS preflight：Apps Script 不會回應
      }
    });
  });
  shim.origin = await listen(server);
  shim.execUrl = `${shim.origin}/macros/s/FAKE/exec`;
  shim.close = () => close(server);
  return shim;
}

/** 把頁面的對外請求導向假服務；其他外部請求一律中止並記錄。 */
async function routeContext(context, { shim, backend, staticOrigin, external }) {
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  // 天氣服務：回傳固定的假預報（現在起 48 小時，每小時一筆）
  await context.route('https://api.open-meteo.com/**', (route) => {
    const count = new URL(route.request().url()).searchParams.get('latitude').split(',').length;
    const hour = Math.floor(Date.now() / 3600000) * 3600;
    const time = Array.from({ length: 48 }, (_, i) => hour + (i - 2) * 3600);
    const one = {
      current: { time: hour, interval: 900, precipitation: 0, cloud_cover: 45 },
      hourly: { time, temperature_2m: time.map(() => 23.4), relative_humidity_2m: time.map(() => 81), precipitation_probability: time.map(() => 30) },
    };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(count > 1 ? Array(count).fill(one) : one) });
  });
  await context.route('https://www.google.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>map</title>' }));
  if (!shim) return;
  await context.route('**/docs/js/config.js', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `export const APPS_SCRIPT_URL = '${shim.execUrl}';\nexport const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';\n`,
  }));
  await context.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({ contentType: 'text/javascript', body: GIS(shim.origin) }));
  await context.route('https://www.googleapis.com/upload/**', async (route) => {
    const request = route.request();
    try {
      const response = await route.fetch({
        url: `${shim.origin}/drive-upload?session=${encodeURIComponent(request.url())}`,
        headers: { ...request.headers(), 'x-page-origin': staticOrigin },
      });
      await route.fulfill({ response });
    } catch {
      // 頁面已中止這個請求（取消上傳）
      await route.abort().catch(() => {});
    }
  });
  await context.route('https://drive.google.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/thumbnail') {
      const file = backend.state.files.get(url.searchParams.get('id'));
      const visible = file && !file.trashed && file.permissions.some((p) => p.type === 'anyone');
      return route.fulfill(visible ? { contentType: 'image/png', body: PNG } : { status: 404, body: '' });
    }
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>preview</title>' });
  });
}

module.exports = { startStatic, startShim, routeContext, chromium, ROOT };
