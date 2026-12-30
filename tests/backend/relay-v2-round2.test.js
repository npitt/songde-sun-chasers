'use strict';
// 第一輪審查與缺陷修正的後端回歸測試。編號對應審查報告的問題號。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const { createBackend, GS_DIR } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const ok = (r) => { assert.equal(code(r), 'OK', JSON.stringify(r.error)); return r.data; };
const MIN = 60000;

/** 隊員甲＝棒位 A；隊員乙＝A 車車長；隊員丙＝B 車車長；隊員丁＝替補。legacy：先以舊版後端建立資料。 */
function world({ legacy = false, omitUpgrade = false } = {}) {
  const b = createBackend(legacy ? { setup: false } : {});
  if (legacy) { b.deploy('v1'); b.context.setup(); }
  const w = { b };
  const people = { m1: '隊員甲', capA: '隊員乙', capB: '隊員丙', m2: '隊員丁' };
  b.admin();
  for (const [key, name] of Object.entries(people)) b.user(`${key.toLowerCase()}@example.com`, 'member', { nickname: name });
  w.now = () => Date.now() + b.state.offset;
  w.iso = (offset = 0) => new Date(w.now() + offset).toISOString();
  w.call = (who, action, params) => b.call(action, who === 'a' ? b.admin() : b.token(`${who.toLowerCase()}@example.com`), params);
  w.legs = () => ok(w.call('a', 'getLegs'));
  w.track = (who = 'a') => ok(w.call(who, 'getTrack'));
  w.save = (who, patch) => w.call(who, 'saveLegs', { version: w.legs().version, slots: [], ...patch });
  w.advance = (ms) => b.advance(ms);
  let n = 0;
  w.ev = (who, kind, count, extra = {}) => {
    n += 1;
    const params = { eventId: `ev-${n}`, run: w.track().run, kind, count, deviceAt: w.iso(), sentAt: w.iso(), ...extra };
    return { params, res: w.call(who, 'checkIn', params) };
  };
  w.old = (who, params) => w.call(who, 'checkIn', params); // 舊格式
  w.configure = () => ok(w.save('a', {
    slots: [{ slot: 'A', runner: '隊員甲' }, { slot: 'B', runner: '隊員乙' }, { slot: 'F', runner: '隊員丙' }],
    captains: { A: ['隊員乙'], B: ['隊員丙'] },
    ...(w.legs().legs && w.track().log.length ? {} : { startTime: w.iso() }), // 起跑後改出發時間需另行確認
  }));
  if (!legacy && !omitUpgrade) w.configure();
  return w;
}
const events = (w) => (w.b.sheet('TrackEvents') ? w.b.table('TrackEvents') : []);
const setting = (w, key) => String(w.b.table('Settings').find((r) => r.key === key)?.value ?? '');
const dump = (w) => JSON.stringify(w.b.state.spreadsheets.get(w.b.state.props.get('SPREADSHEET_ID')).sheets.map((s) => [s.name, s.rows]));
const untouched = (w, fn, expected) => {
  const before = dump(w);
  assert.equal(code(fn()), expected);
  assert.equal(dump(w), before, '被拒絕的請求不可寫入');
};

