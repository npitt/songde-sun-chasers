'use strict';
// 計算單元測試：依設計第 4 節與第 9 節裁定。一律用固定夾具（試算表原值，第 17 棒 8.5 km），
// 正式種子修正不影響這裡的數值。
const { test, describe, before } = require('node:test');
const assert = require('node:assert');
const original = require('../fixtures/relay-seed-original.json').legs;

let C;
before(async () => { C = await import('../../docs/js/relay-calc.js'); });

const START = '2027-04-10T08:00:00+08:00';
const T = (hhmmss, day = 10) => Date.parse(`2027-04-${day}T${hhmmss}+08:00`);
const sec = (ms) => Math.round(ms / 1000) * 1000;
const eqTime = (actual, hhmmss, day, label) => assert.equal(C.dateClock(actual, { seconds: true }), `04/${day || 10} ${hhmmss}`, label);
const slotName = (n) => `跑者${'ABCDEFGHIJ'[(n - 1) % 10]}`;
const legsOf = (over = {}) => original.map((l, i) => ({
  leg: i + 1, distanceKm: l.distanceKm, ascentM: l.ascentM, descentM: l.descentM, paceMinPerKm: 6,
  runner: slotName(i + 1), car: i % 10 < 5 ? 'A' : 'B', ...over[i + 1],
}));
const run = (scenario, extra = {}) => C.project({ legs: legsOf(), startTime: START, scenario, ...extra });
const view = (extra = {}, config = {}) => C.outlook({ legs: legsOf(), startTime: START, config, ...extra });
const handoffs = (...list) => list.map(([count, at, delayMin]) => ({ count, at: new Date(at).toISOString(), delayMin }));

