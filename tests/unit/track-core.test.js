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