describe('審查 2／缺陷 3：版本切換空檔，舊後端（main 版 .gs）又打卡', () => {
  /** 舊版打兩筆 → 升級 → 指定車長 → 切回舊版（尚未建立新部署）。 */
  function gap() {
    const w = world({ legacy: true });
    ok(w.old('m1', { count: 0 }));
    w.advance(40 * MIN);
    ok(w.old('m1', { count: 1 }));
    w.b.deploy('v2');
    w.b.context.upgradeRelayV2();
    w.configure();
    w.b.deploy('v1');
    w.advance(40 * MIN);
    return w;
  }
  const CASES = {
    新增兩筆: (w) => { ok(w.old('m1', { count: 2 })); w.advance(40 * MIN); ok(w.old('m1', { count: 3 })); },
    復原一筆: (w) => { ok(w.old('m1', { count: 2, undo: true })); },
    復原後以不同時間重按: (w) => { ok(w.old('m1', { count: 2, undo: true })); ok(w.old('m1', { count: 1 })); },
    復原兩筆再重按三筆: (w) => {
      ok(w.old('m1', { count: 2, undo: true })); ok(w.old('m1', { count: 1, undo: true }));
      for (let n = 0; n < 3; n += 1) { ok(w.old('m1', { count: n })); w.advance(20 * MIN); }
    },
  };
  const NEXT = {
    就緒勾選: (w) => w.ev('capA', 'ready', 1, { field: 'ready', value: true }).res,
    延誤: (w) => w.ev('a', 'delay', 0, { delayMin: 1 }).res,
  };
  for (const [name, act] of Object.entries(CASES)) {
    for (const [next, first] of Object.entries(NEXT)) {
      test(`${name} → 新後端第一個動作是${next}：先匯入，不蓋掉舊版紀錄`, () => {
        const w = gap();
        act(w);
        const expected = JSON.parse(setting(w, 'trackLog'));
        w.b.deploy('v2');
        const before = dump(w);
        assert.deepEqual(w.track().log, expected, '讀取就看得到舊版紀錄');
        assert.equal(dump(w), before, '讀取不寫入');
        ok(first(w));
        assert.deepEqual(w.track().log, expected);
        assert.deepEqual(JSON.parse(setting(w, 'trackLog')), expected);
        const rows = events(w).length;
        w.b.context.upgradeRelayV2(); // 之後再跑一次升級也不會重複
        assert.equal(events(w).length, rows);
        assert.deepEqual(w.track().log, expected);
      });
    }
    test(`${name} → 改跑第二次 upgradeRelayV2()：同樣補入`, () => {
      const w = gap();
      act(w);
      const expected = JSON.parse(setting(w, 'trackLog'));
      w.b.deploy('v2');
      w.b.context.upgradeRelayV2();
      assert.deepEqual(w.track().log, expected);
    });
  }
  test('換場次前先匯入：舊版紀錄留在舊場次備查，且需要確認字串', () => {
    const w = gap();
    ok(w.old('m1', { count: 2 }));
    const at = JSON.parse(setting(w, 'trackLog'))[2];
    w.b.deploy('v2');
    untouched(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    assert.deepEqual(w.track().log, []);
    assert.ok(events(w).some((e) => e.kind === 'handoff' && e.at === at));
  });
  test('比賽中退版數小時再切回：舊版記的每一筆都保留，之後照常交棒', () => {
    const w = world({ legacy: true });
    w.b.deploy('v2');
    w.b.context.upgradeRelayV2();
    w.configure();
    for (let n = 0; n < 3; n += 1) { ok(w.ev('capA', 'handoff', n).res); w.advance(40 * MIN); }
    ok(w.ev('capA', 'delay', 2, { delayMin: 4, reason: '塞車' }).res);
    w.b.deploy('v1');
    for (let n = 3; n < 8; n += 1) { ok(w.old('m1', { count: n })); w.advance(45 * MIN); }
    const expected = JSON.parse(setting(w, 'trackLog'));
    w.b.deploy('v2');
    const r = ok(w.ev('capB', 'handoff', 8).res);
    assert.equal(r.outcome, 'accepted');
    assert.deepEqual(r.log.slice(0, 8), expected);
    assert.equal(r.log.length, 9);
    assert.equal(r.handoffs[2].delayMin, 4);
  });
  test('無法判定（中間被手改、後面相同）：打卡回 NOT_READY 且說明怎麼解除；只有帶確認字串的清除可以繞過', () => {
    const w = world();
    for (let n = 0; n < 4; n += 1) { ok(w.ev('capA', 'handoff', n).res); w.advance(40 * MIN); }
    const log = JSON.parse(setting(w, 'trackLog'));
    log[1] = new Date(Date.parse(log[1]) + 5 * MIN).toISOString();
    const tampered = JSON.stringify(log);
    w.b.setSetting('trackLog', tampered);
    for (const act of [
      () => w.ev('capA', 'handoff', 4).res, () => w.ev('a', 'ready', 1, { field: 'ready', value: true }).res,
      () => w.ev('a', 'fix', 1, { at: null }).res, () => w.old('a', { count: 4 }),
    ]) {
      untouched(w, act, 'NOT_READY');
      assert.match(act().error.message, /trackSynced.*清除全部紀錄/s, '訊息要說明解除方法');
    }
    untouched(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
    untouched(w, () => w.call('a', 'resetTrack', { confirm: '清' }), 'BAD_REQUEST');
    untouched(w, () => w.call('capA', 'resetTrack', { confirm: '清除' }), 'FORBIDDEN');
    assert.throws(() => w.b.context.upgradeRelayV2(), /第 2 筆/);
    const oldRun = w.track().run;
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    assert.notEqual(w.track().run, oldRun);
    assert.deepEqual(w.track().log, []);
    const entry = ok(w.call('a', 'listRelayLog')).entries.find((e) => e.field === 'trackLog');
    assert.equal(entry.oldValue, tampered, '原 trackLog 留在修改紀錄');
    ok(w.ev('capA', 'handoff', 0).res);
    assert.equal(w.track().log.length, 1);
    w.b.context.upgradeRelayV2();
  });
});

describe('審查 3：補登時間必須在前後兩個有效交接之間', () => {
  /** 第 0、1、2、3、5、6 次交接有紀錄（各間隔 40 分），第 4 次漏報。 */
  function gapWorld() {
    const w = world();
    const at = {};
    for (let n = 0; n < 7; n += 1) {
      if (n !== 4) { ok(w.ev('capA', 'handoff', n).res); at[n] = w.track().handoffs.at(-1).at; }
      w.advance(40 * MIN);
    }
    return { w, at, t: (n, offset = 0) => new Date(Date.parse(at[n]) + offset).toISOString() };
  }
  for (const [name, pick] of Object.entries({ 預設現在: (g) => g.w.iso(), 晚於下一次: (g) => g.t(5, 1000), 早於前一次: (g) => g.t(3, -1000) })) {
    test(`新格式補登（${name}）→ BAD_REQUEST 且不寫入事件`, () => {
      const g = gapWorld();
      for (const who of ['capA', 'a']) untouched(g.w, () => g.w.ev(who, 'handoff', 4, { at: pick(g) }).res, 'BAD_REQUEST');
      assert.equal(g.w.track().conflicts.length, 0);
    });
  }
  test('範圍內與邊界值可補登，其他交接不受影響', () => {
    for (const pick of [(g) => g.t(3), (g) => g.t(5), (g) => g.t(3, 20 * MIN)]) {
      const g = gapWorld();
      const r = ok(g.w.ev('capA', 'handoff', 4, { at: pick(g) }).res);
      assert.deepEqual([r.missing, r.conflicts, r.log.length], [[], [], 7]);
    }
  });
  test('舊格式補登同樣受限（main 版前端的補登）', () => {
    const g = gapWorld();
    untouched(g.w, () => g.w.old('capA', { count: 4, at: g.w.iso() }), 'BAD_REQUEST');
    untouched(g.w, () => g.w.old('capA', { count: 4, at: g.t(3, -MIN) }), 'BAD_REQUEST');
    ok(g.w.old('capA', { count: 4, at: g.t(3, 10 * MIN) }));
    assert.equal(g.w.track().log.length, 7);
  });
  test('尾端補登不可早於前一次', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0).res);
    w.advance(40 * MIN);
    untouched(w, () => w.ev('capA', 'handoff', 1, { at: w.iso(-41 * MIN) }).res, 'BAD_REQUEST');
    ok(w.ev('capA', 'handoff', 1, { at: w.iso(-10 * MIN) }).res);
  });
});

