// 小幫手的「時間答案卡」內容：某一棒的起跑、交棒、最晚待命。純函式，不碰 DOM。
// 數字全部取自 race-store 的 view()（也就是棒次表那一套計算），這裡不另外算時間，只負責挑欄位與標示來源。
import { LEGS, codeOf, dateClock, standbyAt, toMs } from './relay-calc.js';

export const SCENARIO_LABEL = { sheet: '試算表算法', conservative: '保守情境' };
const WHAT = ['start', 'end', 'standby', 'all'];

/**
 * 後端給的查詢參數再檢查一次；不合格回傳 null。
 * leg 為 'my_next' 時是「提問者的下一棒」，由 resolveLookup 依這台裝置看到的進度決定是哪一棒。
 */
export function checkLookup(input) {
  if (!input) return null;
  const what = WHAT.includes(input.what) ? input.what : 'all';
  if (input.leg === 'my_next') return { leg: 'my_next', what };
  if (!Number.isInteger(input.leg) || input.leg < 1 || input.leg > LEGS) return null;
  return { leg: input.leg, what };
}

/**
 * 把「我的下一棒」換成實際棒次：提問者還沒跑完的棒次裡最前面的一棒（正在跑的也算）。
 * 後端只知道已同步的進度；預演、或這台手機有還沒同步的交棒時，要以畫面上的進度為準，所以在前端決定。
 * 找不到回傳 null。
 */
export function resolveLookup(lookup, { view, data, nickname }) {
  if (lookup.leg !== 'my_next') return lookup;
  if (!nickname) return null;
  const mine = data.legs.filter((leg) => leg.runner === nickname && leg.leg >= Math.max(view.main.current, 1));
  return mine.length && view.main.current <= LEGS ? { leg: mine[0].leg, what: lookup.what } : null;
}

/**
 * 交接點 count 的紀錄狀態：'pending' 只記在這台裝置、'conflict' 回報不一致待確認、'confirmed' 全隊已確認。
 * pendingIds：這台裝置尚未送出的交棒事件 id。
 */
function recordState(track, count, pendingIds) {
  const used = track.handoffs.find((x) => x.count === count);
  if (used && pendingIds.has(used.eventId)) return 'pending';
  if (track.conflicts.some((c) => c.count === count)) return 'conflict';
  return 'confirmed';
}
const RECORD_TEXT = {
  confirmed: '實際紀錄',
  pending: '這台手機記下的，還沒同步給全隊',
  conflict: '實際紀錄，但回報的時間不一致，等隊長確認',
};

/**
 * view：store.view()；data：store.data；pending：[{ id, kind, count }]（store.pendingEvents()）；status：{ practice, problem, lastSync, legsBehind }。
 * 回傳 { leg, title, scenario, rows: [{ key, label, time, source, asked }], plan, notes }。
 * time 為 null 表示無法預估；source：'actual'、'pending'、'conflict'、'estimate'、'overdue'、'unknown'。
 */
