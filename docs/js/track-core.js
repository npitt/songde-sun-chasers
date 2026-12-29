// 交棒事件的歸納：把「只增不改」的事件序列變成目前狀態。純函式，不碰 DOM。
// 與後端 Track.gs 的 reduceTrack_ 規則相同，兩邊以 tests/fixtures/track-vectors.json 驗證。

const LAST = 30;
const SAME_MS = 60000; // 兩車回報相差在一分鐘內視為同一次交接
const time = (e) => (e.at === null || e.at === undefined ? NaN : Date.parse(e.at));

/**
 * 決定每個 count 的第一筆回報是否採用；採用的時間必須隨 count 遞增（可相等）。
 * 依收到的順序處理：順序不合時，先被採用的優先，晚到的補報不會讓後面的交接失效。
 * 例外是隊長的 fix：可以擠掉後面時間較早的交接，但仍不可早於前面已採用的時間。
 * 最後再看一次沒被採用的，擋住它的交接若已被 fix 擠掉就可以採用。
 */
function adoptReports(accepted, byCount) {
  const adopted = byCount.map(() => false);
  const at = (count) => time(byCount[count].reports[0]);
  const tooEarly = (count) => adopted.some((used, other) => used && other < count && at(other) > at(count));
  const tooLate = (count) => adopted.flatMap((used, other) => (used && other > count && at(other) < at(count) ? [other] : []));
  const queue = accepted.filter((e) => byCount[e.count].reports[0] === e).map((e) => e.count);
  for (const count of queue) {
    if (tooEarly(count)) continue;
    const after = tooLate(count);
    if (after.length && byCount[count].reports[0].kind !== 'fix') continue;
    for (const other of after) adopted[other] = false;
    adopted[count] = true;
  }
  for (const count of queue) {
    if (!adopted[count] && !tooEarly(count) && !tooLate(count).length) adopted[count] = true;
  }
  return adopted;
}

/**
 * events 依收到的順序排列：{ id, run, kind, count, at, by, car, delayMin, reason, refId, field, value, manual }。
 * 回傳 { log, handoffs, missing, conflicts, ready, current }。
 */
export function reduceTrack(events, run) {
  const seen = new Set();
  const accepted = [];
  const byCount = Array.from({ length: LAST + 1 }, () => ({ reports: [], fixed: false, delay: null, arrived: {}, ready: null }));
  for (const e of events) {
    if (e.run !== run || seen.has(e.id)) continue;
    seen.add(e.id);
    const slot = Number.isInteger(e.count) ? byCount[e.count] : undefined;
    if (!slot) continue;
    accepted.push(e);
    if (e.kind === 'handoff') {
      if (!Number.isNaN(time(e))) slot.reports.push(e);
    } else if (e.kind === 'fix') {
      // 裁決取代它之前的所有回報；at 為 null 表示全部作廢
      if (e.at !== null && Number.isNaN(time(e))) continue;
      if (e.at === null) slot.delay = null; // 整個交接作廢，延誤也不留
      slot.fixed = e.at !== null;
      slot.reports = slot.fixed ? [e] : [];
    } else if (e.kind === 'undo') {
      for (const item of byCount) {
        const [used] = item.reports;
        // 復原的是有效的那次交棒：延誤屬於它，重新交棒不沿用
        if (used?.kind === 'handoff' && used.id === e.refId) item.delay = null;
        item.reports = item.reports.filter((x) => x.kind !== 'handoff' || x.id !== e.refId);
      }
    } else if (e.kind === 'delay') {
      slot.delay = { delayMin: e.delayMin || 0, reason: e.reason || '' };
    } else if (e.kind === 'ready') {
      const mark = e.value ? { by: e.by, at: e.at } : null;
      if (e.field === 'ready') slot.ready = mark;
      else if (e.field === 'arrived' && mark) slot.arrived[e.car] = mark;
      else if (e.field === 'arrived') delete slot.arrived[e.car];
    }
  }

  const handoffs = [];
  const conflicts = [];
  const ready = {};
  const adopted = adoptReports(accepted, byCount);
  byCount.forEach((slot, count) => {
    if (slot.ready || Object.keys(slot.arrived).length) ready[count] = { arrived: slot.arrived, ready: slot.ready };
    const { reports } = slot;
    if (!reports.length) return;
    const [first] = reports;
    const at = time(first);
    const conflict = (reason) => conflicts.push({
      count, reason,
      reports: reports.map((e) => ({ eventId: e.id, at: e.at, by: e.by, car: e.car, delayMin: e.delayMin || 0 })),
    });
    if (!adopted[count]) { conflict('order'); return; }
    if (reports.some((e) => Math.abs(time(e) - at) > SAME_MS)) conflict('time');
    handoffs.push({
      count, at: first.at, eventId: first.id, by: first.by, car: first.car,
      delayMin: slot.delay ? slot.delay.delayMin : first.delayMin || 0,
      reason: slot.delay ? slot.delay.reason : first.reason || '',
      manual: !!first.manual, fixed: first.kind === 'fix',
    });
  });

  const byNumber = new Map(handoffs.map((x) => [x.count, x]));
  const max = handoffs.length ? handoffs[handoffs.length - 1].count : -1;
  const missing = [];
  for (let n = 0; n < max; n += 1) if (!byNumber.has(n)) missing.push(n);
  const log = [];
  for (let n = 0; byNumber.has(n); n += 1) log.push(byNumber.get(n).at);
  return { log, handoffs, missing, conflicts, ready, current: max + 1 };
}

