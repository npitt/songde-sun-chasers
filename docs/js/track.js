// 比賽當天的進度卡片：交棒打卡、依配速推估位置、各人的 Google 地圖位置分享連結。
// 網站不讀取任何人的 GPS；真實位置由隊員自己用 Google 地圖 App 分享。
import { api, errorText } from './api.js';
import { racePhase } from './phase.js';
import { hasRole } from './auth.js';
import { h, toast, withBusy, formatDateTime } from './ui.js';
import { ROUTE } from './route-data.js';
import { weatherFor } from './weather.js';
import { estimate } from './legs.js';

const LEGS = 30;
const REFRESH_MS = 30000;
// 與後端相同；不符合的連結一律不做成超連結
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

/** 第 n 接力區的座標；0 是起點，30 是終點。 */
function relayPoint(n) {
  if (n <= 0) return ROUTE.line[0];
  return n >= LEGS ? ROUTE.line[ROUTE.line.length - 1] : ROUTE.points[n - 1];
}
const coords = ([lat, lng]) => `${lat.toFixed(5)},${lng.toFixed(5)}`;
const showOnMap = (point) => `https://www.google.com/maps/search/?api=1&query=${coords(point)}`;
const navigateTo = (point) => `https://www.google.com/maps/dir/?api=1&destination=${coords(point)}`;
const outLink = (href, label, cls = 'btn btn-ghost') => h('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer' }, label);

