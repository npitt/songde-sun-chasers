/**
 * 棒次表 v2 的就地升級。由擁有者在 Apps Script 編輯器手動執行：
 *   1. previewRelayV2()：只檢查並列出將做什麼，不寫入。
 *   2. upgradeRelayV2()：備份後升級；可重複執行，每一步只補缺少的東西，不改既有的值。
 * Settings 的 relaySchema 最後才寫；沒有它時網站視為尚未升級，重跑會把剩下的步驟補完。
 */

var RELAY_BACKUPS = { Legs: '備份_Legs_v1', Settings: '備份_Settings_v1' };
var RELAY_SHEETS = ['Slots', 'TrackEvents', 'RelayLog'];

function previewRelayV2() {
  resetStore_();
  return withLock_(function () {
    var lines = planRelayV2_(openDatabase_()).lines;
    if (!lines.length) lines = ['已經是最新版本，不需要做任何事。'];
    lines.forEach(function (line) { Logger.log(line); });
    return lines;
  });
}

function upgradeRelayV2() {
  resetStore_();
  return withLock_(function () {
    var spreadsheet = openDatabase_();
    var lines = migrateRelayV2_(spreadsheet);
    if (!lines.length) lines = ['已經是最新版本，沒有變更。'];
    lines.concat(['升級完成。試算表：' + spreadsheet.getUrl()]).forEach(function (line) { Logger.log(line); });
    return lines;
  });
}

function openDatabase_() {
  openedSpreadsheet_ = SpreadsheetApp.openById(requireProp_(PROP_SPREADSHEET_ID));
  return openedSpreadsheet_;
}

/**
 * 預檢並算出要做的事；不寫入。任何不符預期的狀況都在這裡丟錯，因此失敗時試算表完全沒動過。
 */
function planRelayV2_(spreadsheet) {
  var legsSheet = getSheet_('Legs');
  getSheet_('Settings');
  var plan = { lines: [], backups: [], slots: [], events: [], isMarked: readSettings_().relayReady };

  var columns = headerColumns_(legsSheet, 'Legs');
  if (columns < LEGS_V1_COLUMNS) throw headerError_('Legs');
  if (columns < SHEET_HEADERS.Legs.length) {
    var extra = legsSheet.getDataRange().getValues().some(function (row) {
      return row.slice(columns, SHEET_HEADERS.Legs.length).some(function (value) { return cellText_(value) !== ''; });
    });
    if (extra) throw new Error('Legs 表第 ' + columns + ' 欄右側已有其他內容，請先移到別的工作表再執行。');
  }
  headerColumns_(getSheet_('Settings'), 'Settings');
  RELAY_SHEETS.forEach(function (name) {
    var sheet = spreadsheet.getSheetByName(name);
    if (sheet) headerColumns_(sheet, name);
    else plan.lines.push('新增工作表 ' + name);
  });

  var seen = {};
  readRecords_('Legs').forEach(function (record) {
    var leg = cellNumber_(record.leg);
    if (!isInteger_(leg, 1, LEG_COUNT)) throw new Error('Legs 表第 ' + record.row + ' 列的棒次不是 1 到 ' + LEG_COUNT + ' 的整數，請先修正。');
    if (seen[leg]) throw new Error('Legs 表的第 ' + leg + ' 棒重複出現（第 ' + seen[leg] + '、' + record.row + ' 列），請先修正。');
    seen[leg] = record.row;
  });

  if (!plan.isMarked) {
    Object.keys(RELAY_BACKUPS).forEach(function (name) {
      if (spreadsheet.getSheetByName(RELAY_BACKUPS[name])) return;
      plan.backups.push(name);
      plan.lines.unshift('把 ' + name + ' 複製成分頁「' + RELAY_BACKUPS[name] + '」');
    });
  }
  if (columns < SHEET_HEADERS.Legs.length) {
    plan.lines.push('在 Legs 表右側新增欄位：' + SHEET_HEADERS.Legs.slice(columns).join('、'));
  }
  if (Object.keys(seen).length < LEG_COUNT) plan.lines.push('補上 Legs 表缺少的 ' + (LEG_COUNT - Object.keys(seen).length) + ' 棒空白列');

  planSlots_(spreadsheet, plan);
  planEvents_(spreadsheet, plan);
  if (!plan.isMarked) plan.lines.push('寫入升級完成標記 relaySchema=' + RELAY_SCHEMA);
  return plan;
}

/** 檢查標題列是完整或較舊（右側少幾欄）的格式，回傳目前有幾欄；空白表回傳 0。 */
function headerColumns_(sheet, name) {
  var headers = SHEET_HEADERS[name];
  var current = (sheet.getDataRange().getValues()[0] || []).slice(0, headers.length).map(cellText_);
  while (current.length && current[current.length - 1] === '') current.pop();
  if (current.join('\n') !== headers.slice(0, current.length).join('\n')) throw headerError_(name);
  return current.length;
}

function headerError_(name) {
  return new Error('工作表「' + name + '」的標題列被改過，請還原為：' + SHEET_HEADERS[name].join(', '));
}

