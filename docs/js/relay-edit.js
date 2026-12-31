// 編輯棒次表（依身分逐欄開放）與隊長的設定分頁：匯入、車長、係數、關門、解鎖、更正、清除、修改紀錄。
// 前端只送真正改過的欄位；能不能改由後端決定，這裡的唯讀只是讓畫面清楚。
import { api, mockAs, errorText } from './api.js';
import { isMock } from './session.js';
import { h, select, toast, withBusy } from './ui.js';
import {
  LEGS, CONFIG_RANGE, codeOf, slotOf, legsOfSlot, num, toMs, isMapUrl, parseCoord, formatPace, parsePace,
  toLocalInput, fromLocalInput, outlook, loadChecks, clock, dateClock,
} from './relay-calc.js';
import { checkText, isWarning } from './relay-plan.js';
import { diffSeed, toPatch } from './relay-seed.js';
import { clean, confirmFix, handoffName, relayName } from './track.js';

const CAR_OPTIONS = [['', '未定'], ['A', 'A 車'], ['B', 'B 車']];
const LIMITS = { distanceMax: 300, climbMax: 5000, text: 200, coordinate: 60, url: 500 };
const CONFLICT_TEXT = '其他人已經更新棒次表，你的修改尚未儲存。請重新載入最新版本後再修改（可先記下你改的內容）。';
const NO_BLANK_PACE = '「配速」不可以清成空白，否則後面的時間都無法預估；請填新的配速';
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const same = (a, b) => (a ?? '') === (b ?? '') || (num(a) !== null && num(a) === num(b));

function parseNumber(text, max, integer) {
  const value = text.trim();
  if (!value) return null;
  const n = Number(value);
  return n >= 0 && n <= max && (!integer || Number.isInteger(n)) ? n : NaN;
}
const isStarted = (store, n) => { const { current } = store.track() || { current: 0 }; return current >= n; };
const routeOpen = (store) => !isStarted(store, 1) || (toMs(store.data.routeUnlockUntil) ?? 0) > Date.now();

/**
 * 編輯畫面。onDirty(bool)：有沒有未儲存的修改；onClose()：結束編輯；onReload()：放棄修改並重新載入。
 */
