'use strict';
// 第一輪審查發現的前端問題之回歸測試（真實模式）。
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

let site; let browser; let backend; let shim; let context; let errors;
const external = [];
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });
beforeEach(async () => {
  backend = createBackend();
  backend.setSetting('allowedOrigins', site.origin);
  shim = await startShim(backend);
  backend.user('m@example.com', 'member', { nickname: '隊員甲' });
  errors = [];
});
afterEach(async () => {
  shim.hook = null;
  await context?.close();
  await shim.close();
});

async function open(file, email = 'm@example.com') {
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' }); // Service Worker 會繞過 page.route 對 config.js 的攔截（設計 1.5）
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
  await context.addInitScript((who) => localStorage.setItem('__who', who), JSON.stringify({ email, name: email.split('@')[0] }));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${site.origin}/docs/${file}`);
  // 登入憑證存在 localStorage，同一個 context 的其他分頁已登入時不會再出現登入按鈕
  const login = page.getByText('FAKE-GOOGLE-LOGIN');
  const logout = page.getByRole('button', { name: '登出' }).first();
  await login.or(logout).first().waitFor();
  if (await login.isVisible()) await login.click();
  await logout.waitFor();
  return page;
}
const calls = (action) => shim.requests.filter((r) => r.request.action === action);
const file = (name, size = 1000) => ({ name, mimeType: 'image/jpeg', buffer: Buffer.alloc(size, 1) });
const item = (page, name) => page.locator('.upload-item', { hasText: name });
const start = (page) => page.getByRole('button', { name: /開始上傳/ }).click();
const done = (page, name) => item(page, name).locator('.upload-status', { hasText: '上傳完成。' }).waitFor();
function gate() {
  let release; let reached;
  const held = new Promise((r) => { release = r; });
  const hit = new Promise((r) => { reached = r; });
  return { held, hit, release, reached };
}
async function until(check) {
  const end = Date.now() + 6000;
  while (!check()) {
    assert.ok(Date.now() < end, '等待條件逾時');
    await new Promise((r) => setTimeout(r, 25));
  }
}
function expireTokens() {
  backend.state.tokens.clear();
  backend.state.props.delete('SESSION_SECRET'); // 簽章金鑰換掉，已發出的網站憑證全部失效
  backend.adminToken = null;
  for (const k of [...backend.state.cache.keys()]) if (k.startsWith('token:')) backend.state.cache.delete(k);
}
const failChunkOnce = () => {
  let failed = false;
  backend.state.fault = (url, options) => {
    if (failed || options.method !== 'put' || !options.payload) return undefined;
    failed = true;
    return { getResponseCode: () => 500, getContentText: () => '', getAllHeaders: () => ({}) };
  };
};

test('重新登入對話框按 Esc 關閉後仍可再次出現，未儲存的棒次修改不遺失', async () => {
  const page = await open('relay.html');
  await page.getByRole('button', { name: '編輯棒次表' }).click();
  const box = page.locator('details[data-leg="1"]');
  await box.locator('summary').click();
  await box.locator('input[type=text]').nth(0).fill('尚未儲存的區段');
  expireTokens();
  const save = page.getByRole('button', { name: '儲存', exact: true });
  await save.click();
  await page.locator('#relogin').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#relogin').waitFor({ state: 'detached' });
  await save.click();
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await page.getByText('已重新登入').waitFor();
  assert.equal(await box.locator('input[type=text]').nth(0).inputValue(), '尚未儲存的區段');
  await save.click();
  await page.getByText('棒次表已儲存。').waitFor();
  assert.equal(backend.table('Legs')[0].section, '尚未儲存的區段');
});

for (const [label, breakAt, recover] of [
  // 從第二個檔案起全部斷線（瀏覽器可能自動重送一次，只斷單一請求不算斷網）
  ['中途斷網', (info, n) => (n >= 2 ? 'drop' : undefined), async () => {}],
  ['中途 token 過期', (info, n) => { if (info.action === 'initUpload' && n === 2) expireTokens(); }, async (page) => {
    await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
    await page.locator('#relogin').waitFor({ state: 'detached' });
  }],
]) {
  test(`批次上傳${label}：其餘檔案保持等待，「全部重試」可完成全部`, async () => {
    const page = await open('gallery.html');
    let n = 0;
    shim.hook = (info) => { if (info.action === 'initUpload') n += 1; return breakAt(info, n); };
    await page.locator('#files').setInputFiles([file('one.jpg'), file('two.jpg'), file('three.jpg')]);
    await start(page);
    await item(page, 'two.jpg').locator('.upload-status', { hasText: '上傳失敗' }).waitFor();
    await done(page, 'one.jpg');
    assert.equal(await item(page, 'three.jpg').locator('.upload-status').textContent(), '等待上傳');
    shim.hook = null;
    await recover(page);
    await page.getByRole('button', { name: '全部重試' }).click();
    for (const name of ['two.jpg', 'three.jpg']) await done(page, name);
    assert.deepEqual(backend.table('Media').map((m) => m.name).sort(), ['one.jpg', 'three.jpg', 'two.jpg']);
  });
}

test('燈箱開啟時新上傳完成：仍停在同一項目，序號與左右切換正確', async () => {
  const m = backend.token('m@example.com');
  for (const name of ['old1.jpg', 'old2.jpg', 'old3.jpg']) {
    backend.state.offset += 1000;
    assert.ok(backend.upload(m, { name, caption: name, origin: site.origin }).ok);
  }
  const page = await open('gallery.html');
  await page.getByText('已顯示 3 個項目').waitFor();
  const g = gate();
  shim.hook = (info) => { if (info.action === 'completeUpload') { g.reached(); return g.held; } return undefined; };
  await page.locator('#files').setInputFiles(file('new.jpg'));
  await item(page, 'new.jpg').locator('input[type=text]').fill('new.jpg');
  await start(page);
  await g.hit;
  await page.locator('.grid > li').nth(1).locator('button').click(); // old2
  await page.locator('.counter', { hasText: '2 / 3' }).waitFor();
  g.release();
  await page.locator('.counter', { hasText: '3 / 4' }).waitFor();
  assert.equal(await page.locator('.box-caption').textContent(), 'old2.jpg');
  await page.getByRole('button', { name: '上一個' }).click();
  await page.locator('.box-caption', { hasText: 'old3.jpg' }).waitFor();
  await page.getByRole('button', { name: '上一個' }).click();
  await page.locator('.box-caption', { hasText: 'new.jpg' }).waitFor();
});

async function cancelAndVerify(page, name, buttonName) {
  await item(page, name).getByRole('button', { name: buttonName }).click();
  await item(page, name).waitFor({ state: 'detached' });
  await until(() => calls('cancelUpload').length === 1);
  assert.equal(calls('cancelUpload')[0].response.ok, true);
  assert.equal(calls('cancelUpload')[0].request.uploadId, backend.table('Uploads')[0].uploadId);
  assert.notEqual(backend.table('Uploads')[0].status, 'active');
  assert.equal(backend.table('Media').length, 0);
}

test('取消：中繼上傳中的項目呼叫 cancelUpload 且不再傳送', async () => {
  const page = await open('gallery.html');
  shim.direct = 'refuse';
  const g = gate();
  shim.hook = (info) => { if (info.action === 'uploadChunk') { g.reached(); return g.held; } return undefined; };
  await page.locator('#files').setInputFiles(file('relay.jpg', 6 * 2 ** 20));
  await start(page);
  await g.hit;
  shim.hook = null;
  await cancelAndVerify(page, 'relay.jpg', '取消');
  g.release();
  await until(() => calls('uploadChunk').length === 1);
  await page.waitForTimeout(300);
  assert.equal(calls('uploadChunk').length, 1);
  assert.equal(calls('completeUpload').length, 0);
});

test('取消：失敗項目按「移除」呼叫 cancelUpload', async () => {
  const page = await open('gallery.html');
  shim.direct = 'refuse';
  failChunkOnce();
  await page.locator('#files').setInputFiles(file('failed.jpg'));
  await start(page);
  await item(page, 'failed.jpg').getByRole('button', { name: '重試' }).waitFor();
  await cancelAndVerify(page, 'failed.jpg', '移除');
});

test('取消：initUpload 回應前就取消，名額仍會釋放', async () => {
  const page = await open('gallery.html');
  const g = gate();
  shim.hook = (info) => { if (info.action === 'initUpload') { g.reached(); return g.held; } return undefined; };
  await page.locator('#files').setInputFiles(file('early.jpg'));
  await start(page);
  await g.hit;
  await item(page, 'early.jpg').getByRole('button', { name: '取消' }).click();
  g.release();
  await until(() => calls('cancelUpload').length === 1);
  assert.notEqual(backend.table('Uploads')[0].status, 'active');
  assert.equal(shim.puts.length, 0);
});

test('重試遇 NOT_FOUND（上傳已失效）→ 自動重新 initUpload 並完成', async () => {
  const page = await open('gallery.html');
  shim.direct = 'refuse';
  failChunkOnce();
  await page.locator('#files').setInputFiles(file('again.jpg'));
  await start(page);
  const retry = item(page, 'again.jpg').getByRole('button', { name: '重試' });
  await retry.waitFor();
  for (const k of [...backend.state.cache.keys()]) if (k.startsWith('upload:')) backend.state.cache.delete(k);
  await retry.click();
  await done(page, 'again.jpg');
  assert.equal(calls('initUpload').length, 2);
  assert.equal(calls('uploadStatus').some((c) => c.response.error?.code === 'NOT_FOUND'), true);
  assert.equal(backend.table('Media').length, 1);
});

test('超長檔名送出時保留副檔名且 ≤200 字', async () => {
  const page = await open('gallery.html');
  await page.locator('#files').setInputFiles(file(`${'x'.repeat(230)}.jpg`));
  await start(page);
  await page.locator('.upload-status', { hasText: '上傳完成。' }).waitFor();
  const sent = calls('initUpload')[0].request.name;
  assert.ok(sent.length <= 200 && sent.endsWith('.jpg'), sent);
  assert.match(backend.table('Media')[0].name, /^x+\.jpg$/);
});

test('管理頁固定管理員（非自己）：身分停用、沒有撤銷鈕、暱稱可設定', async () => {
  backend.state.props.set('ADMIN_EMAILS', `${ADMIN},boss2@example.com`);
  backend.call('me', backend.token('boss2@example.com'));
  const page = await open('admin.html', ADMIN);
  const card = page.locator('li[data-email="boss2@example.com"]');
  await card.getByText('固定管理員').waitFor();
  assert.equal(await card.locator('select').isDisabled(), true);
  assert.equal(await card.getByRole('button', { name: /撤銷|核准/ }).count(), 0);
  await card.locator('input').fill('副隊長');
  await card.getByRole('button', { name: '儲存' }).click();
  await page.getByText('已儲存。').waitFor();
  assert.equal(backend.table('Users').find((u) => u.email === 'boss2@example.com').nickname, '副隊長');
});

test('cancelUpload 回 CONFLICT（其實已完成）：顯示已上傳完成訊息並重新載入相簿', async () => {
  const page = await open('gallery.html');
  await page.getByText('目前沒有符合的照片或影片。').waitFor();
  // 後端處理完 completeUpload，但回應在路上遺失
  shim.hook = (info) => {
    if (info.action !== 'completeUpload') return undefined;
    const { kind, ...body } = info;
    backend.raw(JSON.stringify(body));
    return 'drop';
  };
  await page.locator('#files').setInputFiles(file('lost.jpg'));
  await start(page);
  await item(page, 'lost.jpg').locator('.upload-status', { hasText: '上傳失敗' }).waitFor();
  assert.equal(await page.locator('.grid > li').count(), 0);
  shim.hook = null;
  await item(page, 'lost.jpg').getByRole('button', { name: '移除' }).click();
  await page.locator('.toast', { hasText: /已(經)?上傳完成/ }).waitFor();
  await page.getByText('已顯示 1 個項目').waitFor();
  assert.equal(calls('cancelUpload')[0].response.error.code, 'CONFLICT');
  assert.equal([...backend.state.files.values()].find((f) => f.name === 'lost.jpg').trashed, false);
});

test('沒有頁面例外與外部請求', () => { assert.deepEqual(external, []); });
