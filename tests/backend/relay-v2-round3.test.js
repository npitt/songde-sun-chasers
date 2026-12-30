'use strict';
// 第二輪複審（N1–N8 中的後端部分）與登入憑證合併的回歸測試。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createBackend, ADMIN, GS_DIR, V1_DIR } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const ok = (r) => { assert.equal(code(r), 'OK', JSON.stringify(r.error)); return r.data; };
const MIN = 60000;

function world({ legacy = false } = {}) {
  const b = createBackend(legacy ? { setup: false } : {});
  if (legacy) { b.deploy('v1'); b.context.setup(); }
  const w = { b };
  b.admin();
  b.user('m1@example.com', 'member', { nickname: '隊員甲' });
  b.user('capa@example.com', 'member', { nickname: '隊員乙' });
  b.user('capb@example.com', 'member', { nickname: '隊員丙' });
  const email = { a: ADMIN, m1: 'm1@example.com', capA: 'capa@example.com', capB: 'capb@example.com' };
  w.now = () => Date.now() + b.state.offset;
  w.iso = (offset = 0) => new Date(w.now() + offset).toISOString();
  w.call = (who, action, params) => b.call(action, who === 'a' ? b.admin() : b.token(email[who]), params);
  w.legs = () => ok(w.call('a', 'getLegs'));
  w.track = () => ok(w.call('a', 'getTrack'));
  w.save = (who, patch) => w.call(who, 'saveLegs', { version: w.legs().version, slots: [], ...patch });
  let n = 0;
  w.ev = (who, kind, count, extra = {}) => {
    n += 1;
    const params = { eventId: `ev-${n}`, run: w.track().run, kind, count, deviceAt: w.iso(), sentAt: w.iso(), ...extra };
    return { params, res: w.call(who, 'checkIn', params) };
  };
  w.configure = () => ok(w.save('a', { slots: [{ slot: 'A', runner: '隊員甲' }], captains: { A: ['隊員乙'], B: ['隊員丙'] } }));
  if (legacy) { b.deploy('v2'); b.context.upgradeRelayV2(); }
  w.configure();
  return w;
}
const dump = (w) => JSON.stringify(w.b.state.spreadsheets.get(w.b.state.props.get('SPREADSHEET_ID')).sheets.map((s) => [s.name, s.rows]));
const untouched = (w, fn, expected) => {
  const before = dump(w);
  const r = fn();
  assert.equal(code(r), expected, JSON.stringify(r));
  assert.equal(dump(w), before, '被拒絕的請求不可寫入');
  return r;
};
const setting = (w, key) => String(w.b.table('Settings').find((r) => r.key === key)?.value ?? '');

/** 第 0–3、5、6 次交接有紀錄（各 40 分），第 4 次空缺。 */
function gapWorld(options) {
  const w = world(options);
  for (let n = 0; n < 7; n += 1) {
    if (n !== 4) ok(w.ev('capA', 'handoff', n).res);
    w.b.advance(40 * MIN);
  }
  return w;
}

describe('N3：缺口的一般交棒晚於後面已採用的交接', () => {
  test('事件照存、標衝突、不採用，後面的交接與目前棒次不受影響；本人可復原', () => {
    const w = gapWorld();
    const before = w.track();
    const late = w.ev('capB', 'handoff', 4);
    const r = ok(late.res);
    assert.equal(r.outcome, 'conflict');
    assert.deepEqual(r.log, before.log);
    assert.deepEqual(r.handoffs.map((h) => h.count), [0, 1, 2, 3, 5, 6]);
    assert.deepEqual([r.missing, r.conflicts.map((c) => [c.count, c.reason])], [[4], [[4, 'order']]]);
    assert.ok(w.b.table('TrackEvents').some((e) => e.id === late.params.eventId));
    const undone = ok(w.ev('capB', 'undo', 4, { refId: late.params.eventId }).res);
    assert.deepEqual([undone.conflicts, undone.handoffs.length], [[], 6]);
  });
  test('復原的「下一棒已交接」看後一次是否已採用：後一次沒被採用時仍可復原', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0, { at: w.iso(-60 * MIN) }).res);
    const one = w.ev('capA', 'handoff', 1);
    ok(one.res);
    // 第 2 次回報的時間早於第 1 次 → 存在但不採用
    assert.equal(ok(w.ev('capB', 'handoff', 2, { deviceAt: w.iso(-30 * MIN), sentAt: w.iso() }).res).outcome, 'conflict');
    const r = ok(w.ev('capA', 'undo', 1, { refId: one.params.eventId, deviceAt: one.params.deviceAt }).res);
    assert.equal(r.handoffs.some((h) => h.eventId === one.params.eventId), false);
  });
});

