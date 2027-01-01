// 這一頁給誰看：'visitor'（外人：沒登入、待核准、已撤銷、不是隊員）、'member'（隊員）、'admin'（管理員）。
// 只決定畫面放什麼，不是權限；資料能不能讀由後端判斷。
// 開頁時先照這台裝置記得的身分猜，後端確認後再更正，選單才不會先閃出另一種。
// 頁面上標了 data-for="member" 或 data-for="visitor" 的區塊由這裡切換顯示。
import { isMock, getToken, mockRole } from './session.js';
import { readMeCache } from './legs.js';

const KEY = 'audience';
const LEVELS = ['visitor', 'member', 'admin'];
const WAIT_MS = 20000; // Apps Script 平常要好幾秒，太早放棄會讓隊員看到外人的選單

/** me（後端或快取的身分）屬於哪一種；沒有就是外人。 */
export const levelOf = (me) => (me?.status === 'approved' && ['member', 'admin'].includes(me.role) ? me.role : 'visitor');

/** 依這台裝置記得的身分推測；登入過但還沒確認過身分時回傳 null。 */
export function guessAudience() {
  if (isMock) {
    const role = mockRole();
    if (role === 'admin') return role;
    return ['member', 'captainb', 'teammate'].includes(role) ? 'member' : 'visitor';
  }
  // 沒網路或登入剛過期的隊員：48 小時內的快取身分仍算隊員
  const cached = readMeCache();
  if (cached || !getToken()) return levelOf(cached);
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* 隱私模式 */ }
  return LEVELS.includes(saved) ? saved : null;
}

/** 這台裝置最後一次登入的是不是隊員（登出會清掉）。用來分辨「登入過期的隊員」和一般外人。 */
export function wasMember() {
  if (isMock) return false;
  try { return ['member', 'admin'].includes(localStorage.getItem(KEY)); } catch { return false; /* 隱私模式 */ }
}

/** 後端確認過的身分記下來，下次開頁先用；登出時傳 null 清掉。 */
export function rememberAudience(level) {
  if (isMock) return;
  try {
    if (level) localStorage.setItem(KEY, level);
    else localStorage.removeItem(KEY);
  } catch { /* 隱私模式 */ }
}

let current = null;
const listeners = new Set();
export const audience = () => current;

export function setAudience(level) {
  if (!level || level === current) return;
  current = level;
  const who = level === 'visitor' ? 'visitor' : 'member';
  document.documentElement.dataset.audience = who;
  for (const el of document.querySelectorAll('[data-for]')) el.hidden = el.dataset.for !== who;
  listeners.forEach((fn) => fn(level));
}

/** 已經知道就立刻呼叫一次，之後每次改變再呼叫。 */
export function onAudience(fn) {
  listeners.add(fn);
  if (current) fn(current);
}

setAudience(guessAudience());
// 有登入憑證但還不知道是誰：畫面先寫「確認身分中…」，等後端回應；一直沒回應才當外人
if (!current) document.documentElement.dataset.audience = 'wait';
if (!current) setTimeout(() => { if (!current) setAudience('visitor'); }, WAIT_MS);
