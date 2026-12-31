'use strict';
// 第一輪審查修正的前端／對接回歸。後端可在同一份試算表上切換新版與線上舊版（main 的 .gs）。
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

let backend; let site; let shim; let browser;
const pageErrors = [];
const external = [];
let contexts = [];

async function until(check, label = '條件', timeout = 10000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (email, action, params = {}) => {
  const r = backend.call(action, email === ADMIN ? backend.admin() : backend.token(email), params);
  assert.ok(r.ok, `${action}: ${JSON.stringify(r.error)}`);
  return r.data;
};
const legs = () => api(ADMIN, 'getLegs');
const track = () => api(ADMIN, 'getTrack');
const events = () => backend.table('TrackEvents');
const trackLog = () => String(backend.table('Settings').find((r) => r.key === 'trackLog')?.value || '[]');
const sent = (action, from = 0) => shim.requests.slice(from).filter((r) => r.request.action === action);
/** 請求是以誰的身分送出：網站憑證（s1.<內容>.<簽章>）的 e，或 Google ID token 的 email。 */
const emailOf = (request) => {
  const claims = JSON.parse(Buffer.from((request.sessionToken || request.idToken).split('.')[1], 'base64url'));
  return claims.e || claims.email;
};
/** 以另一支手機的身分回報。 */
function report(email, count, minutesAgo = 0) {
  const now = new Date().toISOString();
  return api(email, 'checkIn', { eventId: `x${Math.random().toString(36).slice(2)}`, run: track().run, kind: 'handoff', count, deviceAt: new Date(Date.now() - minutesAgo * 60000).toISOString(), sentAt: now });
}
const manual = (count, minutesAgo) => {
  const now = new Date().toISOString();
  return api('r1@example.com', 'checkIn', { eventId: `m${count}-${Math.random().toString(36).slice(2)}`, run: track().run, kind: 'handoff', count, at: new Date(Date.now() - minutesAgo * 60000).toISOString(), deviceAt: now, sentAt: now });
};

async function open(email, file = 'relay.html', { dialogs = () => true } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  contexts.push(context);
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
  await context.addInitScript((w) => { if (!localStorage.getItem('__who')) localStorage.setItem('__who', w); }, JSON.stringify({ email, name: email.split('@')[0] }));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', (d) => (dialogs(d.message()) ? d.accept() : d.dismiss()));
  await page.goto(`${site.origin}/docs/${file}`);
  await page.getByText('FAKE-GOOGLE-LOGIN').click();
  await page.getByRole('button', { name: '登出' }).first().waitFor();
  await page.locator('.track').getByText(/已同步/).waitFor();
  return page;
}
const card = (page) => page.locator('.track');
const mainButton = (page) => card(page).locator('.track-main');
const queue = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('relayQueue:')).map((k) => JSON.parse(localStorage.getItem(k))));
const wake = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
const editReady = (page) => until(() => page.getByRole('button', { name: '編輯棒次表' }).isEnabled(), '載入完成');

before(async () => {
  backend = createBackend({ setup: false });
  backend.deploy('v1');
  backend.context.setup();
  site = await startStatic();
  shim = await startShim(backend);
  backend.setSetting('allowedOrigins', site.origin);
  browser = await chromium.launch();
  backend.admin();
  api(ADMIN, 'me');
  api(ADMIN, 'setUser', { email: ADMIN, status: 'approved', role: 'admin', nickname: '隊長' });
  const nums = '一二三四五六';
  for (let i = 0; i < 6; i += 1) backend.user(`r${i + 1}@example.com`, 'member', { nickname: `隊員${nums[i]}` });
  backend.deploy('v2');
  backend.context.upgradeRelayV2();
  api(ADMIN, 'saveLegs', {
    version: legs().version, slots: 'ABCDEF'.split('').map((slot, i) => ({ slot, runner: `隊員${nums[i]}` })),
    captains: { A: ['隊員一', '隊員二'], B: ['隊員五'] }, startTime: new Date().toISOString(),
    legs: Array.from({ length: 30 }, (_, i) => ({ leg: i + 1, distanceKm: 7 })),
  });
});
after(async () => {
  await browser?.close();
  await shim?.close();
  await site?.close();
});
beforeEach(async () => {
  for (const c of contexts) await c.close();
  contexts = [];
  shim.hook = null;
  backend.deploy('v2');
  api(ADMIN, 'resetTrack', { confirm: '清除' });
});

