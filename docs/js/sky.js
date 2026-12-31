// 天空場景：依台灣時間移動太陽（06–18 時）或月亮（18–06 時），加上月相、雲、星星、雨、路邊風景、路燈、補給車和跑者。
// 首頁的大橫幅和每一頁頁首的小橫幅共用這一份。
// 天色分六段：破曉（偏紅）、日出（偏黃）、白天、日落（橘紅）、黃昏（紫紅）、夜晚。
import { isMock } from './session.js';
import { h } from './ui.js';
import { weatherFor } from './weather.js';
import { ROUTE } from './route-data.js';
import { moonPhase, moonPath, lunarDay } from './moon.js';
import { taipeiHour, skyAtHour, forcedHour } from './sky-clock.js';

export { skyAt } from './sky-clock.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// 示範模式的網址參數；正式模式一律不讀
const params = isMock ? new URLSearchParams(location.search) : new URLSearchParams();
// 月亮依今天的月相畫出圓缺；示範模式可用 ?moon=0.25 指定月相
const forcedMoon = Number.parseFloat(params.get('moon'));
// 同一頁上的橫幅共用同一組狀態（天色、月相、雲量、下雨）
const scenes = [];
const state = {};
function setScene(key, value) {
  state[key] = value;
  for (const scene of scenes) scene.dataset[key] = value;
  if (key === 'cloud' || key === 'rain') publish(); // 天氣晚一點才到
}

// 現在的時間與天色；示範模式可用 ?hour=17:15、?tone=sunset（可加 ?sun=0.8）指定時間
function skyNow() {
  const date = new Date();
  const phase = forcedMoon >= 0 && forcedMoon < 1 ? forcedMoon : moonPhase(date);
  return { ...skyAtHour(forcedHour(params) ?? taipeiHour(date), phase), phase };
}

// 其他畫面可以跟著同一份天色走
const listeners = new Set();
function snapshot() {
  const { sky, hour, phase, moon } = skyNow();
  return Object.freeze({ sky, hour, phase, moon, cloud: state.cloud ?? null, rain: state.rain === '1' });
}
function notify(fn, value) {
  try { fn(value); } catch (error) { console.error(error); } // 訂閱者出錯不影響橫幅
}
function publish() {
  if (!listeners.size) return;
  const value = snapshot();
  for (const { fn } of listeners) notify(fn, value);
}
/**
 * 訂閱天色：訂閱時立即給一次，之後每次重畫與天氣到了都給。回傳取消訂閱的函式。
 * fn 收到 { sky, hour, phase, moon, cloud, rain }：sky 是六段天色之一、hour 是台灣時間的小時、phase 是月相、
 * moon 是月亮升落進度、cloud 是 'clear'、'partly'、'cloudy' 或 null（還不知道）、rain 是 true／false。
 */
export function onSky(fn) {
  const entry = { fn }; // 每次訂閱各自一筆，同一函式訂兩次也能分開取消
  listeners.add(entry);
  notify(fn, snapshot());
  return () => { listeners.delete(entry); };
}

// 被暫停的場景不再排補給車、狗、火車、跑圈情境與反光導標（天色照常更新）
const suspended = new WeakSet();
export function suspend(scene, on) {
  if (!on) { suspended.delete(scene); return; }
  suspended.add(scene);
  // 正在跑的收掉，解除後才不會從頭重播
  for (const el of scene.querySelectorAll('.passing')) el.classList.remove('passing');
}

function paintSky() {
  const s = skyNow();
  const { phase } = s;
  setScene('sky', s.sky);
  setScene('body', s.body);
  setScene('lunarDay', String(lunarDay(phase)));
  for (const scene of scenes) {
    scene.querySelector('.moon-lit').setAttribute('d', moonPath(phase));
    // 位置設在橫幅上，太陽與遮住它的那朵雲共用
    scene.style.setProperty('--sun-x', `${s.x.toFixed(1)}%`);
    scene.style.setProperty('--sun-y', `${s.y.toFixed(2)}rem`);
    scene.style.setProperty('--sun-size', `${s.size.toFixed(2)}rem`);
  }
  publish();
}
/** 立刻依現在時間重畫（例如頁面重新可見時）。 */
export function refreshSky() { paintSky(); }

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

