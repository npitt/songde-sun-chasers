// 小幫手的「時間答案卡」內容：某一棒的起跑、交棒、最晚待命。純函式，不碰 DOM。
// 數字全部取自 race-store 的 view()（也就是棒次表那一套計算），這裡不另外算時間，只負責挑欄位與標示來源。
import { LEGS, codeOf, dateClock, standbyAt, toMs } from './relay-calc.js';

export const SCENARIO_LABEL = { sheet: '試算表算法', conservative: '保守情境' };
const WHAT = ['start', 'end', 'standby', 'all'];

/** 後端給的查詢參數再檢查一次；不合格回傳 null。 */
export function checkLookup(input) {
  if (!input || !Number.isInteger(input.leg) || input.leg < 1 || input.leg > LEGS) return null;
  return { leg: input.leg, what: WHAT.includes(input.what) ? input.what : 'all' };
}

/**
 * 交接點 count 的紀錄狀態：'pending' 只記在這台裝置、'conflict' 回報不一致待確認、'confirmed' 全隊已確認。
 * pendingIds：這台裝置尚未送出的事件 id。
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
 * view：store.view()；data：store.data；pendingIds：Set；status：{ practice, problem, lastSync, legsBehind }。
 * 回傳 { leg, title, scenario, rows: [{ key, label, time, source, asked }], plan, notes }。
 * time 為 null 表示無法預估；source：'actual'、'pending'、'conflict'、'estimate'、'overdue'、'unknown'。
 */
export function timeAnswer(lookup, { view, data, pendingIds = new Set(), status = {} }) {
  const { leg, what } = lookup;
  const row = view.main.rows[leg - 1];
  const info = data.legs[leg - 1];
  const started = view.main.current > 0;
  const actual = (count) => {
    const state = recordState(view.track, count, pendingIds);
    return { source: state === 'confirmed' ? 'actual' : state, sourceText: RECORD_TEXT[state] };
  };
  const guess = (time, overdue = false) => (time === null
    ? { source: 'unknown', sourceText: '資料不足，無法預估' }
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
      ...(standby === null ? guess(null) : { source: 'estimate', sourceText: `預估（提前 ${view.config.standbyMin} 分）` }),
    });
  }
  for (const item of rows) item.asked = what === 'all' || what === item.key;

  // 起跑後才有「原計畫」可比；起跑前原計畫就是預估本身
  const planRow = started ? view.plan.rows[leg - 1] : null;
  const plan = planRow && planRow.start !== null && planRow.end !== null ? { start: planRow.start, end: planRow.end } : null;

  const notes = [];
  if (status.practice) notes.push('這是預演資料，不是真實進度。');
  if (toMs(data.startTime) === null && !started) notes.push('還沒設定起跑時間，所以算不出預估。');
  else if (rows.some((item) => item.source === 'unknown')) notes.push('前面有棒次還沒填配速或距離，或缺少交棒紀錄，所以算不出來，不猜。');
  if (status.legsBehind) notes.push('棒次表剛有人修改，這台裝置還沒更新到最新版，請稍後再看。');
  if (status.problem === 'offline') notes.push(`目前離線，用的是${status.lastSync ? ` ${dateClock(status.lastSync)} ` : '先前'}取得的資料，不一定是最新的。`);
  else if (status.problem) notes.push(`剛才沒有連上後端，用的是${status.lastSync ? ` ${dateClock(status.lastSync)} ` : '先前'}取得的資料，不一定是最新的。`);

  return {
    leg,
    title: `第 ${leg} 棒（${codeOf(leg)}）${info.runner ? ` ${info.runner}` : ''}`,
    scenario: SCENARIO_LABEL[view.scenario],
    rows: rows.map((item) => ({ ...item, text: item.time === null ? '無法預估' : dateClock(item.time) })),
    plan: plan && { ...plan, text: `${dateClock(plan.start)} → ${dateClock(plan.end)}` },
    notes,
    at: view.now,
  };
}
