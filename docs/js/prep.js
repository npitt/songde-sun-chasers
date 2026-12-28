// 行前準備清單：勾選狀態存在本機瀏覽器。
import './page.js';

const KEY = 'songde-prep-checks';
let checked = new Set();
try { checked = new Set(JSON.parse(localStorage.getItem(KEY)) || []); } catch { /* 忽略 */ }

const boxes = [...document.querySelectorAll('input[type="checkbox"][data-key]')];
function updateCounts() {
  for (const list of document.querySelectorAll('.checklist')) {
    const items = [...list.querySelectorAll('input[data-key]')];
    const counter = document.querySelector(`[data-count="${list.id}"]`);
    if (counter) counter.textContent = `${items.filter((i) => i.checked).length} / ${items.length}`;
  }
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(boxes.filter((b) => b.checked).map((b) => b.dataset.key)));
  } catch { /* 無法儲存時仍可勾選 */ }
}
for (const box of boxes) {
  box.checked = checked.has(box.dataset.key);
  box.addEventListener('change', () => { save(); updateCounts(); });
}
document.getElementById('reset').addEventListener('click', () => {
  if (!confirm('清除本機所有勾選紀錄？')) return;
  boxes.forEach((b) => { b.checked = false; });
  save();
  updateCounts();
});
updateCounts();
