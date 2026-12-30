'use strict';
// 小幫手時間答案卡：固定案例 T01–T07 由 Slack 上的 dot 提供，數字先以 relay-calc.js 核對過。
// 答案卡只能從 store.view() 的同一份推算取值，這裡逐案比對「卡片文字 = 同一份 view 的欄位」。
const { test, describe, before } = require('node:test');
const assert = require('node:assert');

let C; let A; let K;
before(async () => {
  C = await import('../../docs/js/relay-calc.js');
  A = await import('../../docs/js/relay-answer.js');
  K = await import('../../docs/js/track-core.js');
});

const CONFIG = {
  round2: 1.10, round3: 1.20, night: 1.10, descent: 1.10, descentMinM: 150, cap: 1.20, bufferMin: 2,
  standbyMin: 20, finishLimitHours: 28, finishCutoffAt: null, cutoffs: {},
};
const at = (hhmm, day = 10) => `2027-04-${day}T${hhmm}:00+08:00`;
const legsOf = (over = {}) => Array.from({ length: 30 }, (_, i) => ({
  leg: i + 1, distanceKm: 5, ascentM: 0, descentM: 0, paceMinPerKm: 6, runner: `跑者${i % 10}`, ...over[i + 1],
}));
const EMPTY = { run: 'test-run', handoffs: [], conflicts: [], missing: [], plan: null };
const hand = (count, time, id = `h${count}`) => ({ count, at: time, eventId: id, by: '甲', car: 'A', delayMin: 0, reason: '', manual: false, fixed: false });

/** 和 race-store 的 view() 相同的組法。 */
function world({ legs = legsOf(), startTime = at('08:00'), track = EMPTY, now = null, scenario = 'sheet' } = {}) {
  const input = { legs, startTime, handoffs: track.handoffs, config: CONFIG, now };
  const out = C.outlook(input, scenario);
  const plan = C.planProjection(track.plan, out.scenario) || C.project({ legs, startTime, config: CONFIG, scenario: out.scenario });
  return { view: { ...out, plan, track, now }, data: { legs, startTime } };
}
const card = (leg, w, extra = {}, what = 'all') => A.timeAnswer({ leg, what }, { ...w, ...extra });
const row = (answer, key) => answer.rows.find((r) => r.key === key);
const show = (answer, key) => `${row(answer, key).text}｜${row(answer, key).source}`;

