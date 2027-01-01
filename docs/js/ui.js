// 共用 DOM 工具、頁首頁尾、提示訊息。所有文字一律以文字節點插入。
import { racePhase } from './phase.js';
import { onAudience } from './audience.js';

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

// [檔名, 名稱, 圖示]。賽前、比賽中、賽後都是同一個順序，不必每次重新找。
const NAV = {
  home: ['index.html', '首頁', 'home'],
  relay: ['relay.html', '棒次', 'relay'],
  places: ['route.html', '地點', 'route'],
  prep: ['prep.html', '準備', 'prep'],
  notes: ['info.html', '須知', 'info'],
  gallery: ['gallery.html', '相簿', 'gallery'],
  admin: ['admin.html', '管理', 'admin'],
  route: ['route.html', '路線', 'route'],
  event: ['info.html', '賽事', 'info'],
};
// 手機底部放 PRIMARY，EXTRA 收進「更多」；電腦版照同樣順序全部列出。外人只有三項，沒有「更多」
const PRIMARY = {
  visitor: [NAV.home, NAV.route, NAV.event],
  member: [NAV.home, NAV.relay, NAV.places, NAV.prep],
};
const EXTRA = { visitor: [], member: [NAV.notes, NAV.gallery], admin: [NAV.notes, NAV.gallery, NAV.admin] };

/** 某種身分的選單；還不知道身分（level 是 null）時只放首頁與說明，位置與高度都不變。 */
function buildNav(level, current) {
  const item = ([href, label, icon]) => h('li', {},
    h('a', { href: `./${href}`, 'aria-current': href === current ? 'page' : null, 'data-icon': icon }, label));
  if (!level) return { links: [item(NAV.home), h('li', { class: 'nav-wait', role: 'status' }, '確認身分中…')], more: null };
  const primary = PRIMARY[level] || PRIMARY.member;
  const extra = EXTRA[level];
  if (!extra.length) return { links: primary.map(item), more: null };
  const button = h('button', {
    type: 'button', class: 'nav-more-btn', 'aria-expanded': 'false', 'aria-controls': 'nav-more',
    'data-current': extra.some(([href]) => href === current) ? '' : null,
  }, '更多');
  const el = h('li', { class: 'nav-more' }, button, h('ul', { id: 'nav-more', class: 'nav-more-list' }, extra.map(item)));
  const setOpen = (open) => {
    el.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => setOpen(!el.classList.contains('open')));
  return { links: [...primary.map(item), el], more: { el, button, setOpen } };
}

/** 建立頁首與頁尾，回傳帳號區供登入狀態更新。選單跟著 audience.js 的身分走。 */
export function renderChrome() {
  const current = location.pathname.split('/').pop() || 'index.html';
  const account = h('div', { class: 'account', 'aria-live': 'polite' });
  document.body.dataset.phase = racePhase();
  const list = h('ul');
  let more = null;
  const drawNav = (level) => {
    const nav = buildNav(level, current);
    more = nav.more;
    list.replaceChildren(...nav.links);
  };
  drawNav(null);
  onAudience(drawNav);
  document.addEventListener('click', (event) => { if (more && !more.el.contains(event.target)) more.setOpen(false); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && more?.el.classList.contains('open')) { more.setOpen(false); more.button.focus(); }
  });
  const header = h('header', { class: 'site-header' },
    h('div', { class: 'header-top' },
      h('a', { class: 'brand', href: './index.html' },
        h('span', { class: 'brand-sun', 'aria-hidden': 'true' }), '松德追日小隊'),
      account),
    h('nav', { 'aria-label': '主選單' }, list));
  const footer = h('footer', { class: 'site-footer' },
    h('p', {}, '松德追日小隊・隊內活動網站'),
    h('p', {}, '賽事資訊以大會公告與活動手冊為準。'));
  const main = document.querySelector('main');
  main.id = 'main';
  document.body.prepend(h('a', { class: 'skip-link', href: '#main' }, '跳到主要內容'), header);
  document.body.append(footer);
  return { account };
}
