'use strict';
// 前後端邊界情況。每個測試用獨立的後端與伺服器。
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

let site; let browser; let backend; let shim; let context;
const external = [];
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });
beforeEach(async () => {
  backend = createBackend();
  backend.setSetting('allowedOrigins', site.origin);
  shim = await startShim(backend);
});
afterEach(async () => { await context?.close(); await shim.close(); });

async function open(email, file, name) {
  await context?.close();
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }); // Service Worker 會繞過 page.route 對 config.js 的攔截（設計 1.5）
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
  await context.addInitScript((who) => localStorage.setItem('__who', who), JSON.stringify({ email, name: name || email.split('@')[0] }));
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('dialog', (d) => d.accept());
  await page.goto(`${site.origin}/docs/${file}`);
  // 登入憑證存在 localStorage，同一個 context 的其他分頁已登入時不會再出現登入按鈕
  const login = page.getByText('FAKE-GOOGLE-LOGIN');
  const logout = page.getByRole('button', { name: '登出' }).first();
  await login.or(logout).first().waitFor();
  if (await login.isVisible()) await login.click();
  await logout.waitFor();
  return page;
}

test('待核准暱稱欄不預填 Google 名稱（空白、必填）；Google 名稱超過 30 字仍可核准', async () => {
  const longName = 'Maximilian Alexander Longlastname-Example';
  backend.call('me', backend.token('long@example.com', { name: longName }));
  const page = await open(ADMIN, 'admin.html');
  const card = page.locator('li[data-email="long@example.com"]');
  assert.equal(await card.locator('input').inputValue(), '');
  await card.getByRole('button', { name: '核准為隊員' }).click();
  await card.locator('.field-error', { hasText: '請填寫暱稱' }).waitFor();
  assert.equal(shim.requests.filter((r) => r.request.action === 'setUser').length, 0);
  await card.locator('input').fill('長名');
  await card.getByRole('button', { name: '核准為隊員' }).click();
  await page.getByText('目前沒有待核准的申請。').waitFor();
  assert.equal(backend.table('Users').find((u) => u.email === 'long@example.com').status, 'approved');
});

test('重複暱稱：管理頁顯示後端的繁中訊息', async () => {
  backend.user('m@example.com', 'member', { nickname: '阿明' });
  backend.call('me', backend.token('p@example.com'));
  const page = await open(ADMIN, 'admin.html');
  const card = page.locator('li[data-email="p@example.com"]');
  await card.locator('input').fill(' 阿明 ');
  // 只有隊員要登入：待核准的人沒有「核准為非隊員」這條路
  assert.deepEqual(await card.getByRole('button').allTextContents(), ['核准為隊員', '拒絕']);
  await card.getByRole('button', { name: '核准為隊員' }).click();
  await page.getByText('暱稱「阿明」已有人使用').waitFor();
});

test('超過 60 筆：相簿「載入更多」與燈箱跨頁，不重複不遺漏', async () => {
  const m = backend.user('m@example.com', 'member', { nickname: '隊員甲' });
  for (let i = 0; i < 70; i++) { backend.state.offset += 1000; assert.ok(backend.upload(m, { name: `p${i}.jpg`, origin: site.origin }).ok); }
  const page = await open('m@example.com', 'gallery.html');
  await page.getByText('已顯示 30 個項目').waitFor();
  await page.getByRole('button', { name: '載入更多' }).click();
  await page.getByText('已顯示 60 個項目').waitFor();
  await page.locator('.grid > li').nth(59).locator('button').click();
  await page.getByRole('button', { name: '下一個' }).click();
  await page.locator('.counter', { hasText: '61 / 70' }).waitFor();
  const ids = await page.locator('.grid > li').evaluateAll((els) => els.map((e) => e.dataset.id));
  assert.equal(new Set(ids).size, 70);
});

test('試算表中的不合法 fileId：前端不組出任何 drive 網址', async () => {
  const m = backend.user('m@example.com', 'member');
  assert.ok(backend.upload(m, { origin: site.origin }).ok);
  const sheet = backend.sheet('Media');
  sheet.rows[1][1] = 'bad"><img src=x onerror=alert(1)>?&';
  const page = await open('m@example.com', 'gallery.html');
  const urls = [];
  page.on('request', (r) => { if (r.url().includes('drive.google.com')) urls.push(r.url()); });
  await page.reload();
  await page.locator('.grid > li button').click();
  await page.getByText('無法顯示這個檔案。').waitFor();
  assert.deepEqual(urls, []);
  assert.equal(await page.locator('[data-download]').getAttribute('href'), null);
});

test('origin 不在允許清單：上傳失敗、不建立 session', async () => {
  backend.user('m@example.com', 'member');
  backend.setSetting('allowedOrigins', 'https://npitt.github.io');
  const page = await open('m@example.com', 'gallery.html');
  await page.locator('#files').setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(10) });
  await page.getByRole('button', { name: /開始上傳/ }).click();
  await page.getByText('上傳失敗：').waitFor();
  assert.equal(backend.state.sessions.size, 0);
});

