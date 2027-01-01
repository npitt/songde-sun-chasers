// 首頁給外人看的進度：不用登入、不帶任何憑證。後端還沒更新或連不上時安靜降級。
import * as backend from './api.js'; // 整包匯入：剛發布時可能配到還沒有 publicApi 的舊檔，少一個名稱不能讓首頁壞掉
import { h } from './ui.js';
import { dateClock, clock, span } from './relay-calc.js';

const LEGS = 30;
// 每次查詢都算在隊長帳號的執行額度上：至少隔 60 秒，再隨機錯開，大家才不會同時問
const POLL_MS = 60000;
const JITTER_MS = 15000;
const SOON_MS = 3600e3; // 起跑前一小時才開始定時查，更早只在開頁時查一次
const OLD_MS = 90 * 60000; // 最久的一棒大約一小時出頭，超過一個半小時沒有新紀錄就當作舊資料
const TIMEOUT_MS = 15000;
const MAX_TIMER_MS = 2 ** 31 - 1;

const time = (value) => { const ms = Date.parse(value ?? ''); return Number.isNaN(ms) ? null : ms; };

/** 檢查並整理後端的回應；看不懂就回傳 null，當作沒有拿到。 */
export function readProgress(raw) {
  if (!raw || !['before', 'race', 'done'].includes(raw.status)) return null;
  const whole = (value, min) => (Number.isInteger(value) && value >= min && value <= LEGS ? value : null);
  const leg = whole(raw.leg, 1);
  if (raw.status === 'race' && leg === null) return null;
  return {
    status: raw.status, leg, runner: typeof raw.runner === 'string' ? raw.runner.trim() : '',
    done: whole(raw.done, 0) ?? (raw.status === 'done' ? LEGS : leg ? leg - 1 : 0),
    updatedAt: time(raw.updatedAt), now: time(raw.now), startAt: time(raw.startAt),
    totalMs: Number.isFinite(raw.totalMs) && raw.totalMs > 0 ? raw.totalMs : null,
  };
}

/** 同一天只寫時刻，隔天以後補上日期。 */
function stamp(ms, now) {
  return dateClock(ms).slice(0, 5) === dateClock(now).slice(0, 5) ? clock(ms) : dateClock(ms);
}

/**
 * 進度卡要寫什麼；不需要卡片（還在倒數）時回傳 null。
 * data：readProgress 的結果或 null；at：拿到 data 的時間；failed：最近一次有沒有失敗；stage：這台裝置的時間落在哪個階段。
 * 兩邊不一致時以後端的紀錄為準；沒拿到紀錄時不可以寫成「還沒起跑」。
 */
export function progressView({ data, at = 0, failed = false }, stage, now) {
  if (!data) {
    if (stage === 'before') return null;
    if (!failed) return { title: '讀取進度中…', lines: [] };
    return stage === 'race'
      ? { title: '比賽進度', lines: ['進度暫時看不到，稍後會自動再試。'] }
      : { title: '比賽已結束', lines: ['成績暫時看不到，請晚點再打開看看。'] };
  }
  const offline = failed ? ['暫時連不上，顯示的是上次的結果。'] : [];
  if (data.status === 'done') {
    return {
      title: '完賽！', done: LEGS,
      big: data.totalMs === null ? '' : `總時間 ${span(data.totalMs)}`,
      lines: [`${LEGS} 棒全部完成${data.updatedAt === null ? '' : `，${dateClock(data.updatedAt)} 抵達終點`}。`],
    };
  }
  if (data.status === 'before') {
    if (stage === 'before') return null;
    if (stage === 'after') return { title: '比賽已結束', lines: ['這裡沒有收到比賽紀錄。', ...offline] };
    return {
      title: '還沒有出發紀錄',
      lines: [`${data.startAt === null ? '' : `預定 ${dateClock(data.startAt)} 起跑。`}第 1 棒出發後，這裡會顯示跑到第幾棒。`, ...offline],
    };
  }
  const age = data.updatedAt === null ? 0 : (data.now ?? at) - data.updatedAt + Math.max(0, now - at);
  const old = failed || age > OLD_MS || stage === 'after';
  return {
    title: stage === 'after' ? `最後紀錄：第 ${data.leg}／${LEGS} 棒` : `第 ${data.leg}／${LEGS} 棒進行中`,
    big: data.runner || `第 ${data.leg} 棒跑者`,
    done: data.done,
    lines: [
      `已完成 ${data.done} 棒${data.updatedAt === null ? '' : `・${old ? '截至' : '最後更新'} ${stamp(data.updatedAt, now)}`}`,
      ...(offline.length ? offline : old ? ['之後還沒有新的交棒紀錄。'] : []),
    ],
  };
}

