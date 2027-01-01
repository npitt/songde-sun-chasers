// 登入、登出、權限閘門（僅為畫面體驗，真正的授權在後端）。
import { GOOGLE_CLIENT_ID } from './config.js';
import { api, errorText, signIn } from './api.js';
import { isMock, canLeaveMock, getToken, clearToken, setAccount, mockRole, store } from './session.js';
import { h, select, toast, renderChrome } from './ui.js';
import { clearLegsCache, readLegsCache, readMeCache, writeMeCache } from './legs.js';
import { queued, queuedByOthers, discard } from './relay-queue.js';
import { registerSw } from './sw-register.js';
import { audience, setAudience, guessAudience, rememberAudience, levelOf } from './audience.js';

const RANK = { guest: 1, member: 2, admin: 3 };
export const hasRole = (me, role) => me?.status === 'approved' && RANK[me.role] >= RANK[role];

let chrome = null;
let currentMe = null;
let lastMe = null; // 最後一次成功取得的身分，重新登入時比對用
let onSignedIn = () => location.reload();
let gisReady = null;

export function logout() {
  const unsent = lastMe && !isMock ? queued(lastMe.email) : [];
  // 別人的紀錄不會因為登出而刪除，但要讓使用者知道還留在這裡
  const others = isMock ? 0 : queuedByOthers(lastMe?.email).count;
  const warnings = [
    unsent.length ? `這台裝置還有 ${unsent.length} 筆交棒紀錄沒有送出，登出後會遺失。` : '',
    others ? `另一個帳號的 ${others} 筆交棒紀錄也還沒送出；它們會留在這台裝置，要用原本的帳號登入才會送出。` : '',
  ].filter(Boolean);
  if (warnings.length && !confirm(`${warnings.join('\n')}\n確定要登出？`)) return;
  unsent.forEach((item) => discard(item.event.eventId));
  clearLegsCache();
  rememberAudience(null);
  store.remove('chatLog');
  if (isMock) store.set('mockRole', 'none');
  else {
    clearToken();
    window.google?.accounts?.id?.disableAutoSelect();
  }
  location.reload();
}

let chatMounted = false;
/** 核准的隊員才載入 AI 小幫手；其他人連程式都不下載。 */
function syncChat(me) {
  if (chatMounted || !hasRole(me, 'member')) return;
  chatMounted = true;
  import('./chat.js').then((chat) => chat.mountChat(me)).catch(() => { chatMounted = false; });
}

function setMe(me) {
  currentMe = me;
  if (me) {
    lastMe = me;
    setAccount(me.email);
    // 小幫手的對話留在這個分頁，屬於提問的人：同一個分頁換了帳號就清掉
    if (store.get('chatOwner') !== me.email) {
      store.remove('chatLog');
      store.set('chatOwner', me.email);
    }
  }
  // 沒有確認到身分（沒登入、沒網路）時，照這台裝置記得的身分顯示
  setAudience(me ? levelOf(me) : guessAudience());
  syncChat(me);
  if (!chrome) return;
  chrome.account.replaceChildren();
  if (me) {
    // 登入已過期、只是在看快取時不顯示登出，避免看起來像還在登入中
    chrome.account.append(
      h('span', { class: 'account-name' }, me.nickname || me.name || me.email || '已登入'),
      me.cached && !getToken() ? '' : h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: logout }, '登出'));
  } else if (!getToken()) {
    chrome.account.append(h('a', { class: 'btn btn-ghost btn-small', href: './index.html#login' }, '隊員登入'));
  }
}

function mockBanner() {
  const picker = select({ 'aria-label': '示範身分' }, [
    ['none', '未登入'], ['pending', '待核准'], ['teammate', '隊員（非車長）'], ['member', '隊員（A 車車長）'],
    ['captainb', '隊員（B 車車長）'], ['admin', '管理員'], ['revoked', '已撤銷'],
    ...(mockRole() === 'guest' ? [['guest', '非隊員（舊資料）']] : []),
  ], mockRole() || 'none');
  picker.addEventListener('change', () => {
    store.set('mockRole', picker.value);
    location.reload();
  });
  return h('div', { class: 'mock-banner' },
    h('span', {}, '示範模式：假資料，重新整理即還原'),
    h('label', {}, '身分 ', picker),
    canLeaveMock && h('button', {
      type: 'button', class: 'btn btn-small', onclick: () => {
        store.remove('mock');
        const url = new URL(location.href);
        url.searchParams.delete('mock');
        location.replace(url);
      },
    }, '離開示範模式'));
}

