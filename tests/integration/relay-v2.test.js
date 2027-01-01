'use strict';
// 棒次表 v2 整合：真正的 docs/ 前端 + 真正的 apps-script/ 後端 + 假 Google 服務。各案例依序相依。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

let backend; let site; let shim; let browser;
const contexts = [];
const external = [];
const pageErrors = [];
const who = {};

async function until(check, label = '條件', timeout = 8000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const api = (email, action, params = {}) => {
  const r = backend.call(action, email === ADMIN ? backend.admin() : backend.token(email), params);
  assert.ok(r.ok, `${action}: ${JSON.stringify(r.error)}`);
  return r.data;
};
const legs = () => api(ADMIN, 'getLegs');
const track = () => api(ADMIN, 'getTrack');
const events = () => backend.table('TrackEvents');
const sent = (action, from = 0) => shim.requests.slice(from).filter((r) => r.request.action === action);

async function persona(email, name) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  contexts.push(context);
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
  await context.addInitScript((w) => localStorage.setItem('__who', w), JSON.stringify({ email, name }));
  return { email, context };
}
async function open(p, file, { login = true } = {}) {
  const page = await p.context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => pageErrors.push(`${file}: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${site.origin}/docs/${file}`);
  if (login) {
    // 登入憑證存在 localStorage，同一個 context 的其他分頁已登入時不會再出現登入按鈕
    const button = page.getByText('FAKE-GOOGLE-LOGIN');
    const logout = page.getByRole('button', { name: '登出' }).first();
    await button.or(logout).first().waitFor();
    if (await button.isVisible()) await button.click();
    await logout.waitFor();
  }
  return page;
}
const card = (page) => page.locator('.track');
const mainButton = (page) => card(page).locator('.track-main');
const queueSize = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('relayQueue:')).length);
const heading = (page, n) => card(page).getByRole('heading', { name: new RegExp(`^第 ${n} 棒・`) }).waitFor();
/** 重新載入頁面（localStorage 保留登入），讓它拿到最新狀態。 */
async function reload(page) {
  await page.reload();
  await card(page).locator('.track-status').waitFor();
}

/** 自己剛交棒不到 30 秒時，重新開頁仍會看到復原列（不顯示大按鈕）；等它結束。 */
const quiet = async (page) => {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  await card(page).locator('.track-undo').waitFor({ state: 'detached', timeout: 40000 });
  await mainButton(page).waitFor();
};

before(async () => {
  backend = createBackend();
  site = await startStatic();
  shim = await startShim(backend);
  backend.setSetting('allowedOrigins', site.origin);
  browser = await chromium.launch();
  backend.admin();
  api(ADMIN, 'me');
  api(ADMIN, 'setUser', { email: ADMIN, status: 'approved', role: 'admin', nickname: '隊長' });
  const nums = '一二三四五六七八九';
  for (let i = 0; i < 9; i += 1) backend.user(`r${i + 1}@example.com`, 'member', { nickname: `隊員${nums[i]}` });
});
after(async () => {
  await browser?.close();
  await shim?.close();
  await site?.close();
});

test('1. admin 匯入試算表種子：先預覽，確認後只補空白欄位', async () => {
  api(ADMIN, 'saveLegs', { version: legs().version, slots: [], legs: [{ leg: 13, distanceKm: 8, note: '爬升約 440 m' }] });
  who.admin = await persona(ADMIN, 'Boss');
  const page = who.adminPage = await open(who.admin, 'relay.html#settings');
  await page.getByText('試算表資料尚未匯入').waitFor();
  const from = shim.requests.length;
  await page.getByRole('button', { name: '補上缺的欄位' }).click();
  await page.getByText('已經有值的欄位不會改變').waitFor();
  assert.equal(sent('saveLegs', from).length, 0, '預覽不寫入');
  await page.getByRole('button', { name: '確認補上' }).click();
  await until(() => legs().legs[29].mapUrl, '匯入完成');
  const d = legs();
  assert.equal(d.legs[12].distanceKm, 8, '第 13 棒既有距離不覆蓋');
  assert.equal(d.legs[12].ascentM, 345);
  assert.equal(d.legs[0].distanceKm, 7);
  // 第 13 棒的差異要讓隊長看得到
  await page.getByText(/第 13 棒的文字寫爬升 440 m/).waitFor();
  await page.getByText(/第 13 棒距離 8（試算表 7\.9）/).waitFor();
  assert.ok(api(ADMIN, 'listRelayLog', { limit: 200 }).entries.some((e) => e.field === 'ascentM' && e.by === '隊長'));
});