describe('審查 5／缺陷 1：復原', () => {
  test('沒被採用的回報可在下一棒已交接後由本人復原；採用中的那筆不可', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0, { at: w.iso(-60 * MIN) }).res);
    const good = w.ev('capB', 'handoff', 1, { at: w.iso(-30 * MIN) });
    ok(good.res);
    ok(w.ev('capB', 'handoff', 2, { at: w.iso(-5 * MIN) }).res);
    const wrong = w.ev('capA', 'handoff', 1);
    assert.equal(ok(wrong.res).outcome, 'conflict');
    const r = ok(w.ev('capA', 'undo', 1, { refId: wrong.params.eventId, deviceAt: wrong.params.deviceAt }).res);
    assert.deepEqual([r.conflicts.length, r.log.length], [0, 3]);
    untouched(w, () => w.ev('capB', 'undo', 1, { refId: good.params.eventId, deviceAt: good.params.deviceAt }).res, 'BAD_REQUEST');
  });
  test('車長舊格式復原自己單獨回報的最後一筆：可以', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0).res);
    assert.deepEqual(ok(w.old('capA', { count: 1, undo: true })).log, []);
  });
  test('車長舊格式復原兩車都有回報的交接 → FORBIDDEN；admin 可以', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0, { at: w.iso(-30 * MIN) }).res);
    ok(w.ev('capB', 'handoff', 0, { at: w.iso(-20 * MIN) }).res);
    for (const who of ['capA', 'capB']) untouched(w, () => w.old(who, { count: 1, undo: true }), 'FORBIDDEN');
    assert.equal(w.track().conflicts.length, 1);
    ok(w.old('a', { count: 1, undo: true }));
  });
  test('車長舊格式復原隊長裁決過的交接 → FORBIDDEN', () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0, { at: w.iso(-30 * MIN) }).res);
    ok(w.ev('a', 'fix', 0, { at: w.iso(-25 * MIN) }).res);
    untouched(w, () => w.old('capA', { count: 1, undo: true }), 'FORBIDDEN');
    assert.equal(w.track().handoffs[0].fixed, true);
  });
});

