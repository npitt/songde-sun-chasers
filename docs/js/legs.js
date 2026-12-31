// 棒次時間推算的舊介面，以及比賽資料在這台裝置上的快取。
import { project, num } from './relay-calc.js';

export const toNumber = num;

/** 依棒次順序累加；缺資料之後一律未知。actual 是打卡紀錄，已打卡的棒次改用實際時間。 */
export function estimate(startTime, legs, actual = []) {
  const handoffs = actual.map((at, count) => ({ count, at }));
  return project({ legs: legs.map((l, i) => ({ ...l, leg: i + 1 })), startTime, handoffs }).rows
    .map(({ start, end }) => ({ start, end }));
}

// 上次載入的資料存在這台裝置上：下次開啟先顯示再更新，沒有網路時也看得到。
// 只存棒次、進度與自己的身分，不存登入憑證、位置分享連結；登出或失去權限時清除。
const LEGS_KEY = 'legsCache';
const TRACK_KEY = 'trackCache';
const ME_KEY = 'meCache';
const OFFLINE_MS = 48 * 3600e3;

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 隱私模式或容量已滿 */ }
}

export function readLegsCache(email) {
  const cached = read(LEGS_KEY);
  return cached && cached.for === email && Array.isArray(cached.data?.legs) ? cached.data : null;
}
export function writeLegsCache(email, data) {
  // roster 只有管理員拿得到，用不到就不留在裝置上
  const { roster, ...rest } = data;
  write(LEGS_KEY, { for: email, data: rest });
}

/** 回傳 { data, at }；at 是向後端取得的時間。 */
export function readTrackCache(email) {
  const cached = read(TRACK_KEY);
  return cached && cached.for === email && Array.isArray(cached.data?.log) ? { data: cached.data, at: cached.at } : null;
}
export function writeTrackCache(email, data, at) {
  const { links, myLink, meetUrl, ...rest } = data;
  write(TRACK_KEY, { for: email, at, data: rest });
}

/** 48 小時內曾成功登入的身分，只供離線或登入過期時顯示快取。 */
export function readMeCache() {
  const cached = read(ME_KEY);
  if (!cached?.me?.email || !(Date.now() - cached.at < OFFLINE_MS)) return null;
  return { ...cached.me, status: 'approved', cached: true };
}
export function writeMeCache({ email, nickname, role }) {
  write(ME_KEY, { at: Date.now(), me: { email, nickname, role } });
}

/** 清除這台裝置上的比賽資料（登出、被撤銷時）。 */
export function clearLegsCache() {
  for (const key of [LEGS_KEY, TRACK_KEY, ME_KEY]) {
    try { localStorage.removeItem(key); } catch { /* 隱私模式 */ }
  }
}
