// 棒次時間推算，棒次頁與首頁共用。
export const toNumber = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** 依棒次順序累加；缺資料之後一律未知。actual 是打卡紀錄，已打卡的棒次改用實際時間。 */
export function estimate(startTime, legs, actual = []) {
  const real = (i) => { const t = Date.parse(actual[i] ?? ''); return Number.isNaN(t) ? null : t; };
  let clock = Date.parse(startTime ?? '');
  if (Number.isNaN(clock)) clock = null;
  return legs.map((leg, i) => {
    const start = real(i) ?? clock;
    const distance = toNumber(leg.distanceKm);
    const pace = toNumber(leg.paceMinPerKm);
    clock = real(i + 1) ?? (start !== null && distance !== null && pace !== null ? start + distance * pace * 60000 : null);
    return { start, end: clock };
  });
}

// 上次載入的棒次表存在這台裝置上，下次開啟先顯示再向後端更新（後端回應要好幾秒）。
// 只存棒次表本身（暱稱與時間），不存信箱與位置分享連結；登出時清除。
const CACHE_KEY = 'legsCache';
export function readLegsCache(email) {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY));
    return cached && cached.for === email && Array.isArray(cached.data?.legs) ? cached.data : null;
  } catch {
    return null;
  }
}
export function writeLegsCache(email, data) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ for: email, data })); } catch { /* 隱私模式或容量已滿 */ }
}
export function clearLegsCache() {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* 隱私模式 */ }
}
