// 比賽資料的唯一來源：載入棒次與進度、裝置快取、交棒事件的離線佇列與重送、輪詢、同步狀態。
// 棒次頁與首頁各建立一個；畫面只負責顯示 store 的內容。
import { api, errorText } from './api.js';
import { isMock, getToken } from './session.js';
import { toast } from './ui.js';
import { LEGS, normalizeConfig, effectiveLegs, deriveSlots, outlook, project, planProjection, currentLeg, actualTimes } from './relay-calc.js';
import { overlay, reduceTrack, outcomeOf } from './track-core.js';
import { queued, save, discard, newId, inMemoryOnly } from './relay-queue.js';
import { readLegsCache, writeLegsCache, readTrackCache, writeTrackCache, clearLegsCache } from './legs.js';

const REFRESH_MS = 30000;
const SEND_TIMEOUT_MS = 25000;
// 不知道有沒有成功、或之後可能會成功：留在佇列自動重送。其餘錯誤需要使用者處理。
const RETRY = ['NETWORK', 'INTERNAL', 'NOT_READY', 'UNAUTHENTICATED'];
const LOST_ACCESS = ['REVOKED', 'PENDING', 'FORBIDDEN'];
const SCENARIO_KEY = 'relayScenario';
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

export function createRaceStore(me, { practice = false } = {}) {
  const listeners = new Set();
  const cache = !isMock;
  let data = null; // 棒次表（已補齊欄位）
  let fresh = false; // 這次開頁後已向後端取得最新版；之前不開放編輯
  let server = null; // 後端最後一次的 getTrack 內容
  let trackError = null;
  let lastSync = null;
  let problem = ''; // ''、'offline'、'expired'、'error'
  let problemText = '';
  let skew = 0; // 後端時鐘減去這台裝置的時鐘；差超過 30 秒才校正
  let mutations = 0;
  let flushing = false;
  let sendingId = '';
  let started = false;
  let demoItems = []; // 示範模式：已按下、假後端還沒回應的事件
  let practiceEvents = [];
  let practicePlan = null;
  let practiceClock = null;

  const emit = (what) => listeners.forEach((fn) => fn(what));
  const now = () => (practiceClock
    ? practiceClock.fake + (Date.now() - practiceClock.real) * practiceClock.rate
    : Date.now() + skew);

  function noteError(error) {
    problem = error.code === 'UNAUTHENTICATED' ? 'expired' : error.code === 'NETWORK' ? 'offline' : 'error';
    problemText = LOST_ACCESS.includes(error.code) ? '這個帳號目前無法讀取資料，請重新開啟這一頁' : errorText(error);
  }
  function noteOk() {
    problem = '';
    problemText = '';
    lastSync = Date.now();
  }

  // ---- 棒次表 ----
  async function loadLegs({ silent = false } = {}) {
    let raw;
    try {
      raw = await api('getLegs', {}, { silent });
    } catch (error) {
      if (LOST_ACCESS.includes(error.code)) clearLegsCache();
      noteError(error);
      emit('sync');
      throw error;
    }
    if (cache) writeLegsCache(me.email, raw);
    data = normalizeLegs(raw);
    fresh = true;
    noteOk();
    emit('legs');
    return data;
  }

  // ---- 進度 ----
  function applyTrack(next) {
    if (next.now) {
      const offset = Date.parse(next.now) - Date.now(); // 含幾秒的網路延遲，所以小差距不校正
      skew = Math.abs(offset) > 30000 ? offset : 0;
    }
    server = { ...server, ...next };
    trackError = null;
    noteOk();
    if (cache) writeTrackCache(me.email, server, lastSync);
    emit('track');
    // 別人改了棒次表才重抓，平常只輪詢進度
    if (server.v === 2 && data && next.legsVersion !== undefined && next.legsVersion !== data.version) {
      loadLegs({ silent: true }).catch(() => {});
    }
  }
  async function loadTrack({ silent = true } = {}) {
    if (practice) return;
    const before = mutations;
    try {
      const next = await api('getTrack', {}, { silent });
      // 查詢途中剛好送出了打卡：這份回應可能是舊的，不要蓋掉新的
      if (before === mutations) applyTrack(next);
    } catch (error) {
      if (LOST_ACCESS.includes(error.code)) clearLegsCache();
      if (!server) trackError = error;
      noteError(error);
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
    const event = { eventId: newId(), run: track().run, kind, count, deviceAt: iso(practice ? now() : Date.now()), ...fields };
    if (practice) {
      const next = { ...toEvent({ event }), run: 'practice', by: fields.by || me.nickname || '我' };
      const outcome = outcomeOf(practiceEvents, next, 'practice');
      practiceEvents = [...practiceEvents, next];
      const first = track().handoffs.find((x) => x.count === 0);
      practicePlan = first ? practicePlan || freeze(first.eventId) : null;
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
        .then((result) => { mutations += 1; done(); applyTrack(result); announce(result.outcome, event); })
        .catch((error) => { done(); toast(errorText(error), 'error'); emit('track'); });
      return event.eventId;
    }
    save({ email: me.email, state: 'pending', event });
    emit('track');
    flush();
    return event.eventId;
  }

  function announce(outcome, event) {
    const name = event.count === 0 ? '第 1 棒出發' : event.count === LEGS ? '抵達終點' : `第 ${event.count} 棒交接`;
    if (outcome === 'duplicate') toast(`另一車已經回報「${name}」，以先收到的時間為準。`);
    else if (outcome === 'conflict') toast(`「${name}」的時間和其他紀錄不一致，已標示衝突，等隊長確認。`, 'error');
    else if (outcome === 'stale') toast(`「${name}」屬於已清除的預演場次，沒有計入目前進度。`);
  }

  async function flush() {
    if (flushing || practice || isMock || !mine().some((i) => i.state !== 'blocked')) return;
    if (!getToken()) { problem = 'expired'; emit('sync'); return; }
    flushing = true;
    emit('sync');
    try {
      for (;;) {
        const item = mine().find((i) => i.state !== 'blocked');
        if (!item) break;
        const { event } = item;
        sendingId = event.eventId;
        let result;
        try {
          result = await api('checkIn', { ...event, sentAt: iso(Date.now()) }, { silent: true, timeout: SEND_TIMEOUT_MS });
        } catch (error) {
          noteError(error);
          if (RETRY.includes(error.code)) break;
          save({ ...item, state: 'blocked', error: errorText(error) });
          toast(`有一筆紀錄沒有送出：${errorText(error)}`, 'error');
          continue;
        }
        mutations += 1;
        discard(event.eventId);
        applyTrack(result);
        announce(result.outcome, event);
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
    data = normalizeLegs(legs);
    const saved = readTrackCache(me.email);
    if (saved && !practice) { server = saved.data; lastSync = saved.at; }
    if (!getToken()) problem = 'expired';
    else if (navigator.onLine === false) problem = 'offline';
    return true;
  }

  /** 開始輪詢與重送。 */
  function start() {
    if (started) return;
    started = true;
    if (practice) { setInterval(() => emit('tick'), 1000); return; }
    const wake = () => { flush(); if (document.visibilityState === 'visible') loadTrack(); };
    setInterval(() => { emit('tick'); wake(); }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
    window.addEventListener('online', wake);
    window.addEventListener('offline', () => { problem = 'offline'; emit('sync'); });
    window.addEventListener('auth:renewed', () => { loadLegs({ silent: true }).catch(() => {}); wake(); });
    window.addEventListener('storage', () => emit('track'));
    flush();
  }

  return {
    me, practice, api,
    get data() { return data; },
    get fresh() { return fresh; },
    get trackError() { return trackError; },
    /** 後端已升級（棒次表與進度都是新格式）。 */
    get v2() { return !!data?.v2 && (practice || !server || server.v === 2); },
    get canHandoff() { return !!track()?.canHandoff; },
    get links() { return { links: server?.links || [], myLink: server?.myLink || '' }; },
    setMyLink(link) { server = { ...server, myLink: link }; },
    get sync() {
      const items = mine();
      return {
        problem, problemText, lastSync, sending: flushing,
        pending: items.filter((i) => i.state !== 'blocked').length,
        blocked: items.filter((i) => i.state === 'blocked'),
        memoryOnly: inMemoryOnly(),
      };
    },
    retry(eventId) {
      const item = mine().find((i) => i.event.eventId === eventId);
      if (item) save({ ...item, state: 'pending', error: '' });
      emit('track');
      flush();
    },
    drop(eventId) { discard(eventId); emit('track'); },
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
}
