import { initPage, fetchMe, loginControls, statusPanel, hasRole } from './auth.js';
import { api, errorText } from './api.js';
import { isMock } from './session.js';
import { h, formatDateTime } from './ui.js';
import { createTrack } from './track.js';
import { weatherFor } from './weather.js';
import { ROUTE } from './route-data.js';
import { estimate, toNumber, readLegsCache, writeLegsCache } from './legs.js';

initPage();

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

// 首頁天空：依台灣時間移動太陽（06–18 時）或月亮（18–06 時），清晨與黃昏是晚霞色。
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
  const twilight = (hour >= 4.5 && hour < 7.5) || (hour >= 16.5 && hour < 19.5);
  return {
    sky: twilight ? 'twilight' : isDay ? 'day' : 'night',
    x: 10 + 80 * progress,
    y: 0.4 + 3.8 * height,
    size: (isDay ? 7 : 4.2) - (isDay ? 2.6 : 1) * height,
  };
}
function paintSky() {
  const s = skyAt(new Date());
  hero.dataset.sky = s.sky;
  sun.style.setProperty('--sun-x', `${s.x.toFixed(1)}%`);
  sun.style.setProperty('--sun-y', `${s.y.toFixed(2)}rem`);
  sun.style.setProperty('--sun-size', `${s.size.toFixed(2)}rem`);
}
if (hero && sun) {
  paintSky();
  setInterval(paintSky, 60000);
}

// 賽道起點（台東）正在下雨時，橫幅飄雨、跑者撐傘
if (hero) {
  weatherFor([{ point: ROUTE.line[0], time: Date.now() }]).then((result) => {
    if (result?.[0]?.rainingNow) hero.dataset.rain = '1';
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
