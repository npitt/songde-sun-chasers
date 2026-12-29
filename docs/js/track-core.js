// 交棒事件的歸納：把「只增不改」的事件序列變成目前狀態。純函式，不碰 DOM。
// 與後端 Track.gs 的 reduceTrack_ 規則相同，兩邊以 tests/fixtures/track-vectors.json 驗證。

const LAST = 30;
const KINDS = ['handoff', 'undo', 'delay', 'ready', 'fix'];
const SAME_MS = 60000; // 兩車回報相差在一分鐘內視為同一次交接
const time = (e) => (e.at === null || e.at === undefined ? NaN : Date.parse(e.at));

/** 目前場次中可用的事件；相同 id 只取第一筆，看不懂的資料略過。 */
function usableEvents(events, run) {
  const seen = new Set();
  return events.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    if (e.run !== run || !KINDS.includes(e.kind) || !Number.isInteger(e.count) || e.count < 0 || e.count > LAST) return false;
    return (e.kind === 'fix' && e.at === null) || !Number.isNaN(time(e));
  });
}

/**
 * 依收到的順序逐筆推進，回傳 { live, adopted, delays }；與後端的 foldTrack_ 相同。
 * live[count]：未復原的回報，依收到的順序。adopted[count]：採用的那一筆或 null；採用的時間必須隨 count 遞增（可相等）。
 *   - 一般回報：這個 count 還沒有採用的，而且時間在前後已採用的交接之間，才採用；它不會影響別的交接。
 *   - undo：拿掉那一筆回報。
 *   - fix：取代這個 count 之前的全部回報，at 為 null 則是全部作廢。早於前面已採用的時間就不採用；
 *     否則採用，並讓後面時間較早的交接失去採用。只有 fix 能讓別的交接失去採用。
 *   - undo 與 fix 之後，依收到的順序逐一檢查沒有採用的回報，補進空的位置；不會擠掉任何已採用的。
 */
function foldTrack(usable) {
  const live = Array.from({ length: LAST + 1 }, () => []);
  const adopted = live.map(() => null);
  const delays = live.map(() => null);
  const tooEarly = (e) => adopted.some((x) => x && x.count < e.count && time(x) > time(e));
  const blockers = (e) => adopted.filter((x) => x && x.count > e.count && time(x) < time(e));
  const adoptIfFits = (e) => { if (!adopted[e.count] && !tooEarly(e) && !blockers(e).length) adopted[e.count] = e; };
  usable.forEach((e, index) => {
    if (e.kind === 'handoff') {
      live[e.count].push(e);
      adoptIfFits(e);
    } else if (e.kind === 'delay') {
      delays[e.count] = e;
    } else if (e.kind === 'undo' || e.kind === 'fix') {
      if (e.kind === 'undo') {
        live.forEach((reports, count) => {
          const target = reports.find((x) => x.kind === 'handoff' && x.id === e.refId);
          if (!target) return;
          // 延誤屬於被復原的那次交棒，重新交棒不沿用；復原沒有採用的回報則不影響
          if (target === (adopted[count] || reports[0])) delays[count] = null;
          if (target === adopted[count]) adopted[count] = null;
          live[count] = reports.filter((x) => x !== target);
        });
      } else {
        live[e.count] = e.at === null ? [] : [e];
        adopted[e.count] = null;
        if (e.at === null) delays[e.count] = null;
        else if (!tooEarly(e)) {
          for (const x of blockers(e)) adopted[x.count] = null;
          adopted[e.count] = e;
        }
      }
      for (const x of usable.slice(0, index + 1)) if (live[x.count].includes(x)) adoptIfFits(x);
    }
  });
  return { live, adopted, delays };
}

/**
 * events 依收到的順序排列：{ id, run, kind, count, at, by, car, delayMin, reason, refId, field, value, manual }。
 * 回傳 { log, handoffs, missing, conflicts, ready, current }。
 */
export function reduceTrack(events, run) {
  const usable = usableEvents(events, run);
  const { live, adopted, delays } = foldTrack(usable);
  const ready = {};
  for (const e of usable.filter((x) => x.kind === 'ready')) {
    const entry = ready[e.count] ??= { arrived: {}, ready: null };
    const mark = e.value ? { by: e.by, at: e.at } : null;
    if (e.field === 'ready') entry.ready = mark;
    else if (e.field === 'arrived' && ['A', 'B'].includes(e.car)) {
      if (mark) entry.arrived[e.car] = mark;
      else delete entry.arrived[e.car];
    }
  }
  for (const [count, entry] of Object.entries(ready)) if (!entry.ready && !Object.keys(entry.arrived).length) delete ready[count];

  const handoffs = [];
  const conflicts = [];
  live.forEach((reports, count) => {
    if (!reports.length) return;
    const used = adopted[count];
    const list = used ? [used, ...reports.filter((e) => e !== used)] : reports; // 採用的排第一筆，其餘依收到的順序
    if (!used || list.some((e) => Math.abs(time(e) - time(used)) > SAME_MS)) {
      conflicts.push({
        count, reason: used ? 'time' : 'order',
        reports: list.map((e) => ({ eventId: e.id, at: e.at, by: e.by, car: e.car, delayMin: e.delayMin || 0 })),
      });
    }
    if (!used) return;
    const delay = delays[count] || used;
    handoffs.push({
      count, at: used.at, eventId: used.id, by: used.by, car: used.car,
      delayMin: delay.delayMin || 0, reason: delay.reason || '', manual: !!used.manual, fixed: used.kind === 'fix',
    });
  });

  const max = handoffs.length ? handoffs[handoffs.length - 1].count : -1;
  const missing = [];
  for (let n = 0; n < max; n += 1) if (!adopted[n]) missing.push(n);
  const log = [];
  for (let n = 0; adopted[n]; n += 1) log.push(adopted[n].at);
  return { log, handoffs, missing, conflicts, ready, current: max + 1 };
}

/**
 * 新事件送出時的結果：accepted、replayed、duplicate、conflict、stale。events 不含這一筆。
 * conflict 包含：交棒或更正沒有被採用、讓別的交接失去採用，以及復原後剩下的回報都不能採用。
 */
export function outcomeOf(events, event, run) {
  // 先看場次：清除紀錄前就存下的事件，重送時也是 stale
  if (event.run !== run) return 'stale';
  if (events.some((e) => e.id === event.id)) return 'replayed';
  if (!['handoff', 'fix', 'undo'].includes(event.kind)) return 'accepted';
  const before = reduceTrack(events, run);
  const after = reduceTrack([...events, event], run);
  const unadopted = (count) => after.conflicts.some((c) => c.reason === 'order' && c.count === count);
  const dropped = before.handoffs.some((x) => unadopted(x.count)
    || (x.count !== event.count && !after.handoffs.some((y) => y.eventId === x.eventId)));
  if (dropped || (event.kind !== 'undo' && unadopted(event.count))) return 'conflict';
  if (event.kind !== 'handoff') return 'accepted';
  const used = after.handoffs.find((x) => x.count === event.count);
  if (!used || used.eventId === event.id) return 'accepted';
  return Math.abs(Date.parse(used.at) - time(event)) > SAME_MS ? 'conflict' : 'duplicate';
}

/** 後端給的是歸納後的狀態；還原成等價的事件，才能把這台裝置尚未送出的事件疊上去。 */
export function eventsFromTrack(track) {
  const { run } = track;
  const base = { run, delayMin: 0, reason: '', refId: '', field: '', value: false, manual: false };
  const out = [];
  // 已採用的先放、其餘回報後放：沒有採用的都和已採用的不合，歸納出來才會和後端相同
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
