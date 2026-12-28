import { initPage, fetchMe, loginControls, statusPanel, logout, hasRole } from './auth.js';
import { errorText } from './api.js';
import { h } from './ui.js';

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

const ROLE_NAMES = { guest: '親友', member: '隊員', admin: '管理員' };
const panel = document.getElementById('login');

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
      panel.replaceChildren(h('section', { class: 'card' },
        h('h2', {}, `嗨，${me.nickname || me.name || ''}`),
        h('p', {}, `目前身分：${ROLE_NAMES[me.role] || me.role}`),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: logout }, '登出')));
    }
  } catch (error) {
    panel.replaceChildren(h('section', { class: 'card' },
      h('p', { role: 'alert' }, errorText(error)),
      h('button', { type: 'button', class: 'btn', onclick: renderLogin }, '重試')));
  }
}
await renderLogin();
if (location.hash === '#login') panel.scrollIntoView();
