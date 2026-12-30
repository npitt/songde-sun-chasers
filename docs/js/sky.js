// 天空場景：依台灣時間移動太陽（06–18 時）或月亮（18–06 時），加上月相、雲、星星、雨、路邊風景、路燈、補給車和跑者。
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
const car = () => h('span', { class: 'hero-car', 'aria-hidden': 'true' }, h('span', { class: 'car-say' }), art(CAR));
// 車上隊友喊的話，每次隨機一句。小橫幅很窄，只用短的。
const CAR_CHEERS = ['加油！', '衝啊！', '跑快一點！', '我阿嬤都比你快！', '要不要上車？', '車上有冷氣喔', '終點有啤酒！', '便當幫你留了',
  '腳還在嗎？', '帥喔！', '再撐一下！', '太陽快追到了！', '慢慢來比較快', '前面有超商！', '姿勢滿分！', '別偷走路！', '等你喔！', '穩穩跑！'];
const AID_CHEERS = ['補水！', '喝口水！', '辛苦了！', '慢慢喝！', '冰的喔！', '要香蕉嗎？', '鹽糖拿去！', '毛巾給你！'];
const SHORT = 5; // 小橫幅一句最多幾個字
const sayFor = (scene, list) => oneOf(scene.classList.contains('mini-hero') ? list.filter((text) => text.length <= SHORT) : list);
const oneOf = (list) => list[Math.floor(Math.random() * list.length)];
/** 補給車開過跑者身邊（兩個都在畫面裡）時，車上喊一句加油。 */
function cheerWhenPassing(scene, el) {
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
    say.textContent = sayFor(scene, CAR_CHEERS);
    say.classList.add('saying');
  }, 120);
}
// 補給車停靠：車先開到跑者要停的地方等，隊友下車遞水，跑者喝完車再開走
const CREW = `<svg xmlns="${SVG_NS}" viewBox="0 0 14 24"><circle class="body-fill" cx="8" cy="3.6" r="2.1"/><path d="M8 6.8 V14.2"/><path d="M8 8.4 L4.6 9.4 L2.2 7.6"/><path d="M8 8.4 L9.6 12.6"/><path d="M8 14.2 L6.6 22"/><path d="M8 14.2 L9.6 22"/><path class="bottle" d="M2 7.4 L1.6 4.6"/></svg>`;
const aid = () => h('div', { class: 'hero-aid', 'aria-hidden': 'true' }, h('span', { class: 'car-say' }), h('span', { class: 'aid-crew' }, art(CREW)), h('span', { class: 'aid-car' }, art(CAR)));
// 路邊幫忙加油的隊友：雙手揮舞，偶爾出現在某一圈
const FAN = `<svg xmlns="${SVG_NS}" viewBox="0 0 14 24"><circle class="body-fill" cx="7" cy="3.6" r="2.1"/><path d="M7 6.8 V14.2"/><path d="M7 14.2 L5.4 22"/><path d="M7 14.2 L8.6 22"/><g class="pose pose-a"><path d="M7 8.4 L3.4 5 L2.6 1.6"/><path d="M7 8.4 L10.6 5 L11.4 1.6"/></g><g class="pose pose-b"><path d="M7 8.4 L2.8 6.4 L0.8 3.6"/><path d="M7 8.4 L11.2 6.4 L13.2 3.6"/></g></svg>`;
const fan = () => h('span', { class: 'hero-fan', 'aria-hidden': 'true' }, art(FAN));
const extras = () => [road(), lamps(), car(), aid(), fan()];

function passCar() {
  for (const scene of scenes) {
    const el = scene.querySelector('.hero-car');
    if (!el) continue;
    el.classList.remove('passing');
    void el.offsetWidth; // 重新觸發動畫
    el.classList.add('passing');
    cheerWhenPassing(scene, el);
  }
}
// 示範模式可用 ?road=palm 指定風景、?car=5 讓補給車 5 秒後出現
const params = isMock ? new URLSearchParams(location.search) : new URLSearchParams();
const pickRoad = (not) => {
  const rest = ROADS.filter((name) => name !== not);
  return rest[Math.floor(Math.random() * rest.length)];
};

// 每跑一圈換一次情境，都在一圈剛開始、跑者還在畫面外時換，才不會跳一下：
// ・中途停下來的位置（畫面 14% 到 62% 之間，右邊留位置給補給車）和做的事：喝水、拍照、補給車停靠遞水。
//   白天每圈都停；晚上只有抽到補給車停靠的那一圈才停（車開著大燈在路邊等）；下雨不停
// ・小驚喜：路邊有隊友揮手加油；晚上偶爾多一位隊友陪跑
// 示範模式可用 ?stop=photo、?extra=fan 指定
const STOPS = ['drink', 'photo', 'aid'];
const chance = (p) => Math.random() < p;
function newLap(scene, runner) {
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
  if (aidEl) aidEl.querySelector('.car-say').textContent = sayFor(scene, AID_CHEERS);
  const fanEl = scene.querySelector('.hero-fan');
  fanEl?.style.setProperty('--fan-x', `${(12 + Math.random() * 74).toFixed(1)}%`);
  fanEl?.toggleAttribute('data-on', extra ? extra === 'fan' : chance(0.35));
}
function laps(scene) {
  const runner = scene.querySelector('.hero-runner');
  if (!runner) return;
  newLap(scene, runner);
  // 跑姿等動畫也會冒泡上來，只認跑者自己的那一個
  runner.addEventListener('animationiteration', (event) => { if (event.target === runner) newLap(scene, runner); });
}

let started = false;
function addScene(scene) {
  scenes.push(scene);
  for (const [key, value] of Object.entries(state)) scene.dataset[key] = value;
  laps(scene);
  scene.querySelector('.hero-car')?.addEventListener('animationend', (event) => event.currentTarget.classList.remove('passing'));
  paintSky();
  if (started) return;
  started = true;
  setInterval(paintSky, 60000);
  // 路邊風景每兩圈（44 秒）換一組；補給車第一次在 8 到 16 秒後經過，之後每 45 到 90 秒一次
  setScene('road', ROADS.includes(params.get('road')) ? params.get('road') : pickRoad(''));
  if (!params.has('road')) setInterval(() => setScene('road', pickRoad(state.road)), 44000);
  const nextCar = (delay) => setTimeout(() => { passCar(); nextCar(45000 + Math.random() * 45000); }, delay);
  nextCar(params.has('car') ? (Number(params.get('car')) || 0) * 1000 : 8000 + Math.random() * 8000);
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
