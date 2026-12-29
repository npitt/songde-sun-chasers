'use strict';
// 就地升級（需求總則「不破壞既有資料」、設計 2.4）。網站已上線，這裡用仿線上的 v1 資料驗證。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const LEGS_V1 = ['leg', 'section', 'distanceKm', 'runner', 'car', 'paceMinPerKm', 'note'];
const LOG = ['2027-04-10T00:00:00.000Z', '2027-04-10T00:42:00.000Z', '2027-04-10T01:25:30.000Z'];
const BACKUPS = ['備份_Legs_v1', '備份_Settings_v1'];
const NAMES = '一二三四五六七八九十'.split('').map((n) => `隊員${n}`);

/** 線上樣貌：7 欄 Legs（部分空白、手改成數字的格子、公式字元、換行）、v1 的 Settings 鍵。 */
function v1Legs() {
  return Array.from({ length: 30 }, (_, i) => {
    const slot = i % 10;
    let runner = NAMES[slot];
    let car = slot < 5 ? 'A' : 'B';
    let pace = '6.5';
    if (slot === 2 && i === 12) runner = '隊員九'; // 單棒換人
    if (slot === 3) runner = ['隊員四', '隊員五', '隊員六'][Math.floor(i / 10)]; // 三棒皆不同
    if (slot === 4) runner = i === 4 ? '隊員五' : ''; // 只有一棒有填
    if (slot === 6) { car = ''; pace = ''; }
    if (slot === 7) pace = ['6', '7', '8'][Math.floor(i / 10)];
    const row = [String(i + 1), i % 3 ? `區段${i + 1}` : '', i % 5 ? String(5 + i / 10) : '', runner, car, pace, i % 4 ? '' : `備註 ${i + 1}`];
    if (i === 12) { row[2] = '8'; row[6] = '爬升約 440 m\n腹地小'; }
    if (i === 0) row[6] = '=SUM(A1) 不是公式';
    if (i === 1) row[2] = 6.7; // 手改的數字儲存格
    return row;
  });
}
const v1Settings = () => [
  ['legsVersion', '17'], ['startTime', '2027-04-10T06:00:00+08:00'], ['maxImageBytes', '20971520'], ['maxVideoBytes', '209715200'],
  ['maxTotalBytes', '5368709120'], ['maxActiveUploads', '5'], ['allowedOrigins', 'https://npitt.github.io'],
  ['carA', '駕駛 隊員一；乘客 隊員二'], ['carB', '駕駛 隊員六'], ['roster', '隊員一\n隊員二'], ['trackLog', JSON.stringify(LOG)],
  ['shareLinks', JSON.stringify({ 'm@example.com': 'https://maps.app.goo.gl/AbCdEf12345' })],
];

const ss = (b) => b.state.spreadsheets.get(b.state.props.get('SPREADSHEET_ID'));
/** 把剛 setup 的資料庫改回 v1 樣貌。 */
function makeV1({ legColumns } = {}) {
  const b = createBackend();
  b.user('m@example.com', 'member', { nickname: '隊員一' });
  const book = ss(b);
  book.sheets = book.sheets.filter((s) => !['Slots', 'TrackEvents', 'RelayLog'].includes(s.name));
  const legs = book.getSheetByName('Legs');
  legs.rows = [LEGS_V1.slice(), ...v1Legs()];
  if (legColumns) legs.maxCols = legColumns;
  book.getSheetByName('Settings').rows = [['key', 'value'], ...v1Settings()];
  b.state.logs.length = 0;
  return b;
}
const trim = (rows) => {
  const out = rows.map((r = []) => { const c = [...r].map((v) => (v === undefined ? '' : v)); while (c.length && c.at(-1) === '') c.pop(); return c; });
  while (out.length && !out.at(-1).length) out.pop();
  return out;
};
const dump = (b) => Object.fromEntries(ss(b).sheets.map((s) => [s.name, trim(s.rows)]));
/** 使用者時間戳與事件收到時間每次執行不同，比對不同實例時略過。 */
const normalized = (d) => ({ ...d,
  Users: d.Users.map((r) => r.map((v) => (/^\d{4}-\d\d-\d\dT/.test(v) ? 'T' : v))),
  TrackEvents: (d.TrackEvents || []).map((r, i) => (i ? [...r.slice(0, 6), 'T', ...r.slice(7)] : r)) });