describe('設計 4.9 數值範例', () => {
  test('1 試算表算法', () => {
    const p = run('sheet');
    eqTime(p.rows[0].end, '08:42:04');
    eqTime(p.rows[12].start, '16:43:44');
    eqTime(p.rows[12].end, '17:51:50');
    eqTime(p.finish, '06:24:18', 11);
    assert.equal(C.hms(p.total), '22:24:18');
    assert.equal(p.nightLegs, 18);
  });
  test('2 保守情境', () => {
    const p = run('conservative');
    eqTime(p.rows[1].start, '08:43:04');
    assert.ok(Math.abs(p.rows[12].factor - 1.0609) < 1e-9);
    eqTime(p.rows[12].start, '16:58:18');
    eqTime(p.rows[12].end, '18:10:32');
    assert.ok(Math.abs(p.rows[13].factor - 1.092727) < 1e-9);
    eqTime(p.finish, '07:59:47', 11);
    assert.equal(C.hms(p.total), '23:59:47');
    assert.equal(p.nightLegs, 17);
  });
  test('3 終點關門：官方 13:00 為準；清空官方時間才退回起跑後 28 小時', () => {
    const buffer = (config, scenario) => C.cutoffReport(run(scenario, { config }), START, C.normalizeConfig(config)).min.buffer;
    assert.equal(C.hms(buffer({}, 'sheet')), '6:35:42');
    assert.equal(C.hms(buffer({}, 'conservative')), '5:00:13');
    assert.equal(C.hms(buffer({ finishCutoffAt: '' }, 'sheet')), '5:35:42');
    assert.equal(C.hms(buffer({ finishCutoffAt: null }, 'conservative')), '4:00:13');
  });
  test('4 第 1 棒 08:50 交接', () => {
    const h = handoffs([0, T('08:00:00')], [1, T('08:50:00')]);
    for (const s of ['sheet', 'conservative']) eqTime(run(s, { handoffs: h }).rows[1].end, '09:30:12', 10, s);
    eqTime(run('sheet', { handoffs: h }).finish, '06:32:14', 11);
    eqTime(run('conservative', { handoffs: h }).finish, '08:07:55', 11);
  });
  test('5 超過預估尚未交接：end = now', () => {
    const h = handoffs([0, T('08:00:00')], [1, T('08:50:00')]);
    const p = run('sheet', { handoffs: h, now: T('09:45:00') });
    eqTime(p.rows[1].end, '09:45:00');
    assert.equal(p.rows[1].overdue, true);
    eqTime(p.finish, '06:47:02', 11);
  });
  test('6 晚 15 分起跑', () => {
    const p = run('sheet', { startTime: '2027-04-10T08:15:00+08:00' });
    eqTime(p.rows[0].end, '08:57:04');
    eqTime(p.finish, '06:39:18', 11);
    eqTime(run('conservative', { startTime: '2027-04-10T08:15:00+08:00' }).finish, '08:15:58', 11);
  });
  test('7 校準：50 分鐘含延誤 5 分 → 385.16 → 373 秒', () => {
    const r = C.calibrate(1, { legs: legsOf(), handoffs: handoffs([0, T('08:00:00')], [1, T('08:50:00'), 5]) });
    assert.equal(r.measured.toFixed(2), '385.16');
    assert.equal(r.suggested, 373);
    assert.deepEqual(r.targets.map((t) => t.leg), [11, 21]);
  });
  test('8 棒位 C 合計', () => {
    const s = C.slotSummary('C', legsOf(), view());
    assert.deepEqual([C.round1(s.distanceKm), s.ascentM, s.descentM, C.round2(s.eq)], [21.8, 363, 33, 25.43]);
    assert.ok(Math.abs(s.eqFatigue - 25.595) < 1e-9);
    assert.equal(C.hms(s.runMs), '2:32:35');
    assert.equal(C.loadRatio('跑者C', legsOf()).toFixed(3), '1.135');
    const v = view();
    const checks = C.loadChecks({ legs: legsOf(), sheet: v.sheet, conservative: v.conservative });
    assert.equal(checks.filter((c) => c.type === 'load').length, 0);
  });
  test('9 C 代跑第 26 棒：負荷與休息都警告', () => {
    const legs = legsOf({ 26: { runner: '跑者C' } });
    const v = C.outlook({ legs, startTime: START });
    const checks = C.loadChecks({ legs, sheet: v.sheet, conservative: v.conservative });
    const load = checks.find((c) => c.type === 'load' && c.runner === '跑者C');
    assert.equal(C.round2(load.eq), 33.31);
    assert.equal(load.ratio.toFixed(3), '1.487');
    const rest = checks.find((c) => c.type === 'rest' && c.runner === '跑者C');
    assert.deepEqual([rest.from, rest.to], [23, 26]);
    assert.equal(C.hms(rest.ms), '1:28:55');
  });
  test('10 係數相乘超過上限取 1.15', () => {
    const config = C.normalizeConfig({ round3: 1.10 });
    const leg = { leg: 28, descentM: 200 };
    assert.equal(C.factorOf(leg, { night: true }, config, 'conservative'), 1.15);
    assert.equal(C.factorOf(leg, { night: true }, config, 'sheet'), 1);
    assert.equal(C.factorOf({ leg: 28, descentM: 149 }, { night: false }, config, 'conservative'), 1.10);
  });
  test('11 缺距離：之後未知；有實際交接後恢復', () => {
    const legs = legsOf({ 5: { distanceKm: null } });
    const p = C.project({ legs, startTime: START });
    assert.ok(p.rows[3].end !== null);
    assert.equal(p.rows[4].end, null);
    assert.ok(p.rows.slice(5).every((r) => r.start === null && r.end === null));
    assert.equal(p.finish, null);
    assert.equal(p.total, null);
    const q = C.project({ legs, startTime: START, handoffs: handoffs([5, T('11:30:00')]) });
    eqTime(q.rows[5].start, '11:30:00');
    assert.ok(q.rows[5].end !== null && q.finish !== null);
  });
  test('12 交接點 1 的最晚待命', () => {
    const v = view();
    eqTime(C.standbyAt(1, { sheet: v.sheet, startTime: START, config: v.config }), '08:22:04');
    eqTime(C.standbyAt(0, { sheet: v.sheet, startTime: START, config: v.config }), '07:40:00');
  });
});

