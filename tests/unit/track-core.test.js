'use strict';
// 事件歸納：前端 track-core.js 與後端 Track.gs 對同一組向量（實作者的 29 組＋獨立補充）結果一致，
// 另以固定種子的隨機事件序列做兩邊對照。
const { test, describe, before } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');
const base = require('../fixtures/track-vectors.json').vectors;
const extra = require('../fixtures/track-vectors-extra.json').vectors;

let core; let gs;
before(async () => { core = await import('../../docs/js/track-core.js'); gs = createBackend().context; });
const plain = (v) => JSON.parse(JSON.stringify(v));
const engines = () => ({
  前端: { reduce: (e, run) => plain(core.reduceTrack(e, run)), outcome: (prior, e, run) => core.outcomeOf(prior, e, run) },
  後端: { reduce: (e, run) => plain(gs.reduceTrack_(e, run)), outcome: (prior, e, run) => gs.trackOutcome_(prior, run, e) },
});

describe('共用向量', () => {
  test('組數不少於設計要求的 12 組，名稱不重複', () => {
    assert.ok(base.length >= 12);
    assert.equal(new Set([...base, ...extra].map((v) => v.name)).size, base.length + extra.length);
  });
  for (const v of [...base, ...extra]) {
    test(v.name, () => {
      for (const [who, engine] of Object.entries(engines())) {
        assert.deepEqual(engine.reduce(v.events, v.run), v.expected, who);
        (v.outcomes || []).forEach((expected, i) => {
          if (expected !== null) assert.equal(engine.outcome(v.events.slice(0, i), v.events[i], v.run), expected, `${who} 第 ${i + 1} 筆 outcome`);
        });
      }
    });
  }
});

test('隨機事件序列（3000 組）：前後端歸納與 outcome 一致', () => {
  let seed = 20270410;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const BASE = Date.parse('2027-04-10T00:00:00Z');
  const { 前端: f, 後端: b } = engines();
  for (let round = 0; round < 3000; round += 1) {
    const events = [];
    for (let i = 0, len = 1 + rnd(9); i < len; i += 1) {
      const kind = ['handoff', 'handoff', 'handoff', 'undo', 'delay', 'ready', 'fix'][rnd(7)];
      let count = rnd(4);
      const e = {
        id: `e${i}`, run: rnd(10) ? 'r1' : 'r0', kind, count, by: ['甲', '乙'][rnd(2)], car: ['A', 'B'][rnd(2)],
        at: new Date(BASE + count * 600000 + [-700000, -61000, -60000, 0, 30000, 60000, 61000, 700000][rnd(8)]).toISOString(),
        delayMin: null, reason: '', refId: '', field: '', value: false, manual: false,
      };
      if (kind === 'undo') {
        // 只復原先前存在的交棒（API 不接受其他情形）
        const targets = events.filter((x) => x.kind === 'handoff');
        if (!targets.length) continue;
        const t = targets[rnd(targets.length)];
        Object.assign(e, { refId: t.id, count: t.count, run: t.run });
      }
      if (kind === 'delay') e.delayMin = rnd(20);
      if (kind === 'ready') Object.assign(e, { field: ['arrived', 'ready'][rnd(2)], value: !!rnd(2) });
      if (kind === 'fix' && !rnd(3)) e.at = null;
      if (events.length && !rnd(12)) events.push(events[rnd(events.length)]); // 重送
      assert.equal(f.outcome(events, e, 'r1'), b.outcome(events, e, 'r1'), JSON.stringify({ events, e }));
      events.push(e);
    }
    assert.deepEqual(f.reduce(events, 'r1'), b.reduce(events, 'r1'), JSON.stringify(events));
  }
});

