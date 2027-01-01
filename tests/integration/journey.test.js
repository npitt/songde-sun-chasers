'use strict';
// 真實模式的完整使用者旅程：真正的 docs/ 前端 + 真正的 apps-script/ 後端 + 假 Google 服務。
// 各步驟有先後相依，需依序執行。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

const MB = 2 ** 20;
async function waitFor(check, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < end, '等待條件逾時');
    await new Promise((r) => setTimeout(r, 25));
  }
}
let backend; let site; let shim; let browser;
const contexts = [];
const external = [];
const pageErrors = [];
const people = {};

before(async () => {
  backend = createBackend();
  site = await startStatic();
  shim = await startShim(backend);
  backend.setSetting('allowedOrigins', site.origin);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await shim?.close();
  await site?.close();
});

async function persona(email, name, viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' }); // Service Worker 會繞過 page.route 對 config.js 的攔截（設計 1.5）
  contexts.push(context);
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
  await context.addInitScript((who) => localStorage.setItem('__who', who), JSON.stringify({ email, name }));
  return { email, context };
}
/** 開新分頁；若出現登入閘門就按假的 Google 按鈕。 */
async function open(who, file) {
  const page = await who.context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => pageErrors.push(`${file}: ${e.message}`));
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
const row = (table, fn) => backend.table(table).find(fn);
const calls = (action, from = 0) => shim.requests.slice(from).filter((r) => r.request.action === action);
const tiles = (page) => page.locator('.grid > li');

async function upload(page, file, { caption, leg } = {}) {
  // 把檔案內容交給瀏覽器要花時間（20 MB 的那一個在電腦忙的時候超過 8 秒），這一步不是要測的行為，給足時間
  await page.locator('#files').setInputFiles(file, { timeout: 120000 });
  const item = page.locator('.upload-item').last();
  if (caption !== undefined) await item.locator('input[type=text]').fill(caption);
  if (leg !== undefined) await item.locator('select').selectOption(String(leg));
  await page.getByRole('button', { name: /開始上傳/ }).click();
  await item.locator('.upload-status').filter({ hasText: /上傳完成。|上傳失敗：/ }).waitFor({ timeout: 30000 });
  return item.locator('.upload-status').textContent();
}

test('1. 新使用者登入 → 等待核准，看不到內容', async () => {
  people.runner = await persona('runner@example.com', 'Runner One');
  people.page = await open(people.runner, 'gallery.html');
  await people.page.getByText('已送出申請，等待隊長核准').waitFor();
  assert.equal(await people.page.locator('.grid').count(), 0);
  assert.equal(row('Users', (u) => u.email === 'runner@example.com').status, 'pending');
  assert.match(shim.requests[0].contentType, /^text\/plain/);
});

test('2. admin 在管理頁核准為隊員並設定暱稱', async () => {
  people.admin = await persona(ADMIN, 'Boss', { width: 1280, height: 800 });
  people.adminPage = await open(people.admin, 'admin.html');
  const card = people.adminPage.locator('li[data-email="runner@example.com"]');
  await card.locator('input').fill('隊員甲');
  await card.getByRole('button', { name: '核准為隊員' }).click();
  await people.adminPage.getByText('目前沒有待核准的申請。').waitFor();
  const u = row('Users', (x) => x.email === 'runner@example.com');
  assert.deepEqual([u.status, u.role, u.nickname], ['approved', 'member', '隊員甲']);
});