/** 每頁都要呼叫一次。 */
export function initPage() {
  chrome = renderChrome();
  if (isMock) document.querySelector('.site-header').after(mockBanner());
  else registerSw();
  window.addEventListener('auth:expired', showRelogin);
  // 首頁以外的每一頁，頁首中間都有小橫幅；首頁有大橫幅，由 home.js 決定何時換成小的
  if (!document.querySelector('main .hero')) import('./sky.js').then(({ mountMini }) => mountMini()?.classList.add('shown')).catch(() => {});
}

export async function fetchMe({ timeout = 0 } = {}) {
  if (!getToken()) {
    setMe(null);
    return null;
  }
  try {
    const me = await api('me', {}, { silent: true, timeout });
    setMe(me);
    rememberAudience(levelOf(me));
    if (!isMock) {
      if (levelOf(me) !== 'visitor') writeMeCache(me);
      else {
        // 確認不是隊員（待核准、已撤銷、舊的非隊員身分）：清掉以前留在這台裝置的隊內資料。
        // 走到這裡一定有後端的回應，離線時不會清；還沒送出的打卡佇列不在內，照原本的規則處理
        clearLegsCache();
        store.remove('chatLog');
      }
    }
    return me;
  } catch (error) {
    setMe(null);
    if (!audience()) setAudience('visitor'); // 連不上又沒有紀錄可猜，先照外人顯示
    if (error.code === 'UNAUTHENTICATED') return null;
    throw error;
  }
}

/**
 * 比賽用頁面：沒有網路或登入過期時，改用 48 小時內的快取身分（me.cached 為 true）。
 * 這只決定畫面要不要顯示快取；所有讀寫仍由後端驗證。
 */
export async function fetchMeOrCached() {
  // 只看過其他頁、還沒載入過棒次表的裝置沒有內容可顯示，照一般流程登入
  const saved = isMock ? null : readMeCache();
  const cached = saved && readLegsCache(saved.email) ? saved : null;
  let me = null;
  try {
    // 山區訊號弱時不要一直停在載入畫面
    me = await fetchMe({ timeout: cached ? 8000 : 0 });
  } catch (error) {
    if (!cached || !['NETWORK', 'INTERNAL'].includes(error.code)) throw error;
  }
  if (me || !cached) return me;
  setMe(cached);
  return cached;
}

/**
 * 重新登入時換了人，而前一個人還有沒送出的紀錄：先說清楚再換。
 * 回傳 false 表示使用者想改用原本的帳號，這次登入已取消。
 */
function acceptSwitch(previous, me) {
  if (!previous || me.email === previous.email) return true;
  const { length } = queued(previous.email);
  if (!length || confirm(`你換了另一個帳號登入。原本的帳號還有 ${length} 筆交棒紀錄沒有送出，會留在這台裝置，要用原本的帳號登入才會送出。\n要繼續使用新的帳號嗎？`)) return true;
  clearToken();
  writeMeCache(previous);
  setMe({ ...previous, cached: true });
  toast('請用原本的帳號登入。');
  return false;
}
/** 登入畫面用：這台裝置還有沒送出的紀錄時，提醒用原本的帳號。 */
function unsentNotice() {
  const { count } = queuedByOthers(null);
  return count ? h('p', { class: 'notice notice-warn' }, `這台裝置有 ${count} 筆交棒紀錄尚未送出，請用原本的帳號登入。`) : null;
}

