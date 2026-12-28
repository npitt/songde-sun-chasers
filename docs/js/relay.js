// 棒次表：檢視、預估時間、編輯與版本衝突處理。
import { api, errorText } from './api.js';
import { initPage, gate, hasRole } from './auth.js';
import { isMock } from './session.js';
import { h, select, toast, withBusy, formatDateTime } from './ui.js';

initPage();

const CAR_OPTIONS = [['', '未定'], ['A', 'A 車'], ['B', 'B 車']];
const toNumber = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

function formatPace(pace) {
  if (pace === null || pace === undefined || pace === '') return '';
  const total = Math.round(Number(pace) * 60);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
// 範圍與後端相同
const LIMITS = { paceMin: 1, paceMax: 60, distanceMin: 0, distanceMax: 300, section: 200, note: 200, carInfo: 200 };
/** 接受「6:30」或「6.5」；空白為 null，格式錯誤或超出範圍為 NaN。 */
function parsePace(text) {
  const value = text.trim().replace('：', ':');
  if (!value) return null;
  const match = value.match(/^(\d{1,2}):([0-5]\d)$/);
  const pace = match ? Number(match[1]) + Number(match[2]) / 60 : Number(value);
  return pace >= LIMITS.paceMin && pace <= LIMITS.paceMax ? Math.round(pace * 1000) / 1000 : NaN;
}
function parseDistance(text) {
  const value = text.trim();
  if (!value) return null;
  const n = Number(value);
  return n >= LIMITS.distanceMin && n <= LIMITS.distanceMax ? n : NaN;
}
// datetime-local 一律視為台灣時間
const toLocalInput = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isNaN(t) ? '' : new Date(t + 8 * 3600e3).toISOString().slice(0, 16);
};
const fromLocalInput = (value) => (value ? `${value}:00+08:00` : null);

/** 依棒次順序累加；缺資料之後一律未知。 */
function estimate(startTime, legs) {
  let clock = Date.parse(startTime ?? '');
  if (Number.isNaN(clock)) clock = null;
  return legs.map((leg) => {
    const start = clock;
    const distance = toNumber(leg.distanceKm);
    const pace = toNumber(leg.paceMinPerKm);
    clock = start !== null && distance !== null && pace !== null ? start + distance * pace * 60000 : null;
    return { start, end: clock };
  });
}
const timeText = (ms) => (ms === null ? '—' : formatDateTime(new Date(ms).toISOString()));

function normalize(data) {
  const byLeg = new Map((data.legs || []).map((l) => [Number(l.leg), l]));
  const legs = Array.from({ length: 30 }, (_, i) => ({
    section: '', distanceKm: null, runner: '', car: '', paceMinPerKm: null, note: '', ...byLeg.get(i + 1), leg: i + 1,
  }));
  const cars = { A: data.cars?.A || '', B: data.cars?.B || '' };
  return { version: data.version, startTime: data.startTime, legs, runners: data.runners || [], cars };
}

