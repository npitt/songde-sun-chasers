'use strict';
// 棒次表 v2 後端：依需求與設計第 3、6 節。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const ok = (r) => { assert.equal(code(r), 'OK', JSON.stringify(r.error)); return r.data; };
const MAP = 'https://maps.app.goo.gl/AbCdEf123';
const MIN = 60000;

/** 隊員甲 = 棒位 A 跑者；隊員乙 = A 車車長（棒位 B）；隊員丙 = B 車車長（棒位 F）；隊員丁 = 一般隊員。 */
function world({ startOffset = 0 } = {}) {
  const b = createBackend();
  const emails = { a: null, g: 'g@example.com', m1: 'm1@example.com', capA: 'capa@example.com', capB: 'capb@example.com', m2: 'm2@example.com' };
  const names = { g: '親友', m1: '隊員甲', capA: '隊員乙', capB: '隊員丙', m2: '隊員丁' };
  const w = { b, emails, names };
  w.tok = {};
  w.now = () => Date.now() + b.state.offset;
  w.iso = (offset = 0) => new Date(w.now() + offset).toISOString();
  w.fresh = () => {
    w.tok.a = b.admin();
    for (const k of Object.keys(names)) w.tok[k] = b.token(emails[k], { name: `GNAME-${k}` });
  };
  b.admin();
  for (const k of Object.keys(names)) b.user(emails[k], k === 'g' ? 'guest' : 'member', { nickname: names[k], name: `GNAME-${k}` });
  w.fresh();
  w.call = (who, action, params) => b.call(action, w.tok[who], params);
  w.legs = (who = 'a') => ok(w.call(who, 'getLegs'));
  w.track = (who = 'a') => ok(w.call(who, 'getTrack'));
  w.save = (who, patch) => w.call(who, 'saveLegs', { version: w.legs().version, slots: [], ...patch });
  w.advance = (ms) => { b.advance(ms); w.fresh(); };
  let n = 0;
  /** 新格式打卡。 */
  w.ev = (who, kind, count, extra = {}) => {
    n += 1;
    const params = { eventId: `ev-${n}`, run: w.track().run, kind, count, deviceAt: w.iso(), sentAt: w.iso(), ...extra };
    return { params, res: w.call(who, 'checkIn', params) };
  };
  ok(w.save('a', {
    startTime: new Date(w.now() + startOffset).toISOString(),
    slots: [{ slot: 'A', runner: '隊員甲' }, { slot: 'B', runner: '隊員乙' }, { slot: 'F', runner: '隊員丙' }],
    captains: { A: ['隊員乙'], B: ['隊員丙'] },
  }));
  ok(w.save('a', { legs: Array.from({ length: 30 }, (_, i) => ({ leg: i + 1, distanceKm: 7, ascentM: 10, descentM: 20, start: '23.0, 121.0', end: '23.1, 121.1', mapUrl: MAP })) }));
  return w;
}
const snapshot = (w) => JSON.stringify(['Legs', 'Slots', 'Settings', 'TrackEvents', 'RelayLog'].map((n) => w.b.sheet(n).getDataRange().getValues()));
const denied = (w, fn, expected) => {
  const before = snapshot(w);
  assert.equal(code(fn()), expected);
  assert.equal(snapshot(w), before, '被拒絕的請求不可寫入');
};

describe('getLegs v2', () => {
  test('形狀、perms、roster 只給 admin', () => {
    const w = world();
    const d = w.legs('m1');
    assert.equal(d.schema, 2);
    assert.equal(d.legs.length, 30);
    assert.equal(d.slots.length, 10);
    assert.deepEqual(d.captains, { A: ['隊員乙'], B: ['隊員丙'] });
    assert.deepEqual(d.perms, { admin: false, captain: false, car: '', slots: ['A'] });
    assert.deepEqual(w.legs('capB').perms, { admin: false, captain: true, car: 'B', slots: ['F'] });
    assert.equal(w.legs('a').perms.admin, true);
    assert.ok('roster' in w.legs('a'));
    for (const who of ['m1', 'capA']) assert.ok(!('roster' in w.legs(who)), who);
    assert.equal(code(w.call('g', 'getLegs')), 'FORBIDDEN');
    assert.deepEqual([d.legs[0].runner, d.legs[10].runner, d.legs[20].runner], ['隊員甲', '隊員甲', '隊員甲']);
    assert.equal(d.routeUnlockUntil, null);
    assert.equal(d.config.finishCutoffAt, '2027-04-11T13:00:00+08:00');
  });
});

