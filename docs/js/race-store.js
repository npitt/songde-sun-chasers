// 比賽資料的唯一來源：載入棒次與進度、裝置快取、交棒事件的離線佇列與重送、輪詢、同步狀態。
// 棒次頁與首頁各建立一個；畫面只負責顯示 store 的內容。
import { api, ApiError, errorText } from './api.js';
import { isMock, getToken, tokenBelongsTo } from './session.js';
import { toast } from './ui.js';
import { LEGS, normalizeConfig, effectiveLegs, deriveSlots, outlook, project, planProjection, currentLeg, actualTimes } from './relay-calc.js';
import { overlay, reduceTrack, outcomeOf } from './track-core.js';
import { queued, queuedByOthers, save, discard, newId, inMemoryOnly } from './relay-queue.js';
import { readLegsCache, writeLegsCache, readTrackCache, writeTrackCache, clearLegsCache } from './legs.js';

const REFRESH_MS = 30000;
const SEND_TIMEOUT_MS = 25000;
const POLL_TIMEOUT_MS = 20000;
const CLOCK_SKEW_MS = 120000; // 和後端相同：時鐘差超過這個值才校正
const GOOD_SAMPLE_MS = 8000; // 往返比這更久的回應不拿來校正時鐘
// 不知道有沒有成功、或之後可能會成功：留在佇列自動重送。其餘錯誤需要使用者處理。
const RETRY = ['NETWORK', 'INTERNAL', 'NOT_READY', 'UNAUTHENTICATED'];
const LOST_ACCESS = ['REVOKED', 'PENDING', 'FORBIDDEN'];
// 交棒以外的紀錄屬於舊場次時，提示要說明是哪一種
const STALE_KIND = { undo: '的復原', delay: '的延誤紀錄', ready: '的準備狀態', fix: '的時間更正' };
const SCENARIO_KEY = 'relayScenario';
// 正式的起跑時間還沒設定時，預演用這個時間當基準；只存在預演的 store 裡，不會寫回後端
const PRACTICE_START = '2027-04-10T08:00:00+08:00';
const iso = (ms) => new Date(ms).toISOString();

/** 補齊 30 棒與新欄位；舊後端沒有的資料由 30 棒推回，只供檢視。 */
export function normalizeLegs(data) {
  const v2 = data.schema === 2;
  const byLeg = new Map((data.legs || []).map((l) => [Number(l.leg), l]));
  const raw = Array.from({ length: LEGS }, (_, i) => ({
    section: '', distanceKm: null, runner: '', car: '', paceMinPerKm: null, note: '',
    ascentM: null, descentM: null, start: '', end: '', mapUrl: '', ...byLeg.get(i + 1), leg: i + 1,
  }));
  const slots = v2 && Array.isArray(data.slots) && data.slots.length === 10 ? data.slots : deriveSlots(raw);
  return {
    v2, version: data.version, startTime: data.startTime, runners: data.runners || [],
    cars: { A: data.cars?.A || '', B: data.cars?.B || '' },
    slots, legs: v2 ? effectiveLegs(raw, slots) : raw,
    config: normalizeConfig(data.config),
    captains: { A: data.captains?.A || [], B: data.captains?.B || [] },
    routeUnlockUntil: data.routeUnlockUntil || null,
    perms: { admin: false, captain: false, car: '', slots: [], ...(v2 ? data.perms : {}) },
  };
}

const EMPTY = { v: 2, handoffs: [], missing: [], conflicts: [], ready: {}, log: [], current: 0, plan: null };

let pageStore = null;
/** 這一頁正在用的 store（首頁、棒次表）；沒有的頁面回傳 null。小幫手用它，答案才和畫面一致。 */
export const currentRaceStore = () => pageStore;

