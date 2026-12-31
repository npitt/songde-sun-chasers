// 比賽模式的狀態卡：目前進度、一鍵交棒與復原、延誤、衝突裁決、各人的位置分享連結。
// 網站不讀取任何人的 GPS；真實位置由隊員自己用 Google 地圖 App 分享。
import { api, errorText } from './api.js';
import { racePhase } from './phase.js';
import { hasRole, showRelogin } from './auth.js';
import { h, select, toast, withBusy } from './ui.js';
import { ROUTE } from './route-data.js';
import {
  LEGS, clock, dateClock, clockRange, dateRange, span, isNight, parseCoord, standbyAt, deviation, totalDelayMin,
  cutoffReport, finishCutoff, calibrations, toLocalInput, fromLocalInput, toMs,
} from './relay-calc.js';
import { weatherFor } from './weather.js';

const UNDO_MS = 30000;
const CLOCK_WARN_MS = 30000;
const SAME_REPORT_MS = 60000; // 與 track-core.js 相同：相差在一分鐘內視為同一次交接
const DELAY_REASONS = ['等待下一棒', '塞車', '找不到停車位', '走錯路', '受傷或不舒服', '其他'];
// 與後端相同；不符合的連結一律不做成超連結
const MEET_LINK = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/; // 與後端 isMeetUrl_ 相同
const SHARE_LINK = /^https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]{5,64}(\?[A-Za-z0-9_=&.%-]{0,100})?$/;

const rad = (deg) => (deg * Math.PI) / 180;
function km(a, b) {
  const s = Math.sin(rad(b[0] - a[0]) / 2) ** 2
    + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(s));
}

let geometry = null;
/** cum：路線各點的累計公里；marks[n]：第 n 接力區在路線上的累計公里（0 為起點、30 為終點）。 */
function getGeometry() {
  if (geometry) return geometry;
  const { line, points } = ROUTE;
  const cum = [0];
  for (let i = 1; i < line.length; i += 1) cum.push(cum[i - 1] + km(line[i - 1], line[i]));
  const marks = [0];
  let from = 0;
  for (const point of points) {
    let best = from;
    let bestKm = Infinity;
    // 只往前找一段距離，避免路線折返時對到後面的路段
    for (let i = from; i < line.length && cum[i] - cum[from] < 15; i += 1) {
      const d = km(line[i], point);
      if (d < bestKm) { bestKm = d; best = i; }
    }
    marks.push(cum[best]);
    from = best;
  }
  marks.push(cum[cum.length - 1]);
  geometry = { cum, marks };
  return geometry;
}

/** 第 leg 棒跑到 fraction（0–1）時在路線上的座標。 */
export function positionOnLeg(leg, fraction) {
  const { cum, marks } = getGeometry();
  const target = marks[leg - 1] + (marks[leg] - marks[leg - 1]) * Math.min(1, Math.max(0, fraction));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < target) i += 1;
  const span = cum[i] - cum[i - 1];
  const t = span > 0 ? (target - cum[i - 1]) / span : 0;
  const [a, b] = [ROUTE.line[i - 1], ROUTE.line[i]];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** 第 n 接力區的座標；0 是起點，30 是終點。棒次表的座標讀不出來時，用路線資料。 */
export function relayPoint(n, legs = []) {
  const point = parseCoord(n <= 0 ? legs[0]?.start : legs[n - 1]?.end);
  if (point) return point;
  if (n <= 0) return ROUTE.line[0];
  return n >= LEGS ? ROUTE.line[ROUTE.line.length - 1] : ROUTE.points[n - 1];
}
const coords = ([lat, lng]) => `${lat.toFixed(5)},${lng.toFixed(5)}`;
const showOnMap = (point) => `https://www.google.com/maps/search/?api=1&query=${coords(point)}`;
export const navigateTo = (point) => `https://www.google.com/maps/dir/?api=1&destination=${coords(point)}`;
export const outLink = (href, label, cls = 'btn btn-ghost') => h('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer' }, label);

export const relayName = (n) => (n <= 0 ? '起點' : n >= LEGS ? '終點' : `第 ${n} 接力區`);
export const runnerText = (leg) => `${leg.runner || '跑者未定'}${leg.car ? `（${leg.car} 車）` : ''}`;
export const handoffName = (n) => (n <= 0 ? '第 1 棒出發' : n >= LEGS ? '抵達終點' : `第 ${n} 棒交接`);
export const clean = (list) => list.flat(Infinity).filter(Boolean);
/** 有正負的緩衝：「還有 2 小時 5 分」或「不足 12 分」。 */
export const bufferText = (ms) => (ms === null ? '—' : ms < 0 ? `不足 ${span(ms)}` : `還有 ${span(ms)}`);