describe('saveLegs 逐欄授權', () => {
  const ADMIN_ONLY = {
    距離: { legs: [{ leg: 1, distanceKm: 9 }] }, 上坡: { legs: [{ leg: 1, ascentM: 99 }] }, 下坡: { legs: [{ leg: 1, descentM: 99 }] },
    起點: { legs: [{ leg: 1, start: '22, 121' }] }, 終點: { legs: [{ leg: 1, end: '22, 121' }] }, 連結: { legs: [{ leg: 1, mapUrl: `${MAP}x` }] },
    跑者: { legs: [{ leg: 1, runner: '隊員丁' }] }, 車別: { legs: [{ leg: 1, car: 'B' }] },
    棒位跑者: { slots: [{ slot: 'A', runner: '隊員丁' }] }, 棒位車別: { slots: [{ slot: 'A', car: 'B' }] },
    係數: { config: { round2: 1.2 } }, 關門: { config: { cutoffs: { 3: '2027-04-10T12:00:00+08:00' } } },
    車長: { captains: { A: ['隊員甲'] } }, 解鎖: { unlockRoute: true }, 起跑時間: { startTime: '2027-05-01T08:00:00+08:00' },
    別人的棒位配速: { slots: [{ slot: 'B', paceMinPerKm: 7 }] }, 別人的棒次配速: { legs: [{ leg: 2, paceMinPerKm: 7 }] },
  };
  for (const [name, patch] of Object.entries(ADMIN_ONLY)) {
    test(`隊員與車長不可改：${name}；親友一律 FORBIDDEN`, () => {
      const w = world();
      denied(w, () => w.save('m1', patch), 'FORBIDDEN');
      if (name !== '別人的棒次配速' && name !== '別人的棒位配速') denied(w, () => w.save('capA', patch), 'FORBIDDEN');
      denied(w, () => w.save('g', patch), 'FORBIDDEN');
    });
  }
  test('隊員可改自己棒位／棒次的配速，與區段、備註、車輛說明', () => {
    const w = world();
    ok(w.save('m1', { slots: [{ slot: 'A', paceMinPerKm: 6.5 }] }));
    assert.deepEqual([1, 11, 21].map((n) => w.legs().legs[n - 1].paceMinPerKm), [6.5, 6.5, 6.5]);
    ok(w.save('m1', { legs: [{ leg: 11, paceMinPerKm: 7 }] }));
    ok(w.save('m1', { legs: [{ leg: 2, section: '段', note: '註' }], cars: { A: '駕駛 隊員甲' } }));
    const d = w.legs();
    assert.deepEqual([d.legs[10].paceMinPerKm, d.legs[1].section, d.legs[1].note, d.cars.A], [7, '段', '註', '駕駛 隊員甲']);
  });
  test('有任何一欄無權就整筆拒絕', () => {
    const w = world();
    denied(w, () => w.save('m1', { legs: [{ leg: 1, note: 'ok' }, { leg: 2, distanceKm: 1 }], cars: { A: 'x' } }), 'FORBIDDEN');
  });
  test('舊前端整表送回生效值（含未改欄位）不觸發權限錯誤', () => {
    const w = world();
    const d = w.legs('m1');
    const legs = d.legs.map(({ leg, section, distanceKm, runner, car, paceMinPerKm, note }) => ({ leg, section, distanceKm, runner, car, paceMinPerKm, note }));
    legs[5].note = '改備註';
    const startTime = `${new Date(Date.parse(d.startTime) + 8 * 3600e3).toISOString().slice(0, 16)}:00+08:00`; // 舊前端只到分鐘
    const r = w.call('m1', 'saveLegs', { version: d.version, startTime, legs, cars: d.cars });
    assert.deepEqual(ok(r), { version: d.version + 1 });
    const after = w.legs();
    assert.equal(after.legs[5].note, '改備註');
    assert.equal(after.startTime, d.startTime, '不可把秒數抹掉');
    assert.deepEqual(after.legs.map((l) => [l.distanceKm, l.ascentM, l.mapUrl, l.runner]), d.legs.map((l) => [l.distanceKm, l.ascentM, l.mapUrl, l.runner]));
  });
  test('版本衝突不寫入；新格式沒有改變不升版；舊格式必定升版', () => {
    const w = world();
    const v = w.legs().version;
    denied(w, () => w.call('a', 'saveLegs', { version: v - 1, slots: [], legs: [{ leg: 1, note: 'x' }] }), 'CONFLICT');
    assert.equal(ok(w.save('a', {})).version, v);
    assert.equal(ok(w.save('a', { legs: [{ leg: 1, distanceKm: 7 }] })).version, v);
    assert.equal(ok(w.call('a', 'saveLegs', { version: v, legs: [] })).version, v + 1);
  });
  test('指派棒位帶出三棒；單棒換人保留，overwrite 才覆蓋', () => {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 11, runner: '隊員丁' }] }));
    ok(w.save('a', { slots: [{ slot: 'A', runner: '隊員乙' }] }));
    assert.deepEqual([1, 11, 21].map((n) => w.legs().legs[n - 1].runner), ['隊員乙', '隊員丁', '隊員乙']);
    ok(w.save('a', { slots: [{ slot: 'A', runner: '隊員乙', overwrite: true }] }));
    assert.deepEqual([1, 11, 21].map((n) => w.legs().legs[n - 1].runner), ['隊員乙', '隊員乙', '隊員乙']);
  });
  test('輸入範圍', () => {
    const w = world();
    const bad = [
      { legs: [{ leg: 1, ascentM: 1.5 }] }, { legs: [{ leg: 1, ascentM: -1 }] }, { legs: [{ leg: 1, descentM: 5001 }] },
      { legs: [{ leg: 1, start: 'x'.repeat(61) }] }, { slots: [{ slot: 'K', paceMinPerKm: 6 }] }, { slots: [{ slot: 'A', paceMinPerKm: 0 }] },
      { slots: [{ slot: 'A', car: 'C' }] }, { config: { round2: 2.1 } }, { config: { cap: 0.9 } }, { config: { bufferMin: 31 } },
      { config: { standbyMin: -1 } }, { config: { finishCutoffAt: 'x' } }, { config: { cutoffs: { 30: '2027-04-10T12:00:00+08:00' } } },
      { config: { cutoffs: { 0: '2027-04-10T12:00:00+08:00' } } }, { config: { mainScenario: 'x' } },
      { captains: { A: ['隊員甲', '隊員乙', '隊員丁'] } }, { captains: { A: ['親友'] } }, { captains: { A: ['不存在'] } },
      { captains: { A: ['隊員甲'], B: ['隊員甲'] } }, { unlockRoute: 'yes' }, { fixStarted: 1 },
    ];
    for (const patch of bad) denied(w, () => w.save('a', patch), 'BAD_REQUEST');
  });
  test('mapUrl 白名單：設計第 6 節必拒案例', () => {
    const w = world();
    for (const url of ['http://maps.google.com/', 'https://u@maps.google.com/', 'https://maps.app.goo.gl.evil.com/a', 'https://www.google.com/mapsevil', 'https://www.google.com/maps/"a', 'https://maps.google.com/a b', 'https://maps.google.com/\n', 'javascript:alert(1)', `${MAP}${'a'.repeat(500)}`]) {
      denied(w, () => w.save('a', { legs: [{ leg: 1, mapUrl: url }] }), 'BAD_REQUEST');
    }
    for (const url of ['https://www.google.com/maps/dir/?api=1', 'https://maps.google.com/?q=1,2', '']) ok(w.save('a', { legs: [{ leg: 1, mapUrl: url }] }));
    w.b.sheet('Legs').rows[2][11] = 'https://evil.example.com/'; // 試算表被手改
    assert.equal(w.legs().legs[1].mapUrl, '');
  });
  test('公式注入：原因、區段、棒位、修改紀錄的舊值新值都以文字寫入', () => {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 1, section: '=S', note: '+N' }], cars: { A: '@c' } }));
    ok(w.save('a', { legs: [{ leg: 1, section: '-T' }] }));
    ok(w.ev('capA', 'handoff', 0).res);
    ok(w.ev('capA', 'delay', 1, { delayMin: 5, reason: '=HYPERLINK("x")' }).res);
    assert.ok(!w.b.state.written.some((v) => typeof v === 'string' && /^[=+\-@\t\r]/.test(v)), '有未跳脫的公式字元');
    assert.equal(w.legs().legs[0].section, '-T');
    assert.ok(ok(w.call('a', 'listRelayLog')).entries.some((e) => e.oldValue === '=S' && e.newValue === '-T'));
  });
});