test('由後端狀態還原再疊上待送事件（3000 組）：已採用、衝突與延誤和後端一致', () => {
  let seed = 99;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const BASE = Date.parse('2027-04-10T00:00:00Z');
  const make = (values) => ({ run: 'r1', by: '甲', car: 'A', delayMin: null, reason: '', refId: '', field: '', value: false, manual: false, ...values });
  const pick = (x) => plain([x.handoffs.map((h) => [h.count, h.eventId, h.at, h.delayMin]), x.missing, x.current, x.conflicts.map((c) => [c.count, c.reason, c.reports.map((r) => r.eventId).sort()]), x.log]);
  for (let round = 0; round < 3000; round += 1) {
    const events = [];
    for (let i = 0, len = 1 + rnd(8); i < len; i += 1) {
      const kind = ['handoff', 'handoff', 'handoff', 'undo', 'delay', 'fix'][rnd(6)];
      const count = rnd(4);
      const e = make({ id: `e${i}`, kind, count, at: new Date(BASE + count * 600000 + [-700000, -61000, 0, 30000, 61000, 700000][rnd(6)]).toISOString() });
      if (kind === 'undo') {
        const targets = events.filter((x) => x.kind === 'handoff');
        if (!targets.length) continue;
        const t = targets[rnd(targets.length)];
        Object.assign(e, { refId: t.id, count: t.count });
      }
      if (kind === 'delay') e.delayMin = rnd(20);
      if (kind === 'fix' && !rnd(3)) e.at = null;
      events.push(e);
    }
    const state = plain(gs.reduceTrack_(events, 'r1'));
    const merged = core.overlay({ run: 'r1', ...state }, [make({ id: 'p', kind: 'ready', count: 1, at: new Date(BASE).toISOString(), field: 'ready', value: true })]);
    assert.deepEqual(pick(merged), pick(state), JSON.stringify(events));
  }
});