// ---- 審查 1：退版 ----
const ACTIONS = {
  交棒: async (page) => { await mainButton(page).click(); },
  '已抵達（A 車檢視）': async (page) => { await page.locator('#tab-carA').click(); await page.locator('.car-point input[type=checkbox]').first().click(); },
  '下一棒已就緒': async (page) => { await page.locator('#tab-carA').click(); await page.locator('.car-point label', { hasText: '下一棒已就緒' }).first().locator('input').click(); },
  補記延誤: async (page) => { await card(page).getByText(/^補記延誤/).click(); await card(page).getByRole('button', { name: '5 分', exact: true }).click(); },
  復原: async (page) => { await card(page).locator('.track-undo').click(); },
};
for (const [name, act] of Object.entries(ACTIONS)) {
  test(`退版（頁面開著時後端被切回舊版）後按「${name}」：舊後端一筆交棒都不多、不少，紀錄留在裝置`, async () => {
    manual(0, 30);
    const page = await open('r1@example.com');
    await editReady(page);
    if (name === '補記延誤' || name === '復原') {
      await mainButton(page).click();
      await until(() => track().log.length === 2, '交棒');
      await card(page).locator('.track-undo').waitFor();
    }
    const before = trackLog();
    backend.deploy('v1');
    const from = shim.requests.length;
    await act(page);
    await sleep(1500);
    assert.equal(trackLog(), before, JSON.stringify(sent('checkIn', from).map((r) => [r.request.kind, r.response])));
    assert.ok(sent('checkIn', from).every((r) => !r.response.ok), '舊後端不可接受任何一筆');
    await wake(page);
    await sleep(800);
    assert.equal(trackLog(), before);
    const kept = await queue(page);
    assert.equal(kept.length, 1, '紀錄保留');
    assert.notEqual(kept[0].state, 'blocked');
    await card(page).getByText(/後端版本不符，1 筆紀錄暫存在這台裝置/).waitFor();
    // 切回新版後送出
    backend.deploy('v2');
    const rows = events().length;
    await wake(page);
    await until(async () => (await queue(page)).length === 0, '重送');
    assert.equal(events().length, rows + 1);
  });
}

test('退版後重新開頁（快取是 v2）：確認後端版本前不送佇列；切回新版才依序送出', async () => {
  manual(0, 30);
  const page = await open('r1@example.com');
  await editReady(page);
  await page.context().setOffline(true);
  await mainButton(page).click();
  await card(page).locator('.track-undo').waitFor();
  await page.locator('#tab-carA').click();
  await page.locator('.car-point input[type=checkbox]').first().click();
  assert.equal((await queue(page)).length, 2);
  backend.deploy('v1');
  const before = trackLog();
  await page.context().setOffline(false);
  await sleep(1000);
  const from = shim.requests.length;
  await page.reload();
  await card(page).getByText(/後端版本不符/).waitFor();
  await wake(page);
  await sleep(1000);
  assert.equal(sent('checkIn', from).length, 0, '新開的頁面不可向舊後端送任何紀錄');
  assert.equal(trackLog(), before);
  assert.equal((await queue(page)).length, 2);
  backend.deploy('v2');
  await page.reload();
  await until(async () => (await queue(page)).length === 0, '重送');
  assert.deepEqual(events().slice(-2).map((e) => e.kind), ['handoff', 'ready']);
});

test('進度查詢一直失敗時（只有快取是 v2）不送佇列', async () => {
  const page = await open('r1@example.com');
  await editReady(page);
  await page.context().setOffline(true);
  await mainButton(page).click();
  assert.equal((await queue(page)).length, 1);
  // 舊頁面恢復連線時先讓請求都失敗，再重新開頁
  shim.hook = (info) => (['getTrack', 'checkIn'].includes(info.action) ? 'drop' : undefined);
  await page.context().setOffline(false);
  await sleep(500);
  const rows = events().length;
  assert.equal((await queue(page)).length, 1);
  // 新開的頁面：進度查詢仍失敗（只有快取說是 v2），打卡請求本身是通的
  shim.hook = (info) => (info.action === 'getTrack' ? 'drop' : undefined);
  const from = shim.requests.length;
  await page.reload();
  await card(page).locator('.track-status').waitFor();
  await wake(page);
  await sleep(1000);
  const early = sent('checkIn', from).length;
  shim.hook = null;
  await wake(page);
  await until(async () => (await queue(page)).length === 0, '恢復後送出');
  assert.equal(early, 0);
  assert.equal(events().length, rows + 1);
});