describe('審查 11：時鐘校正只在 |收到 − sentAt| > 120 秒', () => {
  const run = (w, extra) => ok(w.ev('capA', 'handoff', 0, extra).res).handoffs[0].at;
  for (const [delta, corrected] of [[32, false], [115, false], [-115, false], [125, true], [-125, true], [3600, true]]) {
    test(`裝置時鐘（或延遲）差 ${delta} 秒：${corrected ? '校正' : '照用 deviceAt'}`, () => {
      const w = world();
      // 裝置在實際時間 10 分鐘前按下；裝置時鐘慢 delta 秒
      const deviceAt = w.iso(-10 * MIN - delta * 1000);
      const at = Date.parse(run(w, { deviceAt, sentAt: w.iso(-delta * 1000) }));
      const want = corrected ? w.now() - 10 * MIN : Date.parse(deviceAt);
      assert.ok(Math.abs(at - want) < 2000, `${(at - want) / 1000}`);
    });
  }
  test('結果不晚於伺服器現在（未超過門檻的快時鐘也一樣）', () => {
    const w = world();
    const at = Date.parse(run(w, { deviceAt: w.iso(100000), sentAt: w.iso(100000) }));
    assert.ok(at <= w.now() + 100);
  });
  test('補登不校正', () => {
    const w = world();
    const chosen = w.iso(-20 * MIN);
    assert.equal(run(w, { at: chosen, deviceAt: w.iso(3600e3), sentAt: w.iso(3600e3) }), chosen);
  });
  test('在鎖外等了 200 秒不算時鐘偏差', () => {
    const w = world();
    const params = { eventId: 'slow', run: w.track().run, kind: 'handoff', count: 0, deviceAt: w.iso(-3000), sentAt: w.iso() };
    const token = w.b.token('capa@example.com');
    w.b.state.beforeLock = () => { w.b.state.offset += 200000; };
    const r = ok(w.b.call('checkIn', token, params));
    assert.equal(r.handoffs[0].at, params.deviceAt);
  });
});

describe('審查 12、缺陷 2', () => {
  test('沒有設定起跑時間時，只要有交棒就要確認字串；沒有交棒則不用', () => {
    const w = world();
    ok(w.save('a', { startTime: null }));
    ok(w.call('a', 'resetTrack'));
    ok(w.ev('capA', 'handoff', 0).res);
    untouched(w, () => w.call('a', 'resetTrack'), 'BAD_REQUEST');
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    ok(w.call('a', 'resetTrack'));
  });
  test('起跑後改 startTime 需 fixStarted', () => {
    const w = world();
    ok(w.save('a', { startTime: w.iso(10 * MIN) }));
    ok(w.ev('capA', 'handoff', 0).res);
    const next = w.iso(-MIN);
    untouched(w, () => w.save('a', { startTime: next }), 'LOCKED');
    untouched(w, () => w.save('a', { startTime: null }), 'LOCKED');
    ok(w.save('a', { startTime: w.legs().startTime })); // 沒改不受限
    ok(w.save('a', { startTime: next, fixStarted: true }));
    assert.equal(w.legs().startTime, next);
  });
});

