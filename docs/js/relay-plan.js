// 總覽：情境切換、全隊合計、關門檢查、負荷檢查、校準建議、10 個棒位。
import { api, errorText } from './api.js';
import { h, toast, withBusy } from './ui.js';
import { bufferText, relayName, clean } from './track.js';
import { SEED_SLOTS, starsText } from './relay-seed.js';
import {
  LEGS, slotSummary, loadChecks, cutoffReport, finishCutoff, calibrations, secToPace, paceSec, formatPace, parsePace,
  dateRange, dateClock, span, hms, round1, round2, eqOf, eqFatigueOf, num,
} from './relay-calc.js';

/** 負荷檢查的文字說明。 */
export function checkText(item) {
  switch (item.type) {
    case 'consecutive': return `同一人不得連續跑兩棒：第 ${item.from}、${item.to} 棒（${item.runner}）。`;
    case 'rest': return `${item.runner} 第 ${item.from} 棒到第 ${item.to} 棒只休息 ${span(item.ms)}，少於 2 小時。`;
    case 'load': return `${item.runner} 的總等效里程 ${round2(item.eq)} km，是全隊平均的 ${item.ratio.toFixed(2)} 倍。`;
    case 'driver': return `${item.runner} 是 ${item.car} 車唯一的駕駛，又跑爬升或下坡 ${item.climb} m 的第 ${item.leg} 棒，跑完請先換人開車。`;
    default: return `無法判讀 ${item.car} 車的駕駛，未檢查駕駛疲勞（車輛說明請寫成「駕駛 暱稱；乘客 …」）。`;
  }
}
export const isWarning = (item) => item.type !== 'driver-unknown';

const paceText = (pace) => (num(pace) === null ? '未填' : `${formatPace(pace)} /km`);