test('2. admin 指派棒位帶出三棒、單棒換人、指定車長', async () => {
  const page = who.adminPage;
  await page.goto(`${site.origin}/docs/relay.html`);
  await page.getByRole('button', { name: '編輯棒次表' }).click();
  const slot = async (key, name) => {
    const box = page.locator(`details[data-slot-edit="${key}"]`);
    await box.locator('summary').click();
    await box.locator('select').first().selectOption(name);
  };
  await slot('A', '隊員一');
  await slot('B', '隊員二');
  await slot('F', '隊員五');
  const leg = page.locator('details[data-leg="11"]');
  await leg.locator('summary').click();
  await leg.locator('select').first().selectOption('隊員三');
  await page.locator('input[type=datetime-local]').fill(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16));
  await page.getByRole('button', { name: '儲存' }).click();
  await page.getByText('棒次表已儲存。').waitFor();
  const d = legs();
  assert.deepEqual([1, 11, 21].map((n) => d.legs[n - 1].runner), ['隊員一', '隊員三', '隊員一']);
  assert.deepEqual([2, 12, 22].map((n) => d.legs[n - 1].runner), ['隊員二', '隊員二', '隊員二']);
  assert.match(await page.locator('table.legs tbody tr').nth(10).textContent(), /原定 隊員一 → .*隊員三/);

  await page.locator('#tab-settings').click();
  await page.getByLabel('A 車車長 1').selectOption('隊員一');
  await page.getByLabel('B 車車長 1').selectOption('隊員五');
  await page.getByRole('button', { name: '更新車長' }).click();
  await page.getByText('已更新車長。').waitFor();
  assert.deepEqual(legs().captains, { A: ['隊員一'], B: ['隊員五'] });
});

test('3. 不是車長的隊員也有交棒按鈕；改自己棒位的配速', async () => {
  who.m2 = await persona('r2@example.com', 'Two');
  const page = await open(who.m2, 'relay.html#plan');
  await card(page).getByText('尚未起跑').waitFor();
  await mainButton(page).filter({ hasText: '第 1 棒出發' }).waitFor();
  assert.equal(await page.locator('.pace-edit').count(), 1, '只能改自己的棒位');
  const mine = page.locator('.slot-card[data-slot="B"]');
  await mine.locator('.pace-edit summary').click();
  await mine.getByRole('textbox').fill('6:30');
  await mine.getByRole('button', { name: '更新配速' }).click();
  await until(() => legs().slots[1].paceMinPerKm === 6.5, '配速');
  assert.deepEqual([2, 12, 22].map((n) => legs().legs[n - 1].paceMinPerKm), [6.5, 6.5, 6.5]);
  await page.close();
});

test('4. 車長一鍵交棒 → 30 秒內復原 → 再交棒 → 補記延誤', async () => {
  who.capA = await persona('r1@example.com', 'One');
  const page = who.capPage = await open(who.capA, 'relay.html');
  const button = mainButton(page);
  await button.filter({ hasText: '第 1 棒出發' }).waitFor();
  assert.ok((await button.boundingBox()).height >= 56);
  await button.click();
  await until(() => track().log.length === 1, '出發');
  await card(page).locator('.track-undo').click();
  await until(() => track().log.length === 0, '復原');
  assert.deepEqual(events().map((e) => e.kind), ['handoff', 'undo'], '原紀錄保留');
  await button.filter({ hasText: '第 1 棒出發' }).click();
  await until(() => track().log.length === 1, '重新出發');
  await reload(page);
  await card(page).locator('.track-undo').waitFor(); // 重新開頁仍可復原
  await quiet(page);
  await mainButton(page).filter({ hasText: '確認交棒（第 1 棒 → 隊員二）' }).click();
  await until(() => track().log.length === 2, '交棒');
  await card(page).getByText(/^已交棒 \d\d:\d\d:\d\d$/).waitFor();
  await card(page).getByText('補記延誤（可略過）').click();
  await card(page).getByRole('button', { name: '5 分', exact: true }).click();
  await until(() => track().handoffs[1].delayMin === 5, '延誤');
  assert.equal(track().handoffs[1].by, '隊員一');
  assert.equal(track().handoffs[1].car, 'A');
});