describe('審查 15：延誤跟著有效交棒', () => {
  const delayed = () => {
    const w = world();
    ok(w.ev('capA', 'handoff', 0).res);
    w.advance(40 * MIN);
    const e = w.ev('capA', 'handoff', 1);
    ok(e.res);
    ok(w.ev('capA', 'delay', 1, { delayMin: 9, reason: '塞車' }).res);
    return { w, e };
  };
  const at1 = (w) => { const h = w.track().handoffs[1]; return [h.delayMin, h.reason]; };
  test('復原後重新交棒不沿用', () => {
    const { w, e } = delayed();
    ok(w.ev('capA', 'undo', 1, { refId: e.params.eventId }).res);
    ok(w.ev('capA', 'handoff', 1).res);
    assert.deepEqual(at1(w), [0, '']);
  });
  test('另一車遞補不沿用', () => {
    const { w, e } = delayed();
    ok(w.ev('capB', 'handoff', 1).res);
    ok(w.ev('a', 'undo', 1, { refId: e.params.eventId }).res);
    assert.deepEqual(at1(w), [0, '']);
  });
  test('fix 作廢後重新回報不沿用；fix 採用時間保留', () => {
    const { w } = delayed();
    ok(w.ev('a', 'fix', 1, { at: w.iso(-1000) }).res);
    assert.deepEqual(at1(w), [9, '塞車']);
    ok(w.ev('a', 'fix', 1, { at: null }).res);
    ok(w.ev('capA', 'handoff', 1).res);
    assert.deepEqual(at1(w), [0, '']);
  });
  test('復原沒被採用的回報：延誤保留', () => {
    const { w } = delayed();
    w.advance(5 * MIN);
    const other = w.ev('capB', 'handoff', 1);
    ok(other.res);
    ok(w.ev('capB', 'undo', 1, { refId: other.params.eventId }).res);
    assert.deepEqual(at1(w), [9, '塞車']);
  });
});

describe('admin fix 的 warning', () => {
  function three() {
    const w = world();
    for (const [n, m] of [[0, 90], [1, 60], [2, 30]]) ok(w.ev('capA', 'handoff', n, { at: w.iso(-m * MIN) }).res);
    return w;
  }
  test('造成順序衝突（早於前一次、晚於後一次）→ 帶 warning 字串，事件仍存下', () => {
    for (const offset of [-100, -10]) {
      const w = three();
      const r = ok(w.ev('a', 'fix', 1, { at: w.iso(offset * MIN) }).res);
      assert.equal(typeof r.warning, 'string');
      assert.ok(r.warning.length > 5);
      assert.equal(r.outcome, 'conflict');
      assert.equal(events(w).length, 4);
    }
  });
  test('其他情況沒有 warning 欄位', () => {
    const w = three();
    assert.ok(!('warning' in ok(w.ev('a', 'fix', 1, { at: w.iso(-50 * MIN) }).res)));
    assert.ok(!('warning' in ok(w.ev('a', 'fix', 2, { at: null }).res)));
    assert.ok(!('warning' in ok(w.ev('capB', 'handoff', 1, { at: w.iso(-61 * MIN + 2 * MIN * 3) }).res)));
    assert.ok(!('warning' in w.track()));
  });
});

