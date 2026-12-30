import { initPage, fetchMeOrCached, expiredNotice, loginControls, statusPanel, hasRole } from './auth.js';
import { errorText } from './api.js';
import { isMock } from './session.js';
import { h } from './ui.js';
import { createRaceStore } from './race-store.js';
import { createTrack, nextTurn, relayName } from './track.js';
import { num, dateClock, span, finishCutoff } from './relay-calc.js';
import { weatherFor } from './weather.js';
import { ROUTE } from './route-data.js';
import { moonPhase, moonPath, lunarDay } from './moon.js';
import { racePhase } from './phase.js';

initPage();

// 首頁下方的入口依賽事階段排序：賽前先看準備，比賽期間先看棒次與地點，賽後先看相簿
const ENTRY_ORDER = {
  before: ['prep', 'relay', 'route', 'info', 'gallery'],
  race: ['relay', 'route', 'gallery', 'prep', 'info'],
  after: ['gallery', 'relay', 'route', 'info', 'prep'],
};
const entries = document.querySelector('.entries');
if (entries) {
  const rank = (li) => {
    const name = (li.querySelector('a')?.getAttribute('href') || '').replace(/^\.\/|\.html$/g, '');
    const at = ENTRY_ORDER[racePhase()].indexOf(name);
    return at === -1 ? 99 : at;
  };
  entries.append(...[...entries.children].sort((a, b) => rank(a) - rank(b)));
}