/** 原本就有的每一格都沒變。 */
function assertOriginalKept(before, after, label = '') {
  for (const [name, rows] of Object.entries(before)) {
    rows.forEach((row, r) => row.forEach((value, c) => {
      assert.strictEqual(after[name]?.[r]?.[c] ?? '', value, `${label} ${name} 第 ${r + 1} 列第 ${c + 1} 欄`);
    }));
    if (name !== 'Settings') assert.equal(after[name].length, rows.length, `${label} ${name} 列數`);
  }
}

describe('upgradeRelayV2()', () => {
  test('previewRelayV2() 不寫入任何東西，並列出將做什麼', () => {
    const b = makeV1();
    const before = JSON.stringify(dump(b));
    let writes = 0;
    b.state.onWrite = () => { writes += 1; };
    const lines = b.context.previewRelayV2();
    assert.equal(writes, 0);
    assert.equal(JSON.stringify(dump(b)), before);
    const text = [...lines].join('\n');
    for (const part of ['備份_Legs_v1', 'Slots', 'TrackEvents', 'RelayLog', 'ascentM', '匯入 3 筆', 'relaySchema']) assert.ok(text.includes(part), part);
  });

  test('既有值逐格不變，備份分頁等於升級前內容，新結構齊全', () => {
    const b = makeV1();
    const before = dump(b);
    b.context.upgradeRelayV2();
    const after = dump(b);
    assertOriginalKept(before, after);
    assert.deepEqual(after[BACKUPS[0]], before.Legs);
    assert.deepEqual(after[BACKUPS[1]], before.Settings);
    assert.deepEqual(after.Legs[0].slice(7), ['ascentM', 'descentM', 'start', 'end', 'mapUrl']);
    assert.ok(after.Legs.slice(1).every((r) => r.length <= 7), '升級不寫種子資料');
    const settings = Object.fromEntries(after.Settings.slice(1).map((r) => [r[0], r[1]]));
    assert.equal(String(settings.relaySchema), '2');
    assert.equal(settings.startTime, '2027-04-10T06:00:00+08:00', '裁定：遷移不改起跑時間');
    assert.equal(String(settings.legsVersion), '17');
  });

  test('棒位由現有三棒推導：兩棒以上相同才採用，否則留空；車別、配速用預設', () => {
    const b = makeV1();
    b.context.upgradeRelayV2();
    const slots = Object.fromEntries(b.table('Slots').map((r) => [r.slot, [r.runner, r.car, Number(r.paceMinPerKm)]]));
    assert.deepEqual(slots.A, ['隊員一', 'A', 6.5]);
    assert.deepEqual(slots.C, ['隊員三', 'A', 6.5]);
    assert.deepEqual(slots.D, ['', 'A', 6.5]);
    assert.deepEqual(slots.E, ['', 'A', 6.5]);
    assert.deepEqual(slots.G, ['隊員七', 'B', 6]);
    assert.deepEqual(slots.H, ['隊員八', 'B', 6]);
  });

  test('升級後讀取：舊的跑者、配速、備註與打卡紀錄都一樣', () => {
    const b = makeV1();
    const rows = v1Legs();
    b.context.upgradeRelayV2();
    const data = b.call('getLegs', b.admin()).data;
    assert.equal(data.schema, 2);
    assert.equal(data.version, 17);
    data.legs.forEach((leg, i) => {
      if (rows[i][3]) assert.equal(leg.runner, rows[i][3], `第 ${i + 1} 棒跑者`);
      if (rows[i][5]) assert.equal(leg.paceMinPerKm, Number(rows[i][5]), `第 ${i + 1} 棒配速`);
      assert.equal(leg.note, rows[i][6], `第 ${i + 1} 棒備註`);
      assert.equal(leg.distanceKm, rows[i][2] === '' ? null : Number(rows[i][2]));
    });
    assert.deepEqual(data.cars, { A: '駕駛 隊員一；乘客 隊員二', B: '駕駛 隊員六' });
    const track = b.call('getTrack', b.admin()).data;
    assert.deepEqual(track.log, LOG);
    assert.equal(track.handoffs.length, 3);
    assert.deepEqual(track.links, [{ nickname: '隊員一', url: 'https://maps.app.goo.gl/AbCdEf12345' }]);
  });

  test('重跑完全不變；setup() 只補上小幫手的兩個預設值，重跑也不變', () => {
    const b = makeV1();
    b.context.upgradeRelayV2();
    const once = JSON.stringify(dump(b));
    let writes = 0;
    b.state.onWrite = () => { writes += 1; };
    b.context.upgradeRelayV2();
    assert.equal(writes, 0, '第二次升級沒有任何寫入');
    b.context.setup();
    const afterSetup = dump(b);
    const added = afterSetup.Settings.splice(JSON.parse(once).Settings.length); // 線上的 Settings 還沒有這兩列
    assert.deepEqual(added.map(([key, value]) => [key, Number(value)]), [['chatPerUserDaily', 30], ['chatTotalDaily', 300]]);
    assert.equal(JSON.stringify(afterSetup), once);
    const twice = JSON.stringify(dump(b));
    b.context.setup();
    assert.equal(JSON.stringify(dump(b)), twice);
  });

  test('對 v1 資料庫直接跑 setup() 也會先備份、不改既有值', () => {
    const b = makeV1();
    const before = dump(b);
    b.context.setup();
    const after = dump(b);
    assertOriginalKept(before, after);
    assert.deepEqual(after[BACKUPS[0]], before.Legs);
    assert.deepEqual(after[BACKUPS[1]], before.Settings);
  });

  test('右側空白欄被刪掉（只剩 7 欄）也能升級', () => {
    const b = makeV1({ legColumns: 7 });
    const before = dump(b);
    b.context.upgradeRelayV2();
    assertOriginalKept(before, dump(b));
    assert.equal(b.call('getLegs', b.admin()).data.schema, 2);
  });

  test('每一個寫入步驟失敗後重跑：可完成、不重複、既有值不變', () => {
    const clean = makeV1({ legColumns: 7 });
    let total = 0;
    clean.state.onWrite = () => { total += 1; };
    clean.context.upgradeRelayV2();
    clean.state.onWrite = null;
    const expected = normalized(dump(clean));
    assert.ok(total >= 10, `寫入步驟 ${total}`);
    for (let k = 1; k <= total; k += 1) {
      const b = makeV1({ legColumns: 7 });
      const original = dump(b);
      let n = 0;
      let where = '';
      b.state.onWrite = (op, sheet) => { n += 1; if (n === k) { where = `${op} ${sheet}`; throw new Error('injected'); } };
      assert.throws(() => b.context.upgradeRelayV2(), /injected/, `步驟 ${k}`);
      const label = `步驟 ${k}（${where}）`;
      assert.equal(b.state.lock.held, false, label);
      assertOriginalKept(original, dump(b), label);
      // 標記還沒寫：新後端維持舊格式且拒絕寫入
      assert.equal(b.call('getLegs', b.admin()).data.schema, undefined, label);
      b.state.onWrite = null;
      b.context.upgradeRelayV2();
      const result = normalized(dump(b));
      // 中斷時可能留下未改名的「的副本」分頁，不影響資料
      for (const name of Object.keys(result)) if (name.endsWith('的副本')) delete result[name];
      assert.deepEqual(result, expected, label);
    }
  });

  const BROKEN = {
    'Legs 標題被改': (book) => { book.getSheetByName('Legs').rows[0][3] = '跑者'; },
    'Settings 標題被改': (book) => { book.getSheetByName('Settings').rows[0][1] = '值'; },
    '棒次重複': (book) => { book.getSheetByName('Legs').rows[5][0] = '4'; },
    '棒次超出範圍': (book) => { book.getSheetByName('Legs').rows[5][0] = '31'; },
    'Legs 右側已有其他內容': (book) => { book.getSheetByName('Legs').rows[3][8] = '手寫筆記'; },
  };
  for (const [name, mutate] of Object.entries(BROKEN)) {
    test(`預檢失敗（${name}）：preview 與 upgrade 都丟錯且完全不寫入`, () => {
      const b = makeV1();
      mutate(ss(b));
      const before = JSON.stringify(dump(b));
      let writes = 0;
      b.state.onWrite = () => { writes += 1; };
      assert.throws(() => b.context.previewRelayV2());
      assert.throws(() => b.context.upgradeRelayV2());
      assert.equal(writes, 0);
      assert.equal(JSON.stringify(dump(b)), before);
    });
  }
});

