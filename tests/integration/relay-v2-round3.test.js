'use strict';
// 第二輪複審 N1、N5、N7、N8 的前端回歸（網站自簽憑證存 localStorage、分頁共用）。
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

const A = 'a@example.com';
const B = 'b@example.com';
let backend; let site; let shim; let browser; let context;
let accept = () => true;
const dialogs = [];
const external = [];
const pageErrors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  const end = Date.now() + 15000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await sleep(100);
  }
}
const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
const events = () => backend.table('TrackEvents');
const card = (page) => page.locator('.track');
const items = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('relayQueue:')).map((k) => JSON.parse(localStorage.getItem(k))));
const wake = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
const sent = (action, from = 0) => shim.requests.slice(from).filter((r) => r.request.action === action);
const admin = (action, params) => {
  const r = backend.call(action, backend.admin(), params);
  assert.ok(r.ok, `${action}: ${JSON.stringify(r.error)}`);
  return r.data;
};

before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });
beforeEach(async () => {
  accept = () => true;
  dialogs.length = 0;
  backend = createBackend();
  shim = await startShim(backend);
  backend.setSetting('allowedOrigins', site.origin);
  backend.user(A, 'member', { nickname: '隊員甲' });
  backend.user(B, 'member', { nickname: '隊員乙' });
  admin('me');
  admin('setUser', { email: ADMIN, status: 'approved', role: 'admin', nickname: '隊長' });
  admin('saveLegs', { version: admin('getLegs').version, captains: { A: ['隊員甲'], B: ['隊員乙'] }, startTime: new Date().toISOString(), slots: [{ slot: 'A', runner: '隊員甲', paceMinPerKm: 6 }] });
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
});
afterEach(async () => { await context.close(); await shim.close(); });

async function newPage({ clockOffset } = {}) {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); (accept(d.message()) ? d.accept() : d.dismiss()); });
  if (clockOffset !== undefined) await page.clock.install({ time: Date.now() + clockOffset });
  return page;
}
const who = (page, email) => page.evaluate((w) => localStorage.setItem('__who', w), JSON.stringify({ email, name: `GNAME-${email[0]}` }));
async function open(email, file = 'relay.html', options) {
  const page = await newPage(options);
  await page.goto(`${site.origin}/docs/${file}`);
  await who(page, email);
  await page.getByText('FAKE-GOOGLE-LOGIN').first().click();
  await page.getByRole('button', { name: '登出' }).first().waitFor();
  await card(page).getByText(/已同步/).waitFor();
  return page;
}
async function pressUnsent(page) {
  shim.hook = (info) => (info.action === 'checkIn' ? 'drop' : undefined);
  await card(page).locator('.track-main').click();
  await card(page).getByText(/尚未同步 1 筆/).waitFor();
}
/**
 * 網路恢復。被斷線的那一次送出可能還沒結束，這時送 online 會被 flush() 略過（下一次要等 30 秒輪詢），
 * 所以先等它結束再讓呼叫端 wake。
 */
async function restore(page) {
  shim.hook = null;
  await until(() => page.evaluate(async () => !(await import('./js/race-store.js')).currentRaceStore().sync.sending), '前一次送出結束');
}
/** 讓所有已發出的憑證失效。 */
const expireAll = () => { backend.state.props.delete('SESSION_SECRET'); delete backend.adminToken; };

// ---- N1 ----
test('換成另一個帳號前先詢問；取消就不換。別人的紀錄 admin 也不能送出、重試或刪除；原帳號登入後以原帳號送出', async () => {
  const page = await open(A);
  await pressUnsent(page);
  expireAll();
  await restore(page);
  await wake(page);
  await card(page).getByText(/登入已過期/).waitFor();
  await who(page, ADMIN);
  accept = (m) => !m.includes('換了另一個帳號');
  await card(page).getByRole('button', { name: '重新登入' }).click();
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await until(() => dialogs.some((m) => /換了另一個帳號.*1 筆/s.test(m)), '詢問');
  await sleep(800);
  assert.equal(await page.evaluate(() => localStorage.getItem('session')), null, '取消後不留新帳號的憑證');
  assert.equal(events().length, 0);
  assert.deepEqual((await items(page)).map((i) => i.email), [A]);

  accept = () => true;
  if (await page.locator('#relogin').count()) await page.locator('#relogin').getByRole('button', { name: '稍後再說' }).click();
  await card(page).getByRole('button', { name: '重新登入' }).click();
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await card(page).getByText('這台裝置有另一個帳號（隊員甲）的 1 筆', { exact: false }).waitFor();
  await card(page).getByText(/另一個帳號 1 筆未送出/).waitFor();
  const text = await card(page).innerText();
  assert.doesNotMatch(text, /@example\.com|GNAME/);
  assert.equal(await card(page).getByRole('button', { name: /^(重試|刪除|丟棄|改送到目前場次)$/ }).count(), 0);
  await wake(page);
  await sleep(700);
  assert.equal(events().length, 0);
  assert.deepEqual((await items(page)).map((i) => [i.email, i.state]), [[A, 'pending']]);

  await who(page, A);
  await card(page).getByRole('button', { name: '切換帳號登入' }).click();
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await until(() => events().length === 1, '原帳號送出');
  assert.equal(events()[0].byEmail, A);
  assert.ok(sent('checkIn').every((r) => claims(r.request.sessionToken).e === A));
});