describe('起跑後鎖定', () => {
  const started = () => { const w = world(); ok(w.ev('capA', 'handoff', 0).res); return w; };
  test('路段資料 LOCKED；解鎖 15 分鐘後自動鎖回；可立即上鎖', () => {
    const w = started();
    const route = () => w.save('a', { legs: [{ leg: 20, distanceKm: 9 }] });
    denied(w, route, 'LOCKED');
    ok(w.save('a', { unlockRoute: true }));
    assert.ok(Math.abs(Date.parse(w.legs().routeUnlockUntil) - w.now() - 15 * MIN) < 5000);
    ok(route());
    ok(w.save('a', { unlockRoute: false }));
    denied(w, () => w.save('a', { legs: [{ leg: 20, distanceKm: 8 }] }), 'LOCKED');
    ok(w.save('a', { unlockRoute: true }));
    w.advance(16 * MIN);
    denied(w, () => w.save('a', { legs: [{ leg: 20, distanceKm: 8 }] }), 'LOCKED');
  });
  test('已開始棒次：跑者／車別／配速只有 admin 帶 fixStarted 可改', () => {
    const w = started();
    for (const patch of [{ legs: [{ leg: 1, runner: '隊員丁' }] }, { legs: [{ leg: 1, car: 'B' }] }, { legs: [{ leg: 1, paceMinPerKm: 8 }] }]) {
      denied(w, () => w.save('a', patch), 'LOCKED');
    }
    denied(w, () => w.save('m1', { legs: [{ leg: 1, paceMinPerKm: 8 }] }), 'LOCKED');
    denied(w, () => w.save('m1', { fixStarted: true, legs: [{ leg: 1, paceMinPerKm: 8 }] }), 'LOCKED');
    ok(w.save('a', { fixStarted: true, legs: [{ leg: 1, runner: '隊員丁' }] }));
    assert.equal(w.legs().legs[0].runner, '隊員丁');
  });
  test('改棒位只影響未開始的棒次；備註、區段不鎖', () => {
    const w = started();
    ok(w.save('a', { slots: [{ slot: 'A', runner: '隊員丁', paceMinPerKm: 8 }] }));
    const legs = w.legs().legs;
    assert.deepEqual([1, 11, 21].map((n) => [legs[n - 1].runner, legs[n - 1].paceMinPerKm]), [['隊員甲', 6], ['隊員丁', 8], ['隊員丁', 8]]);
    ok(w.save('m2', { legs: [{ leg: 1, note: '可改' }] }));
  });
});