describe('隊員配速', () => {
  /** 第 11 棒換給隊員丁；第 21 棒由 admin 指定配速 8。 */
  function swapped() {
    const w = world();
    ok(w.save('a', { legs: [{ leg: 11, runner: '隊員丁' }, { leg: 21, paceMinPerKm: 8 }] }));
    return w;
  }
  const paces = (w) => [1, 11, 21].map((n) => w.legs().legs[n - 1].paceMinPerKm);
  // 裁定：已換人且配速原本空白的棒次跟著棒位走（儲存格維持空白）；隊長個別指定的不變。
  const cell = (w, leg) => String(w.b.sheet('Legs').rows[leg][5] ?? '');
  test('setPace（非 admin）：換人且空白的棒次維持空白、跟著棒位；changed 不含它；admin 指定的不變', () => {
    const w = swapped();
    assert.equal(cell(w, 11), '');
    const r = ok(w.call('m1', 'setPace', { slot: 'A', paceMinPerKm: 7, expected: 6, overwrite: true }));
    assert.deepEqual(r.changed, [1]);
    assert.equal(cell(w, 11), '', '不可寫入舊值');
    assert.deepEqual(paces(w), [7, 7, 8]);
    ok(w.save('a', { slots: [{ slot: 'A', paceMinPerKm: 9 }] }));
    assert.deepEqual(paces(w), [9, 9, 8], '之後隊長改棒位仍跟著');
    ok(w.save('a', { legs: [{ leg: 11, runner: '' }] }));
    assert.deepEqual(paces(w), [9, 9, 8], '撤銷換人後也沒有殘留舊值');
  });
  test('saveLegs 棒位配速帶 overwrite（非 admin）同樣忽略', () => {
    const w = swapped();
    ok(w.save('m1', { slots: [{ slot: 'A', paceMinPerKm: 7, overwrite: true }] }));
    assert.equal(cell(w, 11), '');
    assert.deepEqual(paces(w), [7, 7, 8]);
  });
  test('換人且有個別配速的棒次不受隊員改棒位影響', () => {
    const w = swapped();
    ok(w.save('a', { legs: [{ leg: 11, paceMinPerKm: 5.5 }] }));
    ok(w.call('m1', 'setPace', { slot: 'A', paceMinPerKm: 7, expected: 6 }));
    assert.deepEqual(paces(w), [7, 5.5, 8]);
  });
  test('已開始的空白棒次仍固定住舊值（不因棒位改變）', () => {
    const w = swapped();
    ok(w.ev('capA', 'handoff', 0).res);
    ok(w.call('m1', 'setPace', { slot: 'A', paceMinPerKm: 7, expected: 6 }));
    assert.deepEqual(paces(w), [6, 7, 8]);
  });
  test('admin 的 overwrite 仍可覆蓋', () => {
    const w = swapped();
    ok(w.save('a', { slots: [{ slot: 'A', paceMinPerKm: 7, overwrite: true }] }));
    assert.deepEqual(paces(w), [7, 7, 7]);
  });
  test('單棒配速只限生效跑者本人：原定跑者改已換人的棒次 FORBIDDEN，替補者可改代跑的那棒', () => {
    const w = swapped();
    untouched(w, () => w.save('m1', { legs: [{ leg: 11, paceMinPerKm: 5 }] }), 'FORBIDDEN');
    untouched(w, () => w.save('m2', { legs: [{ leg: 1, paceMinPerKm: 5 }] }), 'FORBIDDEN');
    ok(w.save('m2', { legs: [{ leg: 11, paceMinPerKm: 5 }] }));
    ok(w.save('m1', { legs: [{ leg: 21, paceMinPerKm: 7.5 }] }));
    assert.deepEqual(paces(w), [6, 5, 7.5]);
  });
  test('已開始的棒次回 LOCKED', () => {
    const w = swapped();
    ok(w.ev('capA', 'handoff', 0).res);
    untouched(w, () => w.save('m1', { legs: [{ leg: 1, paceMinPerKm: 5 }] }), 'LOCKED');
    ok(w.save('m2', { legs: [{ leg: 11, paceMinPerKm: 5 }] }));
  });
});