export function renderEditor(store, { onDirty, onClose, onReload }) {
  const { data, me } = store;
  const { perms } = data;
  const admin = perms.admin;
  let { version } = data; // 開始編輯時看到的版本；解鎖路段後會更新
  let dirty = false;
  const touch = () => { if (!dirty) { dirty = true; onDirty(true); } };
  const field = (label, control, hint) => h('label', { class: 'field' }, label, control, hint ? h('span', { class: 'muted' }, hint) : null);
  const text = (value, limit, attrs) => h('input', { type: 'text', maxlength: limit, value: value ?? '', ...attrs });
  const runnerOptions = (current) => [...new Set([...data.runners, current].filter(Boolean))].map((n) => [n, n]);

  const startInput = admin ? h('input', { type: 'datetime-local', value: toLocalInput(data.startTime), disabled: isStarted(store, 1) }) : null;
  const carInputs = Object.fromEntries(['A', 'B'].map((car) => [car, text(data.cars[car], LIMITS.text, { placeholder: '例如：駕駛 阿明；乘客 小華、阿德…' })]));

  // ---- 棒位 ----
  const slotRows = data.slots.filter((slot) => admin || perms.slots.includes(slot.slot)).map((slot) => {
    const numbers = legsOfSlot(slot.slot);
    const inputs = {
      runner: admin ? select({}, [['', '未定'], ...runnerOptions(slot.runner)], slot.runner) : null,
      car: admin ? select({}, CAR_OPTIONS, slot.car) : null,
      paceMinPerKm: text(formatPace(slot.paceMinPerKm), 5, { placeholder: '6:30' }),
    };
    const own = numbers.filter((n) => slot.runner && data.legs[n - 1].runner !== slot.runner);
    const overwrite = admin && own.length ? h('input', { type: 'checkbox' }) : null;
    const title = h('summary');
    const row = { slot, inputs, overwrite, before: { runner: slot.runner, car: slot.car, paceMinPerKm: formatPace(slot.paceMinPerKm) } };
    row.retitle = () => { title.textContent = `棒位 ${slot.slot}・${admin ? inputs.runner.value || '未定' : slot.runner}・第 ${numbers.join('、')} 棒`; };
    row.retitle();
    row.el = h('details', { class: 'leg-edit slot-edit', 'data-slot-edit': slot.slot }, title,
      h('div', { class: 'field-grid' }, clean([
        admin ? field('跑者', inputs.runner) : null, admin ? field('車別', inputs.car) : null,
        field('配速（分:秒 /km）', inputs.paceMinPerKm)])),
      overwrite ? h('label', { class: 'check-row' }, overwrite, h('span', {}, `第 ${own.join('、')} 棒目前是單棒換人，也一起改成這位跑者`)) : null);
    return row;
  });

  // ---- 30 棒 ----
  const rows = data.legs.map((leg) => {
    const n = leg.leg;
    const slot = data.slots.find((x) => x.slot === slotOf(n)) || {};
    const started = isStarted(store, n);
    const inputs = { section: text(leg.section, LIMITS.text) };
    if (admin) {
      inputs.distanceKm = text(leg.distanceKm, 8, { inputmode: 'decimal' });
      inputs.runner = select({}, [['', slot.runner ? `依棒位（${slot.runner}）` : '未定'], ...runnerOptions(leg.runner)], leg.runner);
      inputs.car = select({}, [['', slot.car ? `依棒位（${slot.car} 車）` : '未定'], ...CAR_OPTIONS.slice(1)], leg.car);
    }
    // 以這一棒實際由誰跑為準：換人後由替補的人改，原定跑者不能改
    if (admin || (me.nickname && leg.runner === me.nickname)) inputs.paceMinPerKm = text(formatPace(leg.paceMinPerKm), 5, { placeholder: '6:30' });
    inputs.note = text(leg.note, LIMITS.text);
    if (admin) {
      inputs.ascentM = text(leg.ascentM, 5, { inputmode: 'numeric' });
      inputs.descentM = text(leg.descentM, 5, { inputmode: 'numeric' });
      inputs.start = text(leg.start, LIMITS.coordinate);
      inputs.end = text(leg.end, LIMITS.coordinate);
      inputs.mapUrl = text(leg.mapUrl, LIMITS.url, { inputmode: 'url', placeholder: 'https://maps.app.goo.gl/…' });
    }
    const row = { leg, inputs, started, before: Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])) };
    const title = h('summary');
    row.retitle = () => {
      const runner = admin ? inputs.runner.value || slotRows.find((r) => r.slot.slot === slotOf(n))?.inputs.runner.value : leg.runner;
      const km = admin ? inputs.distanceKm.value : leg.distanceKm;
      title.textContent = `第 ${n} 棒・${codeOf(n)}・${runner || '未定'}・${km ? `${km} km` : '距離未填'}`;
    };
    const labels = {
      section: '區段', distanceKm: '距離（km）', runner: '跑者（只改這一棒）', car: '車別', paceMinPerKm: '配速（分:秒 /km）', note: '備註',
      ascentM: '上坡（m）', descentM: '下坡（m）', start: '起點座標', end: '終點座標（交接點）', mapUrl: '這一棒的 Google 地圖連結',
    };
    row.el = h('details', { class: 'leg-edit', 'data-leg': n }, title,
      started ? h('p', { class: 'muted' }, '這一棒已經開始，跑者、車別、配速已鎖定。') : null,
      h('div', { class: 'field-grid' }, Object.entries(inputs).map(([key, el]) => field(labels[key], el))),
      admin ? null : h('p', { class: 'muted' }, `跑者 ${leg.runner || '未定'}・${leg.car ? `${leg.car} 車` : '車別未定'}・距離 ${leg.distanceKm ?? '—'} km・上坡 ${leg.ascentM ?? '—'} m・下坡 ${leg.descentM ?? '—'} m${inputs.paceMinPerKm ? '' : `・配速 ${formatPace(leg.paceMinPerKm) || '—'}`}（由隊長修改）`));
    return row;
  });

  // ---- 鎖定 ----
  const fixStarted = h('input', { type: 'checkbox' });
  const lockBox = h('div');
  function applyLocks() {
    const open = routeOpen(store);
    for (const { inputs, started } of rows) {
      for (const key of ['distanceKm', 'ascentM', 'descentM', 'start', 'end', 'mapUrl']) if (inputs[key]) inputs[key].disabled = !open;
      for (const key of ['runner', 'car', 'paceMinPerKm']) if (inputs[key]) inputs[key].disabled = started && !(admin && fixStarted.checked);
    }
    if (startInput) startInput.disabled = isStarted(store, 1) && !fixStarted.checked;
    if (!admin || !isStarted(store, 1)) return;
    lockBox.replaceChildren(h('div', { class: 'notice notice-warn' },
      h('p', {}, open ? `路段資料已解鎖到 ${clock(toMs(store.data.routeUnlockUntil))}。` : '比賽已開始，距離、坡度、座標、連結已鎖定。'),
      open ? '' : h('button', {
        type: 'button', class: 'btn btn-ghost btn-small', onclick: (e) => withBusy(e.currentTarget, async () => {
          try {
            await api('saveLegs', { version, slots: [], unlockRoute: true });
            version = (await store.loadLegs()).version;
            applyLocks();
            toast('路段資料已解鎖 15 分鐘。', 'success');
          } catch (error) { toast(error.code === 'CONFLICT' ? CONFLICT_TEXT : errorText(error), 'error'); }
        }),
      }, '解鎖路段資料 15 分鐘'),
      h('label', { class: 'check-row' }, fixStarted, h('span', {}, '更正已經開始的棒次（跑者、車別、配速）'))));
  }
  fixStarted.addEventListener('change', applyLocks);

  // ---- 即時檢查 ----
  const warning = h('div', { class: 'notice notice-warn', hidden: true, role: 'status' });
  function check() {
    const slots = new Map(slotRows.map((r) => [r.slot.slot, r]));
    const legs = rows.map(({ leg, inputs }) => {
      const slot = slots.get(slotOf(leg.leg));
      const pick = (key, parse, fallback) => { const v = inputs[key] ? parse(inputs[key].value) : fallback; return Number.isNaN(v) ? fallback : v; };
      return {
        ...leg,
        runner: admin ? inputs.runner.value || slot?.inputs.runner.value || '' : leg.runner,
        car: admin ? inputs.car.value || slot?.inputs.car.value || '' : leg.car,
        paceMinPerKm: pick('paceMinPerKm', parsePace, leg.paceMinPerKm),
        distanceKm: pick('distanceKm', (v) => parseNumber(v, LIMITS.distanceMax), leg.distanceKm),
        ascentM: pick('ascentM', (v) => parseNumber(v, LIMITS.climbMax, true), leg.ascentM),
        descentM: pick('descentM', (v) => parseNumber(v, LIMITS.climbMax, true), leg.descentM),
      };
    });
    const view = outlook({ legs, startTime: startInput ? fromLocalInput(startInput.value) : data.startTime, handoffs: store.track()?.handoffs || [], config: data.config, now: store.now() });
    const list = loadChecks({ legs, sheet: view.sheet, conservative: view.conservative, cars: { A: carInputs.A.value, B: carInputs.B.value } }).filter(isWarning);
    warning.hidden = !list.length;
    warning.replaceChildren(...(list.length ? [h('p', {}, '提醒（不影響儲存）：'), h('ul', { class: 'warn-list' }, list.map((c) => h('li', {}, checkText(c))))] : []));
  }

  /** 棒位改了就把同值的棒次一起換掉，儲存前就看得到帶出的三棒。 */
  function spread(row, key) {
    const input = row.inputs[key];
    const old = row.before[key];
    if (key === 'paceMinPerKm' && Number.isNaN(parsePace(input.value))) return;
    const value = key === 'paceMinPerKm' ? formatPace(parsePace(input.value)) : input.value;
    for (const n of legsOfSlot(row.slot.slot)) {
      const target = rows[n - 1];
      const el = target.inputs[key];
      if (!el || target.started) continue;
      const follow = el.value === old && target.before[key] === old;
      const forced = row.overwrite?.checked && target.before[key] === el.value;
      if (follow || forced) { el.value = value; target.before[key] = value; }
      target.retitle();
    }
    row.before[key] = value;
  }
  slotRows.forEach((row) => {
    const update = (key) => { touch(); clearError(row.inputs[key]); spread(row, key); row.retitle(); check(); };
    for (const key of Object.keys(row.inputs)) row.inputs[key]?.addEventListener('change', () => update(key));
    row.inputs.paceMinPerKm.addEventListener('input', touch);
    row.overwrite?.addEventListener('change', () => {
      if (row.overwrite.checked) { update('runner'); return; }
      // 取消勾選：單棒換人的棒次恢復原本的跑者
      for (const { leg, inputs, before, retitle } of rows) {
        if (slotOf(leg.leg) !== row.slot.slot || leg.runner === row.slot.runner) continue;
        inputs.runner.value = leg.runner;
        before.runner = leg.runner;
        retitle();
      }
      check();
    });
  });
  rows.forEach((row) => {
    row.retitle();
    row.el.addEventListener('input', (e) => { touch(); clearError(e.target); row.retitle(); });
    row.el.addEventListener('change', () => { touch(); row.retitle(); check(); });
  });
  [startInput, carInputs.A, carInputs.B].filter(Boolean).forEach((el) => {
    el.addEventListener('input', touch);
    el.addEventListener('change', check);
  });

  // ---- 儲存 ----
  function clearError(input) {
    input.removeAttribute('aria-invalid');
    input.parentElement.querySelector('.field-error')?.remove();
  }
  function showError(el, input, message) {
    el.open = true;
    input.setAttribute('aria-invalid', 'true');
    input.parentElement.append(h('span', { class: 'field-error', role: 'alert' }, message));
    input.focus();
    input.scrollIntoView({ block: 'center' });
    toast(message, 'error');
  }
  const PARSE = {
    section: [squash, (v) => v.length > LIMITS.text, `「區段」最多 ${LIMITS.text} 字`],
    note: [squash, (v) => v.length > LIMITS.text, `「備註」最多 ${LIMITS.text} 字`],
    distanceKm: [(v) => parseNumber(v, LIMITS.distanceMax), Number.isNaN, `「距離」需為 0–${LIMITS.distanceMax} 公里的數字`],
    paceMinPerKm: [parsePace, Number.isNaN, '「配速」需為 1–60 分/公里，例如 6:30'],
    ascentM: [(v) => parseNumber(v, LIMITS.climbMax, true), Number.isNaN, `「上坡」需為 0–${LIMITS.climbMax} 的整數`],
    descentM: [(v) => parseNumber(v, LIMITS.climbMax, true), Number.isNaN, `「下坡」需為 0–${LIMITS.climbMax} 的整數`],
    start: [squash, (v) => v !== '' && !parseCoord(v), '「起點座標」看不懂，例如 22.76361, 121.0395'],
    end: [squash, (v) => v !== '' && !parseCoord(v), '「終點座標」看不懂，例如 22.76361, 121.0395'],
    mapUrl: [(v) => v.trim(), (v) => v !== '' && !isMapUrl(v), '「Google 地圖連結」請貼上 Google 地圖的分享連結（開頭通常是 https://maps.app.goo.gl/）'],
  };
  /** 收集改過的欄位；有錯誤時標示欄位並回傳 null。 */
  function collect() {
    const slots = [];
    for (const row of slotRows) {
      const out = { slot: row.slot.slot };
      for (const key of ['runner', 'car', 'paceMinPerKm']) {
        const input = row.inputs[key];
        if (!input) continue;
        clearError(input);
        const value = key === 'paceMinPerKm' ? parsePace(input.value) : input.value;
        if (Number.isNaN(value)) { showError(row.el, input, `棒位 ${row.slot.slot}${PARSE.paceMinPerKm[2]}。`); return null; }
        if (key === 'paceMinPerKm' && value === null && !admin) { showError(row.el, input, `棒位 ${row.slot.slot}${NO_BLANK_PACE}。`); return null; }
        // 配速以畫面上的「分:秒」比較，避免只因為小數位數不同就送出
        if (key === 'paceMinPerKm' ? formatPace(value) !== formatPace(row.slot[key]) : !same(value, row.slot[key])) out[key] = value;
      }
      if (row.overwrite?.checked) { out.runner = row.inputs.runner.value; out.overwrite = true; }
      if (Object.keys(out).length > 1) slots.push(out);
    }
    const legs = [];
    for (const row of rows) {
      const out = { leg: row.leg.leg };
      for (const [key, input] of Object.entries(row.inputs)) {
        clearError(input);
        if (input.disabled || input.value === row.before[key]) continue;
        const [parse, bad, message] = PARSE[key] || [(v) => v, () => false, ''];
        const value = parse(input.value);
        if (key === 'paceMinPerKm' && value === null && !admin) { showError(row.el, input, `第 ${row.leg.leg} 棒${NO_BLANK_PACE}。`); return null; }
        if (bad(value)) { showError(row.el, input, `第 ${row.leg.leg} 棒${message}。`); return null; }
        out[key] = value;
      }
      if (Object.keys(out).length > 1) legs.push(out);
    }
    return { slots, legs };
  }
  const conflict = h('div', { class: 'notice notice-error', hidden: true, role: 'alert' });
  async function save(button) {
    await withBusy(button, async () => {
      const patch = collect();
      if (!patch) return;
      const request = { version, ...patch };
      if (startInput && startInput.value !== toLocalInput(data.startTime)) request.startTime = fromLocalInput(startInput.value);
      const cars = Object.fromEntries(['A', 'B'].map((car) => [car, squash(carInputs[car].value)]).filter(([car, v]) => v !== data.cars[car]));
      if (Object.keys(cars).length) request.cars = cars;
      if (fixStarted.checked) request.fixStarted = true;
      try {
        await api('saveLegs', request);
      } catch (error) {
        if (error.code !== 'CONFLICT') { toast(errorText(error), 'error'); return; }
        conflict.hidden = false;
        conflict.replaceChildren(h('p', {}, CONFLICT_TEXT),
          h('button', { type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, onReload) }, '重新載入（放棄我的修改）'));
        conflict.scrollIntoView({ block: 'center' });
        return;
      }
      dirty = false;
      onDirty(false);
      toast('棒次表已儲存。', 'success');
      try { await store.loadLegs(); } catch (error) { toast(errorText(error), 'error'); }
      onClose();
    });
  }

  applyLocks();
  check();
  return h('div', { class: 'editor' },
    h('h2', { tabindex: -1 }, '編輯棒次表'),
    admin ? null : h('p', { class: 'muted' }, `你可以改區段、備註、車輛說明${rows.some((r) => r.inputs.paceMinPerKm) ? '，以及自己要跑的棒次的配速' : ''}；其他欄位由隊長修改。`),
    lockBox,
    startInput ? field('出發時間（台灣時間）', startInput) : null,
    h('div', { class: 'field-grid' }, field('A 車（駕駛與乘客）', carInputs.A), field('B 車（駕駛與乘客）', carInputs.B)),
    warning,
    slotRows.length ? h('h3', {}, admin ? '棒位（指派一次帶出三棒）' : '我的棒位') : null,
    slotRows.length && !admin ? h('p', { class: 'muted' }, '改這裡會套用到你的三棒；隊長個別指定的棒次不受影響。') : null,
    slotRows.length && isStarted(store, 1) ? h('p', { class: 'muted' }, '改棒位只會影響還沒開始的棒次；已開始的棒次請在下面單獨更正。') : null,
    slotRows.map((r) => r.el),
    h('h3', {}, '各棒'),
    h('p', { class: 'muted' }, admin ? '臨時換人請改單一棒的跑者。配速可填 6:30 或 6.5。' : '點開各棒編輯。配速可填 6:30 或 6.5。'),
    isMock ? h('button', {
      type: 'button', class: 'btn btn-ghost btn-small', onclick: async () => {
        const latest = await api('getLegs');
        await mockAs('admin', 'saveLegs', { version: latest.version, startTime: latest.startTime, legs: latest.legs });
        toast('示範：已模擬另一人儲存，接著按「儲存」會看到衝突。');
      },
    }, '示範：模擬他人同時修改') : null,
    h('div', { class: 'leg-edit-list' }, rows.map((r) => r.el)),
    conflict,
    h('div', { class: 'save-bar' },
      h('button', { type: 'button', class: 'btn', onclick: (e) => save(e.currentTarget) }, '儲存'),
      h('button', {
        type: 'button', class: 'btn btn-ghost', onclick: () => {
          if (dirty && !confirm('放棄尚未儲存的修改？')) return;
          onDirty(false);
          onClose();
        },
      }, '取消')));
}

