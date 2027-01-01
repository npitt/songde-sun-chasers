// 準備頁：個人裝備與全隊共用清單。
// 個人裝備（p-）：各人自己勾，只存在這台裝置的瀏覽器。
// A 車、B 車、待辦、重要期限（a- b- t- d-）：全隊共用一份，一個人勾了大家都看得到。
// 只有隊員看得到清單；沒網路或登入過期的隊員，共用清單先只存在自己的瀏覽器，不會影響隊上的紀錄。
// 過來人經驗談已搬到須知（info.html）；帶舊錨點進來的人轉到新位置。
import { api, errorText } from './api.js';
import { initPage, fetchMe, hasRole, statusPanel } from './auth.js';
import { toast } from './ui.js';
import { reveal, currentHash, watchAnchors } from './anchors.js';
import { onAudience } from './audience.js';

const MOVED = ['kb', 'stay', 'order', 'rhythm', 'supply', 'meals', 'wash', 'night', 'teamwork'];
function go(id) {
  if (MOVED.includes(id)) location.replace(`./info.html${location.search}#${id}`);
  else reveal(id);
}
onAudience(() => { if (location.hash) go(currentHash()); });
watchAnchors(go);

initPage();

const KEY = 'songde-prep-checks';
const SHARED = /^[abtd]-/;
const boxes = [...document.querySelectorAll('input[type="checkbox"][data-key]')];
const isShared = (box) => SHARED.test(box.dataset.key);
let team = false; // 這個人是不是用全隊共用的那一份

let local = new Set();
try { local = new Set(JSON.parse(localStorage.getItem(KEY)) || []); } catch { /* 忽略 */ }

function updateCounts() {
  for (const list of document.querySelectorAll('.checklist')) {
    const items = [...list.querySelectorAll('input[data-key]')];
    const counter = document.querySelector(`[data-count="${list.id}"]`);
    if (counter) counter.textContent = `${items.filter((i) => i.checked).length} / ${items.length}`;
  }
}
function saveLocal() {
  const mine = boxes.filter((b) => b.checked && !(team && isShared(b))).map((b) => b.dataset.key);
  try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch { /* 無法儲存時仍可勾選 */ }
}

/** 把全隊的勾選狀態畫上去，並標出是誰勾的。 */
function paintShared(checks) {
  for (const box of boxes.filter(isShared)) {
    const who = checks[box.dataset.key];
    box.checked = !!who;
    const label = box.closest('label');
    let note = label.querySelector('.checked-by');
    if (who) {
      if (!note) { note = document.createElement('span'); note.className = 'checked-by'; label.append(note); }
      note.textContent = `${who} 已確認`;
    } else {
      note?.remove();
    }
  }
  updateCounts();
}

async function loadShared() {
  if (document.hidden) return;
  try { paintShared((await api('getPrep', {}, { silent: true })).checks); } catch { /* 下一輪再試 */ }
}

for (const box of boxes) {
  box.checked = local.has(box.dataset.key);
  box.addEventListener('change', async () => {
    if (!(team && isShared(box))) { saveLocal(); updateCounts(); return; }
    const wanted = box.checked;
    updateCounts();
    try {
      paintShared((await api('setPrepCheck', { key: box.dataset.key, checked: wanted })).checks);
    } catch (error) {
      box.checked = !wanted; // 沒存成功就退回原狀
      updateCounts();
      toast(errorText(error), 'error');
    }
  });
}
document.getElementById('reset')?.addEventListener('click', () => {
  if (!confirm(team ? '清除你自己的個人裝備勾選？全隊共用的清單不會被清掉。' : '清除本機所有勾選紀錄？')) return;
  boxes.forEach((b) => { if (!(team && isShared(b))) b.checked = false; });
  saveLocal();
  updateCounts();
});
updateCounts();

const gateBox = document.getElementById('prep-status');
/** 隊員暫時連不上隊上的清單（外人看不到這一行）。 */
function showLocalNote() {
  const note = document.getElementById('prep-local');
  if (note) note.hidden = false;
}

fetchMe().then(async (me) => {
  if (!hasRole(me, 'member')) {
    if (me) gateBox?.replaceChildren(statusPanel(me, 'member')); // 待核准、已撤銷：看得到自己的狀態
    else showLocalNote();
    return;
  }
  team = true;
  document.body.dataset.prep = 'team';
  await loadShared();
  setInterval(loadShared, 30000); // 別人勾的過一會兒就會出現
  document.addEventListener('visibilitychange', loadShared);
}).catch(showLocalNote);