describe('N4：有漏報時退回舊版（main 的 .gs）', () => {
  function rolledBack() {
    const w = gapWorld({ legacy: true });
    w.b.deploy('v1');
    return w;
  }
  test('舊網站清除全部但有它看不到的交接 → NOT_READY 不寫入；隊長帶「清除」後換新場次，缺口後的交接不殘留', () => {
    const w = rolledBack();
    ok(w.call('a', 'resetTrack'));
    w.b.deploy('v2');
    untouched(w, () => w.ev('capA', 'handoff', 7).res, 'NOT_READY');
    const read = ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    assert.deepEqual([read.log, read.handoffs, read.missing], [[], [], []]);
    const r = ok(w.ev('capA', 'handoff', 0, { run: read.run }).res);
    assert.equal(r.outcome, 'accepted');
    assert.deepEqual([r.handoffs.length, r.missing, r.run], [1, [], read.run]);
    assert.ok(w.b.table('TrackEvents').filter((e) => e.run !== read.run).length >= 6, '舊場次紀錄保留');
  });
  test('舊網站清除全部（沒有漏報）→ 同樣換新場次', () => {
    const w = world({ legacy: true });
    ok(w.ev('capA', 'handoff', 0).res);
    const old = w.track().run;
    w.b.deploy('v1');
    ok(w.call('a', 'resetTrack'));
    w.b.deploy('v2');
    ok(w.ev('a', 'ready', 1, { field: 'ready', value: true }).res);
    assert.notEqual(w.track().run, old);
    assert.deepEqual(w.track().log, []);
  });
  test('舊網站新增打卡 → NOT_READY 不寫入；帶「清除」可解除', () => {
    const w = rolledBack();
    ok(w.call('m1', 'checkIn', { count: 4 })); // 舊網站只看得到 0–3
    const tampered = setting(w, 'trackLog');
    w.b.deploy('v2');
    const r = untouched(w, () => w.ev('capA', 'handoff', 7).res, 'NOT_READY');
    assert.match(r.error.message, /漏報.*trackSynced.*清除/s);
    assert.throws(() => w.b.context.upgradeRelayV2(), /漏報/);
    assert.equal(code(w.call('a', 'getTrack')), 'OK');
    untouched(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    assert.equal(ok(w.call('a', 'listRelayLog')).entries.find((e) => e.field === 'trackLog').oldValue, tampered);
  });
  test('舊網站只做復原 → 照常匯入', () => {
    const w = rolledBack();
    ok(w.call('m1', 'checkIn', { count: 4, undo: true }));
    w.b.deploy('v2');
    const r = ok(w.ev('a', 'ready', 1, { field: 'ready', value: true }).res);
    assert.equal(r.log.length, 3);
    assert.deepEqual(r.handoffs.map((h) => h.count), [0, 1, 2, 5, 6]);
  });
  test('舊後端的風險確實存在（退版測試有意義）：不帶 undo 欄位的 v2 事件會被記成交棒', () => {
    const w = world({ legacy: true });
    w.b.deploy('v1');
    const now = w.iso();
    const ready = { eventId: 'x', run: 'r0', kind: 'ready', count: 0, field: 'ready', value: true, deviceAt: now, sentAt: now };
    assert.equal(code(w.call('m1', 'checkIn', { ...ready, undo: 'v2' })), 'BAD_REQUEST');
    assert.equal(ok(w.call('m1', 'checkIn', ready)).log.length, 1);
  });
});

describe('測試缺陷 2：目前場次有未復原的回報就要確認', () => {
  const later = () => { const w = world(); ok(w.save('a', { startTime: w.iso(10 * 24 * 3600e3) })); return w; };
  test('只有 fix 建立的交接也要確認', () => {
    const w = later();
    ok(w.ev('a', 'fix', 0, { at: w.iso(-MIN) }).res);
    untouched(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
  });
  test('全部復原或作廢、或只有就緒／延誤：不需確認', () => {
    const w = later();
    const e = w.ev('capA', 'handoff', 0);
    ok(e.res);
    ok(w.ev('capA', 'undo', 0, { refId: e.params.eventId }).res);
    ok(w.ev('a', 'fix', 0, { at: null }).res);
    ok(w.ev('a', 'ready', 1, { field: 'ready', value: true }).res);
    ok(w.ev('a', 'delay', 1, { delayMin: 3 }).res);
    ok(w.call('a', 'resetTrack'));
  });
});

describe('N7：非 admin 不可清空配速', () => {
  test('棒位與單棒 → BAD_REQUEST；admin 可以', () => {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 1, paceMinPerKm: 7 }] }));
    for (const patch of [{ slots: [{ slot: 'A', paceMinPerKm: null }] }, { slots: [{ slot: 'A', paceMinPerKm: null, overwrite: true }] }, { legs: [{ leg: 1, paceMinPerKm: null }] }]) {
      untouched(w, () => w.save('m1', patch), 'BAD_REQUEST');
    }
    untouched(w, () => w.call('m1', 'setPace', { slot: 'A', paceMinPerKm: null, expected: 6 }), 'BAD_REQUEST');
    ok(w.save('a', { legs: [{ leg: 1, paceMinPerKm: null }] }));
    ok(w.save('a', { slots: [{ slot: 'A', paceMinPerKm: null }] }));
    assert.equal(w.legs().slots[0].paceMinPerKm, null);
  });
});