describe('用試算表原值獨立驗算（設計未列）', () => {
  test('第 21 棒起跑（試算表算法）23:19:41', () => eqTime(run('sheet').rows[20].start, '23:19:41'));
  test('保守情境第 20 棒跨午夜交接、第 21 棒係數 1.06×1.03', () => {
    const p = run('conservative');
    eqTime(p.rows[19].end, '00:06:54', 11);
    eqTime(p.rows[20].start, '00:07:54', 11);
    assert.ok(Math.abs(p.rows[20].factor - 1.0918) < 1e-9);
  });
  test('棒位 G：22.9 km、上 141、下 119、等效 24.31、含下坡 24.905、2:25:52', () => {
    const s = C.slotSummary('G', legsOf(), view());
    assert.deepEqual([C.round1(s.distanceKm), s.ascentM, s.descentM, C.round2(s.eq)], [22.9, 141, 119, 24.31]);
    assert.ok(Math.abs(s.eqFatigue - 24.905) < 1e-9);
    assert.equal(C.hms(s.runMs), '2:25:52');
  });
  test('全程 212.6 km／224.05 等效', () => {
    const eq = legsOf().reduce((n, l) => n + C.eqOf(l), 0);
    assert.equal(C.round2(eq), 224.05);
  });
});

describe('缺資料、跨日、延誤歸屬', () => {
  test('配速缺 → null；坡度缺當 0', () => {
    assert.equal(C.baseMs({ distanceKm: 5, paceMinPerKm: null }), null);
    assert.equal(C.baseMs({ distanceKm: 5, ascentM: null, paceMinPerKm: 6 }), 1800000);
    assert.equal(C.eqFatigueOf({ distanceKm: null }), null);
  });
  test('沒有起跑時間：全部未知，不丟錯', () => {
    const p = C.project({ legs: legsOf(), startTime: null });
    assert.equal(p.finish, null);
  });
  test('尚未起跑且已過表定時間 28 小時內：用現在；超過則維持表定', () => {
    eqTime(run('sheet', { now: T('09:00:00') }).rows[0].start, '09:00:00');
    eqTime(run('sheet', { now: T('07:00:00') }).rows[0].start, '08:00:00');
    eqTime(run('sheet', { now: T('08:00:00', 12) }).rows[0].start, '08:00:00');
  });
  test('漏掉中間一筆：下一棒 start 為 null、不校準，之後照常', () => {
    const h = handoffs([0, T('08:00:00')], [2, T('09:30:00')]);
    const p = run('sheet', { handoffs: h });
    assert.equal(p.rows[1].start, null);
    eqTime(p.rows[2].start, '09:30:00');
    assert.ok(p.finish !== null);
    assert.equal(C.calibrate(2, { legs: legsOf(), handoffs: h }), null);
  });
  test('夜間判定：17:00 整起為夜、07:00 整起為日；跨入 17:00 的棒次算夜跑', () => {
    assert.equal(C.isNight(T('17:00:00')), true);
    assert.equal(C.isNight(T('16:59:59')), false);
    assert.equal(C.isNight(T('06:59:59', 11)), true);
    assert.equal(C.isNight(T('07:00:00', 11)), false);
    assert.equal(C.overlapsNight(T('16:00:00'), 3600000), false);
    assert.equal(C.overlapsNight(T('16:00:00'), 3600001), true);
  });
  test('跨日顯示帶日期', () => {
    assert.equal(C.clockRange(T('23:50:00'), T('00:20:00', 11)), '23:50–04/11 00:20');
    assert.equal(C.clockRange(T('08:00:00'), T('08:30:00')), '08:00–08:30');
    assert.equal(C.dateClock(T('00:05:00', 11)), '04/11 00:05');
    assert.equal(C.fromLocalInput('2027-04-11T00:05'), '2027-04-11T00:05:00+08:00');
    assert.equal(C.toLocalInput('2027-04-10T16:05:00.000Z'), '2027-04-11T00:05');
  });
  test('延誤歸在交給下一棒的那一段，不算進跑步時間', () => {
    const r = C.calibrate(2, { legs: legsOf(), handoffs: handoffs([0, T('08:00:00'), 99], [1, T('08:40:00'), 30], [2, T('09:50:00'), 10]) });
    assert.equal(r.measured, (70 - 10) * 60 / 6.7);
    assert.equal(C.totalDelayMin([{ delayMin: 5 }, { delayMin: null }, { delayMin: 7 }]), 12);
  });
  test('比原計畫快慢以最後實際交接比較', () => {
    const plan = run('sheet');
    const d = C.deviation(C.actualTimes(handoffs([0, T('08:00:00')], [1, T('08:50:00')])), plan);
    assert.equal(d.count, 1);
    assert.equal(Math.round(d.ms / 1000), 476);
  });
  test('原計畫由凍結資料推算，不受之後改配速影響', () => {
    const plan = { startTime: START, config: {}, legs: legsOf().map((l) => [l.distanceKm, l.ascentM, l.descentM, l.paceMinPerKm]) };
    eqTime(C.planProjection(plan, 'sheet').finish, '06:24:18', 11);
    assert.equal(C.planProjection(null, 'sheet'), null);
    assert.equal(C.planProjection({ legs: [] }, 'sheet'), null);
  });
});