test('2b. 固定管理員首次登入無暱稱 → 棒次表提示 → 管理頁設定 → 可排入棒次並用「我的棒次」', async () => {
  const relay = await open(people.admin, 'relay.html');
  await relay.getByText('尚未設定暱稱，請到').waitFor();
  assert.ok(!calls('getLegs').at(-1).response.data.runners.includes('Boss'));
  await relay.locator('.nickname-hint a').click();
  const card = relay.locator(`li[data-email="${ADMIN}"]`);
  await card.getByText('固定管理員').waitFor();
  assert.equal(await card.locator('select').isDisabled(), true);
  assert.equal(await card.getByRole('button', { name: /撤銷|核准/ }).count(), 0);
  await card.locator('input').fill('隊長');
  await card.getByRole('button', { name: '儲存' }).click();
  await relay.locator('.account-name', { hasText: '隊長' }).waitFor();
  await relay.goto(`${site.origin}/docs/relay.html`);
  await relay.getByRole('button', { name: '編輯棒次表' }).click();
  const box = relay.locator('details[data-leg="10"]');
  await box.locator('summary').click();
  await box.locator('select').nth(0).selectOption('隊長');
  await relay.getByRole('button', { name: '儲存' }).click();
  await relay.getByText('棒次表已儲存。').waitFor();
  assert.equal(await relay.locator('.nickname-hint').count(), 0);
  await relay.locator('#runner-filter').selectOption({ label: '我的棒次（隊長）' });
  assert.deepEqual(await relay.locator('table.legs tbody th').allTextContents(), ['第 10 棒']);
  await relay.close();
});

test('3. 隊員重新整理後看到空相簿與上傳區', async () => {
  await people.page.reload();
  await people.page.getByText('目前沒有符合的照片或影片。').waitFor();
  assert.equal(await people.page.locator('.uploader').count(), 1);
});

test('4. 上傳照片（瀏覽器直傳）', async () => {
  const from = shim.requests.length;
  const buffer = Buffer.alloc(300 * 1024, 7);
  const status = await upload(people.page, { name: 'photo.jpg', mimeType: 'image/jpeg', buffer }, { caption: '起跑合照', leg: 3 });
  assert.match(status, /上傳完成/);
  assert.equal(calls('uploadChunk', from).length, 0, '直傳成功時不應走中繼');
  assert.equal(calls('initUpload', from)[0].request.origin, site.origin);
  const m = row('Media', (x) => x.name === 'photo.jpg');
  assert.deepEqual([m.caption, Number(m.leg), m.type], ['起跑合照', 3, 'image']);
  assert.ok(backend.state.files.get(m.fileId).data.equals(buffer));
  await tiles(people.page).filter({ hasText: '第 3 棒・隊員甲' }).waitFor();
});

test('5. 上傳影片（直傳被拒 → 中繼分段）並提示轉檔中', async () => {
  shim.direct = 'refuse';
  const from = shim.requests.length;
  const buffer = Buffer.alloc(5 * MB + 700 * 1024);
  for (let i = 0; i < buffer.length; i += 4096) buffer[i] = (i / 4096) % 251;
  const status = await upload(people.page, { name: 'clip.mp4', mimeType: 'video/mp4', buffer });
  shim.direct = 'ok';
  assert.match(status, /Google 轉檔中/);
  const chunks = calls('uploadChunk', from);
  assert.deepEqual(chunks.map((c) => c.request.offset), [0, 5 * MB]);
  assert.ok(chunks.every((c) => c.response.ok), JSON.stringify(chunks.map((c) => c.response)));
  const m = row('Media', (x) => x.name === 'clip.mp4');
  assert.equal(m.type, 'video');
  assert.equal(m.leg, '');
  assert.ok(backend.state.files.get(m.fileId).data.equals(buffer), '中繼內容應與原檔一致');
});

