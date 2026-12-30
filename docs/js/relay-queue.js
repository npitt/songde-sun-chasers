// 尚未送達後端的交棒事件。每筆各存一個 localStorage 鍵，多個分頁不會互相覆寫；不存登入憑證。
const PREFIX = 'relayQueue:';
const memory = new Map(); // localStorage 不能用時的備援，關閉頁面就會消失
let sequence = 0;

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function stored() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key.startsWith(PREFIX)) continue;
      try {
        const item = JSON.parse(localStorage.getItem(key));
        if (item?.event?.eventId && item.email) out.push(item);
      } catch { /* 壞掉的項目略過 */ }
    }
  } catch { /* 隱私模式 */ }
  return out;
}

/** 某個帳號的待送事件，依建立順序。 */
export function queued(email) {
  return [...stored(), ...memory.values()].filter((item) => item.email === email)
    .sort((a, b) => a.createdAt - b.createdAt || a.sequence - b.sequence);
}
/** 這台裝置上不屬於 email 的待送事件；只用來提示，不可送出或刪除。 */
export function queuedByOthers(email) {
  const items = [...stored(), ...memory.values()].filter((item) => item.email !== email);
  return { count: items.length, names: [...new Set(items.map((item) => item.nickname).filter(Boolean))] };
}
/** 存入或更新一筆；回傳是否成功存進裝置。 */
export function save(item) {
  if (!item.createdAt) Object.assign(item, { createdAt: Date.now(), sequence: sequence += 1 });
  const { eventId } = item.event;
  try {
    localStorage.setItem(PREFIX + eventId, JSON.stringify(item));
    memory.delete(eventId);
    return true;
  } catch {
    memory.set(eventId, item);
    return false;
  }
}
export function discard(eventId) {
  memory.delete(eventId);
  try { localStorage.removeItem(PREFIX + eventId); } catch { /* 隱私模式 */ }
}
export const inMemoryOnly = () => memory.size > 0;