describe('setPace', () => {
  const pace = (w, who, slot, value, expected = 6) => w.call(who, 'setPace', { slot, paceMinPerKm: value, expected });
  test('本人與 admin 可改；單棒覆寫保留；他人 FORBIDDEN', () => {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 21, paceMinPerKm: 8 }] }));
    const d = ok(pace(w, 'm1', 'A', 7));
    assert.deepEqual(d.changed, [1, 11]);
    assert.deepEqual([1, 11, 21].map((n) => w.legs().legs[n - 1].paceMinPerKm), [7, 7, 8]);
    for (const who of ['m2', 'capA', 'g']) denied(w, () => pace(w, who, 'A', 5, 7), 'FORBIDDEN');
    ok(pace(w, 'a', 'A', 5.5, 7));
  });
  test('expected 不符 → CONFLICT；重送安全', () => {
    const w = world();
    ok(pace(w, 'm1', 'A', 7));
    denied(w, () => pace(w, 'm1', 'A', 8, 6), 'CONFLICT');
    const v = w.legs().version;
    assert.deepEqual(ok(pace(w, 'm1', 'A', 7)), { version: v, changed: [] });
  });
  test('參數驗證', () => {
    const w = world();
    for (const p of [{}, { slot: 'Z', paceMinPerKm: 6, expected: 6 }, { slot: 'A', paceMinPerKm: null, expected: 6 }, { slot: 'A', paceMinPerKm: '6', expected: 6 }, { slot: 'A', paceMinPerKm: 6 }]) {
      denied(w, () => w.call('a', 'setPace', p), 'BAD_REQUEST');
    }
  });
});

describe('applyCalibration', () => {
  const expected = [{ leg: 11, paceMinPerKm: 6 }, { leg: 21, paceMinPerKm: 6 }];
  const apply = (w, who, extra = {}) => w.call(who, 'applyCalibration', { runner: '隊員甲', afterLeg: 1, paceMinPerKm: 6.2, expected, ...extra });
  test('車長可套用：只改之後未開始的棒次，棒位原定不變；重送不動作', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0).res);
    assert.deepEqual(ok(apply(w, 'capB')).changed, [11, 21]);
    const d = w.legs();
    assert.deepEqual([1, 11, 21].map((n) => d.legs[n - 1].paceMinPerKm), [6, 6.2, 6.2]);
    assert.equal(d.slots[0].paceMinPerKm, 6);
    assert.deepEqual(ok(apply(w, 'capB')), { version: d.version, changed: [] });
  });
  test('跑者本人（非車長）與親友 FORBIDDEN', () => {
    const w = world();
    for (const who of ['m1', 'm2', 'g']) denied(w, () => apply(w, who), 'FORBIDDEN');
  });
  test('expected 不符 → CONFLICT', () => {
    const w = world();
    denied(w, () => apply(w, 'a', { expected: [{ leg: 11, paceMinPerKm: 6 }] }), 'CONFLICT');
    denied(w, () => apply(w, 'a', { expected: [{ leg: 11, paceMinPerKm: 7 }, { leg: 21, paceMinPerKm: 6 }] }), 'CONFLICT');
  });
  test('afterLeg 之後但已開始的棒次不動', () => {
    const w = world();
    for (let n = 0; n <= 10; n += 1) { ok(w.ev('capA', 'handoff', n).res); w.advance(30 * MIN); }
    assert.deepEqual(ok(apply(w, 'a', { expected: [{ leg: 21, paceMinPerKm: 6 }] })).changed, [21]);
    assert.equal(w.legs().legs[10].paceMinPerKm, 6);
  });
});