describe('升級與建立新部署之間（舊部署仍在寫入）', () => {
  const setLog = (b, log) => b.setSetting('trackLog', JSON.stringify(log));
  const events = (b) => b.table('TrackEvents');

  test('舊部署新增的打卡在第二次升級時補入，不重複；舊部署改的跑者保留', () => {
    const b = makeV1();
    b.context.upgradeRelayV2();
    const more = [...LOG, '2027-04-10T02:05:00.000Z', '2027-04-10T02:50:00.000Z'];
    setLog(b, more);
    ss(b).getSheetByName('Legs').rows[2][3] = '隊員十'; // 舊部署只寫前 7 欄
    b.context.upgradeRelayV2();
    assert.deepEqual(b.call('getTrack', b.admin()).data.log, more);
    assert.equal(events(b).length, 5);
    assert.equal(b.call('getLegs', b.admin()).data.legs[1].runner, '隊員十');
    b.context.upgradeRelayV2();
    assert.equal(events(b).length, 5);
    assert.equal(b.table('Slots').length, 10);
  });

  test('舊部署在空檔復原一筆：第二次升級跟著復原', () => {
    const b = makeV1();
    b.context.upgradeRelayV2();
    setLog(b, LOG.slice(0, 2));
    b.context.upgradeRelayV2();
    assert.deepEqual(b.call('getTrack', b.admin()).data.log, LOG.slice(0, 2));
    b.context.upgradeRelayV2();
    assert.equal(events(b).length, 4);
  });

  test('匯入的打卡可以被隊長用舊格式與新格式復原', () => {
    const b = makeV1();
    b.context.upgradeRelayV2();
    assert.equal(code(b.call('checkIn', b.admin(), { count: 3, undo: true })), 'OK');
    const t = b.call('getTrack', b.admin()).data;
    const last = t.handoffs.at(-1);
    const now = new Date().toISOString();
    const r = b.call('checkIn', b.admin(), { eventId: 'u1', run: t.run, kind: 'undo', count: last.count, refId: last.eventId, deviceAt: now, sentAt: now });
    assert.equal(code(r), 'OK');
    assert.deepEqual(r.data.log, LOG.slice(0, 1));
  });
});

