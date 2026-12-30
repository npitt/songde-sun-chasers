// 共用 DOM 工具、頁首頁尾、提示訊息。所有文字一律以文字節點插入。
import { racePhase } from './phase.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') el[key] = !!value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export function select(attrs, options, value) {
  const el = h('select', attrs, options.map(([v, label]) => h('option', { value: v }, label)));
  el.value = value ?? '';
  return el;
}

export function toast(message, type = 'info') {
  let region = document.getElementById('toasts');
  if (!region) {
    region = h('div', { id: 'toasts', 'aria-live': 'polite', role: 'status' });
    document.body.append(region);
  }
  // 開著的 modal dialog 在最上層，訊息要掛在裡面才看得到
  const host = document.querySelector('dialog[open]') || document.body;
  if (region.parentNode !== host) host.append(region);
  const node = h('div', { class: `toast toast-${type}` }, message);
  region.append(node);
  setTimeout(() => node.remove(), type === 'error' ? 6000 : 4000);
}

export async function withBusy(button, task) {
  if (button.disabled) return undefined;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(n / 1024)} KB`;
}

const dateFormat = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function formatDateTime(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? dateFormat.format(date) : '—';
}

export const LEG_OPTIONS = Array.from({ length: 30 }, (_, i) => [String(i + 1), `第 ${i + 1} 棒`]);

// [檔名, 完整名稱, 限定身分, 手機底部分頁列的短名稱, 圖示]
const NAV = [
  ['index.html', '首頁', null, '首頁', 'home'],
  ['info.html', '賽事資訊', null, '資訊', 'info'],
  ['route.html', '路線與地點', null, '地點', 'route'],
  ['prep.html', '行前準備', null, '準備', 'prep'],
  ['relay.html', '棒次表', null, '棒次', 'relay'],
  ['gallery.html', '相簿', null, '相簿', 'gallery'],
  ['admin.html', '管理', 'admin', '管理', 'admin'],
];

// 手機底部分頁列只放四個最常用的，其餘收進「更多」；哪四個依賽事階段自動切換。
// 賽前以準備為主，比賽期間以進度、棒次、地點為主，賽後以相簿回顧為主。電腦版全部列出，只調整順序。
const PRIMARY = {
  before: ['index.html', 'prep.html', 'relay.html', 'route.html'],
  race: ['index.html', 'relay.html', 'route.html', 'gallery.html'],
  after: ['index.html', 'gallery.html', 'relay.html', 'route.html'],
};

/** 建立頁首與頁尾，回傳帳號區與管理連結供登入狀態更新。 */
export function renderChrome() {
  const current = location.pathname.split('/').pop() || 'index.html';
  const account = h('div', { class: 'account', 'aria-live': 'polite' });
  const phase = racePhase();
  document.body.dataset.phase = phase;
  let adminLink = null;
  const item = ([href, label, only, short, icon]) => {
    // 桌面顯示完整名稱；手機顯示圖示加短名稱，朗讀仍用完整名稱
    const link = h('a', { href: `./${href}`, 'aria-current': href === current ? 'page' : null, 'aria-label': label, 'data-icon': icon },
      h('span', { class: 'nav-full', 'aria-hidden': 'true' }, label),
      h('span', { class: 'nav-short', 'aria-hidden': 'true' }, short));
    const li = h('li', { hidden: only === 'admin' && href !== current }, link);
    if (only === 'admin') adminLink = li;
    return li;
  };
  const primary = PRIMARY[phase].map((href) => NAV.find((entry) => entry[0] === href));
  const extra = NAV.filter((entry) => !primary.includes(entry));
  const moreButton = h('button', {
    type: 'button', class: 'nav-more-btn', 'aria-expanded': 'false', 'aria-controls': 'nav-more',
    'data-current': extra.some(([href]) => href === current) ? '' : null,
  }, '更多');
  const more = h('li', { class: 'nav-more' }, moreButton, h('ul', { id: 'nav-more', class: 'nav-more-list' }, extra.map(item)));
  const setOpen = (open) => {
    more.classList.toggle('open', open);
    moreButton.setAttribute('aria-expanded', String(open));
  };
  moreButton.addEventListener('click', () => setOpen(!more.classList.contains('open')));
  document.addEventListener('click', (event) => { if (!more.contains(event.target)) setOpen(false); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && more.classList.contains('open')) { setOpen(false); moreButton.focus(); }
  });
  const links = [...primary.map(item), more];
  const header = h('header', { class: 'site-header' },
    h('div', { class: 'header-top' },
      h('a', { class: 'brand', href: './index.html' },
        h('span', { class: 'brand-sun', 'aria-hidden': 'true' }), '松德追日小隊'),
      account),
    h('nav', { 'aria-label': '主選單' }, h('ul', {}, links)));
  const footer = h('footer', { class: 'site-footer' },
    h('p', {}, '松德追日小隊・隊內活動網站'),
    h('p', {}, '賽事資訊以大會公告與活動手冊為準。'));
  const main = document.querySelector('main');
  main.id = 'main';
  document.body.prepend(h('a', { class: 'skip-link', href: '#main' }, '跳到主要內容'), header);
  document.body.append(footer);
  return { account, adminLink };
}