// 跑者：兩個跑姿交替；白天中途停下來喝水或拍照；晚上有頭燈、尾燈、反光條，偶爾多一位陪跑的隊友（同樣的全套裝備）；下雨撐傘。
const RUNNER_ART = `<svg xmlns="${SVG_NS}" viewBox="-4 -8 34 32" aria-hidden="true" focusable="false">
  <g class="running">
    <g class="umbrella"><path class="canopy" d="M4.5 0.5 Q14.5 -11.5 24.5 0.5 Z"/><path d="M14.5 -0.5 L15.6 9"/></g>
    <path class="beam night-gear" d="M16.5 3.4 L30 0.5 L30 9 Z"/>
    <circle class="body-fill" cx="14.5" cy="3.6" r="2.1"/>
    <g class="pose pose-a"><path d="M13.5 7 L10.5 14"/><path d="M13 8.5 L16.2 10.2 L18.2 8"/><path d="M13 8.5 L9.6 9.2 L7.4 11.6"/><path d="M10.5 14 L14.4 16 L15.2 21"/><path d="M10.5 14 L7.4 17 L3.4 17.4"/></g>
    <g class="pose pose-b"><path d="M13.5 7 L10.5 14"/><path d="M13 8.5 L13.6 12 L16 12.6"/><path d="M13 8.5 L11 11.4 L9.4 13"/><path d="M10.5 14 L12 17.6 L10.4 21.4"/><path d="M10.5 14 L9.4 17.6 L6.8 19"/></g>
    <g class="buddy" transform="translate(-13 0.6) scale(0.94)">
      <path class="beam" d="M16.5 3.4 L30 0.5 L30 9 Z"/>
      <circle class="body-fill" cx="14.5" cy="3.6" r="2.1"/>
      <g class="pose pose-b"><path d="M13.5 7 L10.5 14"/><path d="M13 8.5 L16.2 10.2 L18.2 8"/><path d="M13 8.5 L9.6 9.2 L7.4 11.6"/><path d="M10.5 14 L14.4 16 L15.2 21"/><path d="M10.5 14 L7.4 17 L3.4 17.4"/></g>
      <g class="pose pose-a"><path d="M13.5 7 L10.5 14"/><path d="M13 8.5 L13.6 12 L16 12.6"/><path d="M13 8.5 L11 11.4 L9.4 13"/><path d="M10.5 14 L12 17.6 L10.4 21.4"/><path d="M10.5 14 L9.4 17.6 L6.8 19"/></g>
      <path class="reflect" d="M13.1 8 L12.4 9.6 M12 10.6 L11.3 12.2"/><circle class="headlamp" cx="16.4" cy="3.3" r="0.9"/><circle class="taillight" cx="9.9" cy="12.6" r="1.1"/>
    </g>
    <g class="night-gear"><path class="reflect" d="M13.1 8 L12.4 9.6 M12 10.6 L11.3 12.2"/><circle class="headlamp" cx="16.4" cy="3.3" r="0.9"/><circle class="taillight" cx="9.9" cy="12.6" r="1.1"/></g>
  </g>
  <g class="drinking">
    <circle class="body-fill" cx="12.6" cy="3.9" r="2.1"/>
    <path d="M12 7.2 L12 14.2"/><path d="M12 8.6 L15.4 9.8 L15.6 6.2"/><path d="M12 8.6 L10.6 13"/><path d="M12 14.2 L10.8 21.4"/><path d="M12 14.2 L13.6 21.4"/>
    <path class="bottle" d="M15.7 5.6 L15.9 2.6"/>
    <g class="night-gear"><path class="reflect" d="M12 8.4 L12 9.8 M12 10.8 L12 12.2"/><circle class="headlamp" cx="14.5" cy="3.6" r="0.9"/><circle class="taillight" cx="11" cy="12.6" r="1.1"/></g>
  </g>
  <g class="photo">
    <circle class="body-fill" cx="12.6" cy="3.9" r="2.1"/>
    <path d="M12 7.2 L12 14.2"/><path d="M12 8.6 L15.4 8.2 L17.6 6"/><path d="M12 8.6 L15 10 L17.6 7"/><path d="M12 14.2 L10.8 21.4"/><path d="M12 14.2 L13.6 21.4"/>
    <path class="phone" d="M17.3 4.2 H19.1 V7.6 H17.3 Z"/><circle class="flash" cx="19.8" cy="4.6" r="2.2"/>
    <g class="night-gear"><path class="reflect" d="M12 8.4 L12 9.8 M12 10.8 L12 12.2"/><circle class="headlamp" cx="14.5" cy="3.6" r="0.9"/><circle class="taillight" cx="11" cy="12.6" r="1.1"/></g>
  </g>
</svg>`;
const art = (markup) => document.importNode(new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement, true);
const runnerArt = () => art(RUNNER_ART);