/** 顯示快取時的登入提示；仍有登入憑證（只是沒網路）時回傳 null。onDone：登入成功後要做的事。 */
export function expiredNotice(me, onDone) {
  if (!me.cached || getToken()) return null;
  onSignedIn = async () => {
    try {
      const next = await fetchMe();
      if (next && !acceptSwitch(me, next)) return;
    } catch { /* 沒確認到身分就照常重新載入，開頁時會再確認一次 */ }
    onDone();
  };
  return h('section', { class: 'notice notice-warn expired-notice' },
    h('p', {}, '登入已過期，目前顯示的是這台裝置上次載入的資料。重新登入後會自動更新。'),
    loginControls(),
    h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: logout }, '清除這台裝置的資料'));
}

function loadGis() {
  gisReady ??= new Promise((resolve, reject) => {
    const script = h('script', { src: 'https://accounts.google.com/gsi/client', async: true });
    script.onload = () => {
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: async ({ credential }) => {
          // Google 的憑證一小時就過期，先向後端換成網站自己的登入憑證
          toast('登入中…');
          try {
            await signIn(credential);
          } catch (error) {
            toast(`登入沒有成功：${errorText(error)}`, 'error');
            return;
          }
          onSignedIn();
        },
      });
      resolve();
    };
    script.onerror = () => {
      gisReady = null;
      script.remove();
      reject(new Error('GIS load failed'));
    };
    document.head.append(script);
  });
  return gisReady;
}

function inAppNotice() {
  const ua = navigator.userAgent;
  const isLine = /\bLine\//i.test(ua);
  if (!isLine && !/FBAN|FBAV|Instagram|Messenger/i.test(ua)) return null;
  const url = new URL(location.href);
  url.searchParams.set('openExternalBrowser', '1');
  return h('div', { class: 'notice notice-warn' },
    h('p', {}, 'Google 不允許在 App 內建瀏覽器登入。請改用 Safari 或 Chrome 開啟本頁。'),
    isLine
      ? h('a', { class: 'btn', href: url.href }, '用外部瀏覽器開啟')
      : h('p', {}, '請從右上角選單選擇「用瀏覽器開啟」。'));
}

export function loginControls() {
  if (isMock) {
    const roles = [['admin', '管理員'], ['member', '車長'], ['teammate', '隊員'], ['pending', '新申請者']];
    return h('div', { class: 'login' },
      h('p', { class: 'muted' }, '示範模式不需 Google 登入，請選一個身分：'),
      h('div', { class: 'btn-row' }, roles.map(([role, label]) => h('button', {
        type: 'button', class: 'btn', onclick: () => { store.set('mockRole', role); onSignedIn(); },
      }, `以${label}登入`))));
  }
  const slot = h('div', { class: 'gis-slot' }, '載入 Google 登入中…');
  const box = h('div', { class: 'login' }, inAppNotice(), unsentNotice(), slot);
  if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.startsWith('YOUR_')) {
    slot.textContent = '網站尚未設定 Google 登入（GOOGLE_CLIENT_ID）。';
    return box;
  }
  const render = () => loadGis().then(() => {
    slot.replaceChildren();
    window.google.accounts.id.renderButton(slot, {
      theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', locale: 'zh_TW', width: 260,
    });
  }).catch(() => {
    slot.replaceChildren(
      h('p', {}, '無法載入 Google 登入，請檢查網路。'),
      h('button', { type: 'button', class: 'btn', onclick: render }, '重試'));
  });
  render();
  return box;
}

