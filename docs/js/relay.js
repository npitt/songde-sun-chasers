// 棒次頁：狀態卡、分頁（30 棒／A 車／B 車／總覽／設定）、編輯與預演模式。
import { errorText } from './api.js';
import { initPage, gate, hasRole } from './auth.js';
import { h, select, toast, withBusy } from './ui.js';
import { createRaceStore } from './race-store.js';
import { createTrack, clean } from './track.js';
import { renderCar } from './car-view.js';
import { renderPlan } from './relay-plan.js';
import { renderEditor, renderSettings } from './relay-edit.js';
import { downloadSheet, printSheet } from './relay-sheet.js';
import { guardReload } from './sw-register.js';
import {
  codeOf, slotOf, num, eqOf, round1, round2, formatPace, dateClock, clock, clockRange, standbyAt,
} from './relay-calc.js';

initPage();

const PRACTICE = new URLSearchParams(location.search).get('practice') === '1';
const TABS = [['legs', '30 棒'], ['carA', 'A 車'], ['carB', 'B 車'], ['plan', '總覽'], ['settings', '設定']];

gate(document.getElementById('app'), 'guest', async (me, root) => {
  const practice = PRACTICE && hasRole(me, 'member');
  const store = createRaceStore(me, { practice });
  const cached = store.restore();
  const progress = store.loadTrack(); // 和棒次表同時查，後端每次回應都要好幾秒
  if (!cached) await store.loadLegs();

  let tab = '';
  let filter = '';
  let editing = false;
  let dirty = false;
  let settingsDirty = false;
  const track = createTrack(me, { store, onCalibration: () => { openTab('plan'); document.getElementById('calibration')?.scrollIntoView({ block: 'start' }); } });
  guardReload(() => editing || dirty || settingsDirty || track.undoing() || practice);
  window.addEventListener('beforeunload', (event) => {
    if (dirty || settingsDirty) { event.preventDefault(); event.returnValue = ''; }
  });

  // ---- 固定骨架：table.legs 永遠在頁面上且只有一份，切換分頁只是隱藏 ----
  const editHost = h('div');
  const legsPanel = h('div', { id: 'panel-legs', role: 'tabpanel', 'aria-labelledby': 'tab-legs' });
  const sidePanel = h('div', { role: 'tabpanel', id: 'panel-side' });
  const tabBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': '棒次表內容' });
  const viewHost = h('div', {}, track.el, tabBar, legsPanel, sidePanel);
  const practiceBar = practice ? practiceBanner() : null;
  root.replaceChildren(...clean([
    practiceBar?.el,
    !me.nickname ? h('div', { class: 'notice notice-warn nickname-hint' },
      hasRole(me, 'admin')
        ? h('p', {}, '尚未設定暱稱，請到', h('a', { href: './admin.html' }, '管理頁'), '設定。')
        : h('p', {}, '尚未設定暱稱，請聯絡隊長設定。')) : null,
    editHost, viewHost,
  ]));

  const allowedTabs = () => TABS.filter(([id]) => id !== 'settings' || (store.data.perms.admin && store.v2 && !practice));
  function openTab(id, focus = false) {
    if (settingsDirty && tab === 'settings' && id !== 'settings') {
      if (!confirm('設定還沒有儲存，要離開嗎？')) return;
      settingsDirty = false;
    }
    tab = allowedTabs().some(([key]) => key === id) ? id : 'legs';
    if (location.hash.slice(1) !== tab) history.replaceState(null, '', `${location.pathname}${location.search}#${tab}`);
    drawTabs();
    drawPanel();
    if (focus) tabBar.querySelector('[aria-selected="true"]')?.focus();
  }
  function drawTabs() {
    const items = allowedTabs();
    const key = JSON.stringify([items, tab]);
    if (tabBar.dataset.key === key) return;
    tabBar.dataset.key = key;
    tabBar.replaceChildren(...items.map(([id, label], i) => h('button', {
      type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': id === tab ? 'true' : 'false', tabindex: id === tab ? 0 : -1,
      'aria-controls': id === 'legs' ? 'panel-legs' : 'panel-side',
      onclick: () => openTab(id),
      onkeydown: (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (step) { e.preventDefault(); openTab(items[(i + step + items.length) % items.length][0], true); }
      },
    }, label)));
  }
  function drawPanel(force = true) {
    legsPanel.hidden = tab !== 'legs';
    sidePanel.hidden = tab === 'legs';
    if (tab === 'legs') { sidePanel.replaceChildren(); return; }
    sidePanel.setAttribute('aria-labelledby', `tab-${tab}`);
    // 正在輸入時不重畫，避免內容被清掉；勾選框與單選鈕重畫後把焦點還回去
    const active = sidePanel.contains(document.activeElement) ? document.activeElement : null;
    const typing = active?.matches('input:not([type=checkbox]):not([type=radio]), select, textarea');
    const same = sidePanel.dataset.tab === tab;
    if (same && (typing || (tab === 'settings' && settingsDirty))) return;
    // 每次輪詢都會走到這裡；總覽與設定在內容沒有變時不重畫，展開的預覽才不會被收掉
    const { handoffs, conflicts } = store.track() || {};
    const key = JSON.stringify([tab, handoffs, conflicts, store.scenario()]);
    if (!force && same && (tab === 'plan' || tab === 'settings') && sidePanel.dataset.key === key) return;
    sidePanel.dataset.key = key;
    const opened = same ? [...sidePanel.querySelectorAll('details')].map((d) => d.open) : [];
    const focusKey = active?.dataset.focus;
    sidePanel.dataset.tab = tab;
    sidePanel.replaceChildren(tab === 'plan' ? renderPlan(store)
      : tab === 'settings' ? renderSettings(store, { onDirty: (value) => { settingsDirty = value; } })
        : renderCar(store, tab === 'carA' ? 'A' : 'B'));
    const details = sidePanel.querySelectorAll('details');
    if (details.length === opened.length) details.forEach((d, i) => { d.open = opened[i]; });
    if (focusKey) sidePanel.querySelector(`[data-focus="${focusKey}"]`)?.focus();
  }

  // ---- 30 棒 ----
  const picker = select({ id: 'runner-filter' }, [['', '全部棒次']], '');
  picker.addEventListener('change', () => { filter = picker.value; drawRows(); });
  const editSlot = h('span', { class: 'edit-slot' });
  const carInfo = h('div');
  const startNote = h('p', { class: 'muted' });
  const summary = h('p', { class: 'muted', role: 'status' });
  const body = h('tbody');
  const HEAD = ['棒次', '代號', '區段', '距離', '坡度', '等效', '跑者', '車別', '配速', '最晚待命', '起跑', '原計畫交棒', '預估交棒', '實際交棒', '備註'];
  legsPanel.append(
    carInfo,
    h('h2', { id: 'h-legs' }, '30 棒分配'),
    h('div', { class: 'toolbar' },
      h('label', { class: 'field' }, '篩選跑者', picker),
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: (e) => withBusy(e.currentTarget, () => store.refresh().then(() => toast('已更新棒次表。')).catch((error) => toast(errorText(error), 'error'))) }, '重新整理'),
      editSlot),
    startNote, summary,
    h('div', { class: 'table-wrap' }, h('table', { class: 'legs' },
      h('thead', {}, h('tr', {}, HEAD.map((t) => h('th', { scope: 'col' }, t)))), body)),
    h('section', { class: 'card', 'aria-labelledby': 'h-offline' },
      h('h2', { id: 'h-offline' }, '離線備份'),
      h('p', {}, '出發前先下載一份。檔案可以直接打開或列印，不需要網路。'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => downloadSheet(store) }, '下載離線棒次表'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => printSheet(store) }, '列印')),
      hasRole(me, 'member') && !practice ? h('p', {}, h('a', { class: 'btn btn-ghost', href: './relay.html?practice=1' }, '開啟預演模式')) : null));

  function drawLegsHeader() {
    const { data } = store;
    const names = [...new Set([...data.runners, ...data.legs.map((l) => l.runner)].filter(Boolean))];
    const options = [['', '全部棒次'], ...(me.nickname ? [[me.nickname, `我的棒次（${me.nickname}）`]] : []), ...names.filter((n) => n !== me.nickname).map((n) => [n, n])];
    picker.replaceChildren(...options.map(([v, label]) => h('option', { value: v }, label)));
    picker.value = filter;
    if (picker.value !== filter) { filter = ''; picker.value = ''; }
    carInfo.replaceChildren(...(data.cars.A || data.cars.B ? [h('section', { class: 'card car-info', 'aria-labelledby': 'h-cars' },
      h('h2', { id: 'h-cars' }, '車輛分配'),
      h('dl', {}, ['A', 'B'].flatMap((car) => [h('dt', {}, `${car} 車`), h('dd', {}, data.cars[car] || '尚未填寫')])))] : []));
    startNote.textContent = `出發時間：${data.startTime ? dateClock(Date.parse(data.startTime)) : '尚未設定'}（台灣時間）。預估交棒前面是試算表算法，後面是保守情境；已交棒的棒次顯示實際時間。`;
    drawEditButton();
  }
  function drawEditButton() {
    // 舊後端的欄位不同，新的編輯畫面不能用
    const show = hasRole(me, 'member') && store.data.v2 && !practice;
    const ready = store.fresh;
    const label = ready ? '編輯棒次表' : store.sync.problem ? '連線後才能編輯' : '更新中…';
    if (editSlot.dataset.key === `${show}${label}`) return;
    editSlot.dataset.key = `${show}${label}`;
    editSlot.replaceChildren(...(show ? [h('button', { type: 'button', class: 'btn', disabled: !ready, onclick: openEditor }, label)] : []));
  }
  function drawRows() {
    const { data } = store;
    const view = store.view();
    const { current, at } = view.main;
    const rows = data.legs.filter((leg) => !filter || leg.runner === filter);
    const km = rows.reduce((sum, leg) => sum + (num(leg.distanceKm) ?? 0), 0);
    const eq = rows.reduce((sum, leg) => sum + (eqOf(leg) ?? 0), 0);
    const text = rows.length ? `共 ${rows.length} 棒，已填距離合計 ${round1(km)} km，等效 ${round2(eq)} km` : '目前沒有排到棒次。';
    if (summary.textContent !== text) summary.textContent = text;
    body.replaceChildren(...rows.map((leg) => {
      const i = leg.leg - 1;
      const row = view.main.rows[i];
      const low = view.sheet.rows[i];
      const high = view.conservative.rows[i];
      const slot = data.slots.find((x) => x.slot === slotOf(leg.leg));
      const swapped = slot?.runner && leg.runner !== slot.runner;
      const cell = (label, value, cls) => h('td', { 'data-label': label, class: cls }, value);
      const state = current > leg.leg ? 'done' : current === leg.leg ? 'now' : '';
      const climb = leg.ascentM === null && leg.descentM === null ? '—' : `↑${leg.ascentM ?? '—'} ↓${leg.descentM ?? '—'} m`;
      const standby = standbyAt(i, { sheet: view.sheet, startTime: data.startTime, config: view.config });
      const runner = swapped ? [h('span', { class: 'swap-from' }, `原定 ${slot.runner} → `), leg.runner || '未定'] : leg.runner || '—';
      const actual = at[leg.leg];
      return h('tr', { class: [me.nickname && leg.runner === me.nickname ? 'mine' : '', state].filter(Boolean).join(' ') || null },
        h('th', { scope: 'row' }, `第 ${leg.leg} 棒`, state === 'now' ? h('span', { class: 'leg-badge' }, '進行中') : null),
        cell('代號', codeOf(leg.leg), 'c-code'),
        cell('區段', leg.section || '—', 'wide c-section'),
        cell('距離', num(leg.distanceKm) === null ? '—' : `${leg.distanceKm} km`, 'c-dist'),
        cell('坡度', climb, 'c-climb'),
        cell('等效', eqOf(leg) === null ? '—' : `${round2(eqOf(leg))} km`, 'c-eq'),
        cell('跑者', runner, 'c-runner'),
        cell('車別', leg.car ? `${leg.car} 車` : '—', 'c-car'),
        cell('配速', num(leg.paceMinPerKm) === null ? '—' : `${formatPace(leg.paceMinPerKm)} /km`, 'c-pace'),
        cell('最晚待命', at[i] !== null ? '—' : clock(standby), 'c-standby'),
        cell(row.startActual ? '實際起跑' : '預估起跑', [dateClock(row.start), row.night ? h('span', { class: 'night-mark', title: '夜間時段' }, '夜') : null], 'c-start'),
        cell('原計畫交棒', dateClock(view.plan.rows[i].end), 'c-plan'),
        cell('預估交棒', actual !== null ? '—' : [dateClock(row.end), low.end !== null && high.end !== null && clock(low.end) !== clock(high.end)
          ? h('span', { class: 'range' }, `區間 ${clockRange(low.end, high.end)}`) : null], 'c-end'),
        cell('實際交棒', actual === null ? '—' : dateClock(actual), 'c-actual'),
        cell('備註', leg.note || '—', leg.note ? 'wide c-note' : 'wide c-note empty'));
    }));
  }

  // ---- 編輯 ----
  function openEditor() {
    editing = true;
    viewHost.hidden = true;
    editHost.replaceChildren(renderEditor(store, {
      onDirty: (value) => { dirty = value; },
      onClose: closeEditor,
      onReload: async () => {
        try { await store.loadLegs(); dirty = false; closeEditor(); } catch (error) { toast(errorText(error), 'error'); }
      },
    }));
    window.scrollTo(0, 0);
    editHost.querySelector('h2').focus({ preventScroll: true });
  }
  function closeEditor() {
    editing = false;
    editHost.replaceChildren();
    viewHost.hidden = false;
    drawAll();
    window.scrollTo(0, 0);
  }

  // ---- 預演 ----
  function practiceBanner() {
    const label = h('strong', { class: 'practice-clock' });
    const start = () => Date.parse(store.data.startTime || '2027-04-10T08:00:00+08:00');
    const reset = (time, until = null) => { track.cancelUndo(); store.setClock(time, 1); store.resetPractice(until); drawClock(); };
    const button = (text, onclick) => h('button', { type: 'button', class: 'btn btn-small', onclick }, text);
    const speed = button('快轉 60 倍', () => { store.setClock(store.now(), store.clockRate === 1 ? 60 : 1); drawClock(); });
    // 23:50：先假設前面都照試算表交棒，直接練習跨午夜
    const midnight = () => {
      const day = new Date(start() + 8 * 3600e3).toISOString().slice(0, 10);
      const time = Date.parse(`${day}T23:50:00+08:00`);
      reset(time, time);
    };
    function drawClock() {
      label.textContent = `假時間 ${dateClock(store.now(), { seconds: true })}`;
      speed.textContent = store.clockRate === 1 ? '快轉 60 倍' : '恢復正常速度';
    }
    const el = h('section', { class: 'practice', 'aria-label': '預演模式' },
      h('p', {}, h('strong', {}, '預演中，不會寫入'), '　重新整理頁面就會清空。'),
      h('p', {}, label),
      h('div', { class: 'btn-row' },
        button('準時起跑', () => reset(start())),
        button('晚 15 分起跑', () => reset(start() + 15 * 60000)),
        button('跳到 23:50', midnight),
        button('前進 10 分', () => { store.setClock(store.now() + 600000, store.clockRate); drawClock(); }),
        speed,
        button('另一車回報差 3 分', () => {
          const last = store.track().handoffs.at(-1);
          if (!last) { toast('請先按一次交棒。', 'error'); return; }
          store.send('handoff', last.count, { at: new Date(Date.parse(last.at) + 180000).toISOString(), by: '另一車', car: last.car === 'A' ? 'B' : 'A' });
        }),
        h('a', { class: 'btn btn-small', href: './relay.html' }, '離開預演')));
    store.setClock(start(), 1);
    return { el, drawClock };
  }

  // ---- 更新 ----
  function drawAll() {
    if (editing) return;
    if (!allowedTabs().some(([id]) => id === tab)) tab = 'legs';
    drawTabs();
    drawLegsHeader();
    drawRows();
    drawPanel();
    track.refresh();
  }
  let ticks = 0;
  store.subscribe((what) => {
    practiceBar?.drawClock();
    if (editing) return;
    if (what === 'legs') { drawAll(); return; }
    drawEditButton();
    if (what === 'sync') return;
    // 預演每秒跳動一次，表格與分頁不必跟著每秒重畫
    if (what === 'tick' && practice && (ticks += 1) % 10) return;
    drawRows();
    if (what !== 'tick' || tab === 'carA' || tab === 'carB') drawPanel(false);
    drawTabs();
  });
  window.addEventListener('hashchange', () => { if (!editing) openTab(location.hash.slice(1)); });

  tab = 'legs';
  drawAll();
  openTab(location.hash.slice(1) || 'legs');
  practiceBar?.drawClock();
  store.start();
  track.load(progress);
  if (cached) {
    store.loadLegs({ silent: true }).catch((error) => {
      // 沒網路或登入過期時，狀態卡已經有說明
      if (!['NETWORK', 'UNAUTHENTICATED'].includes(error.code)) toast(`${errorText(error)}目前顯示的是上次載入的棒次表。`, 'error');
    });
  }
}, { allowOffline: true });