// 路邊的東部公路風景，三組輪流出現：棕櫚樹、護欄與彎道標誌、海堤的消波塊。只是點綴，不代表目前跑到哪一棒。
const ROADS = ['palm', 'rail', 'sea'];
const PALM = `<svg xmlns="${SVG_NS}" viewBox="0 0 20 30"><path d="M10 30 Q9 19 11 10"/><path d="M11 10 Q5 6 1 11"/><path d="M11 10 Q6 3 2 3"/><path d="M11 10 Q10 4 8 1"/><path d="M11 10 Q14 3 18 2"/><path d="M11 10 Q17 6 20 11"/></svg>`;
const SIGN = `<svg xmlns="${SVG_NS}" viewBox="0 0 14 30"><path d="M7 30 V14"/><path class="solid" d="M7 1 L13 7.5 L7 14 L1 7.5 Z"/></svg>`;
const BLOCKS = `<svg xmlns="${SVG_NS}" viewBox="0 0 44 14"><path class="solid" d="M1 14 L4 7 Q4.6 5 6.6 5 H8.4 Q10.4 5 11 7 L14 14 Z M12 14 L15.5 4 Q16.1 2 18.1 2 H19.9 Q21.9 2 22.5 4 L26 14 Z M24 14 L27 8 Q27.6 6 29.6 6 H31.4 Q33.4 6 34 8 L37 14 Z M33 14 L35.5 9.5 Q36 8 37.8 8 H39.2 Q41 8 41.5 9.5 L43.5 14 Z"/></svg>`;
const road = () => h('div', { class: 'hero-road', 'aria-hidden': 'true' },
  h('div', { class: 'road-set road-palm' }, art(PALM), art(PALM), art(PALM)),
  h('div', { class: 'road-set road-rail' }, h('span', { class: 'rail' }), art(SIGN)),
  h('div', { class: 'road-set road-sea' }, art(BLOCKS), art(BLOCKS)));

// 路燈：黃昏到破曉之間亮著
const LAMP = `<svg xmlns="${SVG_NS}" viewBox="0 0 12 30"><path d="M3 30 V7 Q3 2.5 8.5 2.5"/><circle class="bulb" cx="9" cy="3" r="1.6"/></svg>`;
const lamps = () => h('div', { class: 'hero-lamps', 'aria-hidden': 'true' },
  h('span', { class: 'lamp' }, art(LAMP)), h('span', { class: 'lamp' }, art(LAMP)));