test('開頁時登入已過期、改用別的帳號登入：同樣先詢問', async () => {
  const page = await open(A);
  await pressUnsent(page);
  expireAll();
  shim.hook = null;
  await page.reload();
  await page.locator('.expired-notice').waitFor();
  await who(page, B);
  accept = (m) => !m.includes('換了另一個帳號');
  await page.locator('.expired-notice').getByText('FAKE-GOOGLE-LOGIN').click();
  await until(() => dialogs.some((m) => m.includes('換了另一個帳號')), '詢問');
  await sleep(800);
  assert.equal(await page.evaluate(() => localStorage.getItem('session')), null);
  assert.equal(events().length, 0);
  assert.deepEqual((await items(page)).map((i) => i.email), [A]);
});

// ---- N5 ----
test('手機時間差超過 30 秒顯示提醒，校正後消失；差 20 秒不提醒', async () => {
  const slow = await open(A, 'relay.html', { clockOffset: 75000 });
  const warning = card(slow).getByText(/這支手機的時間與伺服器相差約 \d+ 秒，請開啟自動設定時間/);
  await warning.waitFor();
  await slow.clock.setSystemTime(Date.now());
  await wake(slow);
  await warning.waitFor({ state: 'detached' });
  await slow.close();
  await context.clearCookies();
  const fine = await newPage({ clockOffset: 20000 });
  await fine.goto(`${site.origin}/docs/relay.html`);
  await card(fine).getByText(/已同步/).waitFor();
  await sleep(500);
  assert.equal(await card(fine).getByText(/自動設定時間/).count(), 0);
});

// ---- N7 ----
test('隊員把自己棒位的配速清成空白：前端先擋，不送出', async () => {
  const page = await open(A);
  await until(() => page.getByRole('button', { name: '編輯棒次表' }).isEnabled(), '載入');
  await page.getByRole('button', { name: '編輯棒次表' }).click();
  const box = page.locator('details[data-slot-edit="A"]');
  await box.locator('summary').click();
  const input = box.getByLabel('配速（分:秒 /km）');
  await input.fill('');
  await input.blur();
  const from = shim.requests.length;
  await page.getByRole('button', { name: '儲存', exact: true }).click();
  await page.getByText('不可以清成空白', { exact: false }).first().waitFor();
  await sleep(300);
  assert.equal(sent('saveLegs', from).length, 0);
  assert.equal(admin('getLegs').slots[0].paceMinPerKm, 6);
});

// ---- N8 ----
async function staleHandoff() {
  const page = await open(A);
  await pressUnsent(page);
  const [item] = await items(page);
  admin('resetTrack', { confirm: '清除' });
  await restore(page);
  await wake(page);
  await card(page).getByText(/有 1 筆交棒沒有計入目前進度/).waitFor();
  return { page, item };
}
test('清除紀錄後才送到的交棒留在「需要處理」，可改送到目前場次（新 eventId、原按下時間）', async () => {
  const { page, item } = await staleHandoff();
  assert.deepEqual(admin('getTrack').log, []);
  await page.reload();
  await card(page).getByText(/有 1 筆交棒沒有計入目前進度/).waitFor(); // 重新整理後仍在
  await card(page).getByRole('button', { name: '改送到目前場次' }).click();
  await until(() => admin('getTrack').log.length === 1, '改送');
  const request = sent('checkIn').at(-1).request;
  assert.notEqual(request.eventId, item.event.eventId);
  assert.equal(request.deviceAt, item.event.deviceAt);
  assert.equal(request.run, admin('getTrack').run);
  await until(async () => (await items(page)).length === 0, '清空');
});
test('也可以丟棄：取消時保留，確定後移除且不送出', async () => {
  const { page } = await staleHandoff();
  accept = () => false;
  await card(page).getByRole('button', { name: '丟棄' }).click();
  await sleep(300);
  assert.equal((await items(page)).length, 1);
  accept = () => true;
  const from = shim.requests.length;
  await card(page).getByRole('button', { name: '丟棄' }).click();
  await until(async () => (await items(page)).length === 0, '丟棄');
  assert.equal(sent('checkIn', from).length, 0);
  assert.deepEqual(admin('getTrack').log, []);
});
test('舊場次的交棒和它的復原一起送到：不用再處理', async () => {
  const page = await open(A);
  await pressUnsent(page);
  await card(page).locator('.track-undo').click();
  await until(async () => (await items(page)).length === 2, '兩筆');
  admin('resetTrack', { confirm: '清除' });
  await restore(page);
  await wake(page);
  await until(async () => (await items(page)).length === 0, '清空');
  assert.deepEqual(admin('getTrack').log, []);
});

test('全程沒有頁面例外與非預期外部請求', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
});