/** 使用中登入過期：以對話框重新登入，保留頁面上尚未儲存的內容。 */
export function showRelogin({ switching = false } = {}) {
  if (document.getElementById('relogin')) return;
  const previous = lastMe;
  const dialog = h('dialog', { id: 'relogin', class: 'sheet', 'aria-labelledby': 'relogin-title' });
  // Esc、Android 返回手勢、按鈕都走 close 事件，下次過期才能再開一次
  dialog.addEventListener('close', () => dialog.remove());
  // 對話框關掉後仍保留這個處理函式：遲到的 Google 回呼不可整頁重載而遺失修改
  onSignedIn = async () => {
    try {
      const me = await fetchMe();
      if (!me) {
        toast('登入沒有成功，請再試一次。', 'error');
        return;
      }
      if (!acceptSwitch(previous, me)) return;
      if (!previous || me.email !== previous.email || me.role !== previous.role || me.status !== previous.status) {
        location.reload();
        return;
      }
      if (dialog.open) dialog.close();
      window.dispatchEvent(new CustomEvent('auth:renewed'));
      toast('已重新登入，請再試一次。', 'success');
    } catch (error) {
      toast(errorText(error), 'error');
    }
  };
  dialog.append(
    h('h2', { id: 'relogin-title' }, switching === true ? '切換帳號登入' : '請重新登入'),
    h('p', {}, switching === true ? '請選擇原本記下那些紀錄的帳號；登入後會自動送出。' : '登入已過期。重新登入後，可繼續剛才的操作。'),
    loginControls(),
    h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => dialog.close() }, '稍後再說'));
  document.body.append(dialog);
  dialog.showModal();
}

/** 外人開到隊員頁時，告訴他不用登入也能看什麼。 */
function outsiderLinks() {
  return h('p', { class: 'muted' }, '不是隊員不用登入，可以看',
    h('a', { href: './index.html' }, '比賽進度'), '、', h('a', { href: './route.html' }, '路線'), '和', h('a', { href: './info.html' }, '賽事'), '。');
}

export function statusPanel(me, minRole) {
  const panel = statusCard(me, minRole);
  const notice = isMock ? null : unsentNotice();
  if (notice) panel.prepend(notice);
  return panel;
}
function statusCard(me, minRole) {
  if (me.status === 'pending') {
    return h('section', { class: 'card gate' },
      h('h2', {}, '已送出申請，等待隊長核准'),
      h('p', {}, `登入帳號：${me.email || ''}`),
      h('p', { class: 'muted' }, '核准後就能看棒次、地點、準備和相簿。在那之前，可以先看比賽進度、路線和賽事。'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn', onclick: () => location.reload() }, '重新檢查'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: logout }, '登出')));
  }
  if (me.status === 'revoked') {
    return h('section', { class: 'card gate' },
      h('h2', {}, '此帳號權限已被撤銷'),
      h('p', {}, '如有疑問請聯絡隊長。'),
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: logout }, '登出'));
  }
  return h('section', { class: 'card gate' },
    h('h2', {}, minRole === 'admin' ? '沒有權限' : '僅限隊員'),
    h('p', {}, minRole === 'admin' ? '這一頁只有管理員可以使用。' : '這個帳號不是隊員，看到的和沒登入一樣。你是隊員的話，請聯絡隊長。'));
}

/** 需權限的頁面：通過後呼叫 onReady(me, root)。allowOffline：沒網路或登入過期時可用快取顯示。 */
export async function gate(root, minRole, onReady, { allowOffline = false } = {}) {
  const run = async () => {
    root.replaceChildren(h('p', { class: 'loading', role: 'status' }, '載入中…'));
    try {
      const me = allowOffline ? await fetchMeOrCached() : await fetchMe();
      if (!me) {
        onSignedIn = () => location.reload();
        root.replaceChildren(h('section', { class: 'card gate' },
          h('h2', {}, '請先登入'),
          h('p', {}, '這一頁只給隊員看，需要登入並經隊長核准。'),
          loginControls(),
          outsiderLinks()));
        return;
      }
      if (!hasRole(me, minRole)) {
        const panel = statusPanel(me, minRole);
        if (!hasRole(me, 'member')) panel.append(outsiderLinks());
        root.replaceChildren(panel);
        return;
      }
      const expired = expiredNotice(me, () => location.reload());
      if (expired) {
        const content = h('div');
        root.replaceChildren(expired, content);
        await onReady(me, content);
        return;
      }
      root.replaceChildren();
      await onReady(me, root);
    } catch (error) {
      root.replaceChildren(h('section', { class: 'card gate' },
        h('p', { role: 'alert' }, errorText(error)),
        h('button', { type: 'button', class: 'btn', onclick: run }, '重試')));
    }
  };
  await run();
}
