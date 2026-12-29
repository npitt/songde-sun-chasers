'use strict';
// 交棒歸納：已採用的交接只會因為它自己的復原、隊長的更正而改變（經由 API 重現審查第 3 條的情境）。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const MIN = 60000;
const ok = (r) => { assert.ok(r.ok, JSON.stringify(r.error)); return r.data; };

/** 時間以「第 1 棒出發後幾分鐘」表示；假時鐘會撥到事件發生的當下。 */
function race() {
  const b = createBackend();
  b.admin();
  b.user('a@example.com', 'member', { nickname: '甲' });
  b.user('b@example.com', 'member', { nickname: '乙' });
  const call = (who, action, params) => b.call(action, who === 'admin' ? b.admin() : b.token(`${who}@example.com`), params);
  ok(call('admin', 'saveLegs', { version: ok(call('admin', 'getLegs')).version, slots: [], captains: { A: ['甲'], B: ['乙'] } }));
  const { run } = ok(call('admin', 'getTrack'));
  const start = Date.now();
  const iso = (min) => new Date(start + min * MIN).toISOString();
  let n = 0;
  /** 在 now 分按下或指定時間；received 是送達的時間（離線補送）。 */
  const send = (who, kind, count, now, extra = {}, received = now) => {
    const target = start + received * MIN - (Date.now() + b.state.offset);
    if (target > 0) b.advance(target);
    const eventId = extra.eventId || `e${n += 1}`;
    const sentAt = new Date(Date.now() + b.state.offset).toISOString();
    return { ...ok(call(who, 'checkIn', { run, kind, count, deviceAt: iso(now), sentAt, ...extra, eventId })), eventId };
  };
  const minutes = (r) => r.handoffs.map((h) => [h.count, Math.round((Date.parse(h.at) - start) / MIN)]);
  return { b, call, send, iso, minutes };
}

describe('先前沒有採用的回報不會擠掉已採用的交接', () => {
  test('情境 A：第 3 次作廢、第 4 次已採用、晚送的第 3 次被擋；隊長微調第 4 次 → 第 4 次維持採用，目前棒次不倒退', () => {
    const w = race();
    [[0, 0], [1, 40], [2, 80], [3, 100], [4, 120]].forEach(([count, min]) => w.send('a', 'handoff', count, min));
    w.send('admin', 'fix', 3, 121, { at: null });
    assert.equal(w.send('b', 'handoff', 3, 122).outcome, 'conflict');
    const r = w.send('admin', 'fix', 4, 125, { at: w.iso(119) });
    assert.equal(r.outcome, 'accepted');
    assert.equal('warning' in r, false);
    assert.deepEqual(w.minutes(r), [[0, 0], [1, 40], [2, 80], [4, 119]]);
    assert.deepEqual([r.missing, r.conflicts.map((c) => [c.count, c.reason])], [[3], [[3, 'order']]]);
  });
  test('情境 B：第 3 次有兩筆回報、之後補登第 2 次；原回報人的復原延遲送達 → 第 2 次不受影響，並有明確說明', () => {
    const w = race();
    w.send('a', 'handoff', 0, 0);
    w.send('a', 'handoff', 1, 40);
    const three = w.send('a', 'handoff', 3, 120);
    assert.equal(w.send('b', 'handoff', 3, 110, {}, 121).outcome, 'conflict');
    const late = w.send('b', 'handoff', 2, 122, { at: w.iso(115) });
    assert.equal(late.outcome, 'accepted');
    const r = w.send('a', 'undo', 3, 120.2, { refId: three.eventId }, 125);
    assert.deepEqual(w.minutes(r), [[0, 0], [1, 40], [2, 115]]);
    assert.deepEqual(r.conflicts.map((c) => [c.count, c.reason]), [[3, 'order']]);
    assert.equal(r.outcome, 'conflict');
    assert.equal(r.warning, '已復原，但第 3 次交接剩下的回報時間和前後的交接不合，因此沒有採用，已標示為待確認');
  });
  test('剩下的回報相合時照常遞補：accepted、沒有 warning', () => {
    const w = race();
    w.send('a', 'handoff', 0, 0);
    const one = w.send('a', 'handoff', 1, 40);
    w.send('b', 'handoff', 1, 45);
    const r = w.send('a', 'undo', 1, 40.2, { refId: one.eventId }, 46);
    assert.deepEqual([r.outcome, 'warning' in r, w.minutes(r), r.conflicts], ['accepted', false, [[0, 0], [1, 45]], []]);
  });
  test('更正擠掉後一次、由那一次的另一筆遞補：仍有說明', () => {
    const w = race();
    [[0, 0], [1, 40], [2, 80]].forEach(([count, min]) => w.send('a', 'handoff', count, min));
    assert.equal(w.send('b', 'handoff', 2, 80.8).outcome, 'duplicate');
    const r = w.send('admin', 'fix', 1, 90, { at: w.iso(80.5) });
    assert.equal(r.outcome, 'conflict');
    assert.equal(r.warning, '這個時間晚於第 2 次交接，那次交接已改用另一筆回報的時間');
    assert.deepEqual([r.conflicts, r.handoffs.length], [[], 3]);
  });
});