// 補給車：偶爾從後面開過去；晚上開大燈
const CAR = `<svg xmlns="${SVG_NS}" viewBox="0 0 44 20">
  <path class="car-beam" d="M42.5 12.5 L62 8 L62 18 Z"/>
  <path class="car-body" d="M2 16 V9 Q2 5 6 5 H28 Q32 5 35 9 L41 11 Q43 11.5 43 14 V16 Z"/>
  <path class="car-win" d="M7 7 H13 V10.5 H7 Z M15 7 H21 V10.5 H15 Z M23 7 H28 Q30.5 7 32.5 10.5 H23 Z"/>
  <circle class="car-wheel" cx="11" cy="16" r="3.2"/><circle class="car-wheel" cx="34" cy="16" r="3.2"/>
  <circle class="car-tail" cx="2.6" cy="11.5" r="1.1"/><circle class="car-head" cx="42.2" cy="12.6" r="1"/>
</svg>`;
// 隊上另一台：深藍色的七人座休旅車，車頭長、車頂往後斜、輪子大；側面有一道亮線，深色背景才看得出輪廓
const SUV = `<svg xmlns="${SVG_NS}" viewBox="0 0 44 20">
<path class="car-beam" d="M42.4 10.2 L70 5 L70 19 Z"/>
<path class="suv-body" d="M1.6 9.6 C2.2 6.6 4.2 3.6 6.6 2.8 C12 1.6 19 1.7 23 2.6 C26 3.3 28.6 5.2 31 7.2 C35.4 7.6 40 8.4 42 9.8 C43 10.6 43 14.2 42.4 15.4 H1.8 C1 14 1 11.4 1.6 9.6 Z"/>
<path class="suv-win" d="M5.2 7.4 C5.8 5.6 6.8 4.6 8.2 4.3 L12.6 3.9 V7.4 Z M13.8 3.8 C16.6 3.6 18.6 3.7 20.4 4 V7.4 H13.8 Z M21.6 4.2 C24 4.8 26 6 27.6 7.4 H21.6 Z"/>
<path class="suv-line" d="M2.4 9.8 C12 8.8 28 8.8 41 10.4"/>
<rect class="car-tail" x="1.2" y="9" width="2" height="1.8"/><rect class="car-head" x="40" y="9.6" width="2.6" height="1.5"/>
<circle class="car-wheel" cx="10" cy="15.6" r="3.7"/><circle class="suv-rim" cx="10" cy="15.6" r="1.9"/>
<circle class="car-wheel" cx="34" cy="15.6" r="3.7"/><circle class="suv-rim" cx="34" cy="15.6" r="1.9"/></svg>`;
// 兩台車都放進去，data-car 決定顯示哪一台（white、suv）；每次出現時抽一台。示範模式可用 ?ride=suv 指定
const CARS = ['white', 'suv'];
const bothCars = () => [art(CAR), art(SUV)].map((svg, i) => { svg.classList.add(`car-${CARS[i]}`); return svg; });
const pickCar = (el) => { el.dataset.car = CARS.includes(params.get('ride')) ? params.get('ride') : CARS[Math.floor(Math.random() * CARS.length)]; };
const car = () => h('span', { class: 'hero-car', 'aria-hidden': 'true', 'data-car': 'white' }, h('span', { class: 'car-say' }), ...bothCars());
// 車上隊友喊的話，每次隨機一句。小橫幅很窄，只用短的。
export const CAR_CHEERS = ['加油！', '衝啊！', '跑快一點！', '我阿嬤都比你快！', '要不要上車？', '車上有冷氣喔', '終點有啤酒！', '便當幫你留了',
  '腳還在嗎？', '帥喔！', '再撐一下！', '太陽快追到了！', '慢慢來比較快', '前面有超商！', '姿勢滿分！', '別偷走路！', '等你喔！', '穩穩跑！'];