describe('尚未升級時的新後端', () => {
  test('讀取照舊（不帶 schema／v），寫入回 NOT_READY 且不改任何東西', () => {
    const b = makeV1();
    const a = b.admin();
    const before = JSON.stringify(dump(b));
    const legs = b.call('getLegs', a).data;
    assert.equal(legs.schema, undefined);
    assert.deepEqual(Object.keys(legs.legs[0]), LEGS_V1);
    const track = b.call('getTrack', a).data;
    assert.equal(track.v, undefined);
    assert.deepEqual(track.log, LOG);
    const now = new Date().toISOString();
    const calls = [
      ['saveLegs', { version: 17, legs: [] }],
      ['checkIn', { count: 3 }],
      ['checkIn', { eventId: 'x1', run: 'r0', kind: 'handoff', count: 3, deviceAt: now, sentAt: now }],
      ['setPace', { slot: 'A', paceMinPerKm: 7, expected: 6.5 }],
      ['applyCalibration', { runner: '隊員一', afterLeg: 1, paceMinPerKm: 7, expected: [] }],
      ['resetTrack', { confirm: '清除' }],
    ];
    for (const [action, params] of calls) assert.equal(code(b.call(action, a, params)), 'NOT_READY', action);
    assert.equal(JSON.stringify(dump(b)), before);
    assert.deepEqual(b.call('listRelayLog', a).data, { entries: [] });
  });
});
