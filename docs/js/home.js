import { initPage, fetchMe, loginControls, statusPanel, hasRole } from './auth.js';
import { api, errorText } from './api.js';
import { isMock } from './session.js';
import { h, formatDateTime } from './ui.js';
import { createTrack } from './track.js';
import { weatherFor } from './weather.js';
import { ROUTE } from './route-data.js';
import { moonPhase, moonPath, lunarDay } from './moon.js';
import { racePhase } from './phase.js';
import { estimate, toNumber, readLegsCache, writeLegsCache } from './legs.js';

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


const START = Date.parse('2027-04-10T06:00:00+08:00');
const CLOSE = Date.parse('2027-04-11T13:00:00+08:00');
const box = document.getElementById('countdown');
const units = ['天', '時', '分', '秒'].map((label) => {
  const value = h('span', { class: 'count-value' }, '0');
  box.append(h('div', { class: 'count-unit' }, value, h('span', {}, label)));
  return value;
});
let timer = 0;
function tick() {
  const left = START - Date.now();
  if (left <= 0) {
    box.replaceChildren(h('p', { class: 'count-done' }, Date.now() < CLOSE ? '賽事進行中！' : '賽事已結束'));
    clearInterval(timer);
    return;
  }
  const s = Math.floor(left / 1000);
  [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
    .forEach((n, i) => { units[i].textContent = i ? String(n).padStart(2, '0') : String(n); });
}
tick();
timer = setInterval(tick, 1000);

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

const ROLE_NAMES = { guest: '親友', member: '隊員', admin: '管理員' };
const panel = document.getElementById('login');

/**
 * 登入後的首頁：最上面是即時進度（可直接打卡、導航），接著是我的棒次。
 * 有上次的棒次表就先顯示，同時向後端更新；載入失敗不影響其他內容。
 */
async function renderToday(me) {
  const holder = h('div');
  const mine = h('div');
  panel.replaceChildren(holder, h('section', { class: 'card today' },
    h('h2', {}, `嗨，${me.nickname || me.name || ''}`),
    mine,
    h('div', { class: 'btn-row' },
      h('a', { class: 'btn', href: './relay.html' }, '完整棒次表'),
      h('a', { class: 'btn btn-ghost', href: './gallery.html' }, hasRole(me, 'member') ? '相簿與上傳' : '相簿'))));
  let legs = isMock ? null : readLegsCache(me.email);
  let log = [];
  let track = null;

  function paintMine() {
    if (!hasRole(me, 'member')) { mine.replaceChildren(); return; } // 親友沒有自己的棒次
    const times = estimate(legs.startTime, legs.legs, log);
    const own = legs.legs.map((leg, i) => [leg, times[i]]).filter(([leg]) => me.nickname && leg.runner === me.nickname);
    mine.replaceChildren(
      h('h3', {}, '我的棒次'),
      own.length
        ? h('ul', { class: 'my-legs' }, own.map(([leg, time]) => {
          const km = toNumber(leg.distanceKm);
          const when = time.start === null ? '時間未定'
            : `${log.length >= leg.leg ? '' : '預估 '}${formatDateTime(new Date(time.start).toISOString())} 起跑`;
          return h('li', {}, `第 ${leg.leg} 棒・${km === null ? '距離未填' : `${km} km`}${leg.car ? `・${leg.car} 車` : ''}・${when}`);
        }))
        : h('p', { class: 'muted' }, '還沒有排到你的棒次。'));
  }
  function start() {
    track = createTrack(me, { getLegs: () => legs.legs, getStartTime: () => legs.startTime, onLog: (next) => { log = next; paintMine(); }, compact: true });
    holder.replaceChildren(track.el);
    paintMine();
    track.load();
  }

  if (legs) start();
  else mine.replaceChildren(h('p', { class: 'loading', role: 'status' }, '載入中…'));
  try {
    const latest = await api('getLegs', {}, { silent: true });
    if (!isMock) writeLegsCache(me.email, latest);
    legs = latest;
    if (track) { track.refresh(); paintMine(); } else start();
  } catch (error) {
    if (!legs) mine.replaceChildren(h('p', { class: 'muted' }, `暫時無法載入棒次（${errorText(error)}）`));
  }
}

async function renderLogin() {
  panel.replaceChildren(h('p', { class: 'loading', role: 'status' }, '確認登入狀態中…'));
  try {
    const me = await fetchMe();
    if (!me) {
      panel.replaceChildren(h('section', { class: 'card' },
        h('h2', {}, '隊員與親友登入'),
        h('p', {}, '相簿與棒次表需登入。首次登入會送出申請，由隊長核准。'),
        loginControls()));
    } else if (!hasRole(me, 'guest')) {
      panel.replaceChildren(statusPanel(me, 'guest'));
    } else {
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
