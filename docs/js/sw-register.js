// 註冊 Service Worker，並在有新版本時提示更新。示範模式不會呼叫這裡。
import { h } from './ui.js';

const CHECK_MS = 30 * 60000;
let guards = [];
let waiting = false; // 新版本已接手，等使用者或回到前景時重新載入

/** fn 回傳 true 時不自動重新載入（例如有未儲存的修改、正在倒數復原）。 */
export function guardReload(fn) { guards.push(fn); }

function showUpdate() {
  waiting = true;
  if (document.getElementById('sw-update')) return;
  document.body.append(h('div', { id: 'sw-update', role: 'status' },
    h('span', {}, '有新版本'),
    h('button', { type: 'button', class: 'btn btn-small', onclick: () => location.reload() }, '更新')));
}

export function registerSw() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const { serviceWorker } = navigator;
  let hadController = !!serviceWorker.controller;
  serviceWorker.addEventListener('controllerchange', () => {
    // 第一次安裝也會觸發，那時頁面本來就是最新的
    if (hadController) showUpdate();
    hadController = true;
  });
  serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((registration) => {
    let last = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (waiting && !guards.some((fn) => fn())) { location.reload(); return; }
      if (Date.now() - last < CHECK_MS) return;
      last = Date.now();
      registration.update().catch(() => {});
    });
  }).catch(() => { /* 不支援或安裝失敗時，網站照常從網路載入 */ });
}