// ---- 審查 4：換帳號 ----
test('A 留下的佇列不會以 B 的憑證送出（重新登入換人、確認身分前的空檔）', async () => {
  const page = await open('r1@example.com');
  await editReady(page);
  backend.state.tokens.clear();
  backend.state.props.delete('SESSION_SECRET'); // 已發出的網站憑證全部失效
  backend.state.cache.clear();
  delete backend.adminToken;
  await mainButton(page).click();
  await card(page).getByText(/登入已過期・1 筆未送出/).waitFor();
  await page.evaluate(() => localStorage.setItem('__who', JSON.stringify({ email: 'r5@example.com', name: 'r5' })));
  let release;
  const held = new Promise((r) => { release = r; });
  shim.hook = (info) => (info.action === 'me' ? held : undefined);
  await card(page).getByRole('button', { name: '重新登入' }).click();
  const from = shim.requests.length;
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await sleep(500);
  for (let i = 0; i < 3; i += 1) { await wake(page); await sleep(300); } // 此時 B 的憑證已生效、尚未確認身分
  shim.hook = null;
  release();
  await page.getByRole('button', { name: '登出' }).first().waitFor();
  await sleep(1500);
  await wake(page);
  await sleep(500);
  assert.deepEqual(sent('checkIn', from).map((r) => emailOf(r.request)), [], 'B 的憑證不可送出 A 的紀錄');
  assert.equal(events().length, events().filter((e) => e.byEmail !== 'r5@example.com').length);
  assert.deepEqual((await queue(page)).map((i) => [i.email, i.state]), [['r1@example.com', 'pending']]);
});

// ---- 審查 6：晚到的舊回應、逾時 ----
/** 讓下一個 getTrack 先向後端取得回應，扣住直到呼叫回傳的函式。 */
async function holdNextPoll(page) {
  let release; let caught;
  const held = new Promise((r) => { release = r; });
  const got = new Promise((r) => { caught = r; });
  let done = false;
  await page.context().route(shim.execUrl, async (route) => {
    if (done || JSON.parse(route.request().postData()).action !== 'getTrack') return route.fallback();
    done = true;
    const response = await route.fetch();
    caught();
    await held;
    return route.fulfill({ response }).catch(() => {});
  });
  return { got, release };
}
test('晚到的舊進度不蓋掉新進度', async () => {
  manual(0, 40);
  const page = await open('r1@example.com');
  await editReady(page);
  const poll = await holdNextPoll(page);
  await wake(page);
  await poll.got; // 這份回應停在第 1 棒
  await mainButton(page).click();
  await until(() => track().log.length === 2, '交棒');
  await card(page).getByRole('heading', { name: /^第 2 棒・/ }).waitFor();
  poll.release();
  await sleep(1000);
  assert.equal(await card(page).getByRole('heading', { name: /^第 2 棒・/ }).count(), 1);
});

test('進度查詢卡住會逾時，之後的輪詢恢復正常', async () => {
  manual(0, 40);
  const page = await open('r2@example.com');
  const poll = await holdNextPoll(page);
  await wake(page);
  await poll.got;
  report('r1@example.com', 1);
  await sleep(22000);
  await wake(page);
  await card(page).getByRole('heading', { name: /^第 2 棒・/ }).waitFor();
  poll.release();
});

// ---- duplicate、補登、裁決警告、被拒訊息 ----
test('另一車先回報（duplicate）：沒有復原鈕', async () => {
  manual(0, 40);
  const page = await open('r2@example.com');
  await editReady(page);
  report('r1@example.com', 1);
  await mainButton(page).click();
  await card(page).getByText(/另一車已先回報 \d\d:\d\d:\d\d/).waitFor();
  assert.equal(await card(page).locator('.track-undo').count(), 0);
  assert.equal(events().at(-1).byEmail, 'r2@example.com');
});