export function timeAnswer(lookup, { view, data, pending = [], status = {} }) {
  const pendingIds = new Set(pending.map((event) => event.id));
  const { leg, what } = lookup;
  const row = view.main.rows[leg - 1];
  const info = data.legs[leg - 1];
  const started = view.main.current > 0;
  const actual = (count) => {
    const state = recordState(view.track, count, pendingIds);
    return { source: state === 'confirmed' ? 'actual' : state, sourceText: RECORD_TEXT[state] };
  };
  const guess = (time, overdue = false) => (time === null
    ? { source: 'unknown', sourceText: '資料不足' }
    : overdue ? { source: 'overdue', sourceText: '已超過預估時間，還沒交棒' } : { source: 'estimate', sourceText: '預估' });

  const startRow = { key: 'start', label: '起跑', time: row.start, ...(row.startActual ? actual(leg - 1) : guess(row.start)) };
  const endRow = { key: 'end', label: leg === LEGS ? '抵達終點' : '交棒', time: row.end, ...(row.endActual ? actual(leg) : guess(row.end, row.overdue)) };
  const rows = [startRow, endRow];
  // 已經起跑的棒次不需要再待命
  if (!row.startActual) {
    // 待命時間和棒次表、交接單一樣，固定以試算表算法為準
    const standby = standbyAt(leg - 1, { sheet: view.sheet, startTime: data.startTime, config: view.config });
    rows.splice(1, 0, {
      key: 'standby', label: '最晚待命', time: standby,
      ...(standby === null ? guess(null) : { source: 'estimate', sourceText: `試算表算法的預估起跑前 ${view.config.standbyMin} 分` }),
    });
  }
  for (const item of rows) item.asked = what === 'all' || what === item.key;

  // 這一棒的預估是從哪一次交棒往後推的：那一次若只記在這台手機、或回報不一致，後面的預估都跟著不確定
  const unsettled = { pending: [], conflict: [] };
  if (rows.some((item) => item.source === 'estimate' || item.source === 'overdue')) {
    for (const used of view.track.handoffs) {
      if (used.count >= leg) continue;
      const state = recordState(view.track, used.count, pendingIds);
      if (state !== 'confirmed') unsettled[state].push(used.count);
    }
    for (const c of view.track.conflicts) if (c.count < leg && !unsettled.conflict.includes(c.count)) unsettled.conflict.push(c.count);
  }
  const handoffName = (count) => (count === 0 ? '第 1 棒出發' : `第 ${count} 棒交棒`);
  // 還沒同步的復原與更正不會留在已採用的交棒裡（被復原的那一筆直接消失），要另外從佇列看
  const CHANGE = { undo: '的復原', fix: '的時間更正' };
  const changes = pending.filter((event) => CHANGE[event.kind] && event.count <= leg)
    .map((event) => `${handoffName(event.count)}${CHANGE[event.kind]}`);

  // 起跑後才有「原計畫」可比；起跑前原計畫就是預估本身
  const planRow = started ? view.plan.rows[leg - 1] : null;
  const plan = planRow && planRow.start !== null && planRow.end !== null ? { start: planRow.start, end: planRow.end } : null;

  const notes = [];
  if (status.practice) notes.push(`這是預演資料，不是真實進度。${data.startAssumed ? `正式的起跑時間還沒設定，預演先假設 ${dateClock(toMs(data.startTime))} 起跑。` : ''}`);
  if (status.legsBehind) notes.push('棒次表剛有人修改，這台裝置還沒更新到最新版，下面是舊版的數字，請稍後再看。');
  if (status.hasTrack === false) notes.push('還沒取得交棒進度，下面只是照表定時間的預估。');
  else if (status.problem === 'offline') notes.push(`目前離線，用的是${status.lastSync ? ` ${dateClock(status.lastSync)} ` : '先前'}取得的進度，不一定是最新的。`);
  else if (status.problem) notes.push(`剛才沒有連上後端，用的是${status.lastSync ? ` ${dateClock(status.lastSync)} ` : '先前'}取得的進度，不一定是最新的。`);
  const local = [...unsettled.pending.map(handoffName), ...new Set(changes)];
  if (local.length) notes.push(`這些時間是依這台手機還沒同步的紀錄（${local.join('、')}）算的，同步後可能改變。`);
  if (unsettled.conflict.length) notes.push(`${unsettled.conflict.map(handoffName).join('、')}的回報不一致，等隊長確認；預估可能改變。`);
  if (toMs(data.startTime) === null && !started) notes.push('還沒設定起跑時間，所以算不出預估。');
  else if (rows.some((item) => item.source === 'unknown')) notes.push('前面有棒次還沒填配速或距離，或缺少交棒紀錄，所以算不出來，不猜。');

  return {
    leg,
    title: `第 ${leg} 棒（${codeOf(leg)}）${info.runner ? ` ${info.runner}` : ''}`,
    scenario: SCENARIO_LABEL[view.scenario],
    scenarioNote: `起跑、交棒的預估用「${SCENARIO_LABEL[view.scenario]}」；最晚待命固定用試算表算法（和交接單一致）。`,
    rows: rows.map((item) => ({ ...item, text: item.time === null ? '無法預估' : dateClock(item.time) })),
    plan: plan && { ...plan, text: `${dateClock(plan.start)} → ${dateClock(plan.end)}` },
    notes,
    at: view.now,
  };
}
