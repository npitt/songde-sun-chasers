import { initPage, fetchMeOrCached, expiredNotice, loginControls, statusPanel, hasRole } from './auth.js';
import { errorText } from './api.js';
import { h } from './ui.js';
import { createRaceStore } from './race-store.js';
import { createTrack, nextTurn, relayName } from './track.js';
import { num, dateClock, span, finishCutoff } from './relay-calc.js';
import { racePhase } from './phase.js';
import { isMock } from './session.js';
import { mountHero, mountMini } from './sky.js';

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

// 首頁天空：大橫幅和頁首的小橫幅演同一幕（見 sky.js）。捲過大橫幅後，小橫幅才在頁首出現。
const hero = document.querySelector('.hero');
const sun = document.getElementById('sun');
/** 等整頁載完再做，不拖慢首屏。 */
const afterLoad = (run) => { if (document.readyState === 'complete') run(); else window.addEventListener('load', run, { once: true }); };
if (hero && sun) {
  // 新版橫幅的開關在 index.html 的 data-scene；示範模式可用 ?hero=new|old 指定
  const asked = isMock ? new URLSearchParams(location.search).get('hero') : null;
  if (asked === 'new') hero.dataset.scene = 'sea';
  const scene = hero.dataset.scene === 'sea' && asked !== 'old';
  if (!scene) delete hero.dataset.scene;
  mountHero(hero, sun); // 先畫原本的橫幅，新場景載好才換上；載不到就留在原本的
  if (scene) afterLoad(() => import('./hero-scene.js').then((m) => m.mountScene(hero)).catch((error) => console.error(error)));
  const mini = mountMini();
  if (mini) {
    // 大橫幅幾乎捲出畫面（只剩頁首高度以內）時才顯示
    const sync = () => mini.classList.toggle('shown', hero.getBoundingClientRect().bottom < 72);
    window.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    sync();
  }
}

// 點跑者幫他加油：跳一下並冒出一句話。新舊橫幅各有一個跑者按鈕，data-cheer 是該按鈕跳起來時加的類別
const CHEERS = ['加油！', '衝啊！', '追日成功！', '你最棒！', '記得補水！', '快到了！', '穩穩跑！'];
let cheerTimer = 0;
let quiet = () => {};
hero?.addEventListener('click', (event) => {
  const runner = event.target.closest('#runner, [data-cheer]');
  const cheer = runner?.querySelector('[aria-live]');
  if (!cheer) return;
  const mark = runner.dataset.cheer || 'cheered';
  clearTimeout(cheerTimer);
  quiet();
  cheer.textContent = CHEERS[Math.floor(Math.random() * CHEERS.length)];
  void runner.offsetWidth; // 重新觸發動畫
  runner.classList.add(mark);
  quiet = () => { runner.classList.remove(mark); cheer.textContent = ''; };
  cheerTimer = setTimeout(quiet, 1500);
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