test('補登漏報：不預填現在、限制在前後兩次之間，超出範圍不送出', async () => {
  manual(0, 180); manual(1, 140); manual(3, 60);
  const page = await open('r1@example.com');
  await editReady(page);
  await card(page).getByText('忘了按？補登實際時間').click();
  const box = card(page).locator('details[open]', { hasText: '忘了按' });
  const which = box.locator('select');
  await which.selectOption('2');
  const input = box.locator('input[type=datetime-local]');
  assert.equal(await input.inputValue(), '', '漏報的那次不預填');
  const local = (min) => new Date(Date.now() - min * 60000 + 8 * 3600e3).toISOString().slice(0, 16);
  assert.ok((await input.getAttribute('min')) && (await input.getAttribute('max')));
  const from = shim.requests.length;
  for (const min of [0, 200]) {
    await input.fill(local(min));
    await box.getByRole('button', { name: '用這個時間補登' }).click();
    await sleep(500);
  }
  assert.equal(sent('checkIn', from).length, 0);
  assert.equal((await queue(page)).length, 0);
  await input.fill(local(100));
  await box.getByRole('button', { name: '用這個時間補登' }).click();
  await until(() => track().log.length === 4, '補登');
  assert.deepEqual([track().conflicts, track().missing], [[], []]);
});

test('admin 更正會造成順序衝突：送出前先警告，取消就不送', async () => {
  manual(0, 180); manual(1, 140); manual(2, 60);
  const messages = [];
  let allow = false;
  const page = await open(ADMIN, 'relay.html#settings', { dialogs: (m) => { messages.push(m); return allow; } });
  await page.getByText('更正某一次的交接時間').click();
  const box = page.locator('details[open]', { hasText: '更正某一次' });
  await box.locator('select').selectOption('1');
  // 秒數剛好是 00 時，瀏覽器會把欄位值正規化成不含秒，Playwright 的 fill 就報 Malformed value；所以先去掉 :00
  const local = (min) => new Date(Date.now() - min * 60000 + 8 * 3600e3).toISOString().slice(0, 19).replace(/(T\d\d:\d\d):00$/, '$1');
  await box.locator('input[type=datetime-local]').fill(local(200));
  const from = shim.requests.length;
  await box.getByRole('button', { name: '更正時間' }).click();
  await sleep(700);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /早於前一次交接/);
  assert.equal(sent('checkIn', from).length, 0);
  allow = true;
  await box.getByRole('button', { name: '更正時間' }).click();
  await until(() => sent('checkIn', from).length === 1, '送出');
  assert.equal(typeof sent('checkIn', from)[0].response.data.warning, 'string');
  await page.getByText(sent('checkIn', from)[0].response.data.warning).first().waitFor();
});

test('打卡被拒時：同步列不說「無法讀取資料」', async () => {
  const page = await open('r2@example.com');
  await editReady(page);
  api(ADMIN, 'setUser', { email: 'r2@example.com', status: 'approved', role: 'guest', nickname: '隊員二' }); // 降為親友就不能打卡
  try {
    await mainButton(page).click();
    await card(page).getByText('有 1 筆紀錄沒有被接受').waitFor();
    await sleep(500);
    const text = await card(page).locator('.track-sync').innerText();
    assert.doesNotMatch(text, /無法讀取資料|重新開啟這一頁/);
    assert.match(text, /被拒絕|已同步/);
  } finally {
    api(ADMIN, 'setUser', { email: 'r2@example.com', status: 'approved', role: 'member', nickname: '隊員二' });
    api(ADMIN, 'saveLegs', { version: legs().version, slots: [], captains: { A: ['隊員一', '隊員二'] } });
  }
});

test('起跑後改出發時間：沒有勾選更正時欄位停用，勾選後可改', async () => {
  manual(0, 10);
  const page = await open(ADMIN);
  await editReady(page);
  await page.getByRole('button', { name: '編輯棒次表' }).click();
  const start = page.locator('.editor input[type=datetime-local]');
  assert.equal(await start.isDisabled(), true);
  await page.getByText('更正已經開始的棒次').click();
  assert.equal(await start.isDisabled(), false);
  const before = legs().startTime;
  await start.fill('2027-04-10T06:00');
  await page.getByRole('button', { name: '儲存' }).click();
  await page.getByText('棒次表已儲存。').waitFor();
  assert.notEqual(legs().startTime, before);
});

test('換人後：原定跑者在編輯畫面改不到那一棒的配速，替補者改得到', async () => {
  api(ADMIN, 'saveLegs', { version: legs().version, slots: [], legs: [{ leg: 11, runner: '隊員三' }] });
  for (const [email, visible] of [['r1@example.com', false], ['r3@example.com', true]]) {
    const page = await open(email);
    await editReady(page);
    await page.getByRole('button', { name: '編輯棒次表' }).click();
    const box = page.locator('details[data-leg="11"]');
    await box.locator('summary').click();
    assert.equal(await box.getByLabel('配速（分:秒 /km）').count(), visible ? 1 : 0, email);
  }
});

test('全程沒有頁面例外與非預期外部請求', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
});
