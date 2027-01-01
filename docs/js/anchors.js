// 帶錨點進來時，把收合的區塊打開再捲到位。
/** 打開 id 所在的每一層 details 並捲過去；找不到或被藏起來時回傳 false。 */
export function reveal(id) {
  const target = id ? document.getElementById(id) : null;
  if (!target || target.closest('[hidden]')) return false;
  for (let el = target.closest('details'); el; el = el.parentElement.closest('details')) el.open = true;
  target.scrollIntoView();
  return true;
}

export function currentHash() {
  try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; /* 網址的編碼壞掉 */ }
}

/** 網址的錨點改變，或再點一次同一個錨點時呼叫 onHash(id)。 */
export function watchAnchors(onHash) {
  window.addEventListener('hashchange', () => onHash(currentHash()));
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#"]');
    if (link && link.getAttribute('href') === location.hash) onHash(currentHash());
  });
}
