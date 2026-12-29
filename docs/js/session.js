// 模式判斷與登入憑證的暫存（sessionStorage，不可用時退回記憶體）。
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

function claims(token) {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) || {}; } catch { return {}; }
}
const tokenExpiry = (token) => Number(claims(token).exp) * 1000 || 0;

export function getToken() {
  if (isMock) return mockRole() ? 'mock-token' : null;
  const token = store.get('idToken');
  if (!token) return null;
  const exp = tokenExpiry(token);
  if (exp && exp < Date.now() + 15000) {
    store.remove('idToken');
    return null;
  }
  return token;
}

// 後端以 me 確認過的憑證屬於誰。剛換上的憑證在確認前不可用來送出別人留下的紀錄。
let verified = { token: '', email: '' };
export function verifyToken(token, email) { verified = { token, email: String(email || '').toLowerCase() }; }
/** 目前憑證是不是這個人的：true、false，或 null（還沒確認）。 */
export function tokenBelongsTo(email) {
  const token = getToken();
  const owner = String(email).toLowerCase();
  if (!token) return null;
  const claimed = claims(token).email;
  if (typeof claimed === 'string' && claimed.toLowerCase() !== owner) return false;
  return verified.token === token ? verified.email === owner : null;
}

export function setToken(token) { store.set('idToken', token); }
export function clearToken() {
  if (!isMock) store.remove('idToken');
}
