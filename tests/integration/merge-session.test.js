'use strict';
// 登入憑證改存 localStorage、由所有分頁共用之後，v2 離線佇列「只以原帳號送出」的保證仍要成立。
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

const A = 'a@example.com';
const B = 'b@example.com';
let backend; let site; let shim; let browser; let context;
const external = [];
const pageErrors = [];
const dialogs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  const end = Date.now() + 15000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await sleep(100);
  }
}
const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
const senders = (action, from = 0) => shim.requests.slice(from).filter((r) => r.request.action === action).map((r) => claims(r.request.sessionToken).e);
const events = () => backend.table('TrackEvents');
const card = (page) => page.locator('.track');
const queue = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('relayQueue:')).map((k) => JSON.parse(localStorage.getItem(k)).email));
const wake = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
/** 從現在起，這個分頁向後端發出的每一筆請求（action 名稱）。後端的紀錄分不出是哪個分頁發的，所以在分頁這一端記。 */
function sentBy(page) {
  const list = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().startsWith(shim.execUrl)) return;
    try { list.push(JSON.parse(request.postData()).action); } catch { list.push('（無法解析）'); }
  });
  return list;
}

before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });
beforeEach(async () => {
  backend = createBackend();
  shim = await startShim(backend);
  backend.setSetting('allowedOrigins', site.origin);
  backend.user(A, 'member', { nickname: '隊員甲' });
  backend.user(B, 'member', { nickname: '隊員乙' });
  const admin = backend.admin();
  const { version } = backend.call('getLegs', admin).data;
  assert.ok(backend.call('saveLegs', admin, { version, captains: { A: ['隊員甲'], B: ['隊員乙'] }, startTime: new Date().toISOString() }).ok);
  context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
});
afterEach(async () => { await context.close(); await shim.close(); });

async function newTab(file = 'relay.html') {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
  await page.goto(`${site.origin}/docs/${file}`);
  return page;
}
async function signIn(page, email) {
  await page.evaluate((w) => localStorage.setItem('__who', w), JSON.stringify({ email, name: email.split('@')[0] }));
  await page.getByText('FAKE-GOOGLE-LOGIN').first().click();
  await page.getByRole('button', { name: '登出' }).first().waitFor();
}
/** 擋下送出的交棒，讓這筆紀錄留在佇列。 */
async function pressOffline(page) {
  shim.hook = (info) => (info.action === 'checkIn' ? 'drop' : undefined);
  await card(page).locator('.track-main').click();
  await card(page).getByText(/尚未同步 1 筆/).waitFor();
}

test('別的分頁換成 B 登入：A 的分頁不送出 A 的佇列，也不以 B 的身分讀寫；A 登入後才送出', async () => {
  const first = await newTab();
  await signIn(first, A);
  await card(first).getByText(/已同步/).waitFor();
  await pressOffline(first);

  // 另一個分頁：A 的憑證失效後，由 B 登入
  const second = await newTab('gallery.html');
  await second.evaluate(() => localStorage.removeItem('session'));
  await second.reload();
  await second.getByText('這台裝置有 1 筆交棒紀錄尚未送出', { exact: false }).waitFor();
  await signIn(second, B);
  shim.hook = null;
  // 只看 A 的分頁（棒次表，本來就不會讀相簿）：B 的分頁是相簿，登入後自己會讀相簿（listMedia），
  // 電腦慢的時候那一筆會落在這段時間裡，不能算在 A 的分頁頭上
  const fromFirst = sentBy(first);
  for (let i = 0; i < 3; i += 1) { await wake(first); await sleep(300); }
  await card(first).getByText(/已改用另一個帳號登入.*尚未同步 1 筆/).waitFor();
  assert.deepEqual(fromFirst, [], 'A 的分頁沒有用 B 的憑證發出任何請求');
  assert.deepEqual(await queue(first), [A]);
  assert.equal(events().length, 0);

  // 重新整理後是 B 的畫面，提示有另一個帳號的紀錄
  await first.reload();
  await card(first).getByText('這台裝置有另一個帳號（隊員甲）的 1 筆', { exact: false }).waitFor();
  await wake(first);
  await sleep(500);
  assert.equal(events().length, 0);
  assert.deepEqual(await queue(first), [A]);
  await first.getByRole('button', { name: '登出' }).first().click();
  await first.getByText('這台裝置有 1 筆交棒紀錄尚未送出', { exact: false }).first().waitFor();
  assert.ok(dialogs.some((m) => m.includes('另一個帳號的 1 筆')), dialogs.join('\n'));
  assert.deepEqual(await queue(first), [A], '登出 B 不刪除 A 的紀錄');
  await signIn(first, A);
  await until(() => events().length === 1, 'A 登入後送出');
  assert.deepEqual(events().map((e) => e.byEmail), [A]);
  assert.deepEqual(new Set(senders('checkIn')), new Set([A]));
  await until(async () => (await queue(first)).length === 0, '清空');
});

