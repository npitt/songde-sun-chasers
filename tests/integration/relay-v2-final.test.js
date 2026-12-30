'use strict';
// 最終審查第 1、5、6 條的前端回歸：舊場次重送、兩個分頁同時補送、順序衝突說明、地點連結。
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

const A = 'a@example.com';
const B = 'b@example.com';
let backend; let site; let shim; let browser; let context;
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

async function newPage() {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', (d) => d.accept());
  return page;
}
const who = (page, email) => page.evaluate((w) => localStorage.setItem('__who', w), JSON.stringify({ email, name: `GNAME-${email[0]}` }));
async function open(email) {
  const page = await newPage();
  await page.goto(`${site.origin}/docs/relay.html`);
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
const needsHandling = (page) => card(page).getByText(/有 1 筆交棒沒有計入目前進度/);
/** 後端照常處理，但回應沒有送到手機。 */
const loseResponse = (info) => {
  if (info.action !== 'checkIn') return undefined;
  assert.ok(backend.post(info).ok);
  return 'drop';
};

// ---- 舊場次重送 ----
test('清除後送達但回應遺失，再重送：留在「需要處理」，可改送到目前場次', async () => {
  const page = await open(A);
  await pressUnsent(page);
  admin('resetTrack', { confirm: '清除' });
  let lost = 0;
  shim.hook = (info) => { const out = loseResponse(info); if (out) lost += 1; return out; };
  await wake(page);
  await until(() => lost === 1 && events().length === 1, '後端已寫入');
  await card(page).getByText(/尚未同步 1 筆/).waitFor();
  shim.hook = null;
  await until(async () => { await wake(page); return needsHandling(page).isVisible(); }, '需要處理');
  assert.deepEqual((await items(page)).map((i) => [i.state, i.stale]), [['blocked', true]]);
  assert.equal(events().length, 1);
  await card(page).getByRole('button', { name: '改送到目前場次' }).click();
  await until(() => admin('getTrack').log.length === 1, '改送');
  await until(async () => (await items(page)).length === 0, '清空');
});

for (const [name, tamper] of [['', () => {}], ['（後端回 replayed 時由前端比對場次）', () => { backend.context.trackOutcome_ = () => 'replayed'; }]]) {
  test(`兩個分頁同時補送舊場次的交棒：都不會刪掉「需要處理」的項目${name}`, async () => {
    const one = await open(A);
    await pressUnsent(one);
    const two = await newPage();
    await two.goto(`${site.origin}/docs/relay.html`);
    await card(two).getByText(/尚未同步 1 筆/).waitFor();
    admin('resetTrack', { confirm: '清除' });
    tamper();
    await sleep(500); // 讓先前失敗的請求都結束
    const from = shim.requests.length;
    let arrived = 0;
    shim.hook = async (info) => { // 兩個分頁都送出後才一起處理
      if (info.action !== 'checkIn') return;
      arrived += 1;
      await until(() => arrived >= 2, '兩個分頁都送出');
    };
    await Promise.all([wake(one), wake(two)]);
    await until(() => sent('checkIn', from).length === 2, '兩次補送');
    await Promise.all([needsHandling(one).waitFor(), needsHandling(two).waitFor()]);
    await sleep(500);
    assert.deepEqual((await items(one)).map((i) => [i.state, i.stale]), [['blocked', true]]);
    // 在一個分頁丟棄後，另一個分頁也跟著消失
    await card(one).getByRole('button', { name: '丟棄' }).click();
    await needsHandling(two).waitFor({ state: 'detached' });
    assert.equal((await items(two)).length, 0);
  });
}

for (const cleared of [false, true]) {
  test(`兩個分頁送同一筆，慢的那個遭拒：${cleared ? '「需要處理」的標記保留' : '已送達的不會再以被拒絕寫回'}`, async () => {
    const one = await open(A);
    await pressUnsent(one);
    const two = await newPage();
    await two.goto(`${site.origin}/docs/relay.html`);
    await card(two).getByText(/尚未同步 1 筆/).waitFor();
    if (cleared) admin('resetTrack', { confirm: '清除' });
    await sleep(500);
    const from = shim.requests.length;
    let arrived = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    shim.hook = async (info) => { // 先到的扣住，後到的先處理完
      if (info.action !== 'checkIn') return;
      arrived += 1;
      if (arrived === 1) await gate;
    };
    await Promise.all([wake(one), wake(two)]);
    await until(() => arrived === 2 && sent('checkIn', from).length === 1, '其中一個先處理');
    await until(async () => { const list = await items(one); return cleared ? list[0]?.stale : list.length === 0; }, '先處理的分頁更新佇列');
    admin('saveLegs', { version: admin('getLegs').version, slots: [], captains: { A: [], B: ['隊員乙'] } });
    release();
    await until(() => sent('checkIn', from).length === 2, '另一個遭拒');
    assert.equal(sent('checkIn', from)[1].response.error.code, 'FORBIDDEN');
    await sleep(500);
    assert.deepEqual((await items(one)).map((i) => [i.state, i.stale, i.error]), cleared ? [['blocked', true, '這筆是在清除紀錄之前的場次記下的']] : []);
    for (const page of [one, two]) assert.equal(await card(page).getByText(/沒有被接受/).count(), 0);
  });
}

test('清除後才送到的延誤與復原：提示說明是哪種紀錄', async () => {
  const page = await open(A);
  await pressUnsent(page);
  await page.evaluate(() => { // 記下出現過的提示
    window.__seen = '';
    new MutationObserver(() => { window.__seen += document.body.innerText; }).observe(document.body, { childList: true, subtree: true });
  });
  const [item] = await items(page);
  await page.evaluate(({ email, event }) => {
    [['delay', { delayMin: 5 }], ['undo', { refId: event.eventId }]].forEach(([kind, extra], i) => localStorage.setItem(`relayQueue:x-${kind}`,
      JSON.stringify({ email, nickname: '隊員甲', state: 'pending', createdAt: Date.now() + i, sequence: 90 + i, event: { eventId: `x-${kind}`, run: event.run, kind, count: 0, deviceAt: event.deviceAt, ...extra } })));
  }, item);
  admin('resetTrack', { confirm: '清除' });
  shim.hook = null;
  await until(async () => { await wake(page); return (await items(page)).length === 0; }, '清空');
  const seen = await page.evaluate(() => window.__seen);
  for (const text of ['「第 1 棒出發」屬於已清除的預演場次', '「第 1 棒出發」的延誤紀錄屬於已清除的預演場次', '「第 1 棒出發」的復原屬於已清除的預演場次']) assert.ok(seen.includes(text), text);
});

test('示範模式：清除後重送同一筆 → stale，且不重複存', async () => {
  const page = await newPage();
  await page.goto(`${site.origin}/docs/relay.html?mock=1&role=admin`);
  await card(page).waitFor();
  const out = await page.evaluate(async () => {
    const { mockCall } = await import('./js/mock.js');
    await mockCall('resetTrack', { confirm: '清除' });
    const { run } = await mockCall('getTrack', {});
    const now = new Date().toISOString();
    const event = { eventId: 'x-1', run, kind: 'handoff', count: 0, deviceAt: now, sentAt: now };
    const outcomes = [];
    for (let i = 0; i < 4; i += 1) {
      if (i === 2) await mockCall('resetTrack', { confirm: '清除' });
      outcomes.push((await mockCall('checkIn', event)).outcome);
    }
    return { outcomes, handoffs: (await mockCall('getTrack', {})).handoffs };
  });
  assert.deepEqual(out, { outcomes: ['accepted', 'replayed', 'stale', 'stale'], handoffs: [] });
});

// ---- 順序衝突的說明 ----
const NOTES = { early: '這次回報的時間早於前一次交接，暫時沒有採用。', late: '這次回報的時間晚於後一次交接，暫時沒有採用。' };
for (const [name, minutes, note] of [['早於前一次', 55, NOTES.early], ['晚於後一次', 10, NOTES.late]]) {
  test(`順序衝突${name}：說明方向正確，標題不寫兩車回報不同；兩車時間也不同時才寫`, async () => {
    const { run } = admin('getTrack');
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    const report = (email, count, min) => {
      const r = backend.call('checkIn', backend.token(email), { eventId: `${email[0]}-${count}`, run, kind: 'handoff', count, deviceAt: ago(min), sentAt: ago(0) });
      assert.ok(r.ok, JSON.stringify(r.error));
      return r.data.outcome;
    };
    for (const [count, min] of [[0, 60], [1, 50], [3, 20]]) report(A, count, min);
    assert.equal(report(A, 2, minutes), 'conflict');
    const page = await open(A);
    const box = card(page).locator('.conflict');
    await box.getByText('第 2 棒交接：時間順序不合，待隊長確認').waitFor();
    await box.getByText(note).waitFor();
    assert.doesNotMatch(await box.innerText(), /兩車回報不同/);
    report(B, 2, minutes + 3);
    await wake(page);
    await box.getByText('第 2 棒交接：兩車回報不同，待隊長確認').waitFor();
    await box.getByText(note).waitFor();
  });
}

// ---- 地點連結 ----
test('地點：?q= 形式的連結可用；轉址連結前端擋下，既有資料改用名稱搜尋', async () => {
  const page = await open(A);
  await page.goto(`${site.origin}/docs/route.html`);
  const add = async (name, url) => {
    await page.locator('.place-form').evaluate((node) => { node.open = true; });
    await page.getByLabel('名稱', { exact: true }).fill(name);
    await page.getByLabel('Google 地圖連結', { exact: true }).fill(url);
    await page.getByRole('button', { name: '新增', exact: true }).click();
  };
  const href = (name) => page.locator('.place', { hasText: name }).getByRole('link', { name: '導航' }).getAttribute('href');
  await add('甲店', 'https://www.google.com/maps?q=23.1,121.3');
  await page.locator('.place', { hasText: '甲店' }).waitFor();
  assert.equal(await href('甲店'), 'https://www.google.com/maps?q=23.1,121.3');
  const from = shim.requests.length;
  const evil = 'https://maps.google.com/url?q=https://evil.example';
  await add('乙店', evil);
  await page.getByText('地圖連結請貼上 Google 地圖的分享連結', { exact: false }).first().waitFor();
  assert.equal(sent('savePlace', from).length, 0);
  // 就算後端給了不合格的連結，前端也不做成超連結
  backend.context.isMapUrl_ = () => true;
  admin('savePlace', { category: 'food', name: '丙店', mapUrl: evil, note: '' });
  await page.reload();
  await page.locator('.place', { hasText: '丙店' }).waitFor();
  assert.equal(await href('丙店'), `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('丙店')}`);
});

test('全程沒有頁面例外與非預期外部請求', () => {
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(external, []);
});
