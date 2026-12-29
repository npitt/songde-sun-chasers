// 離線棒次表：把目前的 30 棒做成一個獨立的 HTML 檔，可下載或列印，不需網路。
import { LEGS, codeOf, clock, dateClock, clockRange, dateRange, formatPace, eqOf, round2, standbyAt } from './relay-calc.js';

const STYLE = `
body { font: 14px/1.5 system-ui, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif; margin: 12px; color: #000; background: #fff; }
h1 { font-size: 20px; margin: 0 0 4px; } p { margin: 4px 0; }
.wrap { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-size: 12px; }
th, td { border: 1px solid #888; padding: 3px 5px; text-align: left; vertical-align: top; } th { background: #eee; }
tr.night td, tr.night th { background: #e4e6f2; } tr { break-inside: avoid; } .nowrap { white-space: nowrap; }
@page { size: A4 landscape; margin: 8mm; }
@media print { body { margin: 0; font-size: 11px; } table { font-size: 9.5px; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }`;

/** 回傳完整的 HTML 字串。所有內容以 textContent 填入。 */
export function buildSheet(store) {
  const view = store.view();
  const { data } = store;
  const doc = document.implementation.createHTMLDocument('松德追日小隊 離線棒次表');
  doc.documentElement.lang = 'zh-Hant';
  const add = (parent, tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
  };
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.prepend(charset);
  const viewport = add(doc.head, 'meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  add(doc.head, 'style', STYLE);

  add(doc.body, 'h1', '松德追日小隊 離線棒次表');
  add(doc.body, 'p', `產生時間 ${dateClock(view.now)}（台灣時間）・起跑 ${data.startTime ? dateClock(Date.parse(data.startTime)) : '未定'}・預計抵達終點 ${dateRange(view.sheet.finish, view.conservative.finish)}`);
  for (const car of ['A', 'B']) if (data.cars[car]) add(doc.body, 'p', `${car} 車：${data.cars[car]}`);
  add(doc.body, 'p', '交接區間：前面是試算表算法，後面是保守情境。灰底為夜間棒次，需穿戴頭燈、尾燈、反光背心。已交接的棒次為實際時間。');
  if (data.legs[0].start) add(doc.body, 'p', `起點座標（第 1 棒出發）：${data.legs[0].start}`);
  const table = add(add(doc.body, 'div', null, 'wrap'), 'table');
  const head = add(add(table, 'thead'), 'tr');
  for (const label of ['棒次', '跑者', '車', '配速', '距離', '上坡/下坡', '等效', '待命', '起跑', '交接區間', '交接點座標', '備註']) add(head, 'th', label).scope = 'col';
  const body = add(table, 'tbody');
  data.legs.forEach((leg, i) => {
    const row = view.sheet.rows[i];
    const tr = add(body, 'tr', null, row.night ? 'night' : '');
    add(tr, 'th', `${leg.leg}（${codeOf(leg.leg)}）`, 'nowrap').scope = 'row';
    const eq = eqOf(leg);
    const standby = standbyAt(i, { sheet: view.sheet, startTime: data.startTime, config: view.config });
    for (const value of [
      leg.runner || '未定', leg.car || '—', formatPace(leg.paceMinPerKm) || '—', leg.distanceKm === null ? '—' : `${leg.distanceKm} km`,
      `${leg.ascentM ?? '—'}/${leg.descentM ?? '—'}`, eq === null ? '—' : String(round2(eq)), clock(standby), dateClock(row.start),
      row.endActual ? `${dateClock(row.end)}（實際）` : clockRange(row.end, view.conservative.rows[i].end),
      leg.end || '—', [leg.section, leg.note].filter(Boolean).join('・'),
    ]) add(tr, 'td', value);
  });
  add(doc.body, 'p', `第 ${LEGS} 棒的交接點就是終點。實際路線與規定以大會公告為準。`);
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

const toBlob = (html) => URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));

export function downloadSheet(store) {
  const url = toBlob(buildSheet(store));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'songde-relay-offline.html';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** 在看不見的框架裡列印，不離開目前頁面。 */
export function printSheet(store) {
  const url = toBlob(buildSheet(store));
  document.getElementById('print-frame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'print-frame';
  frame.className = 'visually-hidden';
  frame.setAttribute('aria-hidden', 'true');
  frame.onload = () => { frame.contentWindow.print(); setTimeout(() => URL.revokeObjectURL(url), 60000); };
  frame.src = url;
  document.body.append(frame);
}