export const AID_CHEERS = ['補水！', '喝口水！', '辛苦了！', '慢慢喝！', '冰的喔！', '要香蕉嗎？', '鹽糖拿去！', '毛巾給你！'];
const SHORT = 5; // 小橫幅一句最多幾個字
const sayFor = (scene, list) => oneOf(scene.classList.contains('mini-hero') ? list.filter((text) => text.length <= SHORT) : list);
const oneOf = (list) => list[Math.floor(Math.random() * list.length)];
// 跑者聽到之後回一句：有對應的就用對應的，沒有就隨便回一句
export const REPLIES = {
  '我阿嬤都比你快！': '那叫阿嬤來跑！', '要不要上車？': '不要誘惑我！', '車上有冷氣喔': '留個位子給我！', '終點有啤酒！': '我來了！',
  '便當幫你留了': '要雞腿的！', '腳還在嗎？': '還在…吧？', '跑快一點！': '這是極速了！', '別偷走路！': '這叫快走！', '帥喔！': '我知道！',
  '太陽快追到了！': '等我啊太陽！', '慢慢來比較快': '那我用走的', '前面有超商！': '我要冰的！', '姿勢滿分！': '腿零分…',
};
export const ANY_REPLY = ['收到！', '好喔！', '謝啦！', '沒問題！'];
export const DOG_LINES = ['汪！', '汪汪！', '汪汪汪！'];
export const DOG_REPLIES = ['別追我！', '乖～', '救命！', '牠比我快！'];
function runnerSay(scene, text) {
  const say = scene.querySelector('.hero-runner .runner-say');
  if (!say) return;
  say.textContent = text;
  say.classList.remove('saying');
  void say.offsetWidth; // 重新觸發動畫
  say.classList.add('saying');
}
/** 補給車或狗經過跑者身邊（兩個都在畫面裡）時喊一句，跑者過一下回一句。 */
function sayWhenPassing(scene, el, lines, reply) {
  const runner = scene.querySelector('.hero-runner');
  const say = el.querySelector('.car-say');
  if (!runner || !say) return;
  say.classList.remove('saying');
  const timer = setInterval(() => {
    if (!el.classList.contains('passing')) { clearInterval(timer); return; }
    const c = el.getBoundingClientRect();
    const r = runner.getBoundingClientRect();
    const box = scene.getBoundingClientRect();
    if (!c.width || c.left < box.left || r.left < box.left || c.right < r.left || c.left > r.right) return;
    clearInterval(timer);
    const text = sayFor(scene, lines);
    say.textContent = text;
    say.classList.add('saying');
    setTimeout(() => runnerSay(scene, reply(text, scene)), 1100);
  }, 120);
}
const carReply = (text, scene) => (!scene.classList.contains('mini-hero') && REPLIES[text]) || sayFor(scene, ANY_REPLY);
const dogReply = (text, scene) => sayFor(scene, DOG_REPLIES);
// 補給車停靠：車先開到跑者要停的地方等，隊友下車遞水，跑者喝完車再開走
const CREW = `<svg xmlns="${SVG_NS}" viewBox="0 0 14 24"><circle class="body-fill" cx="8" cy="3.6" r="2.1"/><path d="M8 6.8 V14.2"/><path d="M8 8.4 L4.6 9.4 L2.2 7.6"/><path d="M8 8.4 L9.6 12.6"/><path d="M8 14.2 L6.6 22"/><path d="M8 14.2 L9.6 22"/><path class="bottle" d="M2 7.4 L1.6 4.6"/></svg>`;
const aid = () => h('div', { class: 'hero-aid', 'aria-hidden': 'true' }, h('span', { class: 'car-say' }), h('span', { class: 'aid-crew' }, art(CREW)), h('span', { class: 'aid-car' }, ...bothCars()));
// 路邊的狗：追著跑者跑過去，邊跑邊叫（東部公路常見）
const DOG = `<svg xmlns="${SVG_NS}" viewBox="0 0 26 16"><path d="M6 7.5 H17.5"/><path d="M17.5 7.5 L21.5 4.5 L24.5 5.5"/><path d="M20.6 5.2 L20 2"/><path d="M6 7.5 L2.5 3.5"/><g class="pose pose-a"><path d="M7.5 7.5 L4 13.5"/><path d="M16.5 7.5 L21 12.5"/></g><g class="pose pose-b"><path d="M7.5 7.5 L9 14"/><path d="M16.5 7.5 L15 14"/></g></svg>`;
const dog = () => h('span', { class: 'hero-dog', 'aria-hidden': 'true' }, h('span', { class: 'car-say' }), art(DOG));
// 夜間的反光導標：路邊一排，跑者的頭燈照到時亮一下
const POSTS = 9;
const posts = () => h('div', { class: 'hero-posts', 'aria-hidden': 'true' },
  ...Array.from({ length: POSTS }, (_, i) => {
    const post = h('i');
    post.style.left = `${(((i + 0.5) / POSTS) * 100).toFixed(1)}%`;
    return post;
  }));