describe('審查 9：setPace 中途失敗後重試', () => {
  test('任一寫入步驟失敗再重試，棒位與三棒一致', () => {
    const count = world();
    let total = 0;
    count.b.state.onWrite = () => { total += 1; };
    ok(count.call('a', 'setPace', { slot: 'A', paceMinPerKm: 7, expected: 6 }));
    assert.ok(total >= 3);
    for (let k = 1; k <= total; k += 1) {
      const w = world();
      let n = 0;
      let where = '';
      w.b.state.onWrite = (op, sheet) => { n += 1; if (n === k) { where = sheet; throw new Error('injected'); } };
      assert.equal(code(w.call('a', 'setPace', { slot: 'A', paceMinPerKm: 7, expected: 6 })), 'INTERNAL', `步驟 ${k}`);
      w.b.state.onWrite = null;
      ok(w.call('a', 'setPace', { slot: 'A', paceMinPerKm: 7, expected: 6 }));
      const d = w.legs();
      assert.deepEqual([d.slots[0].paceMinPerKm, ...[1, 11, 21].map((l) => d.legs[l - 1].paceMinPerKm)], [7, 7, 7, 7], `步驟 ${k} ${where}`);
    }
  });
});

describe('審查 7：部署時漏貼檔案', () => {
  const files = fs.readdirSync(GS_DIR).filter((f) => f.endsWith('.gs') && f !== 'Upgrade.gs').sort();
  test('目前的 .gs 清單', () => assert.ok(files.length >= 12, files.join()));
  for (const file of files) {
    test(`漏了 ${file}：preview 與 upgrade 丟出列出缺少項目的錯誤，零寫入`, () => {
      const w = world({ legacy: true });
      w.b.deploy('v2', { omit: [file] });
      const before = dump(w);
      let writes = 0;
      w.b.state.onWrite = () => { writes += 1; };
      for (const fn of ['previewRelayV2', 'upgradeRelayV2']) {
        assert.throws(() => w.b.context[fn](), (e) => e.message.includes(file), `${fn} 應指出 ${file}`);
      }
      assert.equal(writes, 0);
      assert.equal(dump(w), before);
    });
  }
  test('檔案齊全時正常升級', () => {
    const w = world({ legacy: true });
    w.b.deploy('v2');
    w.b.context.upgradeRelayV2();
    assert.equal(w.legs().schema, 2);
  });
});

describe('審查 8、13、14：預檢', () => {
  const cell = (w, leg, column, value) => { w.b.sheet('Legs').rows[leg][column] = value; };
  function v1() {
    const w = world({ legacy: true });
    w.b.deploy('v2');
    return w;
  }
  test('看不懂的距離、配速、車別逐項列出並停下', () => {
    const w = v1();
    cell(w, 3, 2, '約 8 km');
    cell(w, 7, 5, '6:30');
    cell(w, 9, 4, 'A車');
    const before = dump(w);
    for (const fn of ['previewRelayV2', 'upgradeRelayV2']) {
      assert.throws(() => w.b.context[fn](), (e) => ['第 3 棒', '約 8 km', '第 7 棒', '6:30', '第 9 棒', 'A車'].every((s) => e.message.includes(s)), fn);
    }
    assert.equal(dump(w), before);
  });
  test('空白棒次將顯示的棒位值列在預檢清單，原儲存格不改', () => {
    const w = v1();
    for (const leg of [1, 11]) { cell(w, leg, 3, '隊員甲'); cell(w, leg, 5, '7'); }
    const lines = [...w.b.context.previewRelayV2()];
    const line = lines.find((l) => l.includes('第 21 棒'));
    assert.ok(line && line.includes('隊員甲') && line.includes('7'), lines.join('\n'));
    w.b.context.upgradeRelayV2();
    assert.deepEqual([w.b.sheet('Legs').rows[21][3] || '', w.b.sheet('Legs').rows[21][5] || ''], ['', '']);
  });
  for (const name of ['Legs', 'Settings', 'Users']) {
    test(`setup()：${name} 標題列空白但有資料 → 停下且零寫入`, () => {
      const w = v1();
      w.b.sheet(name).rows[0] = [];
      const before = dump(w);
      assert.throws(() => w.b.context.setup(), new RegExp(name));
      assert.equal(dump(w), before);
    });
  }
});