describe('checkIn 權限與隊員失效', () => {
  test('已核准的隊員都能打卡（不必是車長），親友不行；fix 只有 admin', () => {
    const w = world();
    denied(w, () => w.ev('g', 'handoff', 0).res, 'FORBIDDEN');
    const first = ok(w.ev('m2', 'handoff', 0).res);
    assert.equal(first.outcome, 'accepted');
    assert.equal(first.handoffs[0].by, '隊員丁');
    assert.equal(first.handoffs[0].car, '', '不是車長的隊員，回報不標車別');
    w.advance(30 * MIN);
    assert.equal(ok(w.ev('capB', 'handoff', 1).res).handoffs[1].car, 'B');
    for (const who of ['m1', 'capA']) denied(w, () => w.ev(who, 'fix', 0, { at: null }).res, 'FORBIDDEN');
    for (const who of ['a', 'capA', 'm1', 'm2']) assert.equal(w.track(who).canHandoff, true, who);
    assert.equal(code(w.call('g', 'getTrack')), 'FORBIDDEN');
  });
  for (const [label, status, role] of [['撤銷', 'revoked', 'member'], ['降為親友', 'approved', 'guest']]) {
    test(`車長被${label}後立即失效`, () => {
      const w = world();
      ok(w.call('a', 'setUser', { email: w.emails.capA, status, role, nickname: '隊員乙' }));
      denied(w, () => w.ev('capA', 'handoff', 0).res, status === 'revoked' ? 'REVOKED' : 'FORBIDDEN');
      assert.deepEqual(w.legs().captains.A, []);
    });
  }
  test('取得鎖前一刻被降為親友也會拒絕（鎖內重查）', () => {
    const w = world();
    const run = w.track().run;
    w.b.state.beforeLock = () => ok(w.call('a', 'setUser', { email: w.emails.capA, status: 'approved', role: 'guest', nickname: '隊員乙' }));
    const r = w.call('capA', 'checkIn', { eventId: 'z', run, kind: 'handoff', count: 0, deviceAt: w.iso(), sentAt: w.iso() });
    assert.equal(code(r), 'FORBIDDEN');
    assert.deepEqual(w.track().log, []);
  });
});