const number = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
function duration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分` : `${minutes} 分`;
}
const relayName = (n) => (n >= LEGS ? '終點' : `第 ${n} 接力區`);
const runnerText = (leg) => `${leg.runner || '跑者未定'}${leg.car ? `（${leg.car} 車）` : ''}`;
// datetime-local 一律視為台灣時間
const toLocalInput = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 16);

/**
 * getLegs()：目前的 30 棒資料。getStartTime()：預定出發時間（起跑前查天氣用）。onLog(log)：打卡紀錄有變時通知棒次表更新時間。
 * compact：首頁用的精簡版，不顯示「貼上我的分享連結」。
 * 回傳 { el, load, refresh }；load() 失敗時在卡片內顯示錯誤，不影響棒次表。
 */
export function createTrack(me, { getLegs, getStartTime = () => null, onLog, compact = false }) {
  const canWrite = hasRole(me, 'member');
  const status = h('div', { class: 'track-status', 'aria-live': 'polite' });
  const share = h('div', { class: 'track-share' });
  const el = h('section', { class: 'card track', 'aria-labelledby': 'h-track' },
    h('h2', { id: 'h-track' }, '即時進度'), status, share);
  let state = { log: [], links: [], myLink: '' };
  let loaded = false;
  let shareKey = null;
  let busy = false;
  let pending = false; // 打卡已顯示在畫面上，但後端還沒回應
  let clockOffset = 0; // 後端時鐘減去這台裝置的時鐘，避免裝置時間不準時打卡被拒

  function apply(data) {
    if (data.now) {
      // 量到的差距含網路延遲（幾秒），所以只在裝置時鐘明顯不準（差超過 30 秒）時才校正
      const offset = Date.parse(data.now) - Date.now();
      clockOffset = Math.abs(offset) > 30000 ? offset : 0;
    }
    const changed = JSON.stringify(data.log) !== JSON.stringify(state.log);
    state = { ...state, ...data };
    loaded = true;
    if (changed) onLog(state.log);
    renderStatus();
    renderShare();
  }

  async function load({ quiet = false } = {}) {
    try {
      apply(await api('getTrack', {}, { silent: quiet }));
    } catch (error) {
      if (quiet && loaded) return; // 背景更新失敗就沿用現有畫面
      status.replaceChildren(
        h('p', { role: 'alert' }, `進度載入失敗：${errorText(error)}`),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: (e) => withBusy(e.currentTarget, () => load()) }, '重試'));
    }
  }

  /**
   * 打卡後畫面立刻更新，再送到後端；後端回應要好幾秒，等它回來才換畫面會像沒按到。
   * 一般打卡把「按下去的時間」一起送出，紀錄的是按的那一刻而不是後端收到的時間。
   */
  async function checkIn(params, done) {
    if (busy) return;
    busy = true;
    const before = state.log;
    const request = { count: before.length, ...params };
    if (!params.undo && !params.at) request.at = new Date(Date.now() + clockOffset).toISOString();
    const optimistic = params.undo ? before.slice(0, -1) : [...before, request.at];
    pending = true;
    status.querySelectorAll('details[open]').forEach((d) => { d.open = false; });
    state = { ...state, log: optimistic };
    onLog(state.log);
    draw();
    let result = null;
    let failure = null;
    try {
      result = await api('checkIn', request);
    } catch (error) {
      failure = error;
    }
    busy = false;
    pending = false;
    if (result) {
      apply(result);
      toast(done, 'success');
      return;
    }
    // 沒存成功：退回原本的畫面，並明確告訴使用者
    state = { ...state, log: before };
    onLog(state.log);
    draw();
    toast(`沒有存成功：${errorText(failure)}`, 'error');
    if (failure.code === 'CONFLICT') await load({ quiet: true });
  }

  // 這一棒與下一棒的天氣：依該棒中段的位置與預計時間查預報
  const weatherLine = h('p', { class: 'muted track-weather', hidden: true });
  let weatherKey = null;
  async function updateWeather() {
    const legs = getLegs();
    const count = Math.min(Math.max(state.log.length, 1), LEGS); // 起跑前看第 1、2 棒
    const times = estimate(getStartTime(), legs, state.log);
    const now = Date.now();
    const wanted = [count, count + 1].filter((n) => n <= LEGS && state.log.length <= LEGS).map((n) => {
      const { start, end } = times[n - 1];
      // 進行中的棒次用現在的時間；還沒開始的用預計起跑到交棒的中間
      const time = state.log.length === n ? now : start === null ? null : end === null ? start : (start + end) / 2;
      return { leg: n, point: positionOnLeg(n, 0.5), time };
    }).filter((r) => r.time !== null);
    const key = wanted.map((r) => `${r.leg}@${Math.round(r.time / 3600000)}`).join('|');
    if (key === weatherKey) return;
    weatherKey = key;
    const results = wanted.length ? await weatherFor(wanted) : [];
    if (key !== weatherKey) return; // 等待期間已換棒
    const parts = (results || []).map((w, i) => (w.temperature === null ? null
      : `第 ${wanted[i].leg} 棒 ${Math.round(w.temperature)}°C、濕度 ${Math.round(w.humidity)}%${w.rainChance === null ? '' : `、降雨機率 ${Math.round(w.rainChance)}%`}`));
    const text = !wanted.length || results === null ? ''
      : parts.some(Boolean) ? `天氣預報｜${parts.filter(Boolean).join('｜')}`
        : '天氣預報：比賽前 16 天內才會有資料。';
    weatherLine.textContent = text;
    weatherLine.hidden = !text;
  }

  function controls(count) {
    if (!canWrite) return [];
    const label = count === 0 ? '第 1 棒出發' : count < LEGS ? `交棒：第 ${count + 1} 棒出發` : '抵達終點';
    const lateInput = h('input', { type: 'datetime-local', value: toLocalInput(Date.now()), 'aria-label': '實際時間（台灣時間）' });
    const parts = [];
    if (count <= LEGS) {
      parts.push(
        h('button', {
          type: 'button', class: 'btn track-main', disabled: pending, onclick: () => checkIn({}, '已打卡。'),
        }, label),
        // 補登只在比賽期間與賽後才有用；起跑前不顯示，畫面乾淨一點
        racePhase() === 'before' ? null : h('details', { class: 'track-late' },
          h('summary', {}, '忘了按？補登實際時間'),
          h('label', { class: 'field' }, '實際時間（台灣時間）', lateInput),
          h('button', {
            type: 'button', class: 'btn btn-ghost', disabled: pending, onclick: () => {
              if (!lateInput.value) { toast('請先選擇時間。', 'error'); return; }
              checkIn({ at: `${lateInput.value}:00+08:00` }, '已用補登的時間打卡。');
            },
          }, `用這個時間：${label}`)));
    }
    if (count > 0) {
      parts.push(h('button', {
        type: 'button', class: 'btn btn-ghost btn-small', disabled: pending, onclick: () => {
          if (confirm('復原上一次打卡？（按錯時使用）')) checkIn({ undo: true }, '已復原上一次打卡。');
        },
      }, '復原上一次打卡'));
    }
    if (count > 0 && hasRole(me, 'admin')) {
      parts.push(h('button', {
        type: 'button', class: 'btn btn-ghost btn-small', disabled: pending, onclick: (e) => {
          if (!confirm('清除全部打卡紀錄？這個動作無法復原，只在賽前演練後使用。')) return;
          withBusy(e.currentTarget, async () => {
            try { apply(await api('resetTrack')); toast('已清除打卡紀錄。', 'success'); } catch (error) { toast(errorText(error), 'error'); }
          });
        },
      }, '清除全部紀錄'));
    }
    if (pending) parts.unshift(h('p', { class: 'muted', role: 'status' }, '儲存中…'));
    return [h('div', { class: 'track-controls' }, parts)];
  }

  /** 定時重畫用：正在補登時間或送出打卡時不重畫，避免打到一半的內容被清掉。 */
  function renderStatus() {
    if (!loaded || busy || status.querySelector('details[open]')) return;
    draw();
  }

  function draw() {
    const legs = getLegs();
    const { log } = state;
    const count = log.length;
    const now = Date.now();
    const parts = [];

    if (count === 0) {
      parts.push(
        h('h3', {}, '尚未起跑'),
        h('p', { class: 'muted' }, canWrite
          ? '第 1 棒出發時按下面的按鈕，之後每次交棒按一次，全隊就能看到現在輪到誰、大概跑到哪裡。'
          : '起跑後這裡會顯示現在輪到誰、大概跑到哪裡。'),
        h('div', { class: 'btn-row' }, outLink(navigateTo(relayPoint(0)), '導航到起點')));
    } else if (count > LEGS) {
      parts.push(
        h('h3', {}, '已抵達終點'),
        h('p', {}, `抵達時間 ${formatDateTime(log[LEGS])}，全程 ${duration(Date.parse(log[LEGS]) - Date.parse(log[0]))}。`),
        h('progress', { max: LEGS, value: LEGS, 'aria-label': '全隊進度' }));
    } else {
      const leg = legs[count - 1];
      const started = Date.parse(log[count - 1]);
      const elapsed = now - started;
      const distance = number(leg.distanceKm);
      const pace = number(leg.paceMinPerKm);
      const expected = distance !== null && pace !== null && distance > 0 ? distance * pace * 60000 : null;
      parts.push(
        h('h3', {}, `第 ${count} 棒・${runnerText(leg)}`),
        h('p', {}, `${formatDateTime(log[count - 1])} 出發，已跑 ${duration(elapsed)}`),
        leg.section ? h('p', { class: 'muted' }, leg.section) : null,
        leg.note ? h('p', { class: 'muted' }, leg.note) : null);
      const links = [];
      if (expected !== null) {
        const fraction = Math.min(1, elapsed / expected);
        const late = elapsed - expected;
        parts.push(
          h('progress', { max: 1, value: fraction, 'aria-label': `第 ${count} 棒推估進度` }),
          h('p', {}, late > 60000
            ? `依配速應該已經到${relayName(count)}，目前超過預估 ${duration(late)}。`
            : `推估約跑了 ${(distance * fraction).toFixed(1)} / ${distance} km，預計 ${formatDateTime(new Date(started + expected).toISOString())} 到${relayName(count)}。`));
        links.push(outLink(showOnMap(positionOnLeg(count, fraction)), '在 Google 地圖看推估位置'));
      } else {
        parts.push(h('p', { class: 'muted' }, '這一棒還沒填距離或配速，無法推估位置與到達時間。'));
      }
      links.push(outLink(navigateTo(relayPoint(count)), `導航到${relayName(count)}`));
      if (count < LEGS) parts.push(h('p', {}, `下一棒：第 ${count + 1} 棒・${runnerText(legs[count])}，請到${relayName(count)}準備。`));
      parts.push(
        h('div', { class: 'btn-row' }, links),
        h('p', { class: 'muted' }, `全隊進度：已完成 ${count - 1} / ${LEGS} 棒。位置是依配速推算，不是 GPS。`),
        h('progress', { max: LEGS, value: count - 1, 'aria-label': '全隊進度' }));
    }
    status.replaceChildren(...[...parts, weatherLine, ...controls(count)].filter(Boolean));
    updateWeather();
  }

  function renderShare() {
    if (!canWrite) { share.replaceChildren(); return; }
    const key = JSON.stringify([state.links, state.myLink, state.log.length]);
    if (key === shareKey || share.contains(document.activeElement)) return;
    shareKey = key;
    const current = state.log.length >= 1 && state.log.length <= LEGS ? getLegs()[state.log.length - 1].runner : '';
    const links = (state.links || []).filter((item) => SHARE_LINK.test(item.url))
      .sort((a, b) => (b.nickname === current) - (a.nickname === current));
    const input = h('input', { type: 'url', inputmode: 'url', value: state.myLink || '', placeholder: 'https://maps.app.goo.gl/…', maxlength: 300 });
    const save = (button, url, done) => withBusy(button, async () => {
      try {
        const result = await api('setShareLink', { url });
        state.myLink = result.myLink;
        toast(done, 'success');
        document.activeElement?.blur();
        shareKey = null;
        await load({ quiet: true });
      } catch (error) {
        toast(errorText(error), 'error');
      }
    });
    share.replaceChildren(...[
      h('h3', {}, '真實位置（Google 地圖分享）'),
      links.length
        ? h('ul', { class: 'track-links' }, links.map((item) => h('li', {},
          outLink(item.url, `${item.nickname}${item.nickname === current ? '（目前跑者）' : ''}的位置`, item.nickname === current ? 'btn' : 'btn btn-ghost'))))
        : h('p', { class: 'muted' }, '還沒有人貼上位置分享連結。'),
      compact ? null : h('details', { class: 'track-mine' },
        h('summary', {}, state.myLink ? '我的分享連結（已設定）' : '貼上我的分享連結'),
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
          state.myLink ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: (e) => save(e.currentTarget, '', '已清除分享連結。') }, '清除我的連結') : null)),
    ].filter(Boolean));
  }

  // 每 30 秒重算推估位置；頁面在前景時順便向後端要最新的打卡紀錄
  setInterval(() => {
    if (!loaded) return;
    renderStatus();
    if (document.visibilityState === 'visible' && !busy) load({ quiet: true });
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && loaded && !busy) load({ quiet: true });
  });

  return { el, load, refresh: renderStatus };
}