test('5. 兩車回報衝突 → 隊員看到待確認 → admin 裁決', async () => {
  // 換場次後補好前兩次交接，A 車回報第 2 棒交接後，B 車回報差 3 分鐘
  api(ADMIN, 'resetTrack', { confirm: '清除' });
  const run = track().run;
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const report = (email, eventId, count, min) => api(email, 'checkIn', { eventId, run, kind: 'handoff', count, at: ago(min), deviceAt: ago(0), sentAt: ago(0) });
  report('r1@example.com', 'c0', 0, 30);
  report('r1@example.com', 'c1', 1, 20);
  report('r1@example.com', 'capa-2', 2, 8);
  const at = ago(5);
  const r = api('r5@example.com', 'checkIn', { eventId: 'capb-2', run, kind: 'handoff', count: 2, at, deviceAt: ago(0), sentAt: ago(0) });
  assert.equal(r.outcome, 'conflict');
  const member = await open(who.m2, 'relay.html');
  await card(member).getByText('兩車回報不同，待隊長確認').waitFor();
  assert.equal(await card(member).getByRole('button', { name: /^採用/ }).count(), 0);
  await member.close();
  const page = who.adminPage;
  await page.goto(`${site.origin}/docs/relay.html#legs`);
  await reload(page);
  const box = card(page).locator('.conflict');
  await box.getByRole('button', { name: /^採用 .*隊員五・B 車/ }).click();
  await until(() => track().conflicts.length === 0, '裁決');
  const h = track().handoffs[2];
  assert.equal(h.fixed, true);
  assert.equal(h.at, at);
  await box.waitFor({ state: 'detached' });
});

test('6. 校準建議由車長確認後才套用到後面的棒次', async () => {
  // 換場次後，隊員一第 1 棒跑 55 分（6:00 配速、7.01 eq → 實測約 7:51）
  api(ADMIN, 'resetTrack', { confirm: '清除' });
  const run = track().run;
  const now = Date.now();
  const at = (min) => new Date(now - min * 60000).toISOString();
  for (const [count, min] of [[0, 56], [1, 1]]) {
    api('r1@example.com', 'checkIn', { eventId: `cal-${count}`, run, kind: 'handoff', count, at: at(min), deviceAt: at(0), sentAt: at(0) });
  }
  const page = who.capPage;
  await reload(page);
  await card(page).getByRole('button', { name: '看校準建議' }).click();
  const box = page.locator('#calibration');
  await box.waitFor();
  assert.equal(legs().legs[20].paceMinPerKm, 6, '未確認前不套用');
  const expected = Math.round((360 + (55 * 60) / 7.01) / 2) / 60;
  await box.getByRole('button', { name: /^套用 / }).click();
  await until(() => legs().legs[20].paceMinPerKm !== 6, '套用');
  assert.ok(Math.abs(legs().legs[20].paceMinPerKm - expected) < 0.001);
  assert.equal(legs().legs[0].paceMinPerKm, 6);
  assert.equal(legs().slots[0].paceMinPerKm, 6);
  assert.equal(legs().legs[10].paceMinPerKm, 6, '第 11 棒已換成隊員三');
});

test('7. 離線按交棒進佇列 → 恢復連線自動重送且不重複', async () => {
  const page = who.capPage;
  await page.goto(`${site.origin}/docs/relay.html#legs`);
  await reload(page);
  await heading(page, 2);
  await until(async () => (await page.getByRole('button', { name: '編輯棒次表' }).isEnabled()), '載入完成');
  const before = events().length;
  await who.capA.context.setOffline(true);
  await mainButton(page).click();
  await card(page).getByText(/離線・尚未同步 1 筆/).waitFor();
  await heading(page, 3);
  assert.equal(await queueSize(page), 1);
  assert.equal(events().length, before);
  const stored = await page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('relayQueue:'))));
  assert.doesNotMatch(stored, /idToken|eyJ/, '佇列不存 token');
  await who.capA.context.setOffline(false);
  await until(() => events().length === before + 1, '重送');
  await until(async () => (await queueSize(page)) === 0, '清空佇列');
  await card(page).getByText(/已同步/).waitFor();
  await page.waitForTimeout(300);
  assert.equal(events().length, before + 1);
});

test('8. 後端已寫入但回應遺失 → 保留佇列，重送得到 replayed，不重複', async () => {
  const page = who.capPage;
  await reload(page);
  await quiet(page);
  await heading(page, 3);
  const before = events().length;
  // 網路恢復前每一次都斷線：重用中的連線被切斷時，瀏覽器會自己在背後重送一次 POST，
  // 只斷第一次的話那一次重送會成功，佇列在看到之前就清掉了
  let written = false;
  let restored = false;
  shim.hook = (info) => {
    if (info.action !== 'checkIn' || restored) return undefined;
    if (!written) backend.raw(JSON.stringify(info));
    written = true;
    return 'drop';
  };
  const from = shim.requests.length;
  await mainButton(page).click();
  await until(() => events().length === before + 1, '第一次已寫入');
  await until(async () => (await queueSize(page)) === 1, '保留佇列');
  assert.equal(sent('checkIn', from).length, 0, '網路恢復前沒有任何一次拿到回應');
  restored = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await queueSize(page)) === 0, '重送');
  shim.hook = null;
  assert.equal(sent('checkIn', from).at(-1).response.data.outcome, 'replayed');
  assert.equal(events().length, before + 1);
});