test('在一個分頁登出：其他分頁也跟著登出，不會把憑證寫回去', async () => {
  const first = await newTab();
  await signIn(first, A);
  await card(first).getByText(/已同步/).waitFor();
  const second = await newTab('gallery.html');
  await second.getByRole('button', { name: '登出' }).first().waitFor();
  backend.advance(7 * 3600000); // 之後的 me 會換發憑證

  // 第二個分頁正在確認身分（後端已準備換發）時，第一個分頁登出
  let release;
  const held = new Promise((r) => { release = r; });
  let caught;
  const got = new Promise((r) => { caught = r; });
  shim.hook = (info) => { if (info.action !== 'me') return undefined; caught(); return held; };
  const reloading = second.reload();
  await got;
  await first.getByRole('button', { name: '登出' }).first().click();
  await first.getByText('FAKE-GOOGLE-LOGIN').waitFor();
  shim.hook = null;
  release();
  await reloading;
  await sleep(1000);
  assert.ok(shim.requests.filter((r) => r.request.action === 'me').at(-1).response.data.session, '後端確實回了換發的憑證');
  assert.equal(await second.evaluate(() => localStorage.getItem('session')), null);
  assert.equal(await first.evaluate(() => localStorage.getItem('session')), null);
});

test('別的分頁換了帳號：舊分頁不可再以另一人的身分寫入（不只交棒）', async () => {
  const admin = backend.admin();
  assert.ok(backend.call('saveLegs', admin, { version: backend.call('getLegs', admin).data.version, slots: [{ slot: 'A', runner: '隊員甲', paceMinPerKm: 6 }] }).ok);
  const first = await newTab('relay.html#plan');
  await signIn(first, A);
  const slot = first.locator('.slot-card[data-slot="A"]');
  await slot.locator('.pace-edit summary').click();
  const fresh = backend.call('signIn', backend.token(B)).data;
  await first.evaluate((s) => localStorage.setItem('session', JSON.stringify({ token: s.sessionToken, expiresAt: s.expiresAt })), fresh);
  const from = shim.requests.length;
  await slot.getByRole('textbox').fill('7:00');
  await slot.getByRole('button', { name: '更新配速' }).click();
  await first.getByText('已改用另一個帳號登入', { exact: false }).first().waitFor();
  assert.deepEqual(shim.requests.slice(from).map((r) => r.request.action), []);
});

test('開站時憑證換發後，佇列仍認得是本人並送出', async () => {
  const page = await newTab();
  await signIn(page, A);
  await card(page).getByText(/已同步/).waitFor();
  await pressOffline(page);
  const old = await page.evaluate(() => JSON.parse(localStorage.getItem('session')).token);
  backend.advance(7 * 3600000);
  shim.hook = null;
  await page.reload();
  await until(() => events().length === 1, '換發後送出');
  const renewed = await page.evaluate(() => JSON.parse(localStorage.getItem('session')).token);
  assert.notEqual(renewed, old);
  assert.equal(claims(renewed).e, A);
  assert.equal(shim.requests.filter((r) => r.request.action === 'checkIn').at(-1).request.sessionToken, renewed);
  await until(async () => (await queue(page)).length === 0, '清空');
});