// ======== 設定分頁（只有隊長）========
const FIELD_NAMES = {
  runner: '跑者', car: '車別', paceMinPerKm: '配速', section: '區段', note: '備註', distanceKm: '距離', ascentM: '上坡', descentM: '下坡',
  start: '起點座標', end: '終點座標', mapUrl: '地圖連結', startTime: '出發時間', captains: '車長', cars: '車輛說明', unlockRoute: '路段鎖定',
  round2: '第二輪係數', round3: '第三輪係數', night: '夜間係數', descent: '長下坡係數', descentMinM: '長下坡門檻（m）', cap: '係數上限',
  bufferMin: '交棒緩衝（分）', standbyMin: '待命提前（分）', mainScenario: '主要預估', finishLimitHours: '限時（小時）', finishCutoffAt: '終點關門',
  cutoffs: '中途關門', run: '場次', trackLog: '舊版打卡紀錄',
};
const logValue = (field, value) => {
  if (value === null || value === undefined || value === '') return '（空白）';
  if (field === 'paceMinPerKm' && num(value) !== null) return formatPace(value);
  if (/^\d{4}-\d\d-\d\dT/.test(value) && toMs(value) !== null) return dateClock(toMs(value));
  if (field === 'cutoffs') {
    try { return Object.entries(JSON.parse(value)).map(([n, at]) => `${relayName(Number(n))} ${dateClock(toMs(at))}`).join('、') || '（空白）'; } catch { /* 不是 JSON 就照原樣顯示 */ }
  }
  return field === 'mainScenario' ? { sheet: '試算表算法', conservative: '保守情境' }[value] || String(value) : String(value);
};