test('9. 登入過期：佇列保留、提示重新登入；重登後送出', async () => {
  const page = who.capPage;
  await reload(page);
  await quiet(page);
  await heading(page, 4);
  await until(async () => (await page.getByRole('button', { name: '編輯棒次表' }).isEnabled()), '載入完成');
  const before = events().length;
  backend.state.tokens.clear();
  backend.state.props.delete('SESSION_SECRET'); // 已發出的網站憑證全部失效
  backend.state.cache.clear();
  delete backend.adminToken;
  await mainButton(page).click();
  await card(page).getByText(/登入已過期・1 筆未送出/).waitFor();
  assert.equal(await queueSize(page), 1);
  assert.equal(events().length, before);
  await card(page).getByRole('button', { name: '重新登入' }).click();
  await page.locator('#relogin').getByText('FAKE-GOOGLE-LOGIN').click();
  await until(() => events().length === before + 1, '重登後送出');
  await until(async () => (await queueSize(page)) === 0, '清空');
  assert.equal(track().handoffs.at(-1).count, 4);
});

test('10. 離線按復原：原事件與復原都保留並依序送出', async () => {
  const page = who.capPage;
  await reload(page);
  await quiet(page);
  await heading(page, 5);
  const before = events().length;
  await who.capA.context.setOffline(true);
  await mainButton(page).click();
  await card(page).locator('.track-undo').click();
  await until(async () => (await queueSize(page)) === 2, '兩筆待送');
  await heading(page, 5);
  await who.capA.context.setOffline(false);
  await until(() => events().length === before + 2, '送出');
  assert.deepEqual(events().slice(-2).map((e) => e.kind), ['handoff', 'undo']);
  assert.equal(track().log.length, 5);
});

test('11. 預演模式不送出任何寫入', async () => {
  const before = events().length;
  const page = await open(who.capA, 'relay.html?practice=1');
  await page.getByText('預演中，不會寫入', { exact: false }).first().waitFor();
  const from = shim.requests.length;
  await page.getByRole('button', { name: '晚 15 分起跑' }).click();
  await mainButton(page).filter({ hasText: '第 1 棒出發' }).click();
  await heading(page, 1);
  await page.getByRole('button', { name: '跳到 23:50' }).click();
  await mainButton(page).click();
  await page.getByRole('button', { name: '前進 10 分' }).click();
  await page.getByText(/假時間 04\/|假時間 \d\d\/\d\d 00:0/).first().waitFor();
  assert.equal(sent('checkIn', from).length, 0);
  assert.equal(events().length, before);
  assert.equal(await queueSize(page), 0);
  await page.close();
});

test('12. admin 清除預演紀錄：要輸入「清除」', async () => {
  const page = await open(who.admin, 'relay.html#settings'); // 案例 9 讓舊分頁的 token 失效了
  await page.getByText('清除預演紀錄').first().click();
  const run = track().run;
  const from = shim.requests.length;
  await page.getByRole('button', { name: '清除預演紀錄' }).click();
  await page.getByText('請輸入「清除」兩個字。').waitFor();
  assert.equal(sent('resetTrack', from).length, 0);
  await page.getByLabel('請輸入「清除」兩個字確認').fill('清除');
  await page.getByRole('button', { name: '清除預演紀錄' }).click();
  await until(() => track().run !== run, '換場次');
  assert.deepEqual(track().log, []);
});

test('13. 隊員被降為親友：待送紀錄標示需處理，不默默丟掉', async () => {
  const page = who.capPage;
  await page.goto(`${site.origin}/docs/relay.html#legs`);
  await reload(page);
  await mainButton(page).filter({ hasText: '第 1 棒出發' }).waitFor();
  api(ADMIN, 'setUser', { email: 'r1@example.com', status: 'approved', role: 'guest', nickname: '隊員一' });
  await mainButton(page).click();
  await card(page).getByText('有 1 筆紀錄沒有被接受').waitFor();
  assert.equal(await queueSize(page), 1);
  assert.deepEqual(track().log, []);
});

test('14. 全程沒有頁面例外與非預期外部請求', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
});
