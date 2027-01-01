// 相簿：縮圖牆、篩選、分批載入、燈箱與編輯。
import { api, mediaUrls, errorText } from './api.js';
import { initPage, gate, hasRole } from './auth.js';
import { h, select, toast, withBusy, formatDateTime, formatBytes, LEG_OPTIONS } from './ui.js';
import { thumbnail, describe } from './media.js';
import { createUploader } from './upload.js';

initPage();

gate(document.getElementById('app'), 'member', async (me, root) => {
  const isAdmin = hasRole(me, 'admin');
  const filters = { type: '', leg: '', uploader: '' };
  let items = [];
  let cursor = null;
  let generation = 0;
  let loading = false;

  const grid = h('ul', { class: 'grid' });
  const status = h('p', { class: 'muted', role: 'status' });
  const more = h('button', { type: 'button', class: 'btn btn-ghost', hidden: true }, '載入更多');

  const matches = (m) => (!filters.type || m.type === filters.type)
    && (!filters.leg || String(m.leg) === filters.leg)
    && (!filters.uploader || m.uploaderNickname === filters.uploader);

  function tile(item) {
    return h('li', { 'data-id': item.id },
      h('button', { type: 'button', class: 'tile', onclick: () => openBox(item.id) },
        thumbnail(item),
        h('span', { class: 'tile-meta' }, `${item.leg ? `第 ${item.leg} 棒・` : ''}${item.uploaderNickname || ''}`)));
  }
  function renderGrid() {
    grid.replaceChildren(...items.map(tile));
    status.textContent = items.length ? `已顯示 ${items.length} 個項目` : '目前沒有符合的照片或影片。';
    more.hidden = !cursor;
  }

  async function load(reset) {
    if (loading && !reset) return;
    if (reset) generation += 1;
    const mine = generation;
    loading = true;
    more.disabled = true;
    status.textContent = '載入中…';
    try {
      const params = {};
      if (!reset && cursor) params.cursor = cursor;
      if (filters.type) params.type = filters.type;
      if (filters.leg) params.leg = Number(filters.leg);
      if (filters.uploader) params.uploader = filters.uploader;
      const data = await api('listMedia', params);
      if (mine !== generation) return;
      const known = new Set(reset ? [] : items.map((m) => m.id));
      items = [...(reset ? [] : items), ...data.items.filter((m) => !known.has(m.id))];
      cursor = data.nextCursor;
      renderGrid();
    } catch (error) {
      if (mine !== generation) return;
      if (reset) { items = []; cursor = null; grid.replaceChildren(); }
      status.textContent = `載入失敗：${errorText(error)}`;
      more.hidden = false;
    } finally {
      if (mine === generation) { loading = false; more.disabled = false; }
    }
  }
  more.addEventListener('click', () => load(!items.length));

  // ---- 燈箱 ----
  let index = 0;
  const counter = h('span', { class: 'counter', 'aria-live': 'polite' });
  const stage = h('div', { class: 'stage' });
  const info = h('div', { class: 'box-info' });
  const prevButton = h('button', { type: 'button', class: 'nav-btn', 'aria-label': '上一個' }, '‹');
  const nextButton = h('button', { type: 'button', class: 'nav-btn', 'aria-label': '下一個' }, '›');
  const box = h('dialog', { class: 'lightbox', 'aria-label': '媒體檢視' },
    h('div', { class: 'box-bar' }, counter,
      h('button', { type: 'button', class: 'nav-btn', 'aria-label': '關閉', onclick: () => box.close() }, '✕')),
    h('div', { class: 'box-main' }, prevButton, stage, nextButton),
    info);
  box.addEventListener('close', () => {
    stage.replaceChildren();
    const id = items[index]?.id;
    grid.querySelector(`[data-id="${CSS.escape(String(id))}"] button`)?.focus();
  });

  function openBox(id) {
    index = items.findIndex((m) => m.id === id);
    if (index < 0) return;
    box.showModal();
    show();
  }

  function updateNav() {
    counter.textContent = `${index + 1} / ${items.length}${cursor ? '+' : ''}`;
    prevButton.disabled = index === 0;
    nextButton.disabled = index === items.length - 1 && !cursor;
  }
  /** 清單前面插入或移除項目後，依 id 找回目前位置。 */
  function syncPosition(currentId) {
    const at = items.findIndex((m) => m.id === currentId);
    if (at >= 0) index = at;
    if (box.open) updateNav();
  }

  async function show() {
    const item = items[index];
    if (!item) { box.close(); return; }
    updateNav();
    renderInfo(item);
    stage.replaceChildren(h('p', {}, '載入中…'));
    const urls = await mediaUrls(item);
    if (items[index]?.id !== item.id || !box.open) return;
    if (!urls) { stage.replaceChildren(h('p', {}, '無法顯示這個檔案。')); return; }
    if (item.type === 'video') {
      stage.replaceChildren(h('iframe', {
        src: urls.preview, title: describe(item), allow: 'autoplay; fullscreen', allowfullscreen: true,
      }));
    } else {
      const img = h('img', { alt: describe(item), referrerpolicy: 'no-referrer' });
      img.onerror = () => stage.replaceChildren(h('p', {}, '照片載入失敗。'));
      img.src = urls.large;
      stage.replaceChildren(img);
    }
    info.querySelector('[data-download]')?.setAttribute('href', urls.download);
  }

  async function step(delta) {
    let target = index + delta;
    if (target < 0) return;
    if (target >= items.length) {
      if (!cursor || loading) return;
      const currentId = items[index]?.id;
      await load(false);
      syncPosition(currentId); // 載入期間可能有新上傳插到最前面
      target = index + delta;
      if (target >= items.length) return;
    }
    index = target;
    show();
  }
  prevButton.addEventListener('click', () => step(-1));
  nextButton.addEventListener('click', () => step(1));
  box.addEventListener('keydown', (event) => {
    if (event.target.closest('input, textarea, select')) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
  });
  let touch = null;
  stage.addEventListener('touchstart', (e) => {
    touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null;
  }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch[0];
    const dy = e.changedTouches[0].clientY - touch[1];
    touch = null;
    // 放大檢視中不換頁
    if ((window.visualViewport?.scale || 1) > 1.05) return;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
  }, { passive: true });

  function replaceItem(updated) {
    const at = items.findIndex((m) => m.id === updated.id);
    if (at >= 0) items[at] = updated;
    renderGrid();
    if (box.open && items[index]?.id === updated.id) renderInfo(updated, true);
  }

  function renderInfo(item, keepDownload = false) {
    const oldHref = keepDownload ? info.querySelector('[data-download]')?.getAttribute('href') : null;
    const canEdit = isAdmin || (item.mine && hasRole(me, 'member'));
    const editor = h('div', { hidden: true });
    const actions = h('div', { class: 'btn-row' },
      h('a', { class: 'btn btn-small', 'data-download': true, href: oldHref, target: '_blank', rel: 'noopener noreferrer' }, '下載原檔'),
      canEdit && h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => openEditor(item, editor) }, '編輯'),
      canEdit && h('button', {
        type: 'button', class: 'btn btn-small btn-danger', onclick: (e) => withBusy(e.currentTarget, () => remove(item)),
      }, '刪除'),
      isAdmin && h('button', {
        type: 'button', class: 'btn btn-small btn-ghost', onclick: (e) => withBusy(e.currentTarget, async () => {
          try {
            replaceItem(await api('setMediaHidden', { id: item.id, hidden: !item.hidden }));
            toast(item.hidden ? '已取消隱藏。' : '已隱藏。', 'success');
          } catch (error) { toast(errorText(error), 'error'); }
        }),
      }, item.hidden ? '取消隱藏' : '隱藏'));
    info.replaceChildren(
      h('p', { class: 'box-caption' }, item.caption || '（沒有說明）'),
      h('p', { class: 'box-meta' }, [
        item.uploaderNickname, item.leg ? `第 ${item.leg} 棒` : null, formatDateTime(item.createdAt),
        formatBytes(item.size), item.hidden ? '已隱藏' : null,
      ].filter(Boolean).join('・')),
      actions, editor);
  }

  function openEditor(item, editor) {
    const caption = h('textarea', { maxlength: 500, rows: 2 }, item.caption || '');
    const leg = select({}, [['', '不指定'], ...LEG_OPTIONS], item.leg ? String(item.leg) : '');
    editor.hidden = false;
    editor.replaceChildren(h('form', {
      onsubmit: (event) => {
        event.preventDefault();
        withBusy(event.submitter, async () => {
          try {
            replaceItem(await api('updateMedia', {
              id: item.id, caption: caption.value.trim(), leg: leg.value ? Number(leg.value) : null,
            }));
            toast('已儲存。', 'success');
          } catch (error) { toast(errorText(error), 'error'); }
        });
      },
    },
    h('label', { class: 'field' }, '說明', caption),
    h('label', { class: 'field' }, '棒次', leg),
    h('div', { class: 'btn-row' },
      h('button', { type: 'submit', class: 'btn btn-small' }, '儲存'),
      h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: () => { editor.hidden = true; } }, '取消'))));
    caption.focus();
  }

  async function remove(item) {
    if (!confirm('確定刪除這個檔案？')) return;
    try {
      await api('deleteMedia', { id: item.id });
    } catch (error) {
      toast(errorText(error), 'error');
      return;
    }
    items = items.filter((m) => m.id !== item.id);
    renderGrid();
    toast('已刪除。', 'success');
    if (!items.length) { box.close(); if (cursor) load(true); return; }
    index = Math.min(index, items.length - 1);
    show();
  }

  // ---- 版面 ----
  const typeSelect = select({}, [['', '全部類型'], ['image', '照片'], ['video', '影片']], '');
  const legSelect = select({}, [['', '全部棒次'], ...LEG_OPTIONS], '');
  const uploaderSelect = select({}, [['', '全部上傳者']], '');
  for (const [key, control] of [['type', typeSelect], ['leg', legSelect], ['uploader', uploaderSelect]]) {
    control.addEventListener('change', () => { filters[key] = control.value; load(true); });
  }

  if (hasRole(me, 'member')) {
    root.append(createUploader((media) => {
      const currentId = items[index]?.id;
      items = items.filter((m) => m.id !== media.id);
      if (matches(media)) items.unshift(media);
      renderGrid();
      syncPosition(currentId);
      addUploader(media.uploaderNickname);
    }, async () => {
      const currentId = items[index]?.id;
      await load(true);
      items.forEach((m) => addUploader(m.uploaderNickname));
      // 燈箱中的項目若不在重新載入的第一批，關閉燈箱以免位置錯亂
      if (box.open && !items.some((m) => m.id === currentId)) box.close();
      else syncPosition(currentId);
    }));
  }
  root.append(
    h('div', { class: 'toolbar' },
      h('label', { class: 'field' }, '類型', typeSelect),
      h('label', { class: 'field' }, '棒次', legSelect),
      h('label', { class: 'field' }, '上傳者', uploaderSelect)),
    status, grid, more, box);

  function addUploader(name) {
    if (name && ![...uploaderSelect.options].some((o) => o.value === name)) {
      uploaderSelect.append(h('option', { value: name }, name));
    }
  }
  api('getLegs').then((data) => (data.runners || []).forEach(addUploader)).catch(() => {});
  await load(true);
  items.forEach((m) => addUploader(m.uploaderNickname));
});
