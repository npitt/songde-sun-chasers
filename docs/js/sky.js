// 天空場景：依台灣時間移動太陽（06–18 時）或月亮（18–06 時），加上月相、雲、星星、雨和跑者。
// 首頁的大橫幅和每一頁頁首的小橫幅共用這一份。
// 天色分六段：破曉（偏紅）、日出（偏黃）、白天、日落（橘紅）、黃昏（紫紅）、夜晚。
import { isMock } from './session.js';
import { h } from './ui.js';
import { weatherFor } from './weather.js';
import { ROUTE } from './route-data.js';
import { moonPhase, moonPath, lunarDay } from './moon.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function skyAt(date) {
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

// 月亮依今天的月相畫出圓缺；示範模式可用 ?moon=0.25 指定月相
const forcedMoon = isMock ? Number.parseFloat(new URLSearchParams(location.search).get('moon')) : NaN;
// 同一頁上的橫幅共用同一組狀態（天色、月相、雲量、下雨）
const scenes = [];
const state = {};
function setScene(key, value) {
  state[key] = value;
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

/** 在太陽的位置放進月亮（晚上顯示）。 */
function addMoon(sun) {
  const moon = document.createElementNS(SVG_NS, 'svg');
  moon.setAttribute('viewBox', '0 0 100 100');
  moon.setAttribute('class', 'moon');
  const moonDark = document.createElementNS(SVG_NS, 'circle');
  for (const [key, value] of [['cx', 50], ['cy', 50], ['r', 50], ['class', 'moon-dark']]) moonDark.setAttribute(key, value);
  const moonLit = document.createElementNS(SVG_NS, 'path');
  moonLit.setAttribute('class', 'moon-lit');
  moon.append(moonDark, moonLit);
  sun.append(moon);
  return sun;
}

const clouds = () => h('div', { class: 'hero-clouds', 'aria-hidden': 'true' },
  h('span', { class: 'cloud cloud-cover' }), h('span', { class: 'cloud' }), h('span', { class: 'cloud' }), h('span', { class: 'cloud' }), h('span', { class: 'cloud' }));

// 跑者：兩個跑姿交替；白天中途停下來喝水；晚上有頭燈、尾燈、反光條；下雨撐傘。和首頁大橫幅裡的是同一張圖。
const RUNNER_ART = `<svg xmlns="${SVG_NS}" viewBox="-4 -8 34 32" aria-hidden="true" focusable="false">
  <g class="running">
    <g class="umbrella"><path class="canopy" d="M4.5 0.5 Q14.5 -11.5 24.5 0.5 Z"/><path d="M14.5 -0.5 L15.6 9"/></g>
    <path class="beam night-gear" d="M16.5 3.4 L30 0.5 L30 9 Z"/>
    <circle class="body-fill" cx="14.5" cy="3.6" r="2.1"/>
    <g class="pose pose-a"><path d="M13.5 7 L10.5 14"/><path d="M13 8.5 L16.2 10.2 L18.2 8"/><path d="M13 8.5 L9.6 9.2 L7.4 11.6"/><path d="M10.5 14 L14.4 16 L15.2 21"/><path d="M10.5 14 L7.4 17 L3.4 17.4"/></g>
    <g class="pose pose-b"><path d="M13.5 7 L10.5 14"/><path d="M13 8.5 L13.6 12 L16 12.6"/><path d="M13 8.5 L11 11.4 L9.4 13"/><path d="M10.5 14 L12 17.6 L10.4 21.4"/><path d="M10.5 14 L9.4 17.6 L6.8 19"/></g>
    <g class="night-gear"><path class="reflect" d="M13.1 8 L12.4 9.6 M12 10.6 L11.3 12.2"/><circle class="headlamp" cx="16.4" cy="3.3" r="0.9"/><circle class="taillight" cx="9.9" cy="12.6" r="1.1"/></g>
  </g>
  <g class="drinking">
    <circle class="body-fill" cx="12.6" cy="3.9" r="2.1"/>
    <path d="M12 7.2 L12 14.2"/><path d="M12 8.6 L15.4 9.8 L15.6 6.2"/><path d="M12 8.6 L10.6 13"/><path d="M12 14.2 L10.8 21.4"/><path d="M12 14.2 L13.6 21.4"/>
    <path class="bottle" d="M15.7 5.6 L15.9 2.6"/>
  </g>
</svg>`;
const runnerArt = () => document.importNode(new DOMParser().parseFromString(RUNNER_ART, 'image/svg+xml').documentElement, true);

// 白天喝水的停點：每跑一圈換一個位置（畫面 14% 到 76% 之間），不要每次都停在同一處。
// 在一圈剛開始、跑者還在畫面外時換，才不會跳一下；跑姿與喝水兩組動畫也會冒泡上來，只認跑者自己的那一個。
function randomStop(el) {
  const pick = () => el.style.setProperty('--stop-x', `${(14 + Math.random() * 62).toFixed(1)}%`);
  pick();
  el.addEventListener('animationiteration', (event) => { if (event.target === el) pick(); });
}

let started = false;
function addScene(scene) {
  scenes.push(scene);
  for (const [key, value] of Object.entries(state)) scene.dataset[key] = value;
  scene.querySelectorAll('.hero-runner').forEach(randomStop);
  paintSky();
  if (started) return;
  started = true;
  setInterval(paintSky, 60000);
  // 賽道起點（台東）的天氣：正在下雨時飄雨、跑者撐傘；
  // 雲量少時晚上有星星，雲多時飄雲並遮住一部分的太陽或月亮
  weatherFor([{ point: ROUTE.line[0], time: Date.now() }]).then((result) => {
    const now = result?.[0];
    if (now?.rainingNow) setScene('rain', '1');
    if (typeof now?.cloudCover === 'number') setScene('cloud', now.cloudCover < 30 ? 'clear' : now.cloudCover < 70 ? 'partly' : 'cloudy');
  }).catch(() => {});
}

/** 首頁的大橫幅：補上月亮和雲，開始依時間與天氣變化。 */
export function mountHero(hero, sun) {
  addMoon(sun);
  sun.after(clouds());
  addScene(hero);
}

/**
 * 頁首中間的小橫幅：天色、日月、雲、星星、雨和跑者都和大橫幅一樣，只是縮小。
 * 回傳小橫幅；頁首不完整或樣式檔還是舊的時回傳 null。要不要顯示由呼叫的人加上 shown。
 */
export function mountMini() {
  const top = document.querySelector('.header-top');
  const brand = top?.querySelector('.brand');
  if (!brand || top.querySelector('.mini-hero')) return null;
  const mini = h('div', { class: 'hero mini-hero', 'aria-hidden': 'true' },
    addMoon(h('div', { class: 'hero-sun', 'aria-hidden': 'true' })), clouds(),
    h('span', { class: 'hero-runner' }, runnerArt()));
  brand.after(mini);
  // 瀏覽器還留著舊的樣式檔時，小橫幅會變成一大塊；高度不對就不顯示，等下次載到新樣式
  if (mini.getBoundingClientRect().height > 60) {
    mini.remove();
    return null;
  }
  top.closest('.site-header').classList.add('with-mini');
  addScene(mini);
  return mini;
}