export function createRaceStore(me, { practice = false, page = true } = {}) {
  const listeners = new Set();
  const cache = !isMock;
  let data = null; // 棒次表（已補齊欄位）
  let fresh = false; // 這次開頁後已向後端取得最新版；之前不開放編輯
  let server = null; // 後端最後一次的 getTrack 內容
  let trackError = null;
  let lastSync = null;
  // 棒次表、進度、其他（登入、送出）各記各的問題：一邊成功不可把另一邊的失敗蓋掉。
  // 每一項是 null 或 { problem: 'offline'｜'expired'｜'error', text }
  const issues = { track: null, other: null, legs: null };
  const setIssue = (kind, problem, text = '') => { issues[kind] = problem ? { problem, text } : null; };
  const issue = () => issues.track || issues.other || issues.legs;
  let skew = 0; // 後端時鐘減去這台裝置的時鐘；差超過 CLOCK_SKEW_MS 才校正
  let clockGap = 0; // 估得的時鐘差（毫秒，未達校正門檻也記下來提醒）
  let mutations = 0;
  let confirmed = ''; // 這次開頁後確認過的後端版本：''、'v2'、'old'；快取不算
  let lastNow = -Infinity; // 已採用的回應中最新的後端時間
  let polling = null; // 進行中的進度查詢，同時只留一個
  let legsAsked = 0;
  let legsApplied = 0;
  const outcomes = new Map(); // eventId → 後端回應的結果
  let flushing = false;
  let sendingId = '';
  let started = false;
  let demoItems = []; // 示範模式：已按下、假後端還沒回應的事件
  let practiceEvents = [];
  let practicePlan = null;
  let practiceClock = null;

  const emit = (what) => listeners.forEach((fn) => fn(what));
  /** 預演時補上起跑基準：畫面、推算、原計畫、重設預演都用同一個時間。預演中不能編輯棒次表，所以不會存回去。 */
  function adopt(raw) {
    const next = normalizeLegs(raw);
    if (practice && Number.isNaN(Date.parse(next.startTime ?? ''))) { next.startTime = PRACTICE_START; next.startAssumed = true; }
    return next;
  }
  const now = () => (practiceClock
    ? practiceClock.fake + (Date.now() - practiceClock.real) * practiceClock.rate
    : Date.now() + skew);

  function noteError(error, kind = 'other') {
    setIssue(kind, error.code === 'UNAUTHENTICATED' ? 'expired' : error.code === 'NETWORK' ? 'offline' : 'error',
      LOST_ACCESS.includes(error.code) ? '這個帳號目前無法讀取資料，請重新開啟這一頁' : errorText(error));
  }
  /**
   * 這一項讀成功了：只清自己的失敗，另一項的要留著。只有進度成功才算「已同步」。
   * 「其他」裡的離線可以順便清（有回應就是連得上）；登入過期、送出失敗不可以——
   * 憑證被清掉之前發出的舊請求可能晚到才成功，那不代表現在還登入著；
   * 新憑證還沒確認是本人之前也先留著提示。
   */
  function noteOk(kind) {
    setIssue(kind, '');
    const other = issues.other?.problem;
    if (other === 'offline' || (other === 'expired' && getToken() && tokenBelongsTo(me.email) === true)) setIssue('other', '');
    if (kind === 'track') lastSync = Date.now();
  }

  // ---- 棒次表 ----
  async function loadLegs({ silent = false } = {}) {
    let raw;
    const order = legsAsked += 1;
    try {
      raw = await api('getLegs', {}, { silent, timeout: data ? SEND_TIMEOUT_MS : 0 });
    } catch (error) {
      if (LOST_ACCESS.includes(error.code)) clearLegsCache();
      noteError(error, 'legs');
      emit('sync');
      throw error;
    }
    if (order < legsApplied) return data; // 比較晚問的已經先回來了
    legsApplied = order;
    if (cache) writeLegsCache(me.email, raw);
    data = adopt(raw);
    fresh = true;
    noteOk('legs');
    emit('legs');
    return data;
  }

  // ---- 進度 ----
  /** sample：{ sent, received } 裝置時間，用來估算時鐘差。回傳是否採用。 */
  function applyTrack(next, sample = null) {
    const serverNow = Date.parse(next.now ?? '');
    if (serverNow < lastNow) return false; // 訊號差時晚到的舊回應，不可蓋掉新的
    if (!Number.isNaN(serverNow)) {
      lastNow = serverNow;
      if (sample && sample.received - sample.sent < GOOD_SAMPLE_MS) {
        const offset = serverNow - (sample.sent + sample.received) / 2;
        clockGap = offset;
        skew = Math.abs(offset) > CLOCK_SKEW_MS ? offset : 0;
      }
    }
    const before = server;
    // 整份取代：退版後的舊格式回應不可混到先前的 v2 狀態。位置分享連結不在每種回應裡，另外留著
    server = { links: before?.links, myLink: before?.myLink, meetUrl: before?.meetUrl, ...next };
    confirmed = server.v === 2 ? 'v2' : 'old';
    trackError = null;
    noteOk('track');
    // 棒次表上次因為連不上沒讀到，而後端明確說版本和手上的一樣：手上的就是最新的，不必一直掛著「離線」。
    // 登入或權限的錯誤不在此列；後端沒給版本時也不能當成相同，留著提示，等重新連線時重讀
    if (data && issues.legs?.problem === 'offline' && next.legsVersion !== undefined && next.legsVersion === data.version) setIssue('legs', '');
    if (cache) writeTrackCache(me.email, server, lastSync);
    emit('track');
    // 別人改了棒次表、或後端換了版本才重抓，平常只輪詢進度
    if (data && ((confirmed === 'v2') !== data.v2 ? before && before.v !== server.v
      : confirmed === 'v2' && next.legsVersion !== undefined && next.legsVersion !== data.version)) {
      loadLegs({ silent: true }).catch(() => {});
    }
    return true;
  }
  function loadTrack({ silent = true } = {}) {
    if (practice) return Promise.resolve();
    polling ??= pollTrack(silent).finally(() => { polling = null; });
    return polling;
  }
  async function pollTrack(silent) {
    const before = mutations;
    const sent = Date.now();
    try {
      const next = await api('getTrack', {}, { silent, timeout: POLL_TIMEOUT_MS });
      // 查詢途中剛好送出了打卡：這份回應可能是舊的，不要蓋掉新的
      if (before === mutations) applyTrack(next, { sent, received: Date.now() });
    } catch (error) {
      if (LOST_ACCESS.includes(error.code)) clearLegsCache();
      if (!server) trackError = error;
      noteError(error, 'track');
      emit('track');
    }
  }

  const mine = () => (practice ? [] : isMock ? demoItems : queued(me.email));
  const toEvent = ({ event }) => ({
    id: event.eventId, run: event.run, kind: event.kind, count: event.count,
    at: event.at !== undefined ? event.at : iso(Date.parse(event.deviceAt) + skew),
    by: me.nickname || '我', car: event.car || data?.perms.car || '',
    delayMin: event.delayMin ?? 0, reason: event.reason || '', refId: event.refId || '',
    field: event.field || '', value: !!event.value, manual: event.kind === 'handoff' && event.at !== undefined,
  });

  /** 目前進度：後端狀態加上這台裝置尚未送出的事件。還沒有任何資料時為 null。 */
  function track() {
    if (practice) return { ...EMPTY, run: 'practice', plan: practicePlan, canHandoff: true, ...reduceTrack(practiceEvents, 'practice') };
    if (!server) return null;
    if (server.v !== 2) {
      const handoffs = server.log.map((at, count) => ({ count, at, eventId: '', by: '', car: '', delayMin: 0, reason: '', manual: false, fixed: false }));
      return { ...EMPTY, ...server, v: 1, handoffs, current: server.log.length, canHandoff: ['member', 'admin'].includes(me.role) };
    }
    const base = { ...EMPTY, ...server };
    const pending = mine().filter((item) => item.state !== 'blocked').map(toEvent);
    return pending.length ? overlay(base, pending) : { ...base, current: currentLeg(actualTimes(base.handoffs)) };
  }

  /** 顯示用的推算：兩個情境、選用情境、原計畫。 */
  function view() {
    const state = track() || EMPTY;
    const input = { legs: data.legs, startTime: data.startTime, handoffs: state.handoffs, config: data.config, now: now() };
    const out = outlook(input, scenario());
    // 起跑前（或沒有凍結資料時）原計畫就是照表定時間起跑的預估
    const plan = planProjection(state.plan, out.scenario)
      || project({ legs: data.legs, startTime: data.startTime, config: data.config, scenario: out.scenario });
    return { ...out, plan, track: state, now: input.now };
  }
  function scenario(next) {
    if (next) { try { localStorage.setItem(SCENARIO_KEY, next); } catch { /* 隱私模式 */ } memoryScenario = next; emit('track'); }
    if (memoryScenario) return memoryScenario;
    let picked = null;
    try { picked = localStorage.getItem(SCENARIO_KEY); } catch { /* 隱私模式 */ }
    return ['sheet', 'conservative'].includes(picked) ? picked : data.config.mainScenario;
  }
  let memoryScenario = '';

  /** 預演用：和後端一樣，在第 1 棒出發時凍結原計畫。 */
  const freeze = (eventId) => ({
    eventId, startTime: data.startTime, config: data.config, legs: data.legs.map((l) => [l.distanceKm, l.ascentM, l.descentM, l.paceMinPerKm]),
  });

  // ---- 事件送出 ----
  /** 記錄一筆事件：先存進裝置並更新畫面，再於背景送出。回傳 eventId。 */
  function send(kind, count, fields = {}) {
    // 這些事件只有新後端看得懂；畫面剛好過期時不記錄
    if (!practice && server?.v !== 2) { toast('後端版本不符，這個動作沒有記錄。', 'error'); return ''; }
    const event = { eventId: newId(), run: track().run, kind, count, deviceAt: iso(practice ? now() : Date.now()), ...fields };
    if (practice) {
      const next = { ...toEvent({ event }), run: 'practice', by: fields.by || me.nickname || '我' };
      const outcome = outcomeOf(practiceEvents, next, 'practice');
      practiceEvents = [...practiceEvents, next];
      const first = track().handoffs.find((x) => x.count === 0);
      practicePlan = first ? practicePlan || freeze(first.eventId) : null;
      outcomes.set(event.eventId, outcome);
      announce(outcome, event);
      emit('track');
      return event.eventId;
    }
    if (kind === 'ready') {
      // 同一個勾選只需要送最後的狀態
      mine().filter(({ event: e }) => e.kind === 'ready' && e.count === count && e.field === fields.field && e.car === fields.car && e.eventId !== sendingId)
        .forEach(({ event: e }) => discard(e.eventId));
    }
    if (isMock) {
      // 示範模式沒有真正的網路，直接送出，不留在佇列
      const done = () => { demoItems = demoItems.filter((i) => i.event !== event); };
      demoItems = [...demoItems, { event }];
      emit('track');
      api('checkIn', { ...event, sentAt: iso(Date.now()) })
        .then((result) => { mutations += 1; done(); const outcome = settled(result, event); outcomes.set(event.eventId, outcome); applyTrack(result); announce(outcome, event, result.warning); })
        .catch((error) => { done(); toast(errorText(error), 'error'); emit('track'); });
      return event.eventId;
    }
    save({ email: me.email, nickname: me.nickname || '', state: 'pending', event });
    emit('track');
    flush();
    return event.eventId;
  }

  /** 後端的 warning（隊長裁決造成順序不合時）說得比較清楚，有就優先顯示。 */
  function announce(outcome, event, warning = '') {
    if (warning) { toast(warning, 'error'); return; }
    const name = event.count === 0 ? '第 1 棒出發' : event.count === LEGS ? '抵達終點' : `第 ${event.count} 棒交接`;
    if (outcome === 'duplicate') toast(`另一車已經回報「${name}」，以先收到的時間為準。`);
    else if (outcome === 'conflict') toast(`「${name}」的時間和其他紀錄不一致，已標示衝突，等隊長確認。`, 'error');
    else if (outcome === 'stale') toast(`「${name}」${STALE_KIND[event.kind] || ''}屬於已清除的預演場次，沒有計入目前進度。`, 'error');
  }

  /** 事件所屬場次和後端目前場次不同時，不論後端怎麼說都沒有計入目前進度。 */
  const settled = (result, event) => (result.run === event.run ? result.outcome : 'stale');

  /** 送出前的檢查：後端確定是新版，而且目前登入的就是記錄這些事件的人。 */
  async function readyToSend() {
    if (!getToken()) { setIssue('other', 'expired'); return false; }
    if (tokenBelongsTo(me.email) === null) {
      try {
        await api('me', {}, { silent: true, timeout: POLL_TIMEOUT_MS }); // 成功時會記下這張憑證屬於誰
      } catch (error) { noteError(error); return false; }
    }
    if (tokenBelongsTo(me.email) !== true) {
      if (tokenBelongsTo(me.email) === false) noteError(new ApiError('ACCOUNT_CHANGED'));
      return false;
    }
    setIssue('other', ''); // 登入與帳號都確認過了
    if (confirmed !== 'v2') await loadTrack();
    return confirmed === 'v2';
  }
  const nextPending = () => mine().find((i) => i.state !== 'blocked');

  async function flush() {
    if (flushing || practice || isMock || !nextPending()) return;
    flushing = true;
    emit('sync');
    try {
      while (nextPending() && await readyToSend()) {
        const item = nextPending();
        // 等待檢查時可能換了帳號或項目已處理，送出前一刻再確認一次
        if (!item || tokenBelongsTo(me.email) !== true) break;
        const { event } = item;
        sendingId = event.eventId;
        const sent = Date.now();
        let result;
        try {
          // undo 給非布林值：舊後端一定會拒絕，剛好在這一刻退版也不會被當成一次交棒。新後端不看這個欄位
          result = await api('checkIn', { ...event, undo: 'v2', sentAt: iso(sent) }, { silent: true, timeout: SEND_TIMEOUT_MS });
        } catch (error) {
          if (RETRY.includes(error.code)) { noteError(error); break; }
          if (error.code === 'BAD_REQUEST') {
            // 先分清楚是內容有問題，還是後端已經退回舊版；舊版就原封保留
            confirmed = '';
            if (polling) await polling;
            await loadTrack();
            if (confirmed !== 'v2') break;
          }
          // 另一個分頁可能已經送達、丟棄或標成舊場次：只有還在等待的才標成被拒絕
          const latest = mine().find((i) => i.event.eventId === event.eventId);
          if (latest && !latest.stale) {
            save({ ...latest, state: 'blocked', error: errorText(error) });
            toast(`這筆紀錄被拒絕：${errorText(error)}`, 'error');
          }
          emit('track');
          continue;
        }
        mutations += 1;
        const outcome = settled(result, event);
        const stale = outcome === 'stale';
        // 另一個分頁可能同時補送了同一筆，以它現在的狀態為準
        const latest = mine().find((i) => i.event.eventId === event.eventId);
        if (stale && event.kind === 'handoff') {
          // 清除紀錄後才送到的正式交棒：後端有存檔但不計入，留著讓本人決定；別的分頁已經處理掉的不再放回來
          if (latest) save({ ...latest, state: 'blocked', stale: true, error: '這筆是在清除紀錄之前的場次記下的' });
        } else if (!latest?.stale) discard(event.eventId);
        // 那次交棒本來就按了復原，不必再問
        if (stale && event.kind === 'undo') mine().filter((i) => i.stale && i.event.eventId === event.refId).forEach((i) => discard(i.event.eventId));
        outcomes.set(event.eventId, outcome);
        applyTrack(result, { sent, received: Date.now() });
        announce(outcome, event, result.warning);
      }
    } finally {
      sendingId = '';
      flushing = false;
      emit('track');
    }
  }

  /** 舊後端的打卡：以目前筆數比對，成功才算數，不進佇列。 */
  async function legacyCheckIn(params) {
    const log = server.log;
    const request = { count: log.length, ...params };
    if (!params.undo && !params.at) request.at = iso(now());
    mutations += 1;
    try {
      applyTrack(await api('checkIn', request));
    } catch (error) {
      if (error.code === 'CONFLICT') await loadTrack();
      throw error;
    }
  }

  /** 棒次表與進度都重新讀取；失敗時丟出錯誤。 */
  async function refresh() {
    const result = await loadLegs();
    if (!practice) await loadTrack();
    flush();
    return result;
  }

  /** 先用快取讓畫面立刻有內容。回傳是否有快取可用。 */
  function restore() {
    if (!cache) return false;
    const legs = readLegsCache(me.email);
    if (!legs) return false;
    data = adopt(legs);
    const saved = readTrackCache(me.email);
    if (saved && !practice) { server = saved.data; lastSync = saved.at; }
    if (!getToken()) setIssue('other', 'expired');
    else if (navigator.onLine === false) setIssue('other', 'offline');
    return true;
  }

  /** 開始輪詢與重送。 */
  function start() {
    if (started) return;
    started = true;
    if (practice) { setInterval(() => emit('tick'), 1000); return; }
    const wake = () => {
      flush();
      if (document.visibilityState !== 'visible') return;
      loadTrack();
      if (issues.legs) loadLegs({ silent: true }).catch(() => {}); // 上次沒讀到棒次表：回到畫面或恢復連線時再讀一次
    };
    setInterval(() => { emit('tick'); wake(); }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
    window.addEventListener('online', wake);
    window.addEventListener('offline', () => { setIssue('other', 'offline'); emit('sync'); });
    window.addEventListener('auth:renewed', () => { loadLegs({ silent: true }).catch(() => {}); wake(); });
    window.addEventListener('storage', () => emit('track'));
    flush();
  }

  const store = {
    me, practice, api,
    get data() { return data; },
    get fresh() { return fresh; },
    get trackError() { return trackError; },
    /** 後端已升級（棒次表與進度都是新格式）。 */
    get v2() { return !!data?.v2 && (practice || !server || server.v === 2); },
    get canHandoff() { return !!track()?.canHandoff; },
    get links() { return { links: server?.links || [], myLink: server?.myLink || '', meetUrl: server?.meetUrl || '' }; },
    setMyLink(link) { server = { ...server, myLink: link }; },
    get sync() {
      const items = mine();
      return {
        problem: issue()?.problem || '', problemText: issue()?.text || '', lastSync, hasTrack: practice || !!server, sending: flushing, mismatch: confirmed === 'old' && items.length > 0,
        pending: items.filter((i) => i.state !== 'blocked').length,
        blocked: items.filter((i) => i.state === 'blocked'),
        memoryOnly: inMemoryOnly(),
        others: practice || isMock ? { count: 0, names: [] } : queuedByOthers(me.email),
        clockGap: practice ? 0 : clockGap,
        /** 後端的棒次表版本比這台裝置新（正在重新讀取）。 */
        legsBehind: !practice && server?.v === 2 && !!data?.v2 && server.legsVersion !== undefined && server.legsVersion !== data.version,
      };
    },
    retry(eventId) {
      const item = mine().find((i) => i.event.eventId === eventId);
      if (item) save({ ...item, state: 'pending', error: '' });
      emit('track');
      flush();
    },
    /** 只能刪自己的；別人的紀錄要由本人登入後處理。 */
    drop(eventId) {
      if (mine().some((i) => i.event.eventId === eventId)) discard(eventId);
      emit('track');
    },
    /** 舊場次的交棒改記到目前場次：新的 eventId，按下的時間不變。 */
    resend(eventId) {
      const item = mine().find((i) => i.event.eventId === eventId);
      const run = server?.v === 2 ? server.run : '';
      if (!item || !run || run === item.event.run) { toast('還沒有取得目前的場次，請連線後再試。', 'error'); return; }
      save({ email: item.email, nickname: item.nickname, state: 'pending', event: { ...item.event, eventId: newId(), run } });
      discard(eventId);
      emit('track');
      flush();
    },
    outcomeFor: (eventId) => outcomes.get(eventId) || '',
    /** 這台裝置尚未送出、會改變時間的事件（交棒、復原、更正）：用來標示時間是依本機紀錄算的。 */
    pendingEvents: () => mine().filter((item) => item.state !== 'blocked' && ['handoff', 'undo', 'fix'].includes(item.event.kind))
      .map(({ event }) => ({ id: event.eventId, kind: event.kind, count: event.count })),
    now, track, view, scenario, send, flush, legacyCheckIn, loadLegs, loadTrack, refresh, restore, start, applyTrack,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** 預演用的假時間。 */
    setClock(fake, rate = 1) { practiceClock = { real: Date.now(), fake, rate }; emit('track'); },
    get clockRate() { return practiceClock?.rate ?? 1; },
    /** 重新開始預演；until 有值時，假設在那之前都照試算表時間交棒。 */
    resetPractice(until = null) {
      practiceEvents = [];
      const start = Date.parse(data.startTime);
      const plan = project({ legs: data.legs, startTime: data.startTime, config: data.config });
      const times = [start, ...plan.rows.map((r) => r.end)];
      times.forEach((t, count) => {
        if (until === null || !(t !== null && t <= until)) return;
        practiceEvents.push({ id: newId(), run: 'practice', kind: 'handoff', count, at: iso(t), by: '預演', car: '', delayMin: 0, reason: '' });
      });
      practicePlan = practiceEvents.length ? freeze(practiceEvents[0].id) : null;
      emit('track');
    },
  };
  if (page) pageStore = store;
  return store;
}