describe('時間答案卡：dot 的固定案例', () => {
  test('T01 正常：第 10 棒起跑、交棒、待命，全部是預估', () => {
    const answer = card(10, world());
    assert.equal(show(answer, 'start'), '04/10 12:30｜estimate');
    assert.equal(show(answer, 'end'), '04/10 13:00｜estimate');
    assert.equal(show(answer, 'standby'), '04/10 12:10｜estimate');
    assert.equal(answer.plan, null, '起跑前不另外列原計畫');
    assert.equal(answer.scenario, '試算表算法');
    assert.match(answer.title, /^第 10 棒（J1） 跑者9$/);
  });
  test('T02 跨午夜：時間一律帶日期', () => {
    const w = world({ startTime: at('23:45') });
    assert.equal(show(card(1, w), 'start'), '04/10 23:45｜estimate');
    assert.equal(show(card(1, w), 'end'), '04/11 00:15｜estimate');
    assert.equal(show(card(2, w), 'start'), '04/11 00:15｜estimate');
    assert.equal(show(card(2, w), 'end'), '04/11 00:45｜estimate');
    for (const r of card(2, w).rows) assert.match(r.text, /^\d\d\/\d\d \d\d:\d\d$/);
  });
  test('T03 缺配速：已知的起跑照常顯示，後面的不猜', () => {
    const w = world({ legs: legsOf({ 2: { paceMinPerKm: null } }) });
    const second = card(2, w);
    assert.equal(show(second, 'start'), '04/10 08:30｜estimate');
    assert.equal(show(second, 'end'), '無法預估｜unknown');
    const third = card(3, w);
    assert.equal(show(third, 'start'), '無法預估｜unknown');
    assert.equal(show(third, 'standby'), '無法預估｜unknown');
    assert.equal(show(third, 'end'), '無法預估｜unknown');
    assert.ok(third.notes.some((n) => /不猜/.test(n)));
    // 起跑時間也沒設定、沒有實際交棒：全部未知
    const blank = card(1, world({ startTime: '' }));
    assert.deepEqual(blank.rows.map((r) => r.source), ['unknown', 'unknown', 'unknown']);
    assert.ok(blank.notes.some((n) => /還沒設定起跑時間/.test(n)));
  });
  test('T04 已實際交棒：實際、預估、原計畫分開標示', () => {
    const track = { ...EMPTY, handoffs: [hand(0, at('08:05')), hand(1, at('08:42'))] };
    const w = world({ track, now: Date.parse(at('08:45')) });
    const first = card(1, w);
    assert.equal(show(first, 'start'), '04/10 08:05｜actual');
    assert.equal(show(first, 'end'), '04/10 08:42｜actual');
    assert.equal(row(first, 'standby'), undefined, '已經起跑的棒次不列待命');
    const second = card(2, w);
    assert.equal(show(second, 'start'), '04/10 08:42｜actual');
    assert.equal(show(second, 'end'), '04/10 09:12｜estimate');
    assert.equal(second.plan.text, '04/10 08:30 → 04/10 09:00');
    assert.equal(row(second, 'start').sourceText, '實際紀錄');
  });
  test('T05 逾時：預估交棒跟著現在時間走，下一棒起跑不可標成實際', () => {
    const track = { ...EMPTY, handoffs: [hand(0, at('08:05')), hand(1, at('08:42'))] };
    const w = world({ track, now: Date.parse(at('09:20')) });
    assert.equal(show(card(2, w), 'end'), '04/10 09:20｜overdue');
    assert.equal(show(card(3, w), 'start'), '04/10 09:20｜estimate');
    assert.equal(show(card(3, w), 'end'), '04/10 09:50｜estimate');
  });
  test('T05 待同步：這台手機記下的交棒要標明，不能說成全隊已確認', () => {
    const base = { ...EMPTY, handoffs: [hand(0, at('08:05')), hand(1, at('08:42'))] };
    const pending = { id: 'h2', run: 'test-run', kind: 'handoff', count: 2, at: at('09:20'), by: '我', car: 'A', delayMin: 0, reason: '', refId: '', field: '', value: false, manual: false };
    const track = K.overlay(base, [pending]);
    const w = world({ track, now: Date.parse(at('09:20')) });
    const local = { pending: [{ id: 'h2', kind: 'handoff', count: 2 }] };
    assert.equal(show(card(2, w, local), 'end'), '04/10 09:20｜pending');
    assert.equal(show(card(3, w, local), 'start'), '04/10 09:20｜pending');
    assert.match(row(card(3, w, local), 'start').sourceText, /還沒同步/);
    // 同步成功後同一筆變成已確認
    assert.equal(show(card(3, w), 'start'), '04/10 09:20｜actual');
  });
  test('T05 衝突：兩車回報不一致時標示等隊長確認', () => {
    const track = {
      ...EMPTY, handoffs: [hand(0, at('08:05')), hand(1, at('08:42'))],
      conflicts: [{ count: 1, reason: 'time', reports: [] }],
    };
    const answer = card(2, world({ track, now: Date.parse(at('08:45')) }));
    assert.equal(row(answer, 'start').source, 'conflict');
    assert.match(row(answer, 'start').sourceText, /等隊長確認/);
  });
  test('T06 雙情境與坡度：只用目前選的情境，秒數不另外四捨五入', () => {
    const legs = legsOf({ 1: { ascentM: 100, descentM: 200 } });
    const sheet = world({ legs, startTime: at('16:40') });
    const safe = world({ legs, startTime: at('16:40'), scenario: 'conservative' });
    assert.equal(card(1, sheet).scenario, '試算表算法');
    assert.equal(card(1, safe).scenario, '保守情境');
    const times = (w, leg) => ['start', 'end'].map((k) => C.dateClock(row(card(leg, w), k).time, { seconds: true }));
    assert.deepEqual(times(sheet, 1), ['04/10 16:40:00', '04/10 17:16:00']);
    assert.deepEqual(times(sheet, 2), ['04/10 17:16:00', '04/10 17:46:00']);
    assert.deepEqual(times(safe, 1), ['04/10 16:40:00', '04/10 17:23:12']);
    assert.deepEqual(times(safe, 2), ['04/10 17:25:12', '04/10 17:58:12']);
    assert.deepEqual(times(sheet, 11), ['04/10 21:46:00', '04/10 22:16:00']);
    assert.deepEqual(times(safe, 11), ['04/10 22:40:12', '04/10 23:16:12']);
    assert.deepEqual(times(sheet, 21), ['04/11 02:46:00', '04/11 03:16:00']);
    assert.deepEqual(times(safe, 21), ['04/11 05:00:12', '04/11 05:36:12']);
    // 卡片上的每個時間都等於同一份 view 的欄位
    for (const w of [sheet, safe]) {
      for (const leg of [1, 2, 11, 21, 30]) {
        const answer = card(leg, w);
        assert.equal(row(answer, 'start').time, w.view.main.rows[leg - 1].start);
        assert.equal(row(answer, 'end').time, w.view.main.rows[leg - 1].end);
        assert.equal(row(answer, 'standby').time, C.standbyAt(leg - 1, { sheet: w.view.sheet, startTime: w.data.startTime, config: w.view.config }));
      }
    }
    assert.equal(row(card(30, sheet), 'end').label, '抵達終點');
  });
  test('下游棒次：預估建立在還沒同步或有衝突的交棒上時，後面每一棒都要加註（dot 複驗第 3 點）', () => {
    const base = { ...EMPTY, handoffs: [hand(0, at('08:05')), hand(1, at('08:42'))] };
    const pending = { id: 'h2', run: 'test-run', kind: 'handoff', count: 2, at: at('09:20'), by: '我', car: 'A', delayMin: 0, reason: '', refId: '', field: '', value: false, manual: false };
    const w = world({ track: K.overlay(base, [pending]), now: Date.parse(at('09:20')) });
    const fourth = card(4, w, { pending: [{ id: 'h2', kind: 'handoff', count: 2 }] });
    assert.equal(show(fourth, 'start'), '04/10 09:50｜estimate');
    assert.equal(show(fourth, 'standby'), '04/10 09:30｜estimate');
    assert.equal(show(fourth, 'end'), '04/10 10:20｜estimate');
    assert.match(fourth.notes.join(), /這台手機還沒同步的紀錄（第 2 棒交棒）/);
    // 同步後就不再加註
    assert.doesNotMatch(card(4, w).notes.join(), /還沒同步/);
    // 已經過去的棒次全是實際紀錄，不受後面的未同步影響
    assert.doesNotMatch(card(1, w, { pending: [{ id: 'h2', kind: 'handoff', count: 2 }] }).notes.join(), /還沒同步/);

    const conflict = world({ track: { ...base, conflicts: [{ count: 1, reason: 'time', reports: [] }] }, now: Date.parse(at('08:45')) });
    assert.match(card(5, conflict).notes.join(), /第 1 棒交棒的回報不一致，等隊長確認；預估可能改變/);
    // 沒有被採用的回報（order 衝突）也算
    const unadopted = world({ track: { ...EMPTY, handoffs: [hand(0, at('08:05'))], conflicts: [{ count: 1, reason: 'order', reports: [] }] }, now: Date.parse(at('08:45')) });
    assert.match(card(3, unadopted).notes.join(), /第 1 棒交棒的回報不一致/);
    // 兩種可以同時標示
    const both = world({ track: { ...K.overlay(base, [pending]), conflicts: [{ count: 1, reason: 'time', reports: [] }] }, now: Date.parse(at('09:20')) });
    const notes = card(6, both, { pending: [{ id: 'h2', kind: 'handoff', count: 2 }] }).notes.join();
    assert.match(notes, /還沒同步的紀錄（第 2 棒交棒）/);
    assert.match(notes, /第 1 棒交棒的回報不一致/);
  });
  test('還沒同步的復原與更正：被復原的交棒已經不在紀錄裡，仍要標明時間是依本機紀錄算的（dot 複驗 46a4be9 第 3 點）', () => {
    // 後端已有第 1 棒出發 08:00、第 1 棒交棒 08:30、第 2 棒交棒 09:20；09:21 在這台手機按了復原第 2 棒交棒，還沒送出
    const server = { ...EMPTY, handoffs: [hand(0, at('08:00')), hand(1, at('08:30')), hand(2, at('09:20'))] };
    const undo = { id: 'u1', run: 'test-run', kind: 'undo', count: 2, at: at('09:21'), by: '我', car: 'A', delayMin: 0, reason: '', refId: 'h2', field: '', value: false, manual: false };
    const w = world({ track: K.overlay(server, [undo]), now: Date.parse(at('09:21')) });
    const local = { pending: [{ id: 'u1', kind: 'undo', count: 2 }] };
    const fourth = card(4, w, local);
    assert.equal(show(fourth, 'start'), '04/10 09:51｜estimate');
    assert.equal(show(fourth, 'standby'), '04/10 09:31｜estimate');
    assert.equal(show(fourth, 'end'), '04/10 10:21｜estimate');
    assert.match(fourth.notes.join(), /這台手機還沒同步的紀錄（第 2 棒交棒的復原）/);
    assert.match(card(2, w, local).notes.join(), /第 2 棒交棒的復原/, '被復原的那一棒自己也要標');
    assert.match(card(3, w, local).notes.join(), /第 2 棒交棒的復原/);
    assert.doesNotMatch(card(1, w, local).notes.join(), /復原/, '更早、已經完成的棒次不受影響');
    assert.deepEqual(card(4, w).notes, [], '同步之後不再標');
    const fix = { pending: [{ id: 'f1', kind: 'fix', count: 1 }, { id: 'f1', kind: 'fix', count: 1 }] };
    assert.match(card(3, w, fix).notes.join(), /（第 1 棒交棒的時間更正）/);
    // 其他種類的未送出事件（到場、延誤）不影響時間
    assert.deepEqual(card(4, w, { pending: [{ id: 'r1', kind: 'ready', count: 2 }, { id: 'd1', kind: 'delay', count: 2 }] }).notes, []);
  });
  test('待命固定用試算表算法：標示寫清楚，不讓人以為是保守情境起跑前 20 分（dot 複驗第 5 點）', () => {
    const safe = world({ legs: legsOf({ 1: { ascentM: 100, descentM: 200 } }), startTime: at('16:40'), scenario: 'conservative' });
    const answer = card(11, safe);
    assert.equal(C.dateClock(row(answer, 'start').time, { seconds: true }), '04/10 22:40:12');
    assert.equal(C.dateClock(row(answer, 'standby').time, { seconds: true }), '04/10 21:26:00');
    assert.equal(row(answer, 'standby').sourceText, '試算表算法的預估起跑前 20 分');
    assert.match(answer.scenarioNote, /起跑、交棒的預估用「保守情境」；最晚待命固定用試算表算法/);
  });
  test('我的下一棒：依畫面上的進度決定是哪一棒，不是後端看到的進度', () => {
    const legs = legsOf();
    const me = { nickname: '跑者2' }; // 第 3、13、23 棒
    const pick = (w) => A.resolveLookup({ leg: 'my_next', what: 'all' }, { ...w, ...me });
    assert.deepEqual(pick(world({ legs })), { leg: 3, what: 'all' });
    const running = { ...EMPTY, handoffs: [0, 1, 2].map((n) => hand(n, at(`08:${10 + n * 10}`))) };
    assert.deepEqual(pick(world({ legs, track: running })), { leg: 3, what: 'all' }, '正在跑的那一棒也算');
    const passed = { ...EMPTY, handoffs: [0, 1, 2, 3].map((n) => hand(n, at(`08:${10 + n * 10}`))) };
    assert.deepEqual(pick(world({ legs, track: passed })), { leg: 13, what: 'all' });
    assert.equal(A.resolveLookup({ leg: 'my_next', what: 'all' }, { ...world({ legs }), nickname: '沒排到的人' }), null);
    assert.equal(A.resolveLookup({ leg: 'my_next', what: 'all' }, { ...world({ legs }), nickname: '' }), null);
    assert.deepEqual(A.resolveLookup({ leg: 7, what: 'start' }, { ...world({ legs }), ...me }), { leg: 7, what: 'start' });
    assert.deepEqual(A.checkLookup({ leg: 'my_next', what: 'standby' }), { leg: 'my_next', what: 'standby' });
    assert.equal(A.checkLookup({ leg: 'my_all', what: 'all' }), null);
  });
  test('預演時正式起跑時間還沒設定：卡片寫明用的是假設的起跑時間', () => {
    const w = world();
    w.data.startAssumed = true;
    assert.match(card(1, w, { status: { practice: true } }).notes.join(), /預演資料，不是真實進度。正式的起跑時間還沒設定，預演先假設 04\/10 08:00 起跑/);
    assert.doesNotMatch(card(1, world(), { status: { practice: true } }).notes.join(), /假設/);
  });
  test('還沒取得進度時要講明，不能看起來像最新', () => {
    assert.match(card(1, world(), { status: { hasTrack: false } }).notes.join(), /還沒取得交棒進度/);
    assert.deepEqual(card(1, world(), { status: { hasTrack: true } }).notes, []);
  });
  test('T07 不合法的查詢不取任何一列', () => {
    for (const bad of [{ leg: 0, what: 'all' }, { leg: 31, what: 'start' }, { leg: 1.5, what: 'all' }, { leg: '3', what: 'all' }, { what: 'all' }, null, 'x']) {
      assert.equal(A.checkLookup(bad), null, JSON.stringify(bad));
    }
    assert.deepEqual(A.checkLookup({ leg: 30, what: 'standby', extra: 1 }), { leg: 30, what: 'standby' });
    assert.deepEqual(A.checkLookup({ leg: 1, what: 'whatever' }), { leg: 1, what: 'all' });
  });
  test('問哪一種時間只影響強調，其他欄位照樣列出', () => {
    const answer = card(10, world(), {}, 'standby');
    assert.deepEqual(answer.rows.map((r) => [r.key, r.asked]), [['start', false], ['standby', true], ['end', false]]);
  });
  test('T08、T09 資料狀態：預演、離線、棒次表版本落後都要寫在卡片上', () => {
    const w = world();
    assert.deepEqual(card(1, w).notes, []);
    assert.match(card(1, w, { status: { practice: true } }).notes.join(), /預演資料，不是真實進度/);
    assert.match(card(1, w, { status: { problem: 'offline', lastSync: Date.parse(at('07:30')) } }).notes.join(), /目前離線.*04\/10 07:30.*不一定是最新/);
    assert.match(card(1, w, { status: { problem: 'error' } }).notes.join(), /沒有連上後端.*不一定是最新/);
    assert.match(card(1, w, { status: { legsBehind: true } }).notes.join(), /還沒更新到最新版/);
  });
});