/** count 這次交接前後的有效交接時間；沒有則為 null。 */
function neighbors(store, count) {
  const { handoffs } = store.track();
  const before = handoffs.filter((x) => x.count < count).pop();
  const after = handoffs.find((x) => x.count > count);
  return { low: before ? Date.parse(before.at) : null, high: after ? Date.parse(after.at) : null };
}
/** 隊長裁決或更正前的檢查：後端不擋順序不合的時間，所以先說明後果並再次確認。 */
export function confirmFix(store, count, at) {
  if (at === null) return true;
  const { low, high } = neighbors(store, count);
  const time = Date.parse(at);
  const show = (ms) => dateClock(ms, { seconds: true });
  if (low !== null && time < low) return confirm(`${show(time)} 早於前一次交接（${show(low)}），「${handoffName(count)}」會因為順序不合而不被採用。確定要用這個時間？`);
  if (high !== null && time > high) return confirm(`${show(time)} 晚於後一次交接（${show(high)}），後面的交接會因為順序不合而失效。確定要用這個時間？`);
  return true;
}

/** 某人還沒開始的下一棒與最晚待命時間；沒有則為 null。 */
export function nextTurn(view, legs, nickname, startTime) {
  const leg = nickname ? legs.find((l) => l.leg > view.main.current && l.runner === nickname) : null;
  if (!leg) return null;
  return { leg, standby: standbyAt(leg.leg - 1, { sheet: view.sheet, startTime, config: view.config }) };
}

/**
 * store：race-store 的實例。compact：首頁用的精簡版，不顯示「貼上我的分享連結」。
 * onCalibration：按下「看校準建議」時呼叫。
 * 回傳 { el, load, refresh }；載入失敗時在卡片內顯示錯誤，不影響棒次表。
 */