/** 新事件送出時的結果：accepted、replayed、duplicate、conflict、stale。events 不含這一筆。 */
export function outcomeOf(events, event, run) {
  // 先看場次：清除紀錄前就存下的事件，重送時也是 stale
  if (event.run !== run) return 'stale';
  if (events.some((e) => e.id === event.id)) return 'replayed';
  if (event.kind !== 'handoff' && event.kind !== 'fix') return 'accepted';
  const orders = (state) => state.conflicts.filter((c) => c.reason === 'order').map((c) => c.count);
  const before = orders(reduceTrack(events, run));
  const after = reduceTrack([...events, event], run);
  if (orders(after).some((n) => n === event.count || !before.includes(n))) return 'conflict';
  if (event.kind === 'fix') return 'accepted';
  const used = after.handoffs.find((x) => x.count === event.count);
  if (!used || used.eventId === event.id) return 'accepted';
  return Math.abs(Date.parse(used.at) - time(event)) > SAME_MS ? 'conflict' : 'duplicate';
}

/** 後端給的是歸納後的狀態；還原成等價的事件，才能把這台裝置尚未送出的事件疊上去。 */
export function eventsFromTrack(track) {
  const { run } = track;
  const base = { run, delayMin: 0, reason: '', refId: '', field: '', value: false, manual: false };
  const out = [];
  // 已採用的先放、其餘回報後放：先到者優先，歸納出來才會和後端相同
  const conflicts = new Map((track.conflicts || []).map((c) => [c.count, c]));
  for (const x of track.handoffs || []) {
    const own = conflicts.get(x.count)?.reports.find((r) => r.eventId === x.eventId);
    out.push({
      ...base, id: x.eventId, kind: x.fixed ? 'fix' : 'handoff', count: x.count, at: x.at, by: x.by, car: x.car,
      delayMin: own ? own.delayMin : x.delayMin, reason: x.reason, manual: x.manual,
    });
    // 有衝突時看得到回報自己附帶的值；和目前採用的延誤不同，表示另外補記過
    if (own && own.delayMin !== x.delayMin) out.push({ ...base, id: `delay-${x.count}`, kind: 'delay', count: x.count, at: x.at, by: x.by, car: x.car, delayMin: x.delayMin, reason: x.reason });
  }
  for (const [count, conflict] of conflicts) {
    for (const r of conflict.reports || []) {
      if (!out.some((e) => e.id === r.eventId)) out.push({ ...base, id: r.eventId, kind: 'handoff', count, at: r.at, by: r.by, car: r.car, delayMin: r.delayMin });
    }
  }
  for (const [key, mark] of Object.entries(track.ready || {})) {
    const count = Number(key);
    for (const [car, m] of Object.entries(mark.arrived || {})) {
      if (m) out.push({ ...base, id: `arrived-${count}-${car}`, kind: 'ready', count, at: m.at, by: m.by, car, field: 'arrived', value: true });
    }
    if (mark.ready) out.push({ ...base, id: `ready-${count}`, kind: 'ready', count, at: mark.ready.at, by: mark.ready.by, car: '', field: 'ready', value: true });
  }
  return out;
}

/** 後端狀態加上尚未送出的事件。 */
export function overlay(track, pending) {
  return { ...track, ...reduceTrack([...eventsFromTrack(track), ...pending], track.run) };
}