describe('checkIn 事件', () => {
  test('accepted、duplicate（≤60 秒）、conflict（>60 秒）、replayed；衝突不覆蓋、guest 看不到 conflicts', () => {
    const w = world();
    const first = w.ev('capA', 'handoff', 0);
    assert.equal(ok(first.res).outcome, 'accepted');
    assert.equal(ok(w.ev('capB', 'handoff', 0, { deviceAt: w.iso(20000) }).res).outcome, 'duplicate');
    w.advance(30 * MIN);
    const one = w.ev('capA', 'handoff', 1);
    ok(one.res);
    w.advance(5 * MIN);
    assert.equal(ok(w.ev('capB', 'handoff', 1).res).outcome, 'conflict');
    const rows = w.b.table('TrackEvents').length;
    assert.equal(ok(w.call('capA', 'checkIn', { ...one.params, sentAt: w.iso() })).outcome, 'replayed');
    assert.equal(w.b.table('TrackEvents').length, rows);
    const t = w.track('m1');
    assert.equal(t.handoffs[1].eventId, one.params.eventId);
    assert.equal(t.handoffs[1].by, '隊員乙');
    assert.equal(t.handoffs[1].car, 'A');
    assert.equal(t.conflicts.length, 1);
    assert.deepEqual(t.conflicts[0].reports.map((r) => [r.by, r.car]), [['隊員乙', 'A'], ['隊員丙', 'B']]);
    const hidden = w.call('g', 'getTrack');
    assert.equal(code(hidden), 'FORBIDDEN');
    assert.doesNotMatch(JSON.stringify(hidden), /conflicts|reports|隊員/);
    assert.equal(w.track().log.length, 2);
  });
  test('相同 eventId 但內容不同 → BAD_REQUEST', () => {
    const w = world();
    const e = w.ev('capA', 'handoff', 0);
    ok(e.res);
    for (const change of [{ count: 1 }, { kind: 'delay', delayMin: 3 }, { deviceAt: w.iso(-5000) }]) {
      denied(w, () => w.call('capA', 'checkIn', { ...e.params, ...change }), 'BAD_REQUEST');
    }
    denied(w, () => w.call('capB', 'checkIn', e.params), 'BAD_REQUEST');
  });
  test('時間：裝置時鐘差 >30 秒才校正；晚於現在取現在；離線重送沿用按下時間', () => {
    const w = world();
    // 離線 10 分鐘後送出（時鐘正確）
    let at = ok(w.ev('capA', 'handoff', 0, { deviceAt: w.iso(-10 * MIN) }).res).handoffs[0].at;
    assert.ok(Math.abs(Date.parse(at) - (w.now() - 10 * MIN)) < 3000);
    // 裝置時鐘快 1 小時
    at = ok(w.ev('capA', 'handoff', 1, { deviceAt: w.iso(3600e3 - 5 * MIN), sentAt: w.iso(3600e3) }).res).handoffs[1].at;
    assert.ok(Math.abs(Date.parse(at) - (w.now() - 5 * MIN)) < 3000);
    at = ok(w.ev('capA', 'handoff', 2, { deviceAt: w.iso(20000) }).res).handoffs[2].at;
    assert.ok(Date.parse(at) <= w.now() + 1000);
  });
  test('補登：標 manual；未來超過 60 秒 → BAD_REQUEST', () => {
    const w = world();
    denied(w, () => w.ev('capA', 'handoff', 0, { at: w.iso(2 * MIN) }).res, 'BAD_REQUEST');
    const t = ok(w.ev('capA', 'handoff', 0, { at: w.iso(-20 * MIN) }).res);
    assert.equal(t.handoffs[0].manual, true);
  });
  test('delay：最後一筆有效；範圍與長度', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0).res);
    ok(w.ev('capA', 'delay', 0, { delayMin: 5, reason: '塞車' }).res);
    const t = ok(w.ev('capB', 'delay', 0, { delayMin: 10, reason: '找停車' }).res);
    assert.deepEqual([t.handoffs[0].delayMin, t.handoffs[0].reason], [10, '找停車']);
    for (const extra of [{ delayMin: -1 }, { delayMin: 601 }, { delayMin: 1.5 }, { delayMin: '5' }, {}, { delayMin: 5, reason: 'x'.repeat(101) }]) {
      denied(w, () => w.ev('capA', 'delay', 0, extra).res, 'BAD_REQUEST');
    }
  });
  test('ready：arrived 依車分開（車長用自己的車，勾另一車的抵達也可指定）；ready 可取消', () => {
    const w = world();
    ok(w.ev('capA', 'ready', 1, { field: 'arrived', value: true, car: 'A' }).res);
    ok(w.ev('capA', 'ready', 1, { field: 'arrived', value: true, car: 'B' }).res);
    let t = ok(w.ev('capB', 'ready', 1, { field: 'ready', value: true }).res);
    assert.deepEqual(Object.keys(t.ready[1].arrived).sort(), ['A', 'B']);
    assert.equal(t.ready[1].ready.by, '隊員丙');
    ok(w.ev('capB', 'ready', 1, { field: 'ready', value: false }).res);
    t = ok(w.ev('capB', 'ready', 1, { field: 'arrived', value: false, car: 'A' }).res);
    assert.deepEqual([Object.keys(t.ready[1].arrived), t.ready[1].ready], [['B'], null]);
    denied(w, () => w.ev('a', 'ready', 1, { field: 'arrived', value: true }).res, 'BAD_REQUEST');
    denied(w, () => w.ev('capA', 'ready', 1, { field: 'x', value: true }).res, 'BAD_REQUEST');
    denied(w, () => w.ev('capA', 'ready', 1, { field: 'ready', value: 'yes' }).res, 'BAD_REQUEST');
    assert.deepEqual(t.log, []);
  });
  test('格式驗證', () => {
    const w = world();
    const good = { eventId: 'ok1', run: w.track().run, kind: 'handoff', count: 0, deviceAt: w.iso(), sentAt: w.iso() };
    for (const change of [{ eventId: '../x' }, { eventId: 'x'.repeat(65) }, { run: '=1' }, { kind: 'nope' }, { count: 31 }, { count: -1 }, { count: 1.5 }, { deviceAt: 'now' }, { sentAt: null }, { car: 'C' }, { kind: 'fix' }, { kind: 'undo' }]) {
      denied(w, () => w.call('a', 'checkIn', { ...good, ...change }), 'BAD_REQUEST');
    }
  });
  test('fix：admin 採用時間清掉衝突；作廢後可重新回報', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0, { at: w.iso(-30 * MIN) }).res);
    ok(w.ev('capB', 'handoff', 0, { at: w.iso(-20 * MIN) }).res);
    const chosen = w.iso(-20 * MIN);
    let t = ok(w.ev('a', 'fix', 0, { at: chosen }).res);
    assert.deepEqual([t.conflicts, t.handoffs[0].at, t.handoffs[0].fixed], [[], chosen, true]);
    t = ok(w.ev('a', 'fix', 0, { at: null }).res);
    assert.deepEqual([t.log, t.handoffs], [[], []]);
    assert.equal(ok(w.ev('capB', 'handoff', 0).res).outcome, 'accepted');
  });
});