export function renderSettings(store, { onDirty }) {
  const { data } = store;
  const { version, config } = data;
  const track = store.track();
  const touch = () => onDirty(true);
  const section = (id, title, ...children) => h('section', { class: 'card', 'aria-labelledby': id }, h('h3', { id }, title), children);

  /** 送出設定；成功或版本衝突都會重新載入並重畫這個分頁。 */
  async function submit(patch, done) {
    let conflict = false;
    try {
      await api('saveLegs', { version, slots: [], ...patch });
    } catch (error) {
      if (error.code !== 'CONFLICT') { toast(errorText(error), 'error'); return; }
      conflict = true;
    }
    onDirty(false);
    await store.loadLegs({ silent: true }).catch((error) => toast(errorText(error), 'error'));
    // 重畫完才提示，使用者看到訊息時畫面已經是新的
    if (conflict) toast('資料剛被別人更新，已載入最新內容，請再確認一次。', 'error');
    else toast(done, 'success');
  }

  // ---- 試算表匯入 ----
  const diff = diffSeed(data.legs);
  const importBox = h('div');
  const show = (v) => (v === null || v === '' ? '空白' : String(v));
  function previewMissing() {
    const byLeg = new Map();
    diff.missing.forEach((item) => byLeg.set(item.leg, [...(byLeg.get(item.leg) || []), item]));
    importBox.replaceChildren(h('div', { class: 'preview' },
      h('p', {}, h('strong', {}, `將補上 ${byLeg.size} 棒、共 ${diff.missing.length} 個空白欄位`), '，已經有值的欄位不會改變：'),
      h('ul', { class: 'plain-list scroll-list', tabindex: 0, 'aria-label': '匯入預覽' }, [...byLeg].map(([leg, items]) => h('li', {}, `第 ${leg} 棒：${items.map((i) => `${i.label} ${i.seed}`).join('、')}`))),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, () => submit({ legs: toPatch(diff.missing.map((i) => ({ ...i, value: i.seed }))) }, `已補上 ${diff.missing.length} 個欄位。`)) }, '確認補上'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => importBox.replaceChildren() }, '取消'))));
  }
  function previewDifferent() {
    const items = diff.different.filter((i) => !i.noted);
    const boxes = items.map((item) => ({ item, input: h('input', { type: 'checkbox' }) }));
    importBox.replaceChildren(h('div', { class: 'preview' },
      h('p', {}, '勾選要用試算表的值覆蓋的欄位：'),
      h('div', { class: 'scroll-list', tabindex: 0, role: 'group', 'aria-label': '與試算表不同的欄位' }, boxes.map(({ item, input }) => h('label', { class: 'check-row' }, input,
        h('span', {}, `第 ${item.leg} 棒${item.label}：目前 ${show(item.current)}／試算表 ${item.seed}`)))),
      h('div', { class: 'btn-row' },
        h('button', {
          type: 'button', class: 'btn', onclick: (e) => {
            const picked = boxes.filter(({ input }) => input.checked).map(({ item }) => ({ ...item, value: item.seed }));
            if (!picked.length) { toast('請先勾選要覆蓋的欄位。', 'error'); return; }
            withBusy(e.currentTarget, () => submit({ legs: toPatch(picked) }, `已套用 ${picked.length} 個欄位。`));
          },
        }, '覆蓋勾選的欄位'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => importBox.replaceChildren() }, '取消'))));
  }
  const noted = diff.different.filter((i) => i.noted);
  const plainDiff = diff.different.filter((i) => !i.noted);
  const locked = !routeOpen(store);
  const importing = section('h-import', '試算表路線資料',
    diff.missing.length ? h('p', {}, `試算表資料尚未匯入：還有 ${diff.missing.length} 個空白欄位（${[...new Set(diff.missing.map((i) => i.label))].join('、')}）。`)
      : h('p', {}, '距離、坡度、座標、連結都已經有值。'),
    noted.map((i) => h('div', { class: 'notice notice-warn' },
      h('p', {}, `第 ${i.leg} 棒的文字寫爬升 ${i.current} m，試算表是 ${i.seed} m${num(data.legs[i.leg - 1].ascentM) === null ? '（目前空白）' : ''}。請確認要用哪一個。`),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', disabled: locked, onclick: (e) => withBusy(e.currentTarget, () => submit({ legs: [{ leg: i.leg, ascentM: i.current }] }, `第 ${i.leg} 棒上坡已改為 ${i.current} m。`)) }, `改用 ${i.current}`))),
    plainDiff.length ? h('p', {}, `有 ${plainDiff.length} 個欄位和試算表不同：${plainDiff.slice(0, 4).map((i) => `第 ${i.leg} 棒${i.label} ${show(i.current)}（試算表 ${i.seed}）`).join('、')}${plainDiff.length > 4 ? '…' : ''}`) : null,
    locked ? h('p', { class: 'muted' }, '比賽已開始，請先在「編輯棒次表」解鎖路段資料。') : null,
    h('div', { class: 'btn-row' },
      diff.missing.length ? h('button', { type: 'button', class: 'btn', disabled: locked, onclick: previewMissing }, '補上缺的欄位') : null,
      plainDiff.length ? h('button', { type: 'button', class: 'btn btn-ghost', disabled: locked, onclick: previewDifferent }, '套用試算表預設值') : null),
    importBox);

  // ---- 車長 ----
  const captainInputs = Object.fromEntries(['A', 'B'].map((car) => [car, [0, 1].map((i) => select({ onchange: touch },
    [['', '未指定'], ...[...new Set([...data.runners, ...data.captains[car]])].map((n) => [n, n])], data.captains[car][i] || ''))]));
  const captains = section('h-captains', '車長',
    h('p', { class: 'muted' }, '所有隊員都能按交棒、補記延誤、勾選到場。車長另外可以套用建議配速，交棒紀錄也會標上他的車；每車最多兩位，可以不指定。'),
    ['A', 'B'].map((car) => h('div', { class: 'field-grid' }, captainInputs[car].map((el, i) => h('label', { class: 'field' }, `${car} 車車長 ${i + 1}`, el)))),
    h('button', {
      type: 'button', class: 'btn', onclick: (e) => {
        const [a, b] = ['A', 'B'].map((car) => [...new Set(captainInputs[car].map((el) => el.value).filter(Boolean))]);
        const both = a.find((name) => b.includes(name));
        if (both) { toast(`${both} 不可同時擔任兩台車的車長。`, 'error'); return; }
        withBusy(e.currentTarget, () => submit({ captains: { A: a, B: b } }, '已更新車長。'));
      },
    }, '更新車長'));

  // ---- 係數 ----
  const mainScenario = select({ onchange: touch }, [['sheet', '試算表算法'], ['conservative', '保守情境']], config.mainScenario);
  const numberKeys = ['round2', 'round3', 'night', 'descent', 'descentMinM', 'cap', 'bufferMin', 'standbyMin'];
  const numbers = Object.fromEntries([...numberKeys, 'finishLimitHours'].map((key) => [key, h('input', { type: 'text', inputmode: 'decimal', value: String(config[key]), oninput: touch })]));
  function readNumbers(keys) {
    const out = {};
    for (const key of keys) {
      const [min, max] = CONFIG_RANGE[key];
      const value = numbers[key].value.trim() === '' ? NaN : Number(numbers[key].value);
      const bad = !(value >= min && value <= max);
      numbers[key].removeAttribute('aria-invalid');
      if (bad) { numbers[key].setAttribute('aria-invalid', 'true'); numbers[key].focus(); toast(`「${FIELD_NAMES[key]}」需為 ${min}–${max}。`, 'error'); return null; }
      if (value !== config[key]) out[key] = value;
    }
    return out;
  }
  const factors = section('h-factors', '預估係數',
    h('p', { class: 'muted' }, '只影響「保守情境」；「試算表算法」固定不加係數。待命提前分鐘兩種都適用。'),
    h('label', { class: 'field' }, '主要預估', mainScenario),
    h('div', { class: 'field-grid' }, numberKeys.map((key) => h('label', { class: 'field' }, FIELD_NAMES[key], numbers[key]))),
    h('button', {
      type: 'button', class: 'btn', onclick: (e) => {
        const next = readNumbers(numberKeys);
        if (!next) return;
        if (mainScenario.value !== config.mainScenario) next.mainScenario = mainScenario.value;
        withBusy(e.currentTarget, () => submit({ config: next }, '已更新係數。'));
      },
    }, '更新係數'));

  // ---- 關門 ----
  const finishAt = h('input', { type: 'datetime-local', value: toLocalInput(config.finishCutoffAt), oninput: touch });
  const stops = Array.from({ length: LEGS - 1 }, (_, i) => ({ n: i + 1, input: h('input', { type: 'datetime-local', value: toLocalInput(config.cutoffs[i + 1]), oninput: touch }) }));
  const cutoffs = section('h-cutoffs', '關門時間',
    h('p', { class: 'muted' }, '終點以大會公布的時間為準；留空時才用「起跑後限時」計算。'),
    h('div', { class: 'field-grid' }, h('label', { class: 'field' }, '終點關門（台灣時間）', finishAt), h('label', { class: 'field' }, '起跑後限時（小時）', numbers.finishLimitHours)),
    h('details', {}, h('summary', {}, `中途關門時間（已填 ${Object.keys(config.cutoffs).length} 站）`),
      h('div', { class: 'field-grid' }, stops.map(({ n, input }) => h('label', { class: 'field' }, relayName(n), input)))),
    h('button', {
      type: 'button', class: 'btn', onclick: (e) => {
        const next = readNumbers(['finishLimitHours']);
        if (!next) return;
        if (finishAt.value !== toLocalInput(config.finishCutoffAt)) next.finishCutoffAt = fromLocalInput(finishAt.value);
        const list = Object.fromEntries(stops.filter(({ input }) => input.value)
          .map(({ n, input }) => [n, input.value === toLocalInput(config.cutoffs[n]) ? config.cutoffs[n] : fromLocalInput(input.value)]));
        if (JSON.stringify(list) !== JSON.stringify(config.cutoffs)) next.cutoffs = list;
        withBusy(e.currentTarget, () => submit({ config: next }, '已更新關門時間。'));
      },
    }, '更新關門時間'));

  // ---- 交接更正與清除 ----
  const which = select({}, (track?.handoffs || []).map((x) => [String(x.count), `${handoffName(x.count)}（${dateClock(toMs(x.at), { seconds: true })}）`]), String(track?.handoffs.slice(-1)[0]?.count ?? ''));
  const fixAt = h('input', { type: 'datetime-local', step: 1, value: toLocalInput(track?.handoffs.slice(-1)[0]?.at, true) });
  which.addEventListener('change', () => { fixAt.value = toLocalInput(track.handoffs.find((x) => x.count === Number(which.value))?.at, true); });
  const word = h('input', { type: 'text', maxlength: 10, autocomplete: 'off' });
  const records = section('h-records', '交棒紀錄',
    track?.handoffs.length ? h('details', {}, h('summary', {}, '更正某一次的交接時間'),
      h('label', { class: 'field' }, '哪一次交接', which), h('label', { class: 'field' }, '正確時間（台灣時間）', fixAt),
      h('button', {
        type: 'button', class: 'btn btn-ghost', onclick: () => {
          const at = fromLocalInput(fixAt.value);
          if (!at) { toast('請先選擇時間。', 'error'); return; }
          if (!confirmFix(store, Number(which.value), at)) return;
          store.send('fix', Number(which.value), { at: new Date(at).toISOString() });
          toast('已更正交接時間，原紀錄保留在試算表。', 'success');
        },
      }, '更正時間')) : h('p', { class: 'muted' }, '目前沒有交棒紀錄。'),
    h('details', {}, h('summary', {}, '清除預演紀錄'),
      h('p', {}, '開始新的場次，目前的交棒進度會歸零。舊紀錄仍留在試算表，但不再計入。比賽當天請勿使用。'),
      h('label', { class: 'field' }, '請輸入「清除」兩個字確認', word),
      h('button', {
        type: 'button', class: 'btn btn-danger', onclick: (e) => {
          if (word.value.trim() !== '清除') { toast('請輸入「清除」兩個字。', 'error'); word.focus(); return; }
          withBusy(e.currentTarget, async () => {
            try {
              const next = await api('resetTrack', { confirm: '清除' });
              store.applyTrack({ handoffs: [], missing: [], conflicts: [], ready: {}, plan: null, ...next });
              toast('已清除預演紀錄。', 'success');
              onDirty(false);
              await store.loadTrack();
            } catch (error) { toast(errorText(error), 'error'); }
          });
        },
      }, '清除預演紀錄')));

  // ---- 修改紀錄 ----
  const logBox = h('div');
  const history = section('h-history', '修改紀錄',
    h('button', {
      type: 'button', class: 'btn btn-ghost', onclick: (e) => withBusy(e.currentTarget, async () => {
        try {
          const { entries } = await api('listRelayLog', { limit: 100 });
          logBox.replaceChildren(entries.length ? h('ul', { class: 'plain-list scroll-list', tabindex: 0, 'aria-label': '修改紀錄' }, entries.map((x) => h('li', {},
            h('span', { class: 'muted' }, `${dateClock(toMs(x.at))} ${x.by || '未知'}`), h('br'),
            `${x.target}「${FIELD_NAMES[x.field] || x.field}」：${logValue(x.field, x.oldValue)} → ${logValue(x.field, x.newValue)}`)))
            : h('p', { class: 'muted' }, '還沒有修改紀錄。'));
        } catch (error) { toast(errorText(error), 'error'); }
      }),
    }, '載入最近 100 筆'), logBox);

  const demo = isMock ? section('h-demo', '示範工具',
    h('p', { class: 'muted' }, '只在示範模式出現：模擬 B 車車長對目前這次交接回報不同的時間。'),
    h('button', {
      type: 'button', class: 'btn btn-ghost', onclick: async () => {
        const last = store.track().handoffs.slice(-1)[0];
        if (!last) { toast('請先按一次交棒。', 'error'); return; }
        const deviceAt = new Date(Date.parse(last.at) - 180000).toISOString();
        await mockAs('captainb', 'checkIn', { eventId: `demo-${Date.now()}`, run: store.track().run, kind: 'handoff', count: last.count, deviceAt, sentAt: new Date().toISOString() });
        await store.loadTrack();
      },
    }, '示範：另一車回報早 3 分鐘')) : null;

  return h('div', {}, h('h2', { id: 'h-settings' }, '設定'), clean([importing, captains, factors, cutoffs, records, history, demo]));
}