/** 橫幅上的一句話；還在倒數時回傳空字串。 */
export function heroText(data, stage) {
  if (data?.status === 'done') return '完賽！';
  if (stage === 'after') return '賽事已結束';
  if (data?.status === 'race') return '賽事進行中！';
  if (stage === 'before') return '';
  return data ? '準備起跑' : '賽事進行中！';
}

/** 隔多久再查一次（毫秒）；不用再查時回傳 null。startAt：起跑時間。 */
export function nextDelay(data, stage, startAt, now, random = Math.random()) {
  if (data?.status === 'done') return null;
  const poll = POLL_MS + Math.round(random * JITTER_MS);
  if (data?.status === 'race' || stage === 'race') return stage === 'after' ? null : poll;
  if (stage === 'after') return null;
  const until = startAt - SOON_MS - now;
  return until <= 0 ? poll : Math.min(until + poll, MAX_TIMER_MS);
}

/**
 * 掛上進度卡並定時更新。stage()：目前階段；startAt()：起跑時間（毫秒）；onData(data)：每次重畫時呼叫，data 可能是 null。
 * 分頁在背景時停止；回來時離上次查詢滿一分鐘才馬上查，否則等到滿了再查。
 * 回傳 redraw（階段改變時重畫）與 stop（改成隊員畫面時整個收掉）。
 */
export function mountProgress(root, { stage, startAt, onData = () => {} }) {
  const title = h('h2', { id: 'h-public', 'aria-live': 'polite' });
  const body = h('div');
  const card = h('section', { class: 'card public-progress', 'aria-labelledby': 'h-public', hidden: true }, title, body);
  const schedule = h('section', { class: 'card', 'aria-labelledby': 'h-when', hidden: true });
  root.replaceChildren(card, schedule);
  const state = { data: null, at: 0, failed: false };
  let timer = 0;
  let asking = false;
  let asked = -Infinity; // 上次查詢的時間
  let stopped = false;
  /** 離上次查詢多久；手機時鐘被往回調（負數）時當作已滿間隔，才不會一直停住。 */
  const since = () => { const ms = Date.now() - asked; return ms < 0 ? Infinity : ms; };
  let painted = '';

  function draw() {
    if (stopped) return;
    onData(state.data);
    const view = progressView(state, stage(), Date.now());
    const planned = state.data?.startAt ?? null;
    const key = JSON.stringify([view, planned]);
    if (key === painted) return; // 內容沒變就不重畫，朗讀軟體才不會重唸
    painted = key;
    card.hidden = !view;
    schedule.hidden = !!view;
    if (view) {
      if (title.textContent !== view.title) title.textContent = view.title;
      body.replaceChildren(...[
        view.big ? h('p', { class: 'public-runner' }, view.big) : null,
        view.done === undefined ? null : h('progress', { max: LEGS, value: view.done, 'aria-label': `已完成 ${view.done} 棒，共 ${LEGS} 棒` }),
        ...view.lines.map((line) => h('p', {}, line)),
      ].filter(Boolean));
      return;
    }
    const fact = (name, value) => [h('dt', {}, name), h('dd', {}, value)];
    schedule.replaceChildren(h('h2', { id: 'h-when' }, '比賽時間'), h('dl', { class: 'facts' },
      fact('起跑', planned === null ? '04/10（六）清晨，確切時間待公布' : `${dateClock(planned)}（台灣時間）`),
      fact('關門', '04/11（日）13:00'),
      fact('起點', '台東 達魯瑪克部落大草原'),
      fact('終點', '花蓮 七星潭賞星廣場')),
    h('p', { class: 'muted' }, '比賽開始後，這裡會顯示跑到第幾棒。'));
  }

  function wait() {
    clearTimeout(timer);
    if (stopped || document.hidden) return;
    const delay = nextDelay(state.data, stage(), startAt(), Date.now());
    if (delay !== null) timer = setTimeout(ask, Math.max(delay - since(), 1000));
  }
  async function ask() {
    if (asking || stopped) return;
    asking = true;
    asked = Date.now();
    clearTimeout(timer);
    try {
      if (!backend.publicApi) throw new Error('publicApi missing');
      const next = readProgress(await backend.publicApi('publicProgress', {}, { timeout: TIMEOUT_MS }));
      if (!next) throw new Error('unexpected progress');
      Object.assign(state, { data: next, at: Date.now(), failed: false });
    } catch {
      state.failed = true; // 保留上次的結果
    }
    asking = false;
    draw();
    wait();
  }
  function onVisible() {
    if (document.hidden) clearTimeout(timer);
    else if (state.data?.status === 'done') draw();
    else if (since() < POLL_MS) { draw(); wait(); }
    else ask();
  }
  document.addEventListener('visibilitychange', onVisible);
  draw();
  ask();
  return {
    redraw: draw,
    stop() {
      stopped = true; // 途中才回來的結果也不再重畫
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      root.replaceChildren();
    },
  };
}