describe('undo 的三個限制', () => {
  const setup = () => {
    const w = world();
    const e = w.ev('capA', 'handoff', 0);
    ok(e.res);
    return { w, e, undo: (who, extra = {}, count = 0, ref = e.params.eventId) => w.ev(who, 'undo', count, { refId: ref, ...extra }).res };
  };
  test('本人 30 秒內可復原，原紀錄保留', () => {
    const { w, undo } = setup();
    w.advance(30000);
    assert.deepEqual(ok(undo('capA')).log, []);
    assert.equal(w.b.table('TrackEvents').length, 2);
  });
  test('另一位車長不可復原別人的回報', () => {
    const { w, undo } = setup();
    denied(w, () => undo('capB'), 'FORBIDDEN');
  });
  test('超過 35 秒不可；admin 不受限', () => {
    const { w, undo } = setup();
    w.advance(36000);
    denied(w, () => undo('capA'), 'BAD_REQUEST');
    assert.deepEqual(ok(undo('a')).log, []);
  });
  test('按下時在 30 秒內、離線到很晚才送出仍可復原', () => {
    const { w, e, undo } = setup();
    w.advance(20 * MIN);
    assert.deepEqual(ok(undo('capA', { deviceAt: new Date(Date.parse(e.params.deviceAt) + 10000).toISOString() })).log, []);
  });
  test('下一棒已交接不可復原（admin 也一樣要先處理下一棒）', () => {
    const { w, undo } = setup();
    ok(w.ev('capB', 'handoff', 1).res);
    denied(w, () => undo('capA'), 'BAD_REQUEST');
  });
  test('refId 不存在或 count 不符 → BAD_REQUEST', () => {
    const { w, undo } = setup();
    denied(w, () => undo('a', {}, 0, 'nothing'), 'BAD_REQUEST');
    denied(w, () => undo('a', {}, 1), 'BAD_REQUEST');
  });
});

describe('racePlan 凍結與 resetTrack', () => {
  test('第 1 棒出發時凍結；之後改配速不變；復原出發後清掉，重新出發重寫', () => {
    const w = world();
    assert.equal(w.track().plan, null);
    const e = w.ev('capA', 'handoff', 0);
    let t = ok(e.res);
    assert.equal(t.plan.legs.length, 30);
    assert.deepEqual(t.plan.legs[10], [7, 10, 20, 6]);
    ok(w.save('a', { slots: [{ slot: 'A', paceMinPerKm: 8 }] }));
    assert.deepEqual(w.track().plan.legs[10], [7, 10, 20, 6]);
    t = ok(w.ev('capA', 'undo', 0, { refId: e.params.eventId }).res);
    assert.equal(t.plan, null);
    t = ok(w.ev('capA', 'handoff', 0).res);
    assert.equal(t.plan.legs[10][3], 8);
  });
  test('換場次：舊事件保留但不計入；舊場次的離線事件回 stale', () => {
    const w = world({ startOffset: 10 * 24 * 3600e3 });
    const old = w.track().run;
    ok(w.ev('capA', 'handoff', 0).res);
    // 目前場次已有交棒：即使不在比賽時段也要確認（審查 12）
    denied(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
    const t = ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    assert.notEqual(t.run, old);
    assert.deepEqual([t.log, t.handoffs, t.plan], [[], [], null]);
    const stale = w.ev('capA', 'handoff', 1, { run: old });
    assert.equal(ok(stale.res).outcome, 'stale');
    assert.deepEqual(w.track().log, []);
    assert.equal(w.b.table('TrackEvents').length, 2);
    assert.ok(ok(w.call('a', 'listRelayLog')).entries.some((x) => x.action === 'resetTrack'));
  });
  for (const [label, offset, needed] of [['起跑前 1 小時', 3600e3, true], ['起跑後 35 小時', -35 * 3600e3, true], ['起跑前 3 小時', 3 * 3600e3, false], ['起跑後 37 小時', -37 * 3600e3, false]]) {
    test(`resetTrack ${label}：${needed ? '需要' : '不需要'}確認字串`, () => {
      const w = world({ startOffset: offset });
      if (!needed) { ok(w.call('a', 'resetTrack')); return; }
      denied(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
      denied(w, () => w.call('a', 'resetTrack', { confirm: 'yes' }), 'BAD_REQUEST');
      ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    });
  }
  test('只有 admin 可換場次', () => {
    const w = world();
    for (const who of ['g', 'm1', 'capA']) denied(w, () => w.call(who, 'resetTrack', { confirm: '清除' }), 'FORBIDDEN');
  });
});

describe('修改紀錄與隱私', () => {
  test('誰、何時、改了什麼；只有 admin 讀得到；新的在前、limit 上限 200', () => {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 3, distanceKm: 7.4 }], config: { round2: 1.2 } }));
    const { entries } = ok(w.call('a', 'listRelayLog', { limit: 2 }));
    assert.equal(entries.length, 2);
    const all = ok(w.call('a', 'listRelayLog', { limit: 200 })).entries;
    const hit = all.find((e) => e.field === 'distanceKm' && e.target === '第 3 棒' && e.newValue === '7.4');
    assert.deepEqual([hit.action, hit.oldValue], ['saveLegs', '7']);
    assert.ok(!Number.isNaN(Date.parse(hit.at)));
    assert.ok(all.some((e) => e.field === 'round2'));
    assert.ok(Date.parse(all[0].at) >= Date.parse(all.at(-1).at));
    for (const who of ['g', 'm1', 'capA']) assert.equal(code(w.call(who, 'listRelayLog')), 'FORBIDDEN');
    for (const limit of [0, 201, 1.5, '5']) assert.equal(code(w.call('a', 'listRelayLog', { limit })), 'BAD_REQUEST');
  });
  test('非 admin 的任何棒次回應都不含 email 與 Google 姓名（listRelayLog 連 admin 也不含）', () => {
    const w = world();
    ok(w.call('m1', 'setShareLink', { url: MAP }));
    ok(w.ev('capA', 'handoff', 0).res);
    ok(w.ev('capB', 'handoff', 0, { at: w.iso(-10 * MIN) }).res);
    const LEAK = /@example\.com|GNAME|Admin Person/;
    const responses = [];
    const push = (label, r) => responses.push([label, JSON.stringify(r)]);
    for (const who of ['g', 'm1', 'capA']) {
      push(`getLegs ${who}`, w.call(who, 'getLegs'));
      push(`getTrack ${who}`, w.call(who, 'getTrack'));
      push(`setPace ${who}`, w.call(who, 'setPace', { slot: 'B', paceMinPerKm: 6.1, expected: 9 }));
      push(`saveLegs ${who}`, w.save(who, { legs: [{ leg: 1, distanceKm: 1 }] }));
      push(`applyCalibration ${who}`, w.call(who, 'applyCalibration', { runner: '隊員甲', afterLeg: 1, paceMinPerKm: 7, expected: [] }));
      push(`listRelayLog ${who}`, w.call(who, 'listRelayLog'));
      push(`checkIn ${who}`, w.ev(who, 'delay', 0, { delayMin: 1 }).res);
    }
    push('listRelayLog admin', w.call('a', 'listRelayLog'));
    push('getLegs admin', w.call('a', 'getLegs'));
    push('getTrack admin', w.call('a', 'getTrack'));
    for (const [label, text] of responses) assert.doesNotMatch(text, LEAK, label);
    // 試算表中的車長存的是 email，但回應只給暱稱
    assert.match(String(w.b.table('Settings').find((r) => r.key === 'captains').value), /capa@example\.com/);
  });
  test('改暱稱同步 Slots 與 Legs，且不清掉 v2 欄位', () => {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 2, runner: '隊員甲' }] }));
    ok(w.call('a', 'setUser', { email: w.emails.m1, status: 'approved', role: 'member', nickname: '阿甲' }));
    const d = w.legs();
    assert.deepEqual([d.slots[0].runner, d.legs[0].runner, d.legs[1].runner], ['阿甲', '阿甲', '阿甲']);
    assert.deepEqual(d.legs.map((l) => [l.ascentM, l.mapUrl, l.end]), Array(30).fill([10, MAP, '23.1, 121.1']));
  });
});

