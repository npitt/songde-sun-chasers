// 路線頁：找附近（加油站、便利商店…）與隊上的地點清單（美食、景點、住宿、去回程）。
// 所有導航都交給 Google 地圖；網站不讀取任何人的定位。
import { api, errorText } from './api.js';
import { initPage, fetchMe, hasRole } from './auth.js';
import { h, select, toast, withBusy } from './ui.js';
import { isMapUrl, parseCoord, LEGS } from './relay-calc.js';
import { readLegsCache } from './legs.js';
import { onAudience } from './audience.js';

initPage();
onAudience((level) => { document.title = `${level === 'visitor' ? '路線' : '地點'}｜松德追日小隊`; });

const NEARBY = ['加油站', '便利商店', '公共廁所', '停車場', '藥局'];
const CATEGORIES = [
  ['food', '美食', '還沒有人推薦。'],
  ['sight', '景點', '還沒有人推薦。想順路去玩、泡水、看風景的地方可以加在這裡。'],
  ['stay', '住宿', '還沒填。訂好飯店後加在這裡，大家就能直接導航過去。'],
  ['trip', '去回程路線與休息點', '還沒填。去程和回程的集合點、休息站可以加在這裡。'],
  ['other', '其他', ''],
];
const LIMITS = { name: 60, note: 200 }; // 與後端相同
const searchUrl = (text) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}`;
const outLink = (href, label, cls) => h('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer' }, label);

// 找附近：Google 地圖會用當下的位置找最近的，不需要登入
document.getElementById('nearby').replaceChildren(
  ...NEARBY.map((word) => outLink(searchUrl(word), word, 'btn btn-ghost')));

const root = document.getElementById('places');

/** 沒有座標的交接點標「待大會公布」。先用這台裝置存的棒次表，沒有才查。 */
async function noteMissing(me) {
  const note = document.getElementById('handoff-missing');
  if (!note) return;
  try {
    const { legs = [] } = readLegsCache(me.email) || await api('getLegs', {}, { silent: true });
    const byLeg = new Map(legs.map((leg) => [Number(leg.leg), leg]));
    const names = [];
    for (let n = 0; n <= LEGS; n += 1) {
      if (!parseCoord(n ? byLeg.get(n)?.end : byLeg.get(1)?.start)) names.push(n === 0 ? '起點' : n === LEGS ? '終點' : `第 ${n} 接力區`);
    }
    note.textContent = names.length ? `座標待大會公布：${names.length > LEGS / 2 ? `共 ${names.length} 處` : names.join('、')}。導航會先帶到路線圖上的位置。` : '';
    note.hidden = !names.length;
  } catch { /* 查不到就不標，棒次頁照樣能用 */ }
}

async function start() {
  let me = null;
  let problem = '登入已過期，重新登入後才看得到隊上的地點。';
  try { me = await fetchMe(); } catch (error) { problem = errorText(error); }
  if (!hasRole(me, 'member')) {
    // 外人看不到這一區（data-for）；看得到的是沒網路或登入過期的隊員
    root.replaceChildren(h('p', { class: 'notice notice-warn' }, `${problem} `, h('a', { href: './index.html#login' }, '前往登入')));
    return;
  }
  noteMissing(me);
  let places = [];
  let editing = null; // 正在修改的那一筆

  async function load() {
    root.replaceChildren(h('p', { class: 'loading', role: 'status' }, '載入中…'));
    try {
      places = (await api('listPlaces')).places;
      render();
    } catch (error) {
      root.replaceChildren(
        h('p', { role: 'alert' }, errorText(error)),
        h('button', { type: 'button', class: 'btn', onclick: load }, '重試'));
    }
  }

  function form() {
    const item = editing;
    const category = select({}, CATEGORIES.map(([value, label]) => [value, label]), item?.category || 'food');
    const name = h('input', { type: 'text', maxlength: LIMITS.name, value: item?.name || '', placeholder: '例如：東河包子' });
    const mapUrl = h('input', { type: 'url', inputmode: 'url', value: item?.mapUrl || '', placeholder: 'https://maps.app.goo.gl/…' });
    const note = h('input', { type: 'text', maxlength: LIMITS.note, value: item?.note || '', placeholder: '例如：第 9 棒附近，早上 6 點開' });
    // 試算表裡有不合規則的原連結時，空白不代表移除，要勾選才會清掉
    const clearUrl = item?.hasStoredUrl ? h('input', { type: 'checkbox' }) : null;
    const save = (event) => withBusy(event.currentTarget, async () => {
      const payload = { category: category.value, name: name.value.replace(/\s+/g, ' ').trim(), mapUrl: mapUrl.value.trim(), note: note.value.replace(/\s+/g, ' ').trim() };
      if (clearUrl?.checked) payload.clearUrl = true;
      if (!payload.name) { toast('請填寫名稱。', 'error'); name.focus(); return; }
      if (payload.mapUrl && !isMapUrl(payload.mapUrl)) {
        toast('地圖連結請貼上 Google 地圖的分享連結；不確定就留空，會用名稱搜尋。', 'error');
        mapUrl.focus();
        return;
      }
      try {
        const saved = await api('savePlace', item ? { ...payload, id: item.id } : payload);
        places = item ? places.map((p) => (p.id === saved.id ? saved : p)) : [...places, saved];
        editing = null;
        toast(item ? '已更新。' : '已新增。', 'success');
        render();
      } catch (error) {
        toast(errorText(error), 'error');
      }
    });
    // 貼上連結就自動帶出店名與分類；帶出來的只是建議，隊員可以改，自己打過的字不會被蓋掉
    const status = h('p', { class: 'muted place-lookup', role: 'status' });
    let looked = item?.mapUrl || '';
    let autoName = '';
    async function lookup() {
      const url = mapUrl.value.trim();
      if (!url || url === looked || !isMapUrl(url)) return;
      looked = url;
      // 名稱已經自己填好了就不用查，也避免查詢提示把下面的按鈕往下推、害剛好按下去的那一下落空
      if (name.value.trim() && name.value !== autoName) { status.textContent = ''; return; }
      status.textContent = '讀取店名中…';
      try {
        const found = await api('lookupPlace', { mapUrl: url });
        if (mapUrl.value.trim() !== url) return; // 等待期間又換了連結
        const untouched = !name.value.trim() || name.value === autoName;
        if (found.name && untouched) {
          name.value = found.name;
          autoName = found.name;
          if (!item) category.value = found.category;
          status.textContent = '已帶入店名與分類，確認沒問題就按下面的按鈕；不對可以直接改。';
        } else {
          status.textContent = found.name ? '' : '這個連結讀不到店名，請自己填名稱。';
        }
      } catch (error) {
        status.textContent = `讀不到店名（${errorText(error)}），請自己填名稱。`;
      }
    }
    mapUrl.addEventListener('paste', () => setTimeout(lookup, 0));
    mapUrl.addEventListener('change', lookup);
    const field = (label, control) => h('label', { class: 'field' }, label, control);
    return h('details', { class: 'place-form', open: !!item },
      h('summary', {}, item ? `修改：${item.name}` : '新增地點'),
      h('p', { class: 'muted' }, '貼上 Google 地圖的連結就好，店名和分類會自動帶出來。連結怎麼拿：在 Google 地圖 App 打開店家 → 分享 → 複製連結。'),
      h('div', { class: 'field-grid' },
        field('Google 地圖連結', mapUrl), field('名稱', name),
        field('分類', category), field('備註（選填）', note)),
      status,
      clearUrl ? h('div', {},
        h('p', { class: 'muted' }, '這個地點原本的連結格式不支援，目前用名稱搜尋。貼上新連結會取代它。'),
        h('label', { class: 'check-row' }, clearUrl, h('span', {}, '移除原本的連結'))) : null,
      h('p', { class: 'muted' }, '沒有連結也可以只填名稱，導航時會用名稱在 Google 地圖搜尋。'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn', onclick: save }, item ? '儲存修改' : '新增'),
        item ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { editing = null; render(); } }, '取消') : null));
  }

  function row(place) {
    const mine = place.mine || hasRole(me, 'admin');
    // 不符合的連結一律不做成超連結，改用名稱搜尋
    const href = isMapUrl(place.mapUrl) ? place.mapUrl : searchUrl(place.name);
    return h('li', { class: 'place' },
      h('div', { class: 'place-text' },
        h('strong', {}, place.name),
        place.note ? h('span', {}, place.note) : null,
        h('span', { class: 'muted' }, `${place.addedBy} 新增`)),
      h('div', { class: 'btn-row' },
        outLink(href, '導航', 'btn'),
        mine ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { editing = place; render(); document.querySelector('.place-form')?.scrollIntoView({ block: 'center' }); } }, '修改') : null,
        mine ? h('button', {
          type: 'button', class: 'btn btn-ghost', onclick: (event) => {
            if (!confirm(`刪除「${place.name}」？`)) return;
            withBusy(event.currentTarget, async () => {
              try {
                await api('deletePlace', { id: place.id });
                places = places.filter((p) => p.id !== place.id);
                toast('已刪除。', 'success');
                render();
              } catch (error) {
                toast(errorText(error), 'error');
              }
            });
          },
        }, '刪除') : null));
  }

  function render() {
    const sections = CATEGORIES.map(([value, label, empty]) => {
      const items = places.filter((p) => p.category === value);
      if (!items.length && !empty) return null; // 沒有內容的「其他」不顯示
      return h('section', { class: 'card', 'aria-label': label },
        h('h2', {}, label),
        items.length ? h('ul', { class: 'place-list' }, items.map(row)) : h('p', { class: 'muted' }, empty));
    });
    root.replaceChildren(...[form(), ...sections].filter(Boolean));
  }

  // AI 小幫手加了地點之後，清單跟著更新
  window.addEventListener('places:changed', load);
  await load();
}
start();