test('等回應時已重新登入：遲到的「未登入」不會清掉新的憑證', async () => {
  const page = await newTab();
  await signIn(page, A);
  await card(page).getByText(/已同步/).waitFor();
  let release;
  const held = new Promise((r) => { release = r; });
  let caught;
  const got = new Promise((r) => { caught = r; });
  shim.hook = (info) => { if (info.action !== 'getTrack') return undefined; caught(); return held; };
  await wake(page);
  await got;
  backend.state.props.delete('SESSION_SECRET'); // 舊憑證失效
  const fresh = backend.call('signIn', backend.token(A)).data;
  await page.evaluate((s) => localStorage.setItem('session', JSON.stringify({ token: s.sessionToken, expiresAt: s.expiresAt })), fresh);
  shim.hook = null;
  release();
  await sleep(800);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('session'))?.token), fresh.sessionToken);
});

test('天氣：狀態卡顯示這一棒與下一棒；預演模式不查詢', async () => {
  const page = await newTab('index.html');
  await signIn(page, A);
  // 假預報只涵蓋現在起 46 小時；起跑時間設在現在，第 1、2 棒都在範圍內
  const legs = Array.from({ length: 30 }, (_, i) => ({ leg: i + 1, distanceKm: 7 }));
  const admin = backend.admin();
  assert.ok(backend.call('saveLegs', admin, { version: backend.call('getLegs', admin).data.version, legs }).ok);
  await page.reload();
  await card(page).getByText('天氣預報｜第 1 棒 23°C、濕度 81%、降雨機率 30%｜第 2 棒 23°C').waitFor();
  await page.goto(`${site.origin}/docs/relay.html?practice=1`);
  await page.getByText('預演中，不會寫入', { exact: false }).first().waitFor();
  await sleep(500);
  assert.equal(await card(page).locator('.track-weather').isVisible(), false);
});

test('AI 小幫手：以網站憑證走同一個入口；登出後同一個分頁換人，看不到前一個人的對話', async () => {
  backend.state.props.set('ANTHROPIC_API_KEY', 'test-key');
  const payloads = [];
  backend.state.fault = (url, options) => {
    if (url !== 'https://api.anthropic.com/v1/messages') return undefined;
    payloads.push(options.payload);
    const body = JSON.stringify({ content: [{ type: 'text', text: '你跑第 3 棒。' }], stop_reason: 'end_turn' });
    return { getResponseCode: () => 200, getContentText: () => body, getAllHeaders: () => ({}), getHeaders: () => ({}) };
  };
  const page = await newTab();
  await signIn(page, A);
  await page.locator('#chat-open').click();
  await page.locator('#chat textarea').fill('我跑哪一棒？');
  await page.locator('#chat').getByRole('button', { name: '送出' }).click();
  await page.locator('#chat .chat-assistant', { hasText: '你跑第 3 棒。' }).waitFor();
  assert.deepEqual(senders('chat'), [A]);
  assert.doesNotMatch(payloads[0], /@example\.com/);
  await page.locator('#chat').getByRole('button', { name: '關閉' }).click();

  // 編輯棒次表時按鈕收起來，不會蓋住底部的「取消／儲存」
  await until(() => page.getByRole('button', { name: '編輯棒次表' }).isEnabled(), '載入完成');
  await page.getByRole('button', { name: '編輯棒次表' }).click();
  await page.locator('.save-bar').waitFor();
  assert.equal(await page.locator('#chat-open').isVisible(), false);
  await page.locator('.save-bar').getByRole('button', { name: '取消' }).click();
  await page.locator('#chat-open').waitFor();

  await page.getByRole('button', { name: '登出' }).first().click();
  await page.getByText('FAKE-GOOGLE-LOGIN').waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('chatLog')), null);
  // 沒有按登出就換人（例如登入過期後改用別的帳號）也一樣
  await page.evaluate(() => sessionStorage.setItem('chatLog', JSON.stringify([{ role: 'user', text: '前一個人的問題' }])));
  await signIn(page, B);
  await page.locator('#chat-open').click();
  assert.equal(await page.locator('#chat .chat-msg').count(), 0);
});

test('全程沒有頁面例外與非預期外部請求', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
});
