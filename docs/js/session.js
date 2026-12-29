// 模式判斷、示範模式的暫存（sessionStorage）與登入憑證（localStorage）。
import { APPS_SCRIPT_URL } from './config.js';

const memory = new Map();
export const store = {
  get(key) {
    try { return sessionStorage.getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; }
  },
  set(key, value) {
    memory.set(key, value);
    try { sessionStorage.setItem(key, value); } catch { /* 隱私模式 */ }
  },
  remove(key) {
    memory.delete(key);
    try { sessionStorage.removeItem(key); } catch { /* 隱私模式 */ }
  },
};

export const MOCK_ROLES = ['admin', 'member', 'guest', 'pending', 'revoked'];

const params = new URLSearchParams(location.search);
if (params.get('mock') === '1') store.set('mock', '1');
if (params.get('mock') === '0') store.remove('mock');

export const isMock = !APPS_SCRIPT_URL || store.get('mock') === '1';
export const canLeaveMock = isMock && !!APPS_SCRIPT_URL;

if (isMock && params.has('role')) {
  const role = params.get('role');
  store.set('mockRole', MOCK_ROLES.includes(role) ? role : 'none');
  // 從網址移除 role，避免登出或切換身分後重新整理又被蓋回去
  params.delete('role');
  const query = params.toString();
  history.replaceState(null, '', location.pathname + (query ? `?${query}` : '') + location.hash);
}

export function mockRole() {
  const role = store.get('mockRole');
  return MOCK_ROLES.includes(role) ? role : null;
}

// 網站自己的登入憑證（3 天有效，開站時自動延長）存在 localStorage，
// 這樣從 LINE 再點進來或開新分頁都不必重新登入；登出時清除。
const SESSION_KEY = 'session';
let memorySession = null;
function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* 隱私模式或內容損壞 */ }
  return memorySession;
}

export function getToken() {
  if (isMock) return mockRole() ? 'mock-token' : null;
  const session = readSession();
  if (!session || typeof session.token !== 'string') return null;
  if (!(Date.parse(session.expiresAt) > Date.now() + 15000)) {
    clearToken();
    return null;
  }
  return session.token;
}

/** session 是後端回傳的 { sessionToken, expiresAt }。 */
export function setSession(session) {
  memorySession = { token: session.sessionToken, expiresAt: session.expiresAt };
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(memorySession)); } catch { /* 隱私模式 */ }
}
export function clearToken() {
  if (isMock) return;
  memorySession = null;
  try { localStorage.removeItem(SESSION_KEY); } catch { /* 隱私模式 */ }
}