/** 缺少的棒位從現有三棒推導：至少兩棒相同才採用，否則用預設並記錄。 */
function planSlots_(spreadsheet, plan) {
  var existing = spreadsheet.getSheetByName('Slots')
    ? readRecords_('Slots').map(function (record) { return cellText_(record.slot); }) : [];
  var legs = loadLegs_();
  SLOT_KEYS.forEach(function (key, index) {
    if (existing.indexOf(key) !== -1) return;
    var mine = legs.filter(function (leg) { return slotKeyOf_(leg.leg) === key; });
    var runner = majority_(mine, 'runner');
    var slot = {
      slot: key,
      runner: runner === null ? '' : runner,
      car: majority_(mine, 'car') || (index < SLOT_KEYS.length / 2 ? 'A' : 'B'),
      paceMinPerKm: majority_(mine, 'paceMinPerKm') || DEFAULT_PACE
    };
    plan.slots.push(slot);
    var names = mine.map(function (leg) { return leg.runner; });
    var undecided = runner === null && names.some(Boolean)
      ? '（三棒跑者不一致：' + names.map(function (name) { return name || '空白'; }).join('、') + '，請隊長之後指定）' : '';
    plan.lines.push('建立棒位 ' + key + '：跑者 ' + (slot.runner || '未定') + '、' + slot.car + ' 車、配速 ' + slot.paceMinPerKm + undecided);
  });
}

/** 非空值中至少兩個相同者；沒有則為 null。 */
function majority_(legs, field) {
  var values = legs.map(function (leg) { return leg[field]; }).filter(function (value) { return !isBlank_(value); });
  var found = values.filter(function (value, index) { return values.indexOf(value) !== index; });
  return found.length ? found[0] : null;
}

/**
 * 把舊版 trackLog 補進 TrackEvents。舊部署只會在尾端增加或拿掉，因此只處理尾端差異；
 * 已經有網站寫入的事件又對不起來時停下，不猜哪一邊正確。
 */
function planEvents_(spreadsheet, plan) {
  var settings = readSettings_();
  var run = settings.trackRun;
  var log = parseTrackLog_(settings.trackLog).map(function (at) { return new Date(at).toISOString(); });
  var events = spreadsheet.getSheetByName('TrackEvents') ? loadTrackEvents_() : [];
  var projected = reduceTrack_(events, run).log;
  var same = 0;
  while (same < log.length && same < projected.length && Date.parse(log[same]) === Date.parse(projected[same])) same++;
  if (same === log.length && same === projected.length) return;

  if (projected.length > same) {
    var onlyImported = events.every(function (event) { return event.run !== run || /^import-/.test(event.id); });
    if (!onlyImported || (plan.isMarked && same < log.length)) {
      throw new Error('Settings 的 trackLog 與 TrackEvents 從第 ' + (same + 1) + ' 筆起不一致，沒有做任何變更。' +
        '網站以 TrackEvents 為準，請隊長在網站上更正那一筆。');
    }
  }
  var add = function (values) {
    if (events.concat(plan.events).some(function (event) { return event.id === values.id; })) {
      throw new Error('打卡紀錄 ' + values.id + ' 重複，沒有做任何變更，請檢查 TrackEvents。');
    }
    plan.events.push(newTrackEvent_(Object.assign({ run: run }, values)));
  };
  var live = liveReports_(usableEvents_(events, run));
  for (var count = projected.length - 1; count >= same; count--) {
    var refId = live[count][0].id;
    add({ id: 'import-undo-' + refId.slice('import-'.length), kind: 'undo', count: count, at: new Date().toISOString(), refId: refId });
    plan.lines.push('取消已匯入的第 ' + (count + 1) + ' 筆打卡（舊網站上已復原）');
  }
  for (var next = same; next < log.length; next++) {
    add({ id: 'import-' + next + '-' + log[next], kind: 'handoff', count: next, at: log[next] });
  }
  if (log.length > same) plan.lines.push('匯入 ' + (log.length - same) + ' 筆交棒打卡');
}

/**
 * 執行升級；upgradeRelayV2() 與 setup() 共用，必須在鎖內呼叫。回傳做了哪些事。
 * isNew：剛建立的空資料庫，沒有東西需要備份。
 * 順序：預檢 → 備份 → 補工作表與欄位 → 棒位 → 打卡事件 → 核對既有值 → 標記。
 */
function migrateRelayV2_(spreadsheet, isNew) {
  var plan = planRelayV2_(spreadsheet);
  var before = legsSnapshot_();

  (isNew ? [] : plan.backups).forEach(function (name) {
    getSheet_(name).copyTo(spreadsheet).setName(RELAY_BACKUPS[name]);
  });
  SpreadsheetApp.flush();
  ['Legs'].concat(RELAY_SHEETS).forEach(function (name) { ensureSheet_(spreadsheet, name); });
  ensureLegRows_();
  appendRecords_('Slots', plan.slots);
  appendRecords_('TrackEvents', plan.events.map(toTrackRecord_));
  SpreadsheetApp.flush();

  var after = legsSnapshot_();
  Object.keys(before).forEach(function (leg) {
    if (after[leg] !== before[leg]) throw new Error('第 ' + leg + ' 棒的內容在升級後不同，已停止；請用備份分頁核對。');
  });
  if (!plan.isMarked) writeSettings_({ relaySchema: RELAY_SCHEMA });
  return plan.lines;
}

/** { 棒次: 舊有 7 欄的內容 }，用來確認升級沒有動到既有值。 */
function legsSnapshot_() {
  var out = {};
  readRecords_('Legs').forEach(function (record) {
    out[cellText_(record.leg)] = JSON.stringify(SHEET_HEADERS.Legs.slice(0, LEGS_V1_COLUMNS).map(function (field) {
      return cellText_(record[field]);
    }));
  });
  return out;
}