describe('審查 10：mapUrl 前後端同一套規則', () => {
  const BYPASS = [
    'https://www.google.com/maps/../url?q=https://evil.example/', 'https://www.google.com/maps/%2e%2e/url?q=https://evil.example/',
    'https://www.google.com/maps/%2E%2E/url?q=x', 'https://www.google.com/maps/.%2e/url?q=x', 'https://maps.google.com/url?q=https://evil.example/',
    'https://maps.google.com/maps/../url?q=x', 'https://www.google.com/maps/url?q=x', 'https://www.google.com/maps%2f..%2furl?q=x',
    'https://www.google.com/maps/%5c..%5curl', 'https://www.google.com/maps\\..\\url?q=x', 'https://www.google.com/url?q=x',
    'https://www.google.com/search?q=maps', 'https://maps.google.com/../url', 'https://maps.app.goo.gl/a/../../x',
  ];
  const GOOD = [
    'https://maps.app.goo.gl/naZUQLsutuwUiesw6', 'https://www.google.com/maps', 'https://www.google.com/maps/',
    'https://www.google.com/maps/dir/?api=1&destination=23.1,121.2', 'https://www.google.com/maps/place/x/@23,121,17z',
    'https://maps.google.com/?q=23,121', 'https://maps.google.com/maps?q=1', 'https://maps.google.com',
  ];
  function corpus() {
    const list = [...BYPASS, ...GOOD];
    const schemes = ['https://', 'http://', 'HTTPS://', '//'];
    const hosts = ['maps.app.goo.gl', 'www.google.com', 'maps.google.com', 'google.com', 'maps.google.com.evil.example', 'u@maps.google.com', 'evil.example', 'www.google.com:443'];
    const paths = ['', '/', '/abc123', '/maps', '/maps/', '/mapsevil', '/maps/dir/1,2', '/url', '/maps/url', '/maps/..', '/maps/../url', '/maps/%2e%2e/url', '/%6d%61ps', '/maps//x'];
    const queries = ['', '?q=1', '?q=https://evil.example/', '?q=..', '#x', '?a=%2F'];
    for (const s of schemes) for (const h of hosts) for (const p of paths) for (const q of queries) list.push(s + h + p + q);
    let seed = 7;
    const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const bits = ['.', '..', '/', '\\', '?', '#', '%2e', '%2F', '@', ':', ' ', '"', '<', 'url', 'maps', 'a', '\n', '=', '&'];
    for (let i = 0; i < 1500; i += 1) {
      let tail = '';
      for (let k = rnd(6); k >= 0; k -= 1) tail += bits[rnd(bits.length)];
      const base = ['https://www.google.com/maps', 'https://maps.google.com', 'https://maps.app.goo.gl/x', 'https://www.google.com/'][rnd(4)];
      list.push(base + tail);
    }
    return list;
  }
  test('數千個字串：前後端判定完全一致；接受的網址經瀏覽器正規化後仍是 Google 地圖；繞過案例必拒', async () => {
    const { isMapUrl } = await import('../../docs/js/relay-calc.js');
    const server = createBackend().context.isMapUrl_;
    let accepted = 0;
    for (const url of corpus()) {
      const front = isMapUrl(url);
      assert.equal(server(url), front, JSON.stringify(url));
      if (!front) continue;
      accepted += 1;
      const u = new URL(url);
      assert.equal(u.protocol, 'https:', url);
      assert.equal(u.username + u.password + u.port, '', url);
      const fine = (u.hostname === 'maps.app.goo.gl' && u.pathname.length > 1)
        || (u.hostname === 'www.google.com' && /^\/maps(\/|$)/.test(u.pathname))
        || (u.hostname === 'maps.google.com' && /^\/(maps(\/|$))?/.test(u.pathname));
      assert.ok(fine && !/\/url(\/|$)/i.test(u.pathname), `${url} → ${u.href}`);
    }
    assert.ok(accepted > 50);
    for (const url of BYPASS) assert.equal(isMapUrl(url), false, url);
    for (const url of GOOD) assert.equal(isMapUrl(url), true, url);
  });
  test('API 拒絕繞過案例', () => {
    const w = world();
    for (const url of BYPASS) untouched(w, () => w.save('a', { legs: [{ leg: 1, mapUrl: url }] }), 'BAD_REQUEST');
  });
});