// 遠處的火車（台東、花蓮沿線有鐵路）和海邊的海鳥：只在首頁的大橫幅
const train = () => h('span', { class: 'hero-train', 'aria-hidden': 'true' });
const BIRDS = `<svg xmlns="${SVG_NS}" viewBox="0 0 34 14"><path d="M1 2.6 Q4.6 1.6 7 6 Q9.4 1.6 13 2.6"/><path d="M15 8.4 Q18 7.6 20 11 Q22 7.6 25 8.4"/><path d="M22 1.8 Q24.4 1.2 26 4 Q27.6 1.2 30 1.8"/></svg>`;
const birds = () => h('span', { class: 'hero-birds', 'aria-hidden': 'true' }, art(BIRDS));
const extras = () => [train(), birds(), road(), posts(), lamps(), car(), dog(), aid()];

/** 讓補給車、狗或火車從畫面一邊跑到另一邊；lines 有給的話，經過跑者時會喊話。 */
function pass(selector, lines, reply) { for (const scene of scenes) passIn(scene, selector, lines, reply); }
function passIn(scene, selector, lines, reply) {
  const el = scene.querySelector(selector);
  if (!el || suspended.has(scene)) return;
  el.classList.remove('passing');
  void el.offsetWidth; // 重新觸發動畫
  el.classList.add('passing');
  if (lines) sayWhenPassing(scene, el, lines, reply);
}
/** 有補給車停在路邊的那一圈，另一台先不經過：兩台長得一樣又同車道，疊在一起會像有一台憑空消失。等它開走再來。 */
const carWaiting = new Set();
function passCar(scene) {
  if (suspended.has(scene) || carWaiting.has(scene)) return;
  const parked = scene.querySelector('.hero-aid');
  if (parked && getComputedStyle(parked).display !== 'none') {
    carWaiting.add(scene);
    setTimeout(() => { carWaiting.delete(scene); passCar(scene); }, 1000);
    return;
  }
  pickCar(scene.querySelector('.hero-car'));
  passIn(scene, '.hero-car', CAR_CHEERS, carReply);
}
/** 每隔一段時間來一次：first 是第一次的秒數範圍，again 是之後每次的間隔；示範模式可用網址參數指定第一次幾秒後。 */
function every(name, first, again, run) {
  const between = ([low, high]) => (low + Math.random() * (high - low)) * 1000;
  const next = (delay) => setTimeout(() => { run(); next(between(again)); }, delay);
  next(params.has(name) ? (Number(params.get(name)) || 0) * 1000 : between(first));
}
// 示範模式可用 ?road=palm 指定風景、?car=5 讓補給車 5 秒後出現（?dog=、?train= 也一樣）
const pickRoad = (not) => {
  const rest = ROADS.filter((name) => name !== not);
  return rest[Math.floor(Math.random() * rest.length)];
};

// 每跑一圈換一次情境，都在一圈剛開始、跑者還在畫面外時換，才不會跳一下：
// ・中途停下來的位置（畫面 14% 到 62% 之間，右邊留位置給補給車）和做的事：喝水、拍照、補給車停靠遞水。
//   白天每圈都停；晚上只有抽到補給車停靠的那一圈才停（車開著大燈在路邊等）；下雨不停
// ・小驚喜：晚上偶爾多一位隊友陪跑
// 示範模式可用 ?stop=photo、?extra=buddy 指定
const STOPS = ['drink', 'photo', 'aid'];
const chance = (p) => Math.random() < p;
const lapState = new WeakMap(); // 每個橫幅這一圈的狀態：日出時要不要演「追到太陽」、演過了沒
function newLap(scene, runner) {
  if (suspended.has(scene)) return;
  const x = `${(14 + Math.random() * 48).toFixed(1)}%`;
  const stop = STOPS.includes(params.get('stop')) ? params.get('stop') : STOPS[Math.floor(Math.random() * STOPS.length)];
  const extra = params.get('extra');
  runner.style.setProperty('--stop-x', x);
  runner.dataset.stop = stop;
  // 補給車停靠的那一圈跑者會停下來，陪跑的人就不出現（示範模式指定 extra=buddy 時例外，方便檢查）
  runner.toggleAttribute('data-buddy', extra ? extra === 'buddy' : stop !== 'aid' && chance(0.3));
  const aidEl = scene.querySelector('.hero-aid');
  aidEl?.style.setProperty('--stop-x', x);
  aidEl?.toggleAttribute('data-on', stop === 'aid');
  if (aidEl) pickCar(aidEl);
  if (aidEl) aidEl.querySelector('.car-say').textContent = sayFor(scene, AID_CHEERS);
  lapState.set(scene, { chase: extra ? extra === 'chase' : chance(0.6), caught: false });
}
function laps(scene) {
  const runner = scene.querySelector('.hero-runner');
  if (!runner) return;
  runner.prepend(h('span', { class: 'runner-say', 'aria-hidden': 'true' })); // 跑者回話的氣泡
  newLap(scene, runner);
  // 跑姿等動畫也會冒泡上來，只認跑者自己的那一個
  runner.addEventListener('animationiteration', (event) => { if (event.target === runner) newLap(scene, runner); });
}