test('QUOTA_EXCEEDED 訊息；中繼途中 INTERNAL 後按重試沿用同一 session 續傳', async () => {
  backend.user('m@example.com', 'member');
  backend.setSetting('maxTotalBytes', '1000');
  const page = await open('m@example.com', 'gallery.html');
  await page.locator('#files').setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(2000) });
  await page.getByRole('button', { name: /開始上傳/ }).click();
  await page.getByText('上傳失敗：雲端空間已達上限').waitFor();
  await page.locator('.upload-item').getByRole('button', { name: '移除' }).click();

  backend.setSetting('maxTotalBytes', String(5 * 2 ** 30));
  shim.direct = 'refuse';
  let failed = false;
  backend.state.fault = (url, options) => {
    if (!failed && options.method === 'put' && options.payload) {
      failed = true;
      return { getResponseCode: () => 500, getContentText: () => '', getAllHeaders: () => ({}) };
    }
    return undefined;
  };
  await page.locator('#files').setInputFiles({ name: 'r.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(2000, 3) });
  await page.getByRole('button', { name: /開始上傳/ }).click();
  await page.getByRole('button', { name: '重試' }).click();
  await page.locator('.upload-status', { hasText: '上傳完成' }).waitFor();
  assert.equal(backend.state.sessions.size, 1);
  assert.equal(backend.table('Media').length, 1);
});

test('登入一次後：新分頁不必重新登入、Google 憑證過期後仍可用、開站時自動延長、登出即清除', async () => {
  backend.user('m@example.com', 'member', { nickname: '隊員甲' });
  const page = await open('m@example.com', 'relay.html');
  await page.locator('table.legs').waitFor();
  // Google 的 ID token 只在 signIn 用一次，其餘請求都帶網站憑證
  const sent = shim.requests.map((r) => [r.request.action, 'idToken' in r.request, 'sessionToken' in r.request]);
  assert.deepEqual(sent.filter(([, id]) => id).map(([action]) => action), ['signIn']);
  assert.ok(sent.filter(([action]) => action !== 'signIn').every(([, , session]) => session));

  // 兩小時後 Google 憑證早已過期；同一台裝置開新分頁，直接是登入狀態
  backend.advance(2 * 3600000);
  const second = await context.newPage();
  await second.goto(`${site.origin}/docs/gallery.html`);
  await second.locator('.uploader').waitFor(); // 相簿是空的，以上傳區塊出現代表已通過登入閘門
  assert.equal(await second.getByText('FAKE-GOOGLE-LOGIN').count(), 0);

  // 超過 6 小時後開站，後端換發憑證，瀏覽器存下新的那張
  const before = await second.evaluate(() => localStorage.getItem('session'));
  backend.advance(7 * 3600000);
  await second.goto(`${site.origin}/docs/index.html`);
  await second.locator('#login .track').waitFor();
  const afterVisit = await second.evaluate(() => localStorage.getItem('session'));
  assert.notEqual(afterVisit, before);
  assert.ok(Date.parse(JSON.parse(afterVisit).expiresAt) > Date.parse(JSON.parse(before).expiresAt));

  // 登出後憑證與暫存的棒次表都清掉
  await second.getByRole('button', { name: '登出' }).first().click();
  await second.getByText('FAKE-GOOGLE-LOGIN').waitFor();
  assert.deepEqual(await second.evaluate(() => [localStorage.getItem('session'), localStorage.getItem('legsCache')]), [null, null]);
});

test('天氣：向 Open-Meteo 查詢、對到最接近的整點、超出預報範圍回 null、服務失敗不拋錯', async () => {
  const page = await open(ADMIN, 'index.html');
  const out = await page.evaluate(async () => {
    const { weatherFor } = await import('./js/weather.js');
    const now = Date.now();
    return weatherFor([
      { point: [22.7636, 121.0395], time: now },
      { point: [23.26, 121.39], time: now + 3 * 3600000 },
      { point: [24.03, 121.62], time: now + 40 * 24 * 3600000 },
    ]);
  });
  assert.deepEqual(out.slice(0, 2), Array(2).fill({ temperature: 23.4, humidity: 81, rainChance: 30, rainingNow: false, cloudCover: 45 }));
  assert.deepEqual(out[2], { temperature: null, humidity: null, rainChance: null, rainingNow: false, cloudCover: 45 });
  await context.route('https://api.open-meteo.com/**', (route) => route.fulfill({ status: 500, body: 'x' }));
  const failed = await page.evaluate(async () => {
    const { weatherFor } = await import('./js/weather.js');
    return weatherFor([{ point: [10, 10], time: Date.now() }]);
  });
  assert.equal(failed, null);
  assert.equal(await page.locator('main .hero').getAttribute('data-rain'), null);
});