describe('校準建議：任一條件成立就不建議', () => {
  // 第 1 棒 eq = 7.01；seconds 為跑步秒數
  const cal = (seconds, extra = {}) => C.calibrate(1, { legs: legsOf(extra.legs), handoffs: handoffs([0, T('08:00:00')], [1, T('08:00:00') + seconds * 1000, extra.delay]), conflicts: extra.conflicts });
  test('缺任一端時間', () => {
    assert.equal(C.calibrate(1, { legs: legsOf(), handoffs: handoffs([1, T('08:50:00')]) }), null);
    assert.equal(C.calibrate(1, { legs: legsOf(), handoffs: handoffs([0, T('08:00:00')]) }), null);
  });
  test('該交接有衝突', () => assert.equal(cal(3000, { conflicts: [{ count: 1 }] }), null));
  test('跑步時間 ≤0', () => assert.equal(cal(600, { delay: 20 }), null));
  test('measured 不在 180–900', () => {
    assert.equal(cal(7.01 * 179), null);
    assert.equal(cal(7.01 * 901), null);
    assert.ok(cal(7.01 * 181));
    assert.ok(cal(7.01 * 899));
  });
  test('與原配速差小於 5 秒', () => {
    assert.equal(cal(7.01 * 368), null); // 建議 364，差 4 秒
    assert.equal(cal(7.01 * 352), null); // 建議 356
    assert.ok(cal(7.01 * 370)); // 建議 365，差 5 秒
  });
  test('該跑者後面沒有未開始的棒次', () => {
    assert.equal(cal(3000, { legs: { 11: { runner: '別人' }, 21: { runner: '別人' } } }), null);
  });
  test('後面棒次已是建議值', () => {
    const first = cal(3000);
    const pace = C.secToPace(first.suggested);
    assert.equal(cal(3000, { legs: { 11: { paceMinPerKm: pace }, 21: { paceMinPerKm: pace } } }), null);
  });
  test('只帶未開始的棒次；換人以實跑者計', () => {
    const legs = legsOf({ 1: { runner: '替補' }, 11: { runner: '替補' } });
    const h = handoffs([0, T('08:00:00')], [1, T('08:50:00')]);
    assert.deepEqual(C.calibrate(1, { legs, handoffs: h }).targets.map((t) => t.leg), [11]);
  });
});