test('6. 直傳已收檔但瀏覽器因 CORS 讀不到回應 → uploadStatus 後直接完成', async () => {
  shim.direct = 'no-cors';
  const from = shim.requests.length;
  const status = await upload(people.page, { name: 'nocors.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(2048, 1) });
  shim.direct = 'ok';
  assert.match(status, /上傳完成/);
  assert.equal(calls('uploadStatus', from).length, 1);
  assert.equal(calls('uploadChunk', from).length, 0);
  assert.equal(backend.table('Media').filter((x) => x.name === 'nocors.jpg').length, 1);
});

test('7. 超過大小上限：顯示對應訊息，不建立 session', async () => {
  const sessions = backend.state.sessions.size;
  const status = await upload(people.page, { name: 'huge.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(20 * MB + 1) });
  assert.match(status, /檔案超過大小上限/);
  assert.equal(backend.state.sessions.size, sessions);
});

test('7b. 隊員取消上傳中的檔案：釋放名額、不進相簿、殘留檔可清除', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  let reached;
  const atPut = new Promise((r) => { reached = r; });
  shim.hook = (info) => { if (info.kind === 'put') { reached(); return held; } return undefined; };
  const from = shim.requests.length;
  await people.page.locator('#files').setInputFiles({ name: 'cancelme.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(4096, 2) });
  await people.page.getByRole('button', { name: /開始上傳/ }).click();
  await atPut;
  const item = people.page.locator('.upload-item', { hasText: 'cancelme.jpg' });
  await item.getByRole('button', { name: '取消' }).click();
  await item.waitFor({ state: 'detached' });
  await waitFor(() => calls('cancelUpload', from).length === 1);
  assert.equal(calls('cancelUpload', from)[0].response.ok, true);
  shim.hook = null;
  release(); // 模擬 Google 端仍收完了檔案
  await waitFor(() => [...backend.state.files.values()].some((f) => f.name === 'cancelme.jpg'));
  const uploadId = calls('cancelUpload', from)[0].request.uploadId;
  assert.notEqual(row('Uploads', (u) => u.uploadId === uploadId).status, 'active');
  assert.equal(row('Media', (x) => x.name === 'cancelme.jpg'), undefined);
  assert.equal(calls('completeUpload', from).length, 0);
  backend.context.cleanupUploads();
  assert.ok(![...backend.state.files.values()].some((f) => f.name === 'cancelme.jpg'));
});

test('8. 相簿：列表、篩選、燈箱、影片 iframe、下載網址', async () => {
  const page = await open(people.runner, 'gallery.html');
  await tiles(page).nth(2).waitFor();
  assert.equal(await tiles(page).count(), 3);
  const bar = page.locator('.toolbar select');
  await bar.nth(0).selectOption('video');
  await page.getByText('已顯示 1 個項目').waitFor();
  await tiles(page).first().locator('button').click();
  const video = row('Media', (x) => x.name === 'clip.mp4');
  assert.equal(await page.locator('.lightbox iframe').getAttribute('src'), `https://drive.google.com/file/d/${video.fileId}/preview`);
  assert.equal(await page.locator('[data-download]').getAttribute('href'), `https://drive.google.com/uc?export=download&id=${video.fileId}`);
  await page.getByRole('button', { name: '關閉' }).click();
  await bar.nth(0).selectOption('');
  await bar.nth(1).selectOption('3');
  await page.getByText('已顯示 1 個項目').waitFor();
  await bar.nth(1).selectOption('');
  await bar.nth(2).selectOption('隊員甲');
  await page.getByText('已顯示 3 個項目').waitFor();
  await page.close();
});

test('9. 本人改說明與棒次（含 XSS 字串、棒次清空為 null）', async () => {
  const page = await open(people.runner, 'gallery.html');
  const photo = row('Media', (x) => x.name === 'photo.jpg');
  await page.locator(`.grid li[data-id="${photo.id}"] button`).click();
  await page.getByRole('button', { name: '編輯' }).click();
  const text = '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>';
  await page.locator('.box-info textarea').fill(text);
  await page.locator('.box-info select').selectOption('');
  await page.getByRole('button', { name: '儲存' }).click();
  await page.locator('.box-caption', { hasText: '<img src=x' }).waitFor();
  assert.equal(await page.locator('.box-caption').textContent(), text);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  const req = calls('updateMedia').at(-1).request;
  assert.equal(req.leg, null);
  const after = row('Media', (x) => x.id === photo.id);
  assert.deepEqual([after.caption, after.leg], [text, '']);
  await page.close();
});

test('10. 試算表舊的非隊員列：看到的和沒登入一樣；管理頁改成隊員後可看，但不能改別人的照片', async () => {
  backend.user('friend@example.com', 'guest', { nickname: '舊資料甲' });
  people.friend = await persona('friend@example.com', 'Friend One');
  for (const [file, content] of [['gallery.html', '.grid'], ['relay.html', 'table.legs']]) {
    const closed = await open(people.friend, file);
    await closed.getByRole('heading', { name: '僅限隊員' }).waitFor();
    assert.equal(await closed.locator(content).count(), 0);
    assert.equal(await closed.locator('.uploader').count(), 0);
    await closed.close();
  }
  assert.ok(calls('listMedia').every((r) => r.request.action && r.response.ok), '被擋下的頁面沒有送出會失敗的相簿請求');
  await people.adminPage.reload();
  const card = people.adminPage.locator('li[data-email="friend@example.com"]');
  assert.equal(await card.locator('select').inputValue(), 'guest');
  await card.locator('select').selectOption('member');
  await card.getByRole('button', { name: '儲存' }).click();
  await people.adminPage.getByText('已儲存。').first().waitFor();
  assert.equal(row('Users', (x) => x.email === 'friend@example.com').role, 'member');
  const page = await open(people.friend, 'gallery.html');
  await tiles(page).nth(2).waitFor();
  await tiles(page).first().locator('button').click();
  await page.locator('[data-download]').waitFor();
  assert.equal(await page.getByRole('button', { name: /^(編輯|刪除|隱藏)$/ }).count(), 0);
  await page.close();
});

test('11. admin 編輯棒次表並儲存（距離、跑者依需求 9 僅隊長可改）；另一分頁舊版本 → CONFLICT → 重新載入', async () => {
  const first = await open(people.admin, 'relay.html');
  const second = await open(people.admin, 'relay.html');
  for (const p of [first, second]) await p.getByRole('button', { name: '編輯棒次表' }).click();
  const fill = async (page, leg, values) => {
    const box = page.locator(`details[data-leg="${leg}"]`);
    await box.locator('summary').click();
    const inputs = box.locator('input[type=text]');
    await inputs.nth(0).fill(values.section);
    await inputs.nth(1).fill(values.km);
    await box.locator('select').nth(0).selectOption('隊員甲');
    await box.locator('select').nth(1).selectOption('A');
    await inputs.nth(2).fill(values.pace);
    await inputs.nth(3).fill(values.note);
  };
  await first.locator('input[type=datetime-local]').fill('2027-04-10T06:00');
  await fill(first, 1, { section: '起點段', km: '7.2', pace: '6:30', note: '' });
  await first.getByRole('button', { name: '儲存' }).click();
  await first.getByText('棒次表已儲存。').waitFor();
  const saved = calls('getLegs').at(-1).response.data;
  assert.equal(saved.startTime, '2027-04-10T06:00:00+08:00');
  assert.deepEqual(saved.legs[0], { leg: 1, section: '起點段', distanceKm: 7.2, runner: '隊員甲', car: 'A', paceMinPerKm: 6.5, note: '', ascentM: null, descentM: null, start: '', end: '', mapUrl: '' });
  assert.equal(saved.legs[1].distanceKm, null);
  const firstRow = first.locator('table.legs tbody tr').first();
  await firstRow.filter({ hasText: '6:30' }).waitFor();
  assert.match(await firstRow.textContent(), /04\/10.*06:00.*04\/10.*06:46/s);

  await fill(second, 2, { section: '第二段', km: '5', pace: '7', note: 'x' });
  await second.getByRole('button', { name: '儲存' }).click();
  await second.getByText('其他人已經更新棒次表').waitFor();
  assert.equal(calls('saveLegs').at(-1).response.error.code, 'CONFLICT');
  await second.getByRole('button', { name: '重新載入（放棄我的修改）' }).click();
  await second.locator('table.legs tbody tr').first().filter({ hasText: '起點段' }).waitFor();
  await first.close();
  await second.close();
});

test('12. 超出範圍的距離／配速：前端標示欄位、不送出、不改資料', async () => {
  const page = await open(people.admin, 'relay.html');
  await page.getByRole('button', { name: '編輯棒次表' }).click();
  const box = page.locator('details[data-leg="5"]');
  await box.locator('summary').click();
  const inputs = box.locator('input[type=text]');
  const from = shim.requests.length;
  for (const [n, value, message] of [[1, '999', /第 5 棒「距離」/], [2, '0:30', /第 5 棒「配速」/]]) {
    await inputs.nth(n).fill(value);
    await page.getByRole('button', { name: '儲存' }).click();
    await box.locator('.field-error', { hasText: message }).waitFor();
    assert.equal(await inputs.nth(n).getAttribute('aria-invalid'), 'true');
    await inputs.nth(n).fill('');
  }
  assert.equal(calls('saveLegs', from).length, 0);
  assert.equal(row('Legs', (l) => Number(l.leg) === 5).distanceKm, '');
  await page.close();
});

test('13. admin 隱藏 → 其他隊員看不到；取消隱藏；刪除 → 垃圾桶', async () => {
  const photo = row('Media', (x) => x.name === 'photo.jpg');
  await people.adminPage.reload();
  const media = people.adminPage.locator(`li.media-row[data-id="${photo.id}"]`);
  await media.getByRole('button', { name: '隱藏', exact: true }).click();
  await media.getByRole('button', { name: '取消隱藏' }).waitFor();
  let page = await open(people.friend, 'gallery.html');
  await tiles(page).nth(1).waitFor();
  assert.equal(await tiles(page).count(), 2);
  await page.close();
  await media.getByRole('button', { name: '取消隱藏' }).click();
  await media.getByRole('button', { name: '隱藏', exact: true }).waitFor();
  await media.getByRole('button', { name: '刪除' }).click();
  await media.waitFor({ state: 'detached' });
  assert.equal(backend.state.files.get(photo.fileId).trashed, true);
  page = await open(people.friend, 'gallery.html');
  await tiles(page).nth(1).waitFor();
  assert.equal(await tiles(page).count(), 2);
  await page.close();
});

test('14. ID token 失效（UNAUTHENTICATED）→ 重新登入對話框，重登後可繼續', async () => {
  const page = await open(people.runner, 'relay.html');
  backend.state.tokens.clear();
  backend.state.props.delete('SESSION_SECRET'); // 簽章金鑰換掉，已發出的網站憑證全部失效
  delete backend.adminToken;
  for (const k of [...backend.state.cache.keys()]) if (k.startsWith('token:')) backend.state.cache.delete(k);
  await page.getByRole('button', { name: '重新整理' }).click();
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await page.getByText('已重新登入').waitFor();
  await page.getByRole('button', { name: '重新整理' }).click();
  await page.getByText('已更新棒次表。').waitFor();
  await page.close();
});

test('15. 撤銷後立即失去存取（已開啟的分頁下一個請求即被拒）', async () => {
  const open1 = await open(people.runner, 'relay.html');
  const page = await open(people.admin, 'admin.html');
  const card = page.locator('li[data-email="runner@example.com"]');
  await card.getByRole('button', { name: '撤銷' }).click();
  await page.getByText('已撤銷。').first().waitFor();
  await open1.getByRole('button', { name: '重新整理' }).click();
  await open1.getByText('帳號權限已被撤銷').waitFor();
  assert.equal(calls('getLegs').at(-1).response.error.code, 'REVOKED');
  await open1.reload();
  await open1.getByText('此帳號權限已被撤銷').waitFor();
  assert.equal(await open1.locator('table.legs').count(), 0);
  await open1.close();
  await page.close();
});

test('16. 全程沒有頁面例外與非預期外部請求', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
});