export function renderPlan(store) {
  const view = store.view();
  const { data } = store;
  const { legs, startTime } = data;
  const { track, config } = view;
  const canSave = store.v2 && store.fresh && !store.practice;

  // ---- 情境 ----
  const scenarios = h('fieldset', { class: 'segmented' }, h('legend', {}, '預估方式'),
    [['sheet', '試算表算法'], ['conservative', '保守情境']].map(([value, label]) => h('label', {},
      h('input', { type: 'radio', name: 'scenario', value, checked: view.scenario === value, 'data-focus': `scenario-${value}`, onchange: () => store.scenario(value) }),
      h('span', {}, label))));
  const scenarioNote = view.scenario === 'sheet'
    ? '試算表算法：等效里程（距離＋上坡÷100）× 配速，不加任何係數。'
    : `保守情境：第二輪 ×${config.round2}、第三輪 ×${config.round3}、夜間 ×${config.night}、下坡 ${config.descentMinM} m 以上 ×${config.descent}，合計最多 ×${config.cap}，每次交棒加 ${config.bufferMin} 分。`;

  // ---- 全隊合計 ----
  const sum = (pick) => legs.reduce((total, leg) => total + (pick(leg) ?? 0), 0);
  const blanks = legs.filter((l) => num(l.distanceKm) === null || num(l.paceMinPerKm) === null).length;
  const facts = [
    ['全程', `${round1(sum((l) => num(l.distanceKm)))} km`],
    ['上坡／下坡', `${sum((l) => num(l.ascentM))} m／${sum((l) => num(l.descentM))} m`],
    ['等效里程', `${round2(sum(eqOf))} km（含下坡疲勞 ${round2(sum(eqFatigueOf))} km）`],
    ['預計抵達終點', view.main.finish === null ? '資料不足，無法推算' : `${dateClock(view.main.finish)}（總時間 ${hms(view.main.total)}）`],
    ['抵達區間', dateRange(view.sheet.finish, view.conservative.finish)],
    ['夜跑', `${view.main.nightLegs} 棒`],
  ];

  // ---- 關門 ----
  const cutoff = finishCutoff(startTime, config);
  const reports = [['試算表算法', cutoffReport(view.sheet, startTime, config)], ['保守情境', cutoffReport(view.conservative, startTime, config)]];
  const late = new Set(reports[1][1].points.filter((p) => p.buffer !== null && p.buffer < 0).map((p) => p.count));
  const cutoffs = h('section', { class: 'card', 'aria-labelledby': 'h-cutoff' },
    h('h3', { id: 'h-cutoff' }, '關門檢查'),
    h('p', {}, `終點關門：${cutoff.at === null ? '尚未設定' : dateClock(cutoff.at)}${cutoff.byClock === null && cutoff.at !== null ? `（依 ${config.finishLimitHours} 小時限時）` : '（大會公布）'}`),
    cutoff.limitEarlier ? h('p', { class: 'muted' }, `依 ${config.finishLimitHours} 小時限時計算為 ${dateClock(cutoff.byLimit)}，請留意。`) : null,
    h('ul', { class: 'plain-list' }, reports.map(([label, { min }]) => h('li', { class: min && min.buffer < 0 ? 'danger' : null },
      min ? `${label}：緩衝最小的是${relayName(min.count)}，${bufferText(min.buffer)}（${hms(min.buffer)}）` : `${label}：資料不足，無法計算`))),
    late.size ? h('p', { class: 'danger', role: 'alert' }, `保守情境下會超過關門時間：${[...late].map(relayName).join('、')}。`) : null,
    reports[0][1].points.length > 1 ? h('details', {}, h('summary', {}, `全部 ${reports[0][1].points.length} 站的緩衝`),
      h('ul', { class: 'plain-list' }, reports[0][1].points.map((p, i) => h('li', { class: late.has(p.count) ? 'danger' : null },
        `${relayName(p.count)} ${dateClock(p.cutoff)}：${bufferText(p.buffer)}；保守${bufferText(reports[1][1].points[i].buffer)}`)))) : null,
    reports[0][1].points.every((p) => p.count === LEGS) ? h('p', { class: 'muted' }, '中途關門時間大會尚未公布；公布後由隊長在「設定」填入。') : null);

  // ---- 負荷 ----
  const checks = loadChecks({ legs, sheet: view.sheet, conservative: view.conservative, cars: data.cars });
  const warnings = checks.filter(isWarning);
  const loads = h('section', { class: 'card', 'aria-labelledby': 'h-load' },
    h('h3', { id: 'h-load' }, '負荷檢查'),
    warnings.length ? h('ul', { class: 'warn-list' }, warnings.map((c) => h('li', {}, checkText(c)))) : h('p', {}, '沒有需要注意的項目。'),
    checks.filter((c) => !isWarning(c)).map((c) => h('p', { class: 'muted' }, checkText(c))));

  // ---- 校準 ----
  const suggestions = track.current > 1 ? calibrations({ legs, handoffs: track.handoffs, conflicts: track.conflicts }) : [];
  const canApply = canSave && (data.perms.admin || data.perms.captain);
  const apply = (item, button) => withBusy(button, async () => {
    const pace = secToPace(item.suggested);
    const list = item.targets.map((t) => `第 ${t.leg} 棒`).join('、');
    if (!confirm(`把 ${item.runner} 後面的 ${list} 配速改成 ${formatPace(pace)} /km？`)) return;
    try {
      await api('applyCalibration', { runner: item.runner, afterLeg: item.afterLeg, paceMinPerKm: pace, expected: item.targets });
      toast('已套用建議配速。', 'success');
    } catch (error) {
      toast(errorText(error), 'error');
    }
    await store.loadLegs({ silent: true }).catch(() => {});
  });
  const calibration = suggestions.length ? h('section', { class: 'card', id: 'calibration', 'aria-labelledby': 'h-calibration' },
    h('h3', { id: 'h-calibration' }, '配速校準建議'),
    h('p', { class: 'muted' }, '原設定與實測各占一半，已扣除非跑步延誤。確認後才會套用到還沒開始的棒次。'),
    suggestions.map((item) => h('div', { class: 'suggestion' },
      h('p', {}, h('strong', {}, item.runner), `：第 ${item.afterLeg} 棒實測 ${formatPace(item.measured / 60)}，原設定 ${formatPace(item.paceSec / 60)}，建議改為 ${formatPace(item.suggested / 60)} /km（第 ${item.targets.map((t) => t.leg).join('、')} 棒）`),
      canApply ? h('button', { type: 'button', class: 'btn', onclick: (e) => apply(item, e.currentTarget) }, `套用 ${formatPace(item.suggested / 60)}`) : null)),
    canApply || store.practice ? null : h('p', { class: 'muted' }, '由隊長或車長確認後套用。')) : null;

  // ---- 棒位 ----
  function paceForm(slot) {
    const input = h('input', { type: 'text', inputmode: 'text', value: formatPace(slot.paceMinPerKm), placeholder: '6:30', maxlength: 5, 'aria-label': `棒位 ${slot.slot} 的配速（分:秒 /km）` });
    return h('details', { class: 'pace-edit' }, h('summary', {}, '修改這個棒位的配速'),
      h('div', { class: 'inline-form' }, h('label', { class: 'field' }, '配速（分:秒 /km）', input),
        h('button', {
          type: 'button', class: 'btn', onclick: (e) => withBusy(e.currentTarget, async () => {
            const pace = parsePace(input.value);
            if (pace === null || Number.isNaN(pace)) { toast('「配速」需為 1–60 分/公里，例如 6:30。', 'error'); input.focus(); return; }
            try {
              await api('setPace', { slot: slot.slot, paceMinPerKm: pace, expected: slot.paceMinPerKm });
              toast('已更新配速。', 'success');
              document.activeElement?.blur();
            } catch (error) {
              toast(errorText(error), 'error');
              if (error.code !== 'CONFLICT') return;
            }
            await store.loadLegs({ silent: true }).catch(() => {});
          }),
        }, '更新配速')),
      h('p', { class: 'muted' }, '會套用到這個棒位還沒開始的棒次；隊長個別指定的棒次不受影響。'));
  }
  const cards = data.slots.map((slot) => {
    const s = slotSummary(slot.slot, legs, view);
    const seed = SEED_SLOTS.find((x) => x.slot === slot.slot);
    const swaps = s.legs.filter((n) => slot.runner && legs[n - 1].runner !== slot.runner);
    const editable = canSave && (data.perms.admin || data.perms.slots.includes(slot.slot));
    const cell = (label, value) => h('div', { class: 'fact' }, h('dt', {}, label), h('dd', {}, value));
    return h('li', { class: slot.runner && slot.runner === store.me.nickname ? 'card slot-card mine' : 'card slot-card', 'data-slot': slot.slot },
      h('h4', {}, h('span', { class: 'slot-code' }, slot.slot), `${slot.runner || '尚未指派'}${slot.car ? `（${slot.car} 車）` : ''}`),
      h('p', { class: 'muted' }, h('span', { role: 'img', 'aria-label': `難度 ${seed.stars} 顆星` }, starsText(seed.stars)), ` ${seed.grade}`),
      h('dl', { class: 'track-facts' },
        cell('棒次', s.legs.join('、')), cell('配速', paceText(slot.paceMinPerKm)),
        cell('距離', s.distanceKm === null ? '—' : `${round1(s.distanceKm)} km`), cell('上坡／下坡', `${s.ascentM}／${s.descentM} m`),
        cell('等效', s.eq === null ? '—' : `${round2(s.eq)} km`), cell('含下坡疲勞', s.eqFatigue === null ? '—' : `${round2(s.eqFatigue)} km`),
        cell('預估跑步', hms(s.runMs)), cell('夜跑', `${s.nightLegs} 棒`), cell('最短休息', span(s.minRestMs))),
      swaps.length ? h('p', { class: 'swap' }, swaps.map((n) => `第 ${n} 棒改由 ${legs[n - 1].runner || '未定'} 跑`).join('；')) : null,
      editable ? paceForm(slot) : null);
  });

  return h('div', {},
    h('h2', { id: 'h-plan' }, '總覽'),
    scenarios, h('p', { class: 'muted' }, scenarioNote),
    calibration,
    h('section', { class: 'card', 'aria-labelledby': 'h-total' }, h('h3', { id: 'h-total' }, '全隊合計'),
      h('dl', { class: 'track-facts' }, facts.map(([k, v]) => h('div', { class: 'fact' }, h('dt', {}, k), h('dd', {}, v)))),
      blanks ? h('p', { class: 'muted' }, `還有 ${blanks} 棒缺距離或配速，合計不完整。`) : null),
    cutoffs, loads,
    h('h3', {}, '10 個棒位'),
    h('ul', { class: 'slot-list' }, clean(cards)));
}