// 未登入或後端沒有設定起跑時間時的預設；登入後改用後端的時間
let startAt = Date.parse('2027-04-10T06:00:00+08:00');
let closeAt = Date.parse('2027-04-11T13:00:00+08:00');
const box = document.getElementById('countdown');
const label = document.querySelector('.count-label');
const units = ['天', '時', '分', '秒'].map((name) => {
  const value = h('span', { class: 'count-value' }, '0');
  return { value, el: h('div', { class: 'count-unit' }, value, h('span', {}, name)) };
});
let phase = '';
function tick() {
  const left = startAt - Date.now();
  const next = left > 0 ? 'before' : Date.now() < closeAt ? '賽事進行中！' : '賽事已結束';
  if (next !== phase) {
    phase = next;
    label.hidden = phase !== 'before';
    box.replaceChildren(...(phase === 'before' ? units.map((u) => u.el) : [h('p', { class: 'count-done' }, phase)]));
  }
  if (left <= 0) return;
  const s = Math.floor(left / 1000);
  [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
    .forEach((n, i) => { units[i].value.textContent = i ? String(n).padStart(2, '0') : String(n); });
}
function useRaceTime({ startTime, config }) {
  const time = Date.parse(startTime ?? '');
  if (!Number.isNaN(time)) startAt = time;
  closeAt = finishCutoff(startTime, config).at ?? closeAt;
  // 隊伍的起跑時間還沒設定時，倒數用的是預設值，要寫明是暫定
  label.textContent = Number.isNaN(time)
    ? `距離 ${dateClock(startAt)}（暫定，隊伍起跑時間還沒設定）還有`
    : `距離 ${dateClock(startAt)}（台灣時間）還有`;
  tick();
}
tick();
setInterval(tick, 1000);

// 首頁天空：依台灣時間移動太陽（06–18 時）或月亮（18–06 時）。
// 天色分六段：破曉（偏紅）、日出（偏黃）、白天、日落（橘紅）、黃昏（紫紅）、夜晚。
const hero = document.querySelector('.hero');
const sun = document.getElementById('sun');
function skyAt(date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const hour = get('hour') + get('minute') / 60;
  const isDay = hour >= 6 && hour < 18;
  const progress = ((hour - (isDay ? 6 : 18) + 24) % 24) / 12; // 0 = 東方升起，1 = 西方落下
  const height = Math.sin(Math.PI * progress); // 0 = 地平線，1 = 最高點
  const SKY = [[4.5, 'night'], [6, 'dawn'], [7.5, 'sunrise'], [16.5, 'day'], [18, 'sunset'], [19.5, 'dusk']];
  const sky = (SKY.find(([until]) => hour < until) || [0, 'night'])[1];
  return {
    body: isDay ? 'sun' : 'moon',
    sky,
    x: 10 + 80 * progress,
    y: 0.4 + 3.8 * height,
    size: (isDay ? 7 : 4.2) - (isDay ? 2.6 : 1) * height,
  };
}
// 月亮：淡黃色，依今天的月相畫出圓缺；示範模式可用 ?moon=0.25 指定月相
const SVG_NS = 'http://www.w3.org/2000/svg';
const forcedMoon = isMock ? Number.parseFloat(new URLSearchParams(location.search).get('moon')) : NaN;
// 大橫幅和頁首的小橫幅共用同一組狀態（天色、月相、雲量、下雨）
const scenes = [];
function setScene(key, value) {
  for (const scene of scenes) scene.dataset[key] = value;
}

function paintSky() {
  const now = new Date();
  const s = skyAt(now);
  setScene('sky', s.sky);
  setScene('body', s.body);
  const phase = forcedMoon >= 0 && forcedMoon < 1 ? forcedMoon : moonPhase(now);
  setScene('lunarDay', String(lunarDay(phase)));
  for (const scene of scenes) {
    scene.querySelector('.moon-lit').setAttribute('d', moonPath(phase));
    // 位置設在橫幅上，太陽與遮住它的那朵雲共用
    scene.style.setProperty('--sun-x', `${s.x.toFixed(1)}%`);
    scene.style.setProperty('--sun-y', `${s.y.toFixed(2)}rem`);
    scene.style.setProperty('--sun-size', `${s.size.toFixed(2)}rem`);
  }
}

/** 捲過大橫幅後，頁首中間的空白處接著演同一幕：天色、日月、雲、星星、雨和跑者都一樣，只是縮小。 */
function buildMini() {
  const top = document.querySelector('.header-top');
  const brand = top?.querySelector('.brand');
  const runnerArt = document.querySelector('#runner svg');
  if (!brand || !runnerArt) return null;
  const mini = h('div', { class: 'hero mini-hero', 'aria-hidden': 'true' },
    sun.cloneNode(true), hero.querySelector('.hero-clouds').cloneNode(true),
    h('span', { class: 'hero-runner' }, runnerArt.cloneNode(true)));
  for (const node of mini.querySelectorAll('[id]')) node.removeAttribute('id');
  brand.after(mini);
  // 瀏覽器還留著舊的樣式檔時，小橫幅會變成一大塊；高度不對就不顯示，等下次載到新樣式
  if (mini.getBoundingClientRect().height > 60) {
    mini.remove();
    return null;
  }
  top.closest('.site-header').classList.add('with-mini');
  // 大橫幅幾乎捲出畫面（只剩頁首高度以內）時才顯示
  const sync = () => mini.classList.toggle('shown', hero.getBoundingClientRect().bottom < 72);
  window.addEventListener('scroll', sync, { passive: true });
  window.addEventListener('resize', sync);
  sync();
  return mini;
}

if (hero && sun) {
  const moon = document.createElementNS(SVG_NS, 'svg');
  moon.setAttribute('viewBox', '0 0 100 100');
  moon.setAttribute('class', 'moon');
  const moonDark = document.createElementNS(SVG_NS, 'circle');
  for (const [key, value] of [['cx', 50], ['cy', 50], ['r', 50], ['class', 'moon-dark']]) moonDark.setAttribute(key, value);
  const moonLit = document.createElementNS(SVG_NS, 'path');
  moonLit.setAttribute('class', 'moon-lit');
  moon.append(moonDark, moonLit);
  sun.append(moon);
  sun.after(h('div', { class: 'hero-clouds', 'aria-hidden': 'true' },
    h('span', { class: 'cloud cloud-cover' }), h('span', { class: 'cloud' }), h('span', { class: 'cloud' }), h('span', { class: 'cloud' }), h('span', { class: 'cloud' })));
  scenes.push(hero);
  const mini = buildMini();
  if (mini) scenes.push(mini);
  paintSky();
  setInterval(paintSky, 60000);

  // 賽道起點（台東）的天氣：正在下雨時飄雨、跑者撐傘；
  // 雲量少時晚上有星星，雲多時飄雲並遮住一部分的太陽或月亮
  weatherFor([{ point: ROUTE.line[0], time: Date.now() }]).then((result) => {
    const now = result?.[0];
    if (now?.rainingNow) setScene('rain', '1');
    if (typeof now?.cloudCover === 'number') setScene('cloud', now.cloudCover < 30 ? 'clear' : now.cloudCover < 70 ? 'partly' : 'cloudy');
  });
}

// 點跑者幫他加油：跳一下並冒出一句話
const runner = document.getElementById('runner');
// 白天喝水的停點：每跑一圈換一個位置（畫面 14% 到 76% 之間），不要每次都停在同一處。
// 在一圈剛開始、跑者還在畫面外時換，才不會跳一下；跑姿與喝水兩組動畫也會冒泡上來，只認跑者自己的那一個。
function randomStop(el) {
  const pick = () => el.style.setProperty('--stop-x', `${(14 + Math.random() * 62).toFixed(1)}%`);
  pick();
  el.addEventListener('animationiteration', (event) => { if (event.target === el) pick(); });
}
document.querySelectorAll('.hero-runner').forEach(randomStop);

const cheer = document.getElementById('cheer');
const CHEERS = ['加油！', '衝啊！', '追日成功！', '你最棒！', '記得補水！', '快到了！', '穩穩跑！'];
let cheerTimer = 0;
runner?.addEventListener('click', () => {
  cheer.textContent = CHEERS[Math.floor(Math.random() * CHEERS.length)];
  runner.classList.remove('cheered');
  void runner.offsetWidth; // 重新觸發動畫
  runner.classList.add('cheered');
  clearTimeout(cheerTimer);
  cheerTimer = setTimeout(() => { runner.classList.remove('cheered'); cheer.textContent = ''; }, 1500);
});

const panel = document.getElementById('login');
let content = panel; // 登入過期時，上方先放登入提示，內容改放在下面

/**
 * 登入後的首頁：最上面是比賽狀態卡（可直接交棒、導航），接著是我的棒次。
 * 有上次的資料就先顯示，同時向後端更新；載入失敗不影響其他內容。
 */
async function renderToday(me) {
  const holder = h('div');
  const mine = h('div');
  content.replaceChildren(holder, h('section', { class: 'card today' },
    h('h2', {}, `嗨，${me.nickname || me.name || ''}`),
    mine,
    h('div', { class: 'btn-row' },
      h('a', { class: 'btn', href: './relay.html' }, '完整棒次表'),
      h('a', { class: 'btn btn-ghost', href: './gallery.html' }, hasRole(me, 'member') ? '相簿與上傳' : '相簿'))));
  const store = createRaceStore(me);

  function paintMine() {
    if (!hasRole(me, 'member')) { mine.replaceChildren(); return; } // 親友沒有自己的棒次
    const { legs, startTime } = store.data;
    const view = store.view();
    const own = legs.filter((leg) => me.nickname && leg.runner === me.nickname);
    const turn = nextTurn(view, legs, me.nickname, startTime);
    const items = own.map((leg) => {
      const km = num(leg.distanceKm);
      const row = view.main.rows[leg.leg - 1];
      const when = row.start === null ? '時間未定' : `${row.startActual ? '' : '預估 '}${dateClock(row.start)} 起跑`;
      return h('li', {}, `第 ${leg.leg} 棒・${km === null ? '距離未填' : `${km} km`}${leg.car ? `・${leg.car} 車` : ''}・${when}`);
    });
    const left = turn && turn.standby !== null ? turn.standby - view.now : null;
    mine.replaceChildren(
      h('h3', {}, '我的棒次'),
      own.length ? h('ul', { class: 'my-legs' }, items) : h('p', { class: 'muted' }, '還沒有排到你的棒次。'),
      turn && left !== null ? h('p', {}, `第 ${turn.leg.leg} 棒最晚 ${dateClock(turn.standby)} 到${relayName(turn.leg.leg - 1)}待命${view.main.current > 0 && left > 0 ? `，還可休息 ${span(left)}` : ''}。`) : '');
  }
  let track = null;
  function start() {
    track = createTrack(me, { store, compact: true });
    holder.replaceChildren(track.el);
    store.subscribe((what) => { if (what === 'legs') useRaceTime(store.data); if (what !== 'sync') paintMine(); });
    useRaceTime(store.data);
    paintMine();
    store.start();
    track.refresh();
    track.load(progress);
  }

  const cached = store.restore();
  const progress = store.loadTrack(); // 和棒次表同時查，後端每次回應都要好幾秒
  if (cached) start();
  else mine.replaceChildren(h('p', { class: 'loading', role: 'status' }, '載入中…'));
  try {
    await store.loadLegs({ silent: true });
    if (!track) start();
  } catch (error) {
    if (!cached) mine.replaceChildren(h('p', { class: 'muted' }, `暫時無法載入棒次（${errorText(error)}）`));
  }
}

async function renderLogin() {
  panel.replaceChildren(h('p', { class: 'loading', role: 'status' }, '確認登入狀態中…'));
  try {
    const me = await fetchMeOrCached();
    if (!me) {
      panel.replaceChildren(h('section', { class: 'card' },
        h('h2', {}, '隊員與親友登入'),
        h('p', {}, '相簿與棒次表需登入。首次登入會送出申請，由隊長核准。'),
        loginControls()));
    } else if (!hasRole(me, 'guest')) {
      panel.replaceChildren(statusPanel(me, 'guest'));
    } else {
      const expired = expiredNotice(me, () => location.reload());
      content = expired ? h('div') : panel;
      if (expired) panel.replaceChildren(expired, content);
      await renderToday(me);
    }
  } catch (error) {
    panel.replaceChildren(h('section', { class: 'card' },
      h('p', { role: 'alert' }, errorText(error)),
      h('button', { type: 'button', class: 'btn', onclick: renderLogin }, '重試')));
  }
}
await renderLogin();
if (location.hash === '#login') panel.scrollIntoView();