test('隨機事件序列（20 萬步，含換場次與延遲送達）：前後端一致，已採用的交接不會無故失去採用', () => {
  const STEPS = Number(process.env.TRACK_FUZZ_STEPS) || 200000;
  let seed = Number(process.env.TRACK_FUZZ_SEED) || 20270104;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const BASE = Date.parse('2027-04-10T00:00:00Z');
  const iso = (ms) => new Date(ms).toISOString();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const sorted = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

  /** events 之後送達 e：回傳違反的規則，沒有則為空字串。before 是前端的先前狀態。 */
  function broken(events, e, run) {
    const before = core.reduceTrack(events, run);
    const after = core.reduceTrack([...events, e], run);
    if (sorted(gs.reduceTrack_([...events, e], run)) !== sorted(after)) return '前後端歸納不同';
    const outcome = core.outcomeOf(events, e, run);
    if (gs.trackOutcome_(events, run, e) !== outcome) return '前後端 outcome 不同';
    const counts = e.run === run && !events.some((x) => x.id === e.id);
    const fixed = counts && e.kind === 'fix';
    const own = (h) => h.count === e.count && (fixed || (counts && e.kind === 'undo' && h.eventId === e.refId));
    const pushed = (h) => fixed && e.at !== null && h.count > e.count && Date.parse(h.at) < Date.parse(e.at)
      && after.handoffs.some((x) => x.eventId === e.id);
    const lost = before.handoffs.filter((h) => !after.handoffs.some((x) => x.count === h.count && x.eventId === h.eventId && x.at === h.at));
    if (lost.some((h) => !own(h) && !pushed(h))) return '已採用的交接失去採用';
    if (after.current < before.current && !(fixed || (counts && e.kind === 'undo'))) return '目前棒次倒退';
    if (lost.some((h) => !own(h)) && outcome !== 'conflict') return '別的交接改變了，outcome 卻沒有提示';
    const order = (state) => state.conflicts.filter((c) => c.reason === 'order');
    if (order(after).some((c) => before.handoffs.some((h) => h.count === c.count)) && outcome !== 'conflict') return '失去採用的交接沒有提示';
    if (counts && e.kind === 'handoff' && !same([before.handoffs.length, 'accepted'], [after.handoffs.length - 1, outcome])
      && !(after.handoffs.length === before.handoffs.length && ['duplicate', 'conflict'].includes(outcome))) return '一般回報的 outcome 和是否採用不符';
    if (after.handoffs.some((h, i) => i && Date.parse(h.at) < Date.parse(after.handoffs[i - 1].at))) return '採用的時間沒有遞增';
    const fits = (c, r) => after.handoffs.every((h) => (h.count < c ? h.at <= r.at : h.at >= r.at));
    if (order(after).some((c) => c.reports.some((r) => fits(c.count, r)))) return '有空位也相合的回報沒有採用';
    return '';
  }
  function report(why, events, run) { // 縮到最小再印出
    let list = events;
    for (let i = 0; i < list.length - 1;) {
      const shorter = list.filter((_, k) => k !== i);
      if (broken(shorter.slice(0, -1), shorter.at(-1), run) === why) { list = shorter; i = 0; } else i += 1;
    }
    assert.fail(`${why}（目前場次 ${run}）：\n${list.map((e) => JSON.stringify(e)).join('\n')}`);
  }

  const seen = {};
  for (let step = 0, n = 0; step < STEPS;) {
    const events = [];
    const waiting = []; // 離線暫存、晚一點才送達
    let run = 'r1';
    let clock = BASE;
    const length = 5 + rnd(36);
    const size = 3 + rnd(6);
    for (let i = 0; i < length; i += 1) {
      clock += rnd(12) * 60000 + rnd(3) * 20000;
      if (!rnd(40)) run = run === 'r1' ? 'r2' : 'r3';
      const state = core.reduceTrack(events, run);
      const kind = ['handoff', 'handoff', 'handoff', 'handoff', 'manual', 'manual', 'undo', 'undo', 'fix', 'fix', 'void', 'delay', 'ready'][rnd(13)];
      const next = Math.min(state.current, size);
      const e = {
        id: `e${n += 1}`, run, kind: { manual: 'handoff', void: 'fix' }[kind] || kind, by: ['甲', '乙'][rnd(2)], car: ['A', 'B'][rnd(2)],
        count: rnd(3) ? Math.max(0, next - rnd(3)) : rnd(size + 1), at: iso(clock - [0, 0, 30000, 60000, 61000, 600000][rnd(6)]),
        delayMin: null, reason: '', refId: '', field: '', value: false, manual: kind === 'manual',
      };
      if (kind === 'manual' || kind === 'fix') { // 以某個已採用的時間為中心，容易碰到前後邊界
        const near = state.handoffs[rnd(state.handoffs.length || 1)];
        if (near) e.at = iso(Date.parse(near.at) + [-1200000, -61000, -1000, 0, 1000, 60000, 61000, 1200000][rnd(8)]);
      }
      if (kind === 'void') e.at = null;
      if (kind === 'undo') {
        const targets = events.filter((x) => x.kind === 'handoff' && x.run === run);
        if (!targets.length) continue;
        const target = targets[rnd(3) ? targets.length - 1 - rnd(Math.min(3, targets.length)) : rnd(targets.length)];
        Object.assign(e, { refId: target.id, count: target.count });
      }
      if (kind === 'delay') e.delayMin = rnd(20);
      if (kind === 'ready') Object.assign(e, { field: ['arrived', 'ready'][rnd(2)], value: !!rnd(2) });
      if (!rnd(6)) { waiting.push(e); continue; }
      const arriving = [e];
      while (waiting.length && !rnd(3)) arriving.push(waiting.splice(rnd(waiting.length), 1)[0]);
      if (!rnd(25) && events.length) arriving.push(events[rnd(events.length)]); // 重送
      for (const item of arriving) {
        const why = broken(events, item, run);
        if (why) report(why, [...events, item], run);
        const outcome = core.outcomeOf(events, item, run);
        seen[`${item.kind} ${outcome}`] = (seen[`${item.kind} ${outcome}`] || 0) + 1;
        events.push(item);
        step += 1;
      }
    }
  }
  for (const key of ['handoff accepted', 'handoff duplicate', 'handoff conflict', 'handoff stale', 'handoff replayed', 'undo accepted', 'undo conflict', 'fix accepted', 'fix conflict']) assert.ok(seen[key] > 20, `${key}：${seen[key]}`);
  if (process.env.TRACK_FUZZ_STEPS) console.log(seen);
});