describe('休息、車輛、負荷、關門', () => {
  test('休息取兩情境較短者', () => {
    const v = view();
    const r = C.rests(legsOf(), v.sheet, v.conservative).find((x) => x.from === 1 && x.to === 11);
    const sheetGap = v.sheet.rows[10].start - v.sheet.rows[0].end;
    const safeGap = v.conservative.rows[10].start - v.conservative.rows[0].end;
    assert.equal(r.ms, Math.min(sheetGap, safeGap));
  });
  test('A 車接下來兩個交接點：下一棒是本車 → 送（用待命時間），否則接（用預估抵達）', () => {
    const v = view();
    const [a, b] = C.carPoints('A', { legs: legsOf(), sheet: v.sheet, startTime: START, config: v.config });
    assert.deepEqual([a.count, a.send, b.count, b.send], [0, true, 1, true]);
    eqTime(a.due, '07:40:00');
    eqTime(b.due, '08:22:04');
    const five = C.carPoints('A', { legs: legsOf(), startTime: START, config: v.config, sheet: run('sheet', { handoffs: handoffs([0, T('08:00:00')], [1, T('08:42:00')], [2, T('09:22:00')], [3, T('10:07:00')], [4, T('10:45:00')]) }) });
    assert.deepEqual(five.map((p) => [p.count, p.send]), [[5, false], [10, true]]);
    assert.equal(five[0].due, v.sheet.rows[4] && T('10:45:00') + 7.43 * 360000);
  });
  test('連跑兩棒；不重複算成休息不足', () => {
    const legs = legsOf({ 2: { runner: '跑者A' } });
    const v = C.outlook({ legs, startTime: START });
    const list = C.loadChecks({ legs, sheet: v.sheet, conservative: v.conservative });
    assert.deepEqual(list.filter((c) => c.type === 'consecutive').map((c) => [c.from, c.to]), [[1, 2]]);
    assert.equal(list.filter((c) => c.type === 'rest' && c.from === 1 && c.to === 2).length, 0);
  });
  test('駕駛判讀：「駕駛」到「；」之間比對暱稱，長名優先', () => {
    assert.deepEqual(C.driversOf('駕駛 隊員一號；乘客 隊員一', ['隊員一', '隊員一號']), ['隊員一號']);
    assert.deepEqual(C.driversOf('駕駛 隊員一、隊員二;乘客 隊員三', ['隊員一', '隊員二', '隊員三']), ['隊員一', '隊員二']);
    assert.equal(C.driversOf('乘客 隊員一', ['隊員一']), null);
    assert.equal(C.driversOf('', ['隊員一']), null);
  });
  test('駕駛疲勞：同車唯一駕駛且最難棒 ≥150 m 才提示；兩位駕駛不提示；判讀不到要說明', () => {
    const v = view();
    const check = (cars) => C.loadChecks({ legs: legsOf(), sheet: v.sheet, conservative: v.conservative, cars });
    // 跑者D（A 車）第 14 棒下坡 220 m
    const one = check({ A: '駕駛 跑者D；乘客 跑者A', B: '駕駛 跑者F' });
    assert.deepEqual(one.filter((c) => c.type === 'driver').map((c) => [c.runner, c.leg, c.climb]), [['跑者D', 14, 220]]);
    assert.equal(check({ A: '駕駛 跑者D、跑者A', B: '駕駛 跑者F' }).filter((c) => c.type === 'driver').length, 0);
    assert.deepEqual(check({ A: '', B: '不知道' }).filter((c) => c.type === 'driver-unknown').map((c) => c.car), ['A', 'B']);
  });
  test('中途關門：只算未完成且有設定的站；最小緩衝可為負', () => {
    const config = C.normalizeConfig({ cutoffs: { 1: '2027-04-10T08:30:00+08:00', 10: '2027-04-10T15:20:00+08:00' } });
    const p = run('conservative');
    const r = C.cutoffReport(p, START, config);
    assert.deepEqual(r.points.map((x) => x.count), [1, 10, 30]);
    assert.ok(r.min.buffer < 0);
    assert.equal(r.min.count, 1);
    const later = run('conservative', { handoffs: handoffs([0, T('08:00:00')], [1, T('08:40:00')]) });
    assert.deepEqual(C.cutoffReport(later, START, config).points.map((x) => x.count), [10, 30]);
  });
  test('終點關門裁定：官方時間為準；28 小時較早只提示', () => {
    const f = C.finishCutoff(START, C.normalizeConfig({}));
    assert.equal(f.at, T('13:00:00', 11));
    assert.equal(f.byLimit, T('12:00:00', 11));
    assert.equal(f.limitEarlier, true);
    assert.equal(C.finishCutoff(null, C.normalizeConfig({})).at, T('13:00:00', 11));
    assert.equal(C.finishCutoff(START, C.normalizeConfig({ finishCutoffAt: '' })).at, T('12:00:00', 11));
    assert.equal(C.finishCutoff('2027-04-10T10:00:00+08:00', C.normalizeConfig({})).at, T('13:00:00', 11));
  });
});

