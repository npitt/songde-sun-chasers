'use strict';
// 相容（設計 3.10）：新前端遇到尚未更新的舊後端。舊後端以固定回應模擬（main 版 getLegs／getTrack／checkIn 的形狀）。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium } = require('../helpers/web');

let backend; let site; let shim; let browser;
before(async () => {
  backend = createBackend(); // 只用來發假 token
  site = await startStatic();
  shim = await startShim(backend);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await shim?.close();
  await site?.close();
});

async function oldBackendPage(file, role) {
  const state = { log: [], requests: [] };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const external = [];
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external });
  const me = { status: 'approved', role, email: 'm@example.com', name: 'm', nickname: '隊員一', picture: '' };
  const legs = Array.from({ length: 30 }, (_, i) => ({ leg: i + 1, section: '', distanceKm: 7, runner: `隊員${'一二三四五六七八九十'[i % 10]}`, car: i % 10 < 5 ? 'A' : 'B', paceMinPerKm: 6, note: '' }));
  await context.route(shim.execUrl, (route) => {
    const body = JSON.parse(route.request().postData());
    state.requests.push(body);
    const reply = (data) => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: true, data }) });
    // 線上舊版（main）已有網站憑證
    if (body.action === 'signIn') {
      const claims = Buffer.from(JSON.stringify({ e: me.email })).toString('base64url');
      return reply({ sessionToken: `s1.${claims}.sig`, expiresAt: new Date(Date.now() + 3 * 86400000).toISOString(), me });
    }
    if (body.action === 'me') return reply(me);
    if (body.action === 'getLegs') return reply({ version: 3, startTime: new Date().toISOString(), cars: { A: '', B: '' }, legs, runners: ['隊員一', '隊員二'] });
    if (body.action === 'getTrack') return reply({ log: state.log, now: new Date().toISOString(), myLink: '', links: [] });
    if (body.action === 'checkIn') {
      if (body.undo) state.log = state.log.slice(0, -1);
      else state.log = [...state.log, body.at || new Date().toISOString()];
      return reply({ log: state.log });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'BAD_REQUEST', message: '不支援的操作' } }) });
  });
  await context.addInitScript(() => localStorage.setItem('__who', JSON.stringify({ email: 'm@example.com', name: 'm' })));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${site.origin}/docs/${file}`);
  await page.getByText('FAKE-GOOGLE-LOGIN').click();
  await page.locator('.track .track-status').waitFor();
  return { page, context, state, errors, external };
}

for (const role of ['member', 'admin']) {
  test(`舊後端（${role}）：可檢視、隱藏新功能、顯示「後端尚未更新」、走舊格式打卡且不進佇列`, async () => {
    const { page, context, state, errors, external } = await oldBackendPage('relay.html', role);
    try {
      await page.getByText('後端尚未更新', { exact: false }).first().waitFor();
      assert.equal(await page.locator('table.legs tbody tr').count(), 30);
      assert.equal(await page.getByRole('button', { name: '編輯棒次表' }).count(), 0);
      assert.equal(await page.locator('#tab-settings').count(), 0);
      await page.locator('#tab-plan').click();
      assert.equal(await page.locator('.slot-card').count(), 10);
      assert.equal(await page.locator('.pace-edit').count(), 0);
      await page.locator('#tab-carA').click();
      assert.equal(await page.locator('.car-point input[type=checkbox]').count(), 0);
      const card = page.locator('.track');
      await card.getByRole('button', { name: '第 1 棒出發', exact: true }).click();
      await card.getByRole('heading', { name: /^第 1 棒・/ }).waitFor();
      await card.getByRole('button', { name: '交棒：第 2 棒出發', exact: true }).click();
      await card.getByRole('heading', { name: /^第 2 棒・/ }).waitFor();
      await card.getByRole('button', { name: '復原上一次打卡' }).click();
      await card.getByRole('heading', { name: /^第 1 棒・/ }).waitFor();
      const checkIns = state.requests.filter((r) => r.action === 'checkIn');
      assert.deepEqual(checkIns.map((r) => [r.count, !!r.undo]), [[0, false], [1, false], [2, true]]);
      assert.ok(checkIns.every((r) => r.eventId === undefined && r.kind === undefined), '舊格式');
      assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('relayQueue:')).length), 0);
      assert.ok(state.requests.every((r) => !['setPace', 'applyCalibration', 'listRelayLog'].includes(r.action)));
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally { await context.close(); }
  });
}

test('舊前端的整表儲存與打卡：比賽開始後打新後端仍相容', () => {
  const b = createBackend();
  const a = b.admin();
  const m = b.user('m@example.com', 'member', { nickname: '隊員一' });
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r.error)); return r.data; };
  ok(b.call('saveLegs', a, { version: ok(b.call('getLegs', a)).version, startTime: new Date().toISOString(), legs: [{ leg: 1, distanceKm: 7, ascentM: 3, runner: '隊員一', paceMinPerKm: 6.333 }] }));
  ok(b.call('checkIn', a, { count: 0, at: new Date().toISOString() }));
  const d = ok(b.call('getLegs', m));
  const legs = d.legs.map(({ leg, section, distanceKm, runner, car, paceMinPerKm, note }) => ({ leg, section, distanceKm, runner, car, paceMinPerKm, note }));
  legs[0].note = '起跑後加註';
  // 舊前端的配速經「分:秒」往返
  legs[0].paceMinPerKm = 6 + 20 / 60;
  const startTime = `${new Date(Date.parse(d.startTime) + 8 * 3600e3).toISOString().slice(0, 16)}:00+08:00`;
  ok(b.call('saveLegs', m, { version: d.version, startTime, legs, cars: { A: '', B: '' } }));
  const after = ok(b.call('getLegs', m));
  assert.equal(after.legs[0].note, '起跑後加註');
  assert.deepEqual([after.legs[0].paceMinPerKm, after.legs[0].ascentM, after.startTime], [6.333, 3, d.startTime]);
});
