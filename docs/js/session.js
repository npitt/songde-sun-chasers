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

// teammate：不是車長的一般隊員；captainb：B 車車長（member 是 A 車車長）
export const MOCK_ROLES = ['admin', 'member', 'captainb', 'teammate', 'guest', 'pending', 'revoked'];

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
// 這樣從 LINE 再點進來或開新分頁都不必重新登入；登出時清除，其他分頁也跟著登出。
const SESSION_KEY = 'session';
let memorySession = null; // 只在 localStorage 不能寫入時使用
function readSession() {
  if (memorySession) return memorySession;
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; /* 隱私模式或內容損壞 */ }
}

/** 憑證（s1.<內容>.<簽章>）裡寫的信箱；讀不出來時為空字串。只用來比對是不是同一人，真偽由後端判斷。 */
function claimedEmail(token) {
  try {
    const { e } = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof e === 'string' ? e.toLowerCase() : '';
  } catch { return ''; }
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

// 後端以 me 確認過的憑證屬於誰。剛換上的憑證在確認前不可用來送出別人留下的紀錄。
let verified = { token: '', email: '' };
export function verifyToken(token, email) { verified = { token, email: String(email || '').toLowerCase() }; }
/** 目前憑證是不是這個人的：true、false，或 null（還沒確認）。 */
export function tokenBelongsTo(email) {
  const token = getToken();
  const owner = String(email).toLowerCase();
  if (!token) return null;
  const claimed = claimedEmail(token);
  if (claimed && claimed !== owner) return false;
  return verified.token === token ? verified.email === owner : null;
}

// 這一頁顯示的是誰。憑證存在 localStorage，別的分頁登入另一個帳號時，這一頁的憑證也會跟著變。
let account = '';
export function setAccount(email) { account = String(email || ''); }
export const accountChanged = () => !!account && tokenBelongsTo(account) === false;

/** session 是後端回傳的 { sessionToken, expiresAt }。 */
export function setSession(session) {
  const value = { token: session.sessionToken, expiresAt: session.expiresAt };
  memorySession = null;
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(value)); } catch { memorySession = value; /* 隱私模式 */ }
}
export function clearToken() {
  if (isMock) return;
  memorySession = null;
  try { localStorage.removeItem(SESSION_KEY); } catch { /* 隱私模式 */ }
}