describe('設定被手改壞時退回預設，不丟錯', () => {
  const BAD = ['not json', '[]', '{"A":"x"}', 'null', '{"legs":[1]}', '{"round2":99,"cutoffs":[1],"finishCutoffAt":5}', '=1'];
  for (const key of ['relayConfig', 'captains', 'racePlan', 'trackRun', 'routeUnlockUntil', 'trackLog', 'shareLinks']) {
    test(key, () => {
      const w = world();
      ok(w.ev('a', 'handoff', 0).res);
      for (const bad of BAD) {
        const row = w.b.sheet('Settings').rows.find((r) => r && r[0] === key);
        if (row) row[1] = bad; else w.b.sheet('Settings').rows.push([key, bad]);
        const legs = w.legs('m1');
        assert.equal(code(w.call('m1', 'getTrack')), 'OK', bad);
        assert.ok(legs.config.round2 >= 1 && legs.config.round2 <= 2, bad);
        assert.equal(code(w.ev('a', 'delay', 0, { delayMin: 1 }).res), 'OK', `${key} ${bad}`);
      }
    });
  }
});

describe('投影寫入失敗', () => {
  test('事件已寫入、trackLog 更新失敗：重送得到 replayed 並補正', () => {
    const w = world();
    const params = { eventId: 'p1', run: w.track().run, kind: 'handoff', count: 0, deviceAt: w.iso(), sentAt: w.iso() };
    let fail = true;
    w.b.state.onWrite = (op, sheet) => { if (fail && sheet === 'Settings') { fail = false; throw new Error('boom'); } };
    assert.equal(code(w.call('capA', 'checkIn', params)), 'INTERNAL');
    w.b.state.onWrite = null;
    const r = ok(w.call('capA', 'checkIn', params));
    assert.equal(r.outcome, 'replayed');
    assert.equal(r.log.length, 1);
    assert.ok(r.plan);
    assert.equal(w.b.table('TrackEvents').length, 1);
  });
});