describe('N2：任一檔案是舊版或沒貼完整', () => {
  const files = fs.readdirSync(GS_DIR).filter((f) => f.endsWith('.gs')).sort();
  const source = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const noVersion = (f) => source(GS_DIR, f).replace(/^var FILE_VERSION_\w+ = .*$/m, '');
  const variants = files.flatMap((f) => [
    [f, '拿掉版本常數', noVersion(f)],
    ...(fs.existsSync(path.join(V1_DIR, f)) ? [[f, '換成 main 版', source(V1_DIR, f)]] : []),
  ]);
  test('涵蓋 18 個檔案（含 Users、Places、Session、Chat）', () => {
    assert.equal(files.length, 18);
    for (const f of ['Users.gs', 'Places.gs', 'Session.gs', 'Chat.gs']) assert.ok(variants.some((v) => v[0] === f && v[1] === '換成 main 版'), f);
  });
  for (const [file, how, content] of variants) {
    test(`${file} ${how}：preview／upgrade／setup 指名並零寫入`, () => {
      const b = createBackend({ setup: false });
      b.deploy('v1');
      b.context.setup();
      b.deploy('v2', { replace: { [file]: content } });
      const w = { b };
      const before = dump(w);
      let writes = 0;
      b.state.onWrite = () => { writes += 1; };
      // Setup.gs 是舊版時，setup() 本身就是舊函式，無從檢查；由 preview／upgrade 擋下
      const entries = ['previewRelayV2', 'upgradeRelayV2', ...(file === 'Setup.gs' && how === '換成 main 版' ? [] : ['setup'])];
      const named = new RegExp(`不是最新版：.*${file.replace('.', '\\.')}`);
      for (const fn of entries) assert.throws(() => b.context[fn](), (e) => named.test(e.message), `${fn}：${file}`);
      assert.equal(writes, 0);
      assert.equal(dump(w), before);
    });
  }
  test('漏了 Upgrade.gs：setup() 指名並停下', () => {
    const b = createBackend({ setup: false });
    b.deploy('v1');
    b.context.setup();
    b.deploy('v2', { omit: ['Upgrade.gs'] });
    assert.throws(() => b.context.setup(), /Upgrade\.gs/);
  });
});

describe('網站自簽憑證與 v2 action', () => {
  const ACTIONS = ['me', 'getLegs', 'saveLegs', 'setPace', 'applyCalibration', 'listRelayLog', 'getTrack', 'checkIn', 'resetTrack', 'listPlaces', 'savePlace', 'deletePlace'];
  function signed() {
    const w = world();
    const sign = (email) => ok(w.b.call('signIn', w.b.token(email))).sessionToken;
    const send = (sessionToken, action) => w.b.post({ action, sessionToken, version: w.legs().version, slot: 'A', paceMinPerKm: 7, expected: 6, confirm: '清除', count: 0, category: 'food', name: 'x', id: 'x' });
    return { w, sign, send };
  }
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const claims = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url'));
  test('偽造、竄改身分、延長效期、格式錯誤 → 全部 UNAUTHENTICATED 且零寫入', () => {
    const { w, sign, send } = signed();
    const mine = sign('m1@example.com');
    const [v, body, sig] = mine.split('.');
    const bad = {
      偽造簽章: `${v}.${body}.${'A'.repeat(sig.length)}`,
      改成管理員: `${v}.${b64({ ...claims(mine), e: ADMIN })}.${sig}`,
      延長效期: `${v}.${b64({ ...claims(mine), x: claims(mine).x + 1e6 })}.${sig}`,
      沒有簽章: `${v}.${body}.`,
      空字串: '',
      非字串: 123,
    };
    for (const [label, token] of Object.entries(bad)) {
      for (const action of ACTIONS) untouched(w, () => send(token, action), 'UNAUTHENTICATED'), label;
    }
  });
  test('過期的自簽憑證 → UNAUTHENTICATED', () => {
    const { w, sign, send } = signed();
    const token = sign('capa@example.com');
    w.b.advance(3 * 24 * 3600e3 + 1000);
    for (const action of ACTIONS) untouched(w, () => send(token, action), 'UNAUTHENTICATED');
  });
  test('金鑰更換後舊憑證失效；回應不含金鑰', () => {
    const { w, sign, send } = signed();
    const token = sign(ADMIN);
    const secret = w.b.state.props.get('SESSION_SECRET');
    for (const action of ['getLegs', 'getTrack', 'listRelayLog', 'me']) assert.ok(!JSON.stringify(send(token, action)).includes(secret), action);
    w.b.state.props.delete('SESSION_SECRET');
    assert.equal(code(send(token, 'getTrack')), 'UNAUTHENTICATED');
  });
  test('憑證有效但車長被撤銷：立即失效', () => {
    const { w, sign, send } = signed();
    const token = sign('capa@example.com');
    ok(w.call('a', 'setUser', { email: 'capa@example.com', status: 'revoked', role: 'member' }));
    for (const action of ['getTrack', 'checkIn', 'saveLegs']) assert.equal(code(send(token, action)), 'REVOKED', action);
  });
});
