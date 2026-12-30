// 註冊 Service Worker，並在有新版本時提示更新。示範模式不會呼叫這裡。
import { h } from './ui.js';

const CHECK_MS = 30 * 60000;
let next = null; // 已安裝好、等待接手的新版本
let clicked = false;

function showUpdate(worker) {
  next = worker;
  if (document.getElementById('sw-update')) return;
  document.body.append(h('div', { id: 'sw-update', role: 'status' },
    h('span', {}, '有新版本'),
    h('button', {
      type: 'button', class: 'btn btn-small', onclick: () => {
        clicked = true;
        // 新版接手後（controllerchange）才重新載入；已經被別的分頁換掉時直接載入
        if (next?.state === 'installed') next.postMessage('takeover');
        else location.reload();
      },
    }, '更新')));
}

export function registerSw() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const { serviceWorker } = navigator;
  let hadController = !!serviceWorker.controller;
  serviceWorker.addEventListener('controllerchange', () => {
    if (clicked) { location.reload(); return; }
    // 第一次安裝也會觸發，那時頁面本來就是最新的；其他分頁按了更新時，這一頁也提示
    if (hadController) showUpdate(null);
    hadController = true;
  });
  serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((registration) => {
    // 新版只在使用者按「更新」或全部分頁關閉後才接手，不會在載入途中混用新舊檔案
    const watch = (worker) => worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && serviceWorker.controller) showUpdate(worker);
    });
    if (registration.waiting && serviceWorker.controller) showUpdate(registration.waiting);
    watch(registration.installing);
    registration.addEventListener('updatefound', () => watch(registration.installing));
    let last = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < CHECK_MS) return;
      last = Date.now();
      registration.update().catch(() => {});
    });
  }).catch(() => { /* 不支援或安裝失敗時，網站照常從網路載入 */ });
}