export function createTrack(me, { store, compact = false, onCalibration = null }) {
  // 賽前（4/8 以前）還沒起跑時沒有東西需要補登，先不顯示；預演模式照常顯示，才能練習
  const tooEarlyForLate = (count) => count === 0 && racePhase() === 'before' && !store.practice;
  const isMember = hasRole(me, 'member');
  const isAdmin = hasRole(me, 'admin');
  // 標題常駐，只在文字改變時更新，朗讀軟體才不會每 30 秒重唸一次
  const heading = h('h3', { class: 'track-now', 'aria-live': 'polite' }, '進度載入中');
  const sync = h('div', { class: 'track-sync', role: 'status' });
  const noticeBox = h('div');
  const queueBox = h('div');
  const body = h('div');
  const alerts = h('div');
  const controls = h('div');
  const weatherLine = h('p', { class: 'muted track-weather', hidden: true });
  const extra = h('div');
  const status = h('div', { class: 'track-status' }, heading, body, alerts, controls, weatherLine, extra);
  const share = h('div', { class: 'track-share' });
  const el = h('section', { class: 'card track', 'aria-labelledby': 'h-track' },
    h('h2', { id: 'h-track' }, '即時進度'), sync, noticeBox, queueBox, status, share);
  let recent = null; // 剛按下的交棒：{ eventId, count, at, until }
  let recentTimer = 0;
  let busy = false; // 舊後端打卡送出中
  let shareKey = null;
  const keys = new Map();

  /** 內容沒有改變就不重畫，正在填的欄位才不會被清掉。 */
  function paint(node, key, build) {
    const next = JSON.stringify(key);
    if (keys.get(node) === next) return;
    keys.set(node, next);
    node.replaceChildren(...clean([build()]));
  }
  const setHeading = (text) => { if (heading.textContent !== text) heading.textContent = text; };

  // ---- 同步狀態 ----
  function drawSync() {
    const s = store.sync;
    const waiting = s.pending ? `・尚未同步 ${s.pending} 筆` : '';
    const last = s.lastSync ? (Date.now() - s.lastSync < 12 * 3600e3 ? clock(s.lastSync) : dateClock(s.lastSync)) : '';
    let level = 'ok';
    let text = last ? `已同步 ${last}` : '連線中…';
    if (store.practice) { level = 'warn'; text = '預演中，不會寫入正式紀錄'; }
    else if (s.problem === 'expired') { level = 'warn'; text = `登入已過期${s.pending ? `・${s.pending} 筆未送出` : ''}${last ? `・最後更新 ${last}` : ''}`; }
    else if (s.mismatch) { level = 'warn'; text = `後端版本不符，${s.pending + s.blocked.length} 筆紀錄暫存在這台裝置`; }
    else if (s.problem === 'offline') { level = 'warn'; text = `離線${waiting}${last ? `・最後更新 ${last}` : ''}`; }
    else if (s.problem) { level = 'warn'; text = `${s.problemText}${waiting}${last ? `・最後更新 ${last}` : ''}`; }
    else if (s.pending) text = `傳送中${waiting}`;
    else if (s.blocked.length) { level = 'warn'; text = `有 ${s.blocked.length} 筆紀錄${s.blocked.every((i) => i.stale) ? '需要處理' : '被拒絕'}，請看下方${last ? `・最後更新 ${last}` : ''}`; }
    const legacy = !store.practice && !!store.data && !store.v2;
    if (s.others.count) { level = 'warn'; text += `・另一個帳號 ${s.others.count} 筆未送出`; }
    const gap = Math.abs(s.clockGap) > CLOCK_WARN_MS ? Math.round(Math.abs(s.clockGap) / 1000) : 0;
    paint(noticeBox, [s.others, gap], () => [
      s.others.count ? h('div', { class: 'notice notice-warn' },
        h('p', {}, `這台裝置有另一個帳號${s.others.names.length ? `（${s.others.names.join('、')}）` : ''}的 ${s.others.count} 筆交棒紀錄尚未送出，請用原本的帳號登入。`),
        h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => showRelogin({ switching: true }) }, '切換帳號登入')) : null,
      gap ? h('p', { class: 'notice notice-warn' }, `這支手機的時間與伺服器相差約 ${gap} 秒，請開啟自動設定時間。`) : null,
    ]);
    paint(sync, [level, text, legacy, s.memoryOnly], () => [
      h('span', { class: `sync-dot sync-${level}`, 'aria-hidden': 'true' }), h('span', {}, text),
      s.problem === 'expired' && !store.practice
        ? h('button', { type: 'button', class: 'btn btn-small', onclick: showRelogin }, '重新登入') : null,
      s.memoryOnly ? h('p', { class: 'sync-note' }, '這台裝置無法儲存資料，紀錄送出前請勿關閉頁面。') : null,
      legacy ? h('p', { class: 'sync-note' }, '後端尚未更新，新功能暫時無法使用。') : null,
    ]);
    const button = (label, cls, onclick) => h('button', { type: 'button', class: `btn ${cls} btn-small`, onclick }, label);
    const itemBox = (item, ...buttons) => h('div', { class: 'queue-item' },
      h('p', {}, `${handoffName(item.event.count)}・${dateClock(toMs(item.event.at) ?? toMs(item.event.deviceAt), { seconds: true })}・${item.error}`),
      h('div', { class: 'btn-row' }, buttons));
    const drop = (item, question) => () => { if (confirm(question)) store.drop(item.event.eventId); };
    const stale = s.blocked.filter((i) => i.stale);
    const refused = s.blocked.filter((i) => !i.stale);
    paint(queueBox, s.blocked.map((i) => [i.event.eventId, i.error]), () => [
      refused.length ? h('div', { class: 'notice notice-error' },
        h('p', {}, `有 ${refused.length} 筆紀錄沒有被接受，需要處理：`),
        refused.map((item) => itemBox(item,
          button('重試', '', () => store.retry(item.event.eventId)),
          button('刪除', 'btn-danger', drop(item, '刪除這筆沒有送出的紀錄？'))))) : null,
      stale.length ? h('div', { class: 'notice notice-error' },
        h('p', {}, `有 ${stale.length} 筆交棒沒有計入目前進度，需要處理：`),
        stale.map((item) => itemBox(item,
          button('改送到目前場次', '', () => store.resend(item.event.eventId)),
          button('丟棄', 'btn-danger', drop(item, '丟棄這筆舊場次的交棒？'))))) : null,
    ]);
  }

  // ---- 交棒 ----
  function startUndo(eventId, count, at, ms = UNDO_MS) {
    recent = { eventId, count, at, until: Date.now() + ms };
    clearInterval(recentTimer);
    recentTimer = setInterval(() => {
      if (!recent) return;
      const left = Math.ceil((recent.until - Date.now()) / 1000);
      const label = controls.querySelector('.undo-left');
      if (left > 0) { if (label) label.textContent = `（${left}）`; return; }
      endUndo();
      draw();
    }, 500);
  }
  function endUndo() { clearInterval(recentTimer); recent = null; }

  function handoff(count) {
    const view = store.view();
    const { now } = view;
    if (view.track.current !== count) { // 畫面剛好被別人的回報更新
      draw();
      toast('進度剛剛更新了，請確認後再按一次。', 'error');
      return;
    }
    if (count === 0) {
      const planned = toMs(store.data.startTime);
      if (!store.practice && planned !== null && planned - now > 30 * 60000
        && !confirm(`距離預定起跑還有 ${span(planned - now)}。確定現在就出發？\n（賽前練習請用棒次頁的「預演模式」）`)) return;
    } else {
      const { start, run } = view.sheet.rows[count - 1];
      if (start !== null && run !== null && now - start < run / 2
        && !confirm(`第 ${count} 棒才跑了 ${span(now - start)}，預估要 ${span(run)}。確定要交棒？`)) return;
    }
    // 先記下復原倒數再送出，畫面才不會閃過下一顆交棒按鈕
    startUndo('', count, now);
    const eventId = store.send('handoff', count);
    if (recent) recent.eventId = eventId;
    navigator.vibrate?.(60);
    draw();
  }

  function delayForm(count, current) {
    const reason = select({}, [['', '不填原因'], ...DELAY_REASONS.map((r) => [r, r])], DELAY_REASONS.includes(current?.reason) ? current.reason : '');
    const custom = h('input', { type: 'number', inputmode: 'numeric', min: 0, max: 600, step: 1, placeholder: '分鐘' });
    const record = (delayMin) => {
      if (!Number.isInteger(delayMin) || delayMin < 0 || delayMin > 600) { toast('延誤請填 0–600 的整數分鐘。', 'error'); return; }
      store.send('delay', count, { delayMin, reason: delayMin ? reason.value : '' });
      toast(delayMin ? `已記錄延誤 ${delayMin} 分。` : '已清除延誤。', 'success');
    };
    return h('div', { class: 'delay-form' },
      h('p', { class: 'muted' }, current?.delayMin
        ? `目前記錄：延誤 ${current.delayMin} 分${current.reason ? `（${current.reason}）` : ''}。重新選擇會取代。`
        : '等待、塞車、找停車等不是跑步的時間，記下來才不會誤算配速。'),
      h('label', { class: 'field' }, '原因（可不填）', reason),
      h('div', { class: 'btn-row chips' }, [5, 10, 15, 20].map((n) => h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => record(n) }, `${n} 分`))),
      h('div', { class: 'inline-form' },
        h('label', { class: 'field' }, '其他分鐘數', custom),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => record(custom.value === '' ? NaN : Number(custom.value)) }, '記錄延誤')),
      current?.delayMin ? h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => record(0) }, '清除延誤') : null);
  }
  /** 展開時才建立內容，時間欄位才會是當下的時間。 */
  function lazyDetails(label, build) {
    const box = h('div');
    const node = h('details', { class: 'track-late' }, h('summary', {}, label), box);
    node.addEventListener('toggle', () => box.replaceChildren(...(node.open ? clean([build()]) : [])));
    return node;
  }
  function lateForm(counts) {
    const which = select({}, counts.map((n) => [String(n), handoffName(n)]), String(counts[0]));
    const input = h('input', { type: 'datetime-local' });
    const hint = h('p', { class: 'muted' });
    const setup = () => {
      const count = Number(which.value);
      const { low, high } = neighbors(store, count);
      // 漏報的那次早就過了，不預填現在，免得直接按下去讓後面的交接全部對不上
      input.value = high === null ? toLocalInput(store.now()) : '';
      input.min = toLocalInput(low);
      input.max = toLocalInput(high ?? store.now());
      hint.textContent = low === null && high === null ? '' : `可填範圍：${low === null ? '' : `${dateClock(low)} 之後`}${low !== null && high !== null ? '、' : ''}${high === null ? '' : `${dateClock(high)} 之前`}。`;
    };
    which.addEventListener('change', setup);
    setup();
    return [
      counts.length > 1 ? h('label', { class: 'field' }, '哪一次交接', which) : null,
      h('label', { class: 'field' }, '實際時間（台灣時間）', input),
      hint,
      h('button', {
        type: 'button', class: 'btn btn-ghost', onclick: () => {
          if (!input.value) { toast('請先選擇時間。', 'error'); return; }
          const count = Number(which.value);
          const { low, high } = neighbors(store, count); // 填寫期間可能有新的回報，重新取一次
          let at = Date.parse(fromLocalInput(input.value));
          if (at > store.now() + 60000) { toast('補登的時間不可以是未來的時間。', 'error'); return; }
          // 欄位只到分鐘：和前一次交接同一分鐘時，用前一次的時間
          if (low !== null && at < low && at + 60000 > low) at = low;
          if ((low !== null && at < low) || (high !== null && at > high)) {
            toast(`時間要在${low === null ? '' : ` ${dateClock(low)} 之後`}${high === null ? '' : ` ${dateClock(high)} 之前`}。`, 'error');
            input.focus();
            return;
          }
          store.send('handoff', count, { at: new Date(at).toISOString() });
          toast('已記下補登的時間。', 'success');
        },
      }, '用這個時間補登'),
    ];
  }

  function drawControls(state) {
    if (!state.canHandoff || (state.v === 1 && busy)) { paint(controls, ['none', busy], () => busy && h('p', { class: 'muted' }, '儲存中…')); return; }
    if (state.v === 1) { drawLegacyControls(state); return; }
    const { current } = state;
    const legs = store.data.legs;
    const last = state.handoffs[state.handoffs.length - 1] || null;
    // 按下的那筆已不在紀錄裡（被拒絕或被清除）就不再提供復原
    const known = recent && (!recent.eventId || state.handoffs.some((x) => x.eventId === recent.eventId)
      || state.conflicts.some((c) => c.reports.some((x) => x.eventId === recent.eventId))
      || state.handoffs.some((x) => x.count === recent.count));
    if (recent && !known) endUndo();
    const delay = recent ? state.handoffs.find((x) => x.count === recent.count) : last;
    const key = [current, recent?.eventId, state.missing, last?.eventId, recent && store.outcomeFor(recent.eventId) === 'duplicate', delay?.delayMin, delay?.reason, legs[current]?.runner];
    paint(controls, key, () => {
      const parts = [];
      if (recent) {
        const { eventId, count, at } = recent;
        const done = count === 0 ? '已出發' : count === LEGS ? '已抵達' : '已交棒';
        // 另一車先回報了同一次交接：紀錄沒有因為這次按下而改變，復原也不會有作用
        const other = store.outcomeFor(eventId) === 'duplicate' ? state.handoffs.find((x) => x.count === count && x.eventId !== eventId) : null;
        parts.push(h('div', { class: 'undo-row', role: 'status' },
          h('strong', {}, other ? `另一車已先回報 ${clock(toMs(other.at), { seconds: true })}` : `${done} ${clock(at, { seconds: true })}`),
          other ? null : h('button', {
            type: 'button', class: 'btn track-undo', onclick: () => {
              store.send('undo', count, { refId: eventId });
              endUndo();
              toast(!store.track().handoffs.some((x) => x.count === count) ? '已復原，回到上一個狀態。' : '已撤回你的回報，另一車的回報仍然有效。', 'success');
              draw();
            },
          }, '復原', h('span', { class: 'undo-left', 'aria-hidden': 'true' }, `（${Math.ceil((recent.until - Date.now()) / 1000)}）`))));
        if (count > 0) parts.push(lazyDetails('補記延誤（可略過）', () => delayForm(count, delay)));
      } else if (current <= LEGS) {
        const next = legs[current]?.runner || `第 ${current + 1} 棒`;
        const label = current === 0 ? '第 1 棒出發' : current === LEGS ? '抵達終點' : `確認交棒（第 ${current} 棒 → ${next}）`;
        parts.push(h('button', { type: 'button', class: 'btn track-main', onclick: () => handoff(current) }, label));
      }
      const open = [...(current <= LEGS && !recent ? [current] : []), ...state.missing];
      if (open.length && !tooEarlyForLate(current)) parts.push(lazyDetails('忘了按？補登實際時間', () => lateForm(open)));
      if (!recent && last && last.count > 0) parts.push(lazyDetails(`補記延誤（第 ${last.count} 棒${last.delayMin ? `，已記 ${last.delayMin} 分` : ''}）`, () => delayForm(last.count, last)));
      if (!recent && last && isAdmin) {
        parts.push(h('button', {
          type: 'button', class: 'btn btn-ghost btn-small', onclick: () => {
            if (!confirm(`復原「${handoffName(last.count)}」（${clock(toMs(last.at), { seconds: true })}）？原紀錄會保留在試算表。`)) return;
            if (last.fixed) store.send('fix', last.count, { at: null });
            else store.send('undo', last.count, { refId: last.eventId });
          },
        }, '復原上一次交接'));
      }
      return h('div', { class: 'track-controls' }, parts);
    });
  }

  /** 後端還沒更新時沿用原本的打卡方式。 */
  function drawLegacyControls({ current: count }) {
    const send = async (params, done) => {
      if (busy) return;
      busy = true;
      draw();
      try {
        await store.legacyCheckIn(params);
        toast(done, 'success');
      } catch (error) {
        toast(`沒有存成功：${errorText(error)}`, 'error');
      }
      busy = false;
      draw();
    };
    const label = count === 0 ? '第 1 棒出發' : count < LEGS ? `交棒：第 ${count + 1} 棒出發` : '抵達終點';
    paint(controls, ['legacy', count], () => h('div', { class: 'track-controls' },
      count <= LEGS ? h('button', { type: 'button', class: 'btn track-main', onclick: () => send({}, '已打卡。') }, label) : null,
      count <= LEGS && !tooEarlyForLate(count) ? lazyDetails('忘了按？補登實際時間', () => {
        const input = h('input', { type: 'datetime-local', value: toLocalInput(store.now()) });
        return [h('label', { class: 'field' }, '實際時間（台灣時間）', input), h('button', {
          type: 'button', class: 'btn btn-ghost', onclick: () => {
            if (!input.value) { toast('請先選擇時間。', 'error'); return; }
            send({ at: fromLocalInput(input.value) }, '已用補登的時間打卡。');
          },
        }, `用這個時間：${label}`)];
      }) : null,
      count > 0 ? h('button', {
        type: 'button', class: 'btn btn-ghost btn-small',
        onclick: () => { if (confirm('復原上一次打卡？（按錯時使用）')) send({ undo: true }, '已復原上一次打卡。'); },
      }, '復原上一次打卡') : null,
      count > 0 && isAdmin ? h('button', {
        type: 'button', class: 'btn btn-ghost btn-small', onclick: (e) => {
          if (!confirm('清除全部打卡紀錄？這個動作無法復原，只在賽前演練後使用。')) return;
          withBusy(e.currentTarget, async () => {
            try { store.applyTrack(await api('resetTrack')); toast('已清除打卡紀錄。', 'success'); } catch (error) { toast(errorText(error), 'error'); }
          });
        },
      }, '清除全部紀錄') : null));
  }

  // ---- 衝突、漏報、校準 ----
  function drawAlerts(state, view) {
    const suggestions = onCalibration && store.v2 && !store.practice && (store.data.perms.admin || store.data.perms.captain)
      ? calibrations({ legs: store.data.legs, handoffs: state.handoffs, conflicts: state.conflicts }).length : 0;
    const started = state.current > 0;
    const orderNotes = state.conflicts.map((c) => (c.reason === 'order' ? orderNote(c) : ''));
    paint(alerts, [state.conflicts, orderNotes, started && state.missing, suggestions, view.main.current], () => [
      state.conflicts.map((c, i) => conflictBox(c, orderNotes[i])),
      started && state.missing.length ? h('div', { class: 'notice notice-warn' },
        h('p', {}, `${state.missing.map(handoffName).join('、')}沒有紀錄${state.canHandoff ? '，可用下面的「補登實際時間」補上' : ''}。`)) : null,
      suggestions ? h('div', { class: 'notice notice-info' },
        h('p', {}, `有 ${suggestions} 筆配速校準建議，確認後才會套用。`),
        h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: onCalibration }, '看校準建議')) : null,
    ]);
  }
  /** 順序衝突的說明：和前後已採用的交接比較，看是太早還是太晚。 */
  function orderNote({ count, reports }) {
    const { low, high } = neighbors(store, count);
    const at = toMs(reports[0].at);
    const why = low !== null && at < low ? '這次回報的時間早於前一次交接'
      : high !== null && at > high ? '這次回報的時間晚於後一次交接' : '時間順序和前後交接不合';
    return `${why}，暫時沒有採用。`;
  }
  function conflictBox({ count, reports }, note) {
    const fix = (at, text) => {
      if (!confirmFix(store, count, at)) return;
      store.send('fix', count, { at });
      toast(text, 'success');
    };
    const who = (r) => `${r.by || '未知'}${r.car ? `・${r.car} 車` : ''}`;
    const differs = reports.some((r) => Math.abs(toMs(r.at) - toMs(reports[0].at)) > SAME_REPORT_MS);
    return h('div', { class: 'notice notice-error conflict' },
      h('p', {}, h('strong', {}, `${handoffName(count)}：${note && !differs ? '時間順序不合' : '兩車回報不同'}，待隊長確認`)),
      note ? h('p', {}, note) : null,
      h('ul', {}, reports.map((r) => h('li', {}, `${dateClock(toMs(r.at), { seconds: true })}（${who(r)}${r.delayMin ? `，延誤 ${r.delayMin} 分` : ''}）`))),
      isAdmin ? h('div', { class: 'conflict-actions' },
        h('div', { class: 'btn-row' }, reports.map((r) => h('button', {
          type: 'button', class: 'btn', onclick: () => fix(r.at, '已採用這個時間。'),
        }, `採用 ${clock(toMs(r.at), { seconds: true })}（${who(r)}）`))),
        lazyDetails('自己填時間，或作廢這次交接', () => {
          const input = h('input', { type: 'datetime-local', step: 1, value: toLocalInput(reports[0].at, true) });
          return [
            h('label', { class: 'field' }, '正確的交接時間（台灣時間）', input),
            h('div', { class: 'btn-row' },
              h('button', {
                type: 'button', class: 'btn btn-ghost', onclick: () => {
                  const at = fromLocalInput(input.value);
                  if (!at) { toast('請先選擇時間。', 'error'); return; }
                  fix(new Date(at).toISOString(), '已改用你填的時間。');
                },
              }, '採用這個時間'),
              h('button', {
                type: 'button', class: 'btn btn-danger',
                onclick: () => { if (confirm(`作廢「${handoffName(count)}」目前的全部回報？`)) fix(null, '已作廢這次交接的回報。'); },
              }, '作廢全部回報')),
          ];
        })) : null);
  }

  // ---- 天氣 ----
  let weatherKey = null;
  /** 這一棒與下一棒的天氣：依該棒中段的位置與預計時間查預報。 */
  async function updateWeather({ main }) {
    if (store.practice) return; // 預演用的是假時間，查預報沒有意義
    const first = Math.max(main.current, 1); // 起跑前看第 1、2 棒
    const wanted = (main.current > LEGS ? [] : [first, first + 1]).filter((n) => n <= LEGS).map((n) => {
      const { start, end } = main.rows[n - 1];
      // 進行中的棒次用現在的時間；還沒開始的用預計起跑到交棒的中間
      const time = main.current === n ? Date.now() : start === null ? null : end === null ? start : (start + end) / 2;
      return { leg: n, point: positionOnLeg(n, 0.5), time };
    }).filter((r) => r.time !== null);
    const key = wanted.map((r) => `${r.leg}@${Math.round(r.time / 3600000)}`).join('|');
    if (key === weatherKey) return;
    weatherKey = key;
    const results = await weatherFor(wanted);
    if (key !== weatherKey) return; // 等待期間已換棒
    if (results === null) weatherKey = null; // 沒查到（例如離線）：下次更新時再試
    const parts = (results || []).map((w, i) => (w.temperature === null ? null
      : `第 ${wanted[i].leg} 棒 ${Math.round(w.temperature)}°C、濕度 ${Math.round(w.humidity)}%${w.rainChance === null ? '' : `、降雨機率 ${Math.round(w.rainChance)}%`}`));
    const text = !wanted.length || results === null ? ''
      : parts.some(Boolean) ? `天氣預報｜${parts.filter(Boolean).join('｜')}`
        : '天氣預報：比賽前 16 天內才會有資料。';
    weatherLine.textContent = text;
    weatherLine.hidden = !text;
  }

  // ---- 狀態內容 ----
  function facts(view, state) {
    const { data } = store;
    const { current } = view.main;
    const rows = [];
    const add = (label, value, cls) => rows.push(h('div', { class: cls ? `fact ${cls}` : 'fact' }, h('dt', {}, label), h('dd', {}, value)));
    if (current >= 1 && current <= LEGS) {
      add('下一棒', current < LEGS ? `第 ${current + 1} 棒・${runnerText(data.legs[current])}` : '沒有了，直接跑到終點');
      add(`預計到${relayName(current)}`, clockRange(view.sheet.rows[current - 1].end, view.conservative.rows[current - 1].end), 'strong');
    } else if (current === 0) {
      add('預定起跑', data.startTime ? dateClock(toMs(data.startTime)) : '尚未設定');
      add('第 1 棒', runnerText(data.legs[0]));
      add('預計抵達終點', dateRange(view.sheet.finish, view.conservative.finish));
    }
    const diff = current > 0 ? deviation(view.main.at, view.plan) : null;
    if (diff) {
      const delay = totalDelayMin(state.handoffs);
      // 相差超過一天代表不是照原定日期跑（例如賽前測試），顯示時數沒有意義
      const text = Math.abs(diff.ms) > 24 * 3600e3 ? '起跑日期和原計畫不同' : Math.abs(diff.ms) < 60000 ? '和原計畫一樣' : `${diff.ms > 0 ? '慢' : '快'} ${span(diff.ms)}`;
      add('比原計畫', `${text}${delay ? `（含非跑步延誤 ${delay} 分）` : ''}`, diff.ms >= 60000 ? 'late' : '');
    }
    if (current <= LEGS) {
      const sheet = cutoffReport(view.sheet, data.startTime, view.config);
      const safe = cutoffReport(view.conservative, data.startTime, view.config);
      const buffer = (n) => {
        const pick = (r) => r.points.find((p) => p.count === n);
        const [a, b] = [pick(sheet), pick(safe)];
        if (!a) return null;
        if (a.buffer === null) return [`${dateClock(a.cutoff)} 關門`, ''];
        return [`${bufferText(a.buffer)}；保守估計${bufferText(b.buffer)}`, b.buffer !== null && b.buffer < 0 ? 'danger' : ''];
      };
      const finish = buffer(LEGS);
      if (finish) add(`終點關門 ${dateClock(finishCutoff(data.startTime, view.config).at)}`, ...finish);
      const middle = sheet.points.find((p) => p.count < LEGS);
      if (middle) add(`${relayName(middle.count)}關門 ${dateClock(middle.cutoff)}`, ...buffer(middle.count));
    }
    const mine = isMember ? nextTurn(view, data.legs, me.nickname, data.startTime) : null;
    if (mine && current > 0) {
      const left = mine.standby === null ? null : mine.standby - view.now;
      add('你的下一棒', `第 ${mine.leg.leg} 棒・最晚 ${clock(mine.standby)} 到${relayName(mine.leg.leg - 1)}${left === null ? '' : left > 0 ? `，還可休息 ${span(left)}` : '，現在就該到場'}`);
    }
    return h('dl', { class: 'track-facts' }, rows);
  }

  function draw() {
    drawSync();
    const state = store.track();
    if (!store.data) return;
    if (!state) {
      if (!store.trackError) return;
      setHeading('進度載入失敗');
      paint(body, ['error', errorText(store.trackError)], () => [
        h('p', { role: 'alert' }, errorText(store.trackError)),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: (e) => withBusy(e.currentTarget, () => store.loadTrack({ silent: false })) }, '重試')]);
      return;
    }
    const view = store.view();
    const { legs, startTime } = store.data;
    const { current } = view.main;
    const main = [];
    const links = [];
    const notes = []; // 次要說明放在按鈕下面，大按鈕才不會被推到畫面外
    keys.delete(body);
    keys.delete(extra);
    if (current === 0) {
      setHeading('尚未起跑');
      main.push(facts(view, state), h('p', { class: 'muted' }, state.canHandoff
        ? '第 1 棒出發時按下面的按鈕，之後每次交棒按一次，全隊就能看到現在輪到誰、大概跑到哪裡。'
        : '起跑後這裡會顯示現在輪到誰、大概跑到哪裡。'));
      links.push(outLink(navigateTo(relayPoint(0, legs)), '導航到起點'));
    } else if (current > LEGS) {
      setHeading('已抵達終點');
      const total = view.main.total;
      main.push(h('p', {}, `抵達時間 ${dateClock(view.main.finish)}${total === null ? '' : `，全程 ${span(total)}`}。`), facts(view, state));
    } else {
      const leg = legs[current - 1];
      const row = view.sheet.rows[current - 1];
      const { start, run } = row;
      const elapsed = start === null ? null : view.now - start;
      setHeading(`第 ${current} 棒・${runnerText(leg)}`);
      main.push(h('p', { class: 'track-started' }, start === null ? '出發時間沒有紀錄' : `${clock(start)} 出發，已跑 ${span(Math.max(0, elapsed))}`));
      if (isNight(view.now)) main.push(h('p', { class: 'night-tip' }, '夜間時段：頭燈、尾燈、反光背心都要穿戴好。'));
      if (run && elapsed !== null) {
        const fraction = Math.min(1, Math.max(0, elapsed / run));
        const late = elapsed - run;
        main.push(h('progress', { max: 1, value: fraction, 'aria-label': `第 ${current} 棒推估進度` }),
          h('p', { class: late > 60000 ? 'late-text' : 'muted' }, late > 60000
            ? `已超過預估 ${span(late)}，依配速應該已經到${relayName(current)}。`
            : `推估約跑了 ${(Number(leg.distanceKm) * fraction).toFixed(1)} / ${leg.distanceKm} km（依配速推算，不是 GPS）。`));
        links.push(outLink(showOnMap(positionOnLeg(current, fraction)), '在 Google 地圖看推估位置'));
      } else {
        main.push(h('p', { class: 'muted' }, '這一棒還沒填距離或配速，無法推估位置與到達時間。'));
      }
      main.push(facts(view, state));
      links.push(outLink(navigateTo(relayPoint(current, legs)), `導航到${relayName(current)}`));
      if (leg.section || leg.note) notes.push(h('p', { class: 'muted' }, clean([leg.section, leg.note]).join('・')));
    }
    if (current <= LEGS) {
      const cutoff = finishCutoff(startTime, view.config);
      if (cutoff.limitEarlier) notes.push(h('p', { class: 'muted' }, `依 ${view.config.finishLimitHours} 小時限時計算為 ${dateClock(cutoff.byLimit)}，請留意。`));
    }
    body.replaceChildren(...clean(main));
    drawAlerts(state, view);
    drawControls(state);
    extra.replaceChildren(...clean([
      links.length ? h('div', { class: 'btn-row' }, links) : null,
      notes,
      current > 0 ? h('p', { class: 'muted' }, `全隊進度：已完成 ${Math.min(LEGS, current - 1)} / ${LEGS} 棒`) : null,
      current > 0 ? h('progress', { max: LEGS, value: Math.min(LEGS, current - 1), 'aria-label': '全隊進度' }) : null,
    ]));
    drawShare(state, legs);
    updateWeather(view);
  }

  // ---- 真實位置分享 ----
  function drawShare(state, legs) {
    if (!isMember || store.practice) { share.replaceChildren(); return; }
    const { links: all, myLink, meetUrl } = store.links;
    const current = legs[state.current - 1]?.runner || '';
    const key = JSON.stringify([all, myLink, meetUrl, current]);
    if (key === shareKey || share.contains(document.activeElement)) return;
    shareKey = key;
    const links = all.filter((item) => SHARE_LINK.test(item.url))
      .sort((a, b) => (b.nickname === current) - (a.nickname === current));
    const input = h('input', { type: 'url', inputmode: 'url', value: myLink, placeholder: 'https://maps.app.goo.gl/…', maxlength: 300 });
    const save = (button, url, done) => withBusy(button, async () => {
      try {
        const result = await api('setShareLink', { url });
        store.setMyLink(result.myLink);
        toast(done, 'success');
        document.activeElement?.blur();
        shareKey = null;
        await store.loadTrack();
      } catch (error) {
        toast(errorText(error), 'error');
      }
    });
    share.replaceChildren(...clean([
      MEET_LINK.test(meetUrl) ? h('div', { class: 'track-meet' },
        h('h3', {}, '隊伍通話'),
        h('div', { class: 'btn-row' }, outLink(meetUrl, '加入隊伍通話（Google Meet）', 'btn')),
        h('p', { class: 'muted' }, '整個比賽都用同一個連結，隨時可以進出；只有隊員看得到。開車的人請不要操作手機。')) : null,
      h('h3', {}, '真實位置（Google 地圖分享）'),
      links.length
        ? h('ul', { class: 'track-links' }, links.map((item) => h('li', {},
          outLink(item.url, `${item.nickname}${item.nickname === current ? '（目前跑者）' : ''}的位置`, item.nickname === current ? 'btn' : 'btn btn-ghost'))))
        : h('p', { class: 'muted' }, '還沒有人貼上位置分享連結。'),
      compact ? null : h('details', { class: 'track-mine' },
        h('summary', {}, myLink ? '我的分享連結（已設定）' : '貼上我的分享連結'),
        h('ol', {},
          h('li', {}, '打開 Google 地圖 App，點右上角的頭像，選「位置資訊分享」。'),
          h('li', {}, '選擇分享時間，再選「複製連結」或用連結分享。'),
          h('li', {}, '回到這裡貼上並儲存。連結有時效，請在比賽當天重新產生。')),
        h('p', { class: 'muted' }, '只有已核准的隊員看得到連結。關掉 Google 地圖的分享或在這裡清除後，其他人就看不到你的位置。'),
        h('label', { class: 'field' }, 'Google 地圖分享連結', input),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn', onclick: (e) => {
            const url = input.value.trim();
            if (!SHARE_LINK.test(url)) { toast('請貼上 Google 地圖 App 產生的連結（開頭是 https://maps.app.goo.gl/）。', 'error'); return; }
            save(e.currentTarget, url, '已儲存分享連結。');
          } }, '儲存連結'),
          myLink ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: (e) => save(e.currentTarget, '', '已清除分享連結。') }, '清除我的連結') : null)),
    ]));
  }

  store.subscribe(draw);
  /** pending：已經送出的進度查詢。重新開頁時若剛交棒不到 30 秒，仍可復原。 */
  async function load(pending = store.loadTrack()) {
    await pending;
    const last = store.track()?.handoffs.slice(-1)[0];
    if (!recent && last && store.canHandoff && last.eventId && last.by === me.nickname && !last.manual && !last.fixed) {
      const left = UNDO_MS - (store.now() - Date.parse(last.at));
      if (left > 1000) { startUndo(last.eventId, last.count, Date.parse(last.at), left); draw(); }
    }
  }
  return { el, load, refresh: draw, cancelUndo: endUndo };
}