// 跟著跑者位置走的兩件事，每 150 毫秒看一次；白天（日出以外）沒有事要做就直接跳過：
// ・晚上：頭燈前面的反光導標亮起來
// ・日出：跑者跑到太陽正下方時喊「追到了！」，太陽閃一下（隊名的由來）
const LIT_SKIES = ['dusk', 'night', 'dawn'];
function watch() {
  if (document.hidden) return;
  for (const scene of scenes) {
    if (suspended.has(scene)) continue;
    const sky = scene.dataset.sky;
    const night = LIT_SKIES.includes(sky);
    const lap = lapState.get(scene);
    const chasing = sky === 'sunrise' && lap?.chase && !lap.caught;
    if (!night && !chasing) continue;
    const box = scene.getBoundingClientRect();
    const runner = scene.querySelector('.hero-runner');
    if (!box.width || !runner) continue;
    const r = runner.getBoundingClientRect();
    if (night) {
      const from = r.right - r.width * 0.25 - box.left;
      const to = from + r.width * 1.1;
      scene.querySelectorAll('.hero-posts i').forEach((post, i) => {
        const x = ((i + 0.5) / POSTS) * box.width;
        post.classList.toggle('lit', x >= from && x <= to);
      });
    } else {
      const sunX = (Number.parseFloat(scene.style.getPropertyValue('--sun-x')) / 100) * box.width;
      if (Math.abs((r.left + r.right) / 2 - box.left - sunX) > box.width * 0.04) continue;
      lap.caught = true;
      runnerSay(scene, '追到了！');
      const sun = scene.querySelector('.hero-sun');
      sun.classList.remove('caught');
      void sun.offsetWidth; // 重新觸發動畫
      sun.classList.add('caught');
    }
  }
}

let started = false;
function addScene(scene) {
  scenes.push(scene);
  for (const [key, value] of Object.entries(state)) scene.dataset[key] = value;
  laps(scene);
  // 只認自己的動畫結束：喊話泡泡的 animationend 也會冒泡上來
  for (const el of scene.querySelectorAll('.hero-car, .hero-dog, .hero-train')) el.addEventListener('animationend', (event) => { if (event.target === el) el.classList.remove('passing'); });
  paintSky();
  if (started) return;
  started = true;
  setInterval(paintSky, 60000);
  // 路邊風景每兩圈（44 秒）換一組；補給車第一次在 8 到 16 秒後經過，之後每 45 到 90 秒一次；狗和火車更少出現
  setScene('road', ROADS.includes(params.get('road')) ? params.get('road') : pickRoad(''));
  if (!params.has('road')) setInterval(() => setScene('road', pickRoad(state.road)), 44000);
  every('car', [8, 16], [45, 90], () => scenes.forEach(passCar));
  every('dog', [30, 60], [80, 160], () => pass('.hero-dog', DOG_LINES, dogReply));
  every('train', [40, 80], [120, 240], () => pass('.hero-train'));
  setInterval(watch, 150);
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
  hero.append(...extras());
  // 大橫幅的跑者換成和小橫幅同一張圖（網頁裡原本那張只是程式還沒載入時的備用）
  hero.querySelector('.hero-runner svg')?.replaceWith(runnerArt());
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
    ...extras(), h('span', { class: 'hero-runner' }, runnerArt()));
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