gate(document.getElementById('app'), 'guest', async (me, root) => {
  let data = normalize(await api('getLegs'));
  let filter = '';
  let dirty = false;

  window.addEventListener('beforeunload', (event) => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  });

  async function reload() {
    data = normalize(await api('getLegs'));
    dirty = false;
    renderView();
  }

  function renderView() {
    const times = estimate(data.startTime, data.legs);
    const names = [...new Set([...data.runners, ...data.legs.map((l) => l.runner)].filter(Boolean))];
    const picker = select({ id: 'runner-filter' }, [
      ['', '全部棒次'],
      ...(me.nickname ? [[me.nickname, `我的棒次（${me.nickname}）`]] : []),
      ...names.filter((n) => n !== me.nickname).map((n) => [n, n]),
    ], filter);
    const body = h('tbody');
    const summary = h('p', { class: 'muted', role: 'status' });
    const fill = () => {
      const rows = data.legs.map((leg, i) => [leg, times[i]]).filter(([leg]) => !filter || leg.runner === filter);
      const km = rows.reduce((sum, [leg]) => sum + (toNumber(leg.distanceKm) || 0), 0);
      summary.textContent = rows.length
        ? `共 ${rows.length} 棒，已填距離合計 ${Math.round(km * 10) / 10} km`
        : '目前沒有排到棒次。';
      body.replaceChildren(...rows.map(([leg, time]) => {
        const cell = (label, value, cls) => h('td', { 'data-label': label, class: cls }, value);
        const distance = toNumber(leg.distanceKm);
        return h('tr', { class: me.nickname && leg.runner === me.nickname ? 'mine' : null },
          h('th', { scope: 'row' }, `第 ${leg.leg} 棒`),
          cell('區段', leg.section || '—', 'wide'),
          cell('距離', distance === null ? '—' : `${distance} km`),
          cell('跑者', leg.runner || '—'),
          cell('車別', leg.car ? `${leg.car} 車` : '—'),
          cell('配速', leg.paceMinPerKm === null ? '—' : `${formatPace(leg.paceMinPerKm)} /km`),
          cell('預估起跑', timeText(time.start)),
          cell('預估交棒', timeText(time.end)),
          cell('備註', leg.note || '—', leg.note ? 'wide' : 'wide empty'));
      }));
    };
    picker.addEventListener('change', () => { filter = picker.value; fill(); });
    fill();
    root.replaceChildren(
      h('div', { class: 'toolbar' },
        h('label', { class: 'field' }, '篩選跑者', picker),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: (e) => withBusy(e.currentTarget, () => reload().then(() => toast('已更新棒次表。')).catch((err) => toast(errorText(err), 'error'))) }, '重新整理'),
        hasRole(me, 'member') && h('button', { type: 'button', class: 'btn', onclick: renderEdit }, '編輯棒次表')),
      // replaceChildren 會把 false 印成文字，所以不成立時給空字串
      !me.nickname ? h('div', { class: 'notice notice-warn nickname-hint' },
        hasRole(me, 'admin')
          ? h('p', {}, '尚未設定暱稱，請到', h('a', { href: './admin.html' }, '管理頁'), '設定。')
          : h('p', {}, '尚未設定暱稱，請聯絡隊長設定。')) : '',
      data.cars.A || data.cars.B ? h('section', { class: 'card car-info', 'aria-labelledby': 'h-cars' },
        h('h2', { id: 'h-cars' }, '車輛分配'),
        h('dl', {}, ['A', 'B'].flatMap((car) => [h('dt', {}, `${car} 車`), h('dd', {}, data.cars[car] || '尚未填寫')]))) : '',
      h('p', {}, `出發時間：${data.startTime ? formatDateTime(data.startTime) : '尚未設定'}（台灣時間；時間為依距離與配速的推算）`),
      summary,
      h('div', { class: 'table-wrap' }, h('table', { class: 'legs' },
        h('thead', {}, h('tr', {}, ['棒次', '區段', '距離', '跑者', '車別', '配速', '預估起跑', '預估交棒', '備註']
          .map((t) => h('th', { scope: 'col' }, t)))),
        body)));
  }

  function renderEdit() {
    const startInput = h('input', { type: 'datetime-local', value: toLocalInput(data.startTime) });
    const carInputs = {
      A: h('input', { type: 'text', maxlength: LIMITS.carInfo, value: data.cars.A, placeholder: '例如：駕駛 阿明；乘客 小華、阿德…' }),
      B: h('input', { type: 'text', maxlength: LIMITS.carInfo, value: data.cars.B, placeholder: '例如：駕駛 阿明；乘客 小華、阿德…' }),
    };
    Object.values(carInputs).forEach((input) => input.addEventListener('input', () => { dirty = true; }));
    const warning = h('div', { class: 'notice notice-warn', hidden: true, role: 'status' });
    const conflict = h('div', { class: 'notice notice-error', hidden: true, role: 'alert' });
    const rows = data.legs.map((leg) => {
      const runnerNames = [...new Set([...data.runners, leg.runner].filter(Boolean))];
      const inputs = {
        section: h('input', { type: 'text', maxlength: LIMITS.section, value: leg.section }),
        distanceKm: h('input', { type: 'text', inputmode: 'decimal', value: leg.distanceKm ?? '' }),
        runner: select({}, [['', '未定'], ...runnerNames.map((n) => [n, n])], leg.runner),
        car: select({}, CAR_OPTIONS, leg.car),
        paceMinPerKm: h('input', { type: 'text', placeholder: '6:30', value: formatPace(leg.paceMinPerKm) }),
        note: h('input', { type: 'text', maxlength: LIMITS.note, value: leg.note }),
      };
      const title = h('summary');
      const retitle = () => {
        title.textContent = `第 ${leg.leg} 棒・${inputs.runner.value || '未定'}・${inputs.distanceKm.value ? `${inputs.distanceKm.value} km` : '距離未填'}`;
      };
      retitle();
      const field = (label, control) => h('label', { class: 'field' }, label, control);
      const el = h('details', { class: 'leg-edit', 'data-leg': leg.leg },
        title,
        h('div', { class: 'field-grid' },
          field('區段', inputs.section), field('距離（km）', inputs.distanceKm), field('跑者', inputs.runner),
          field('車別', inputs.car), field('配速（分:秒 /km）', inputs.paceMinPerKm), field('備註', inputs.note)));
      el.addEventListener('input', (e) => { dirty = true; clearError(e.target); retitle(); checkRunners(); });
      el.addEventListener('change', () => { dirty = true; retitle(); checkRunners(); });
      return { leg, el, inputs };
    });
    function checkRunners() {
      const pairs = [];
      for (let i = 1; i < rows.length; i += 1) {
        const runner = rows[i].inputs.runner.value;
        if (runner && runner === rows[i - 1].inputs.runner.value) pairs.push(`第 ${i}、${i + 1} 棒（${runner}）`);
      }
      warning.hidden = !pairs.length;
      warning.textContent = pairs.length ? `提醒：同一人不得連續跑兩棒，請檢查 ${pairs.join('、')}。` : '';
    }
    startInput.addEventListener('input', () => { dirty = true; });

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

    function collect() {
      rows.forEach(({ inputs }) => Object.values(inputs).forEach(clearError));
      const legs = [];
      for (const { leg, el, inputs } of rows) {
        const distanceKm = parseDistance(inputs.distanceKm.value);
        const paceMinPerKm = parsePace(inputs.paceMinPerKm.value);
        const section = inputs.section.value.trim();
        const note = inputs.note.value.trim();
        const problem = [
          [section.length > LIMITS.section, inputs.section, `「區段」最多 ${LIMITS.section} 字`],
          [Number.isNaN(distanceKm), inputs.distanceKm, `「距離」需為 ${LIMITS.distanceMin}–${LIMITS.distanceMax} 公里的數字`],
          [Number.isNaN(paceMinPerKm), inputs.paceMinPerKm, `「配速」需為 ${LIMITS.paceMin}–${LIMITS.paceMax} 分/公里，例如 6:30`],
          [note.length > LIMITS.note, inputs.note, `「備註」最多 ${LIMITS.note} 字`],
        ].find(([bad]) => bad);
        if (problem) {
          showError(el, problem[1], `第 ${leg.leg} 棒${problem[2]}。`);
          return null;
        }
        legs.push({
          leg: leg.leg, section, distanceKm, runner: inputs.runner.value, car: inputs.car.value, paceMinPerKm, note,
        });
      }
      return legs;
    }

    async function save(event) {
      await withBusy(event.currentTarget, async () => {
        const legs = collect();
        if (!legs) return;
        const startTime = fromLocalInput(startInput.value);
        try {
          const cars = { A: carInputs.A.value.replace(/\s+/g, ' ').trim(), B: carInputs.B.value.replace(/\s+/g, ' ').trim() };
          await api('saveLegs', { version: data.version, startTime, legs, cars });
        } catch (error) {
          if (error.code !== 'CONFLICT') { toast(errorText(error), 'error'); return; }
          conflict.hidden = false;
          conflict.replaceChildren(
            h('p', {}, '其他人已經更新棒次表，你的修改尚未儲存。請重新載入最新版本後再修改（可先記下你改的內容）。'),
            h('button', {
              type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, () => reload().catch((err) => toast(errorText(err), 'error'))),
            }, '重新載入（放棄我的修改）'));
          conflict.scrollIntoView({ block: 'center' });
          return;
        }
        dirty = false;
        toast('棒次表已儲存。', 'success');
        try { await reload(); } catch (error) { toast(errorText(error), 'error'); }
      });
    }

    function cancel() {
      if (dirty && !confirm('放棄尚未儲存的修改？')) return;
      dirty = false;
      renderView();
    }

    checkRunners();
    root.replaceChildren(
      h('h2', {}, '編輯棒次表'),
      h('label', { class: 'field' }, '出發時間（台灣時間）', startInput),
      h('div', { class: 'field-grid' },
        h('label', { class: 'field' }, 'A 車（駕駛與乘客）', carInputs.A),
        h('label', { class: 'field' }, 'B 車（駕駛與乘客）', carInputs.B)),
      warning,
      h('p', { class: 'muted' }, '點開各棒編輯。配速可填 6:30 或 6.5。'),
      isMock ? h('button', {
        type: 'button', class: 'btn btn-ghost btn-small', onclick: async () => {
          const latest = await api('getLegs');
          await api('saveLegs', { version: latest.version, startTime: latest.startTime, legs: latest.legs });
          toast('示範：已模擬另一人儲存，接著按「儲存」會看到衝突。');
        },
      }, '示範：模擬他人同時修改') : '',
      h('div', { class: 'leg-edit-list' }, rows.map((r) => r.el)),
      conflict,
      h('div', { class: 'save-bar' },
        h('button', { type: 'button', class: 'btn', onclick: save }, '儲存'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: cancel }, '取消')));
    window.scrollTo(0, 0);
  }

  renderView();
});
