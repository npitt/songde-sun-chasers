// A 車／B 車專用畫面：接下來兩個交接點、到場與就緒勾選、同車隊員的休息時間。
import { h } from './ui.js';
import { carPoints, clock, clockRange, dateClock, span, isMapUrl, LEGS } from './relay-calc.js';
import { navigateTo, relayPoint, outLink, relayName, runnerText, nextTurn, clean } from './track.js';

export function renderCar(store, car) {
  const view = store.view();
  const { data } = store;
  const { track, now } = view;
  const points = carPoints(car, { legs: data.legs, sheet: view.sheet, startTime: data.startTime, config: view.config });
  const canMark = store.canHandoff && (store.v2 || store.practice);

  const mark = (label, checked, by, key, fields) => h('label', { class: 'check-row' },
    h('input', {
      type: 'checkbox', checked, disabled: !canMark, 'data-focus': key,
      onchange: (e) => store.send('ready', fields.count, { field: fields.field, value: e.currentTarget.checked, car }),
    }),
    h('span', {}, label, by ? h('span', { class: 'muted' }, `（${by.by} ${clock(Date.parse(by.at))}）`) : null));

  const card = (point, i) => {
    const { count, send, incoming, outgoing, due } = point;
    const state = track.ready?.[count] || {};
    const arrived = state.arrived?.[car];
    const left = due === null ? null : due - now;
    const range = count === 0 ? dateClock(view.sheet.rows[0].start) : clockRange(view.sheet.rows[count - 1].end, view.conservative.rows[count - 1].end);
    // 導航目的地是交接點；「路線」是接下來要跑的那一棒，終點則看最後一棒
    const route = (send ? outgoing : incoming)?.mapUrl;
    const notes = [incoming, outgoing].filter((leg) => leg && (leg.section || leg.note));
    return h('section', { class: 'card car-point' },
      h('p', { class: 'muted' }, i === 0 ? '下一個交接點' : '再下一個交接點'),
      h('h3', {}, `${relayName(count)}・${send ? '送跑者' : '接跑者'}`),
      h('p', {}, send ? `送第 ${count + 1} 棒 ${runnerText(outgoing)} 上場` : `接第 ${count} 棒 ${runnerText(incoming)} 上車`),
      h('dl', { class: 'track-facts' },
        h('div', { class: 'fact strong' }, h('dt', {}, send ? '最晚到場' : '預計抵達'),
          h('dd', {}, due === null ? '時間未定' : `${dateClock(due)}${track.current > 0 ? (left > 0 ? `（還有 ${span(left)}）` : '（現在就該到場）') : ''}`)),
        h('div', { class: 'fact' }, h('dt', {}, count === 0 ? '起跑時間' : '交接區間'), h('dd', {}, range))),
      h('div', { class: 'btn-row' },
        outLink(navigateTo(relayPoint(count, data.legs)), `導航到${relayName(count)}`, 'btn'),
        isMapUrl(route) ? outLink(route, send ? `第 ${count + 1} 棒路線` : `第 ${count} 棒路線`) : null),
      notes.map((leg) => h('p', { class: 'car-note' }, `第 ${leg.leg} 棒：${clean([leg.section, leg.note]).join('・')}`)),
      store.v2 || store.practice ? h('div', { class: 'check-group' },
        mark(`${car} 車已抵達`, !!arrived, arrived, `arrived-${count}`, { count, field: 'arrived' }),
        count < LEGS ? mark('下一棒已就緒', !!state.ready, state.ready, `ready-${count}`, { count, field: 'ready' }) : null,
        canMark ? null : h('p', { class: 'muted' }, '由隊長或車長勾選。')) : null);
  };

  const crew = [...new Set(data.legs.filter((l) => l.car === car && l.runner).map((l) => l.runner))];
  const rest = crew.map((name) => {
    const turn = nextTurn(view, data.legs, name, data.startTime);
    const running = track.current >= 1 && track.current <= LEGS && data.legs[track.current - 1].runner === name;
    const left = turn && turn.standby !== null ? turn.standby - now : null;
    const text = !turn ? (running ? '正在跑，跑完就沒有棒次了' : '已經跑完全部棒次')
      : `${running ? '正在跑；' : ''}下一棒第 ${turn.leg.leg} 棒，最晚 ${dateClock(turn.standby)} 待命${track.current > 0 && !running && left !== null
        ? (left > 0 ? `，還可休息 ${span(left)}` : '，現在就該待命') : ''}`;
    return h('li', {}, h('strong', {}, name), h('span', {}, text));
  });
  return h('div', {},
    h('h2', { id: `h-car-${car}` }, `${car} 車`),
    data.cars[car] ? h('p', { class: 'muted' }, data.cars[car]) : null,
    points.length ? points.map(card) : h('p', {}, track.current > LEGS ? '全隊已抵達終點。' : '接下來沒有這台車的交接點。'),
    rest.length ? h('section', { class: 'card' }, h('h3', {}, '同車隊員的下一棒'), h('ul', { class: 'plain-list crew' }, rest)) : null);
}