describe('設定、配速格式、地圖連結、座標、生效值', () => {
  test('壞掉的設定逐欄退回預設', () => {
    const c = C.normalizeConfig({ round2: 9, round3: '1.2', cap: null, bufferMin: -1, standbyMin: 30, mainScenario: 'x', finishCutoffAt: 'bad', cutoffs: { 30: '2027-04-10T10:00:00+08:00', 2: 'x', 3: '2027-04-10T10:00:00+08:00' } });
    assert.deepEqual([c.round2, c.round3, c.cap, c.bufferMin, c.standbyMin, c.mainScenario, c.finishCutoffAt], [1.03, 1.06, 1.15, 1, 30, 'sheet', '2027-04-11T13:00:00+08:00']);
    assert.deepEqual(Object.keys(c.cutoffs), ['3']);
    assert.equal(C.normalizeConfig('junk').round2, 1.03);
  });
  test('配速解析與顯示往返', () => {
    assert.equal(C.parsePace('6:30'), 6.5);
    assert.equal(C.parsePace('6：30'), 6.5);
    assert.equal(C.parsePace(''), null);
    for (const bad of ['0:30', '61', 'abc', '6:60']) assert.ok(Number.isNaN(C.parsePace(bad)), bad);
    for (let s = 60; s <= 3600; s += 1) assert.equal(C.paceSec(C.secToPace(s)), s);
  });
  test('mapUrl 白名單（設計第 6 節必拒案例）', () => {
    for (const ok of ['https://maps.app.goo.gl/AbC_1-2', 'https://www.google.com/maps', 'https://www.google.com/maps/dir/?api=1&destination=1,2', 'https://maps.google.com/?q=1,2']) assert.equal(C.isMapUrl(ok), true, ok);
    for (const bad of ['http://maps.google.com/', 'https://user@maps.google.com/', 'https://maps.app.goo.gl.evil.com/x', 'https://www.google.com/mapsevil', 'https://maps.google.com.evil.com/', 'https://www.google.com/maps/"x', 'https://www.google.com/maps/ x', 'https://www.google.com/maps\n', "https://maps.google.com/'x", 'javascript:alert(1)', `https://maps.google.com/${'a'.repeat(500)}`, 'https://evil.com/?u=https://maps.google.com/', '', null]) assert.equal(C.isMapUrl(bad), false, String(bad).slice(0, 60));
  });
  test('座標：度分秒與十進位；亂碼回 null', () => {
    const [lat, lng] = C.parseCoord(original[0].start);
    assert.ok(Math.abs(lat - 22.76367) < 1e-4 && Math.abs(lng - 121.03947) < 1e-4);
    assert.deepEqual(C.parseCoord('22.5, 121.1'), [22.5, 121.1]);
    for (const bad of ['', null, 'x', '95, 121', 'javascript:1']) assert.equal(C.parseCoord(bad), null, String(bad));
  });
  test('生效值：棒次空白用棒位；推導棒位需至少兩棒相同', () => {
    const slots = [{ slot: 'A', runner: '甲', car: 'B', paceMinPerKm: 7 }];
    const [one, eleven] = C.effectiveLegs([{ leg: 1, runner: '', car: '', paceMinPerKm: null }, { leg: 11, runner: '乙', car: 'A', paceMinPerKm: 6 }], slots);
    assert.deepEqual([one.runner, one.car, one.paceMinPerKm], ['甲', 'B', 7]);
    assert.deepEqual([eleven.runner, eleven.car, eleven.paceMinPerKm], ['乙', 'A', 6]);
    const derived = C.deriveSlots(legsOf({ 11: { runner: '乙' }, 21: { runner: '丙' } }));
    assert.equal(derived[0].runner, '');
    assert.equal(derived[1].runner, '跑者B');
    assert.equal(C.codeOf(23), 'C3');
    assert.deepEqual(C.legsOfSlot('J'), [10, 20, 30]);
  });
});

describe('種子匯入差異（第 13 棒）', () => {
  test('空白欄位列為可補；8 km 與文字爬升 440 列為差異、不自動覆蓋', async () => {
    const S = await import('../../docs/js/relay-seed.js');
    const legs = S.SEED_LEGS.map((l) => ({ ...l, section: '', note: '' }));
    legs[12] = { ...legs[12], distanceKm: 8, ascentM: null, descentM: null, note: '爬升約 440 m' };
    const d = S.diffSeed(legs);
    assert.deepEqual(d.missing.map((x) => [x.leg, x.field]), [[13, 'ascentM'], [13, 'descentM']]);
    assert.ok(d.different.some((x) => x.leg === 13 && x.field === 'distanceKm' && x.current === 8 && x.seed === 7.9));
    assert.ok(d.different.some((x) => x.leg === 13 && x.noted && x.current === 440 && x.seed === 345));
    assert.equal(S.climbFromText('上坡路段'), null);
    assert.deepEqual(S.toPatch([{ leg: 1, field: 'mapUrl', value: 'http://evil' }, { leg: 2, field: 'ascentM', value: 3 }]), [{ leg: 2, ascentM: 3 }]);
  });
});
