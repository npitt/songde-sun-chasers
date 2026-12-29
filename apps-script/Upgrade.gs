/**
 * 棒次表 v2 的就地升級。由擁有者在 Apps Script 編輯器手動執行：
 *   1. previewRelayV2()：只檢查並列出將做什麼，不寫入。
 *   2. upgradeRelayV2()：備份後升級；可重複執行，每一步只補缺少的東西，不改既有的值。
 * Settings 的 relaySchema 最後才寫；沒有它時網站視為尚未升級，重跑會把剩下的步驟補完。
 */

var RELAY_BACKUPS = { Legs: '備份_Legs_v1', Settings: '備份_Settings_v1' };
var RELAY_SHEETS = ['Slots', 'TrackEvents', 'RelayLog'];

/** 每個檔案各列幾個這一版一定要有的函式；漏貼檔案或貼到舊版時可以指出是哪一個。 */
function checkFilesComplete_() {
  var required = [
    ['Auth.gs', 'verifyIdToken_', function () { return verifyIdToken_; }],
    ['Auth.gs', 'loadUsers_', function () { return loadUsers_; }],
    ['Code.gs', 'doPost', function () { return doPost; }],
    ['Code.gs', 'getActions_', function () { return getActions_; }],
    ['Config.gs', 'RELAY_CONFIG_RANGES', function () { return RELAY_CONFIG_RANGES; }],
    ['Drive.gs', 'getDriveFile_', function () { return getDriveFile_; }],
    ['Legs.gs', 'effectiveLeg_', function () { return effectiveLeg_; }],
    ['Legs.gs', 'actionSetPace_', function () { return actionSetPace_; }],
    ['Legs.gs', 'actionApplyCalibration_', function () { return actionApplyCalibration_; }],
    ['Media.gs', 'actionListMedia_', function () { return actionListMedia_; }],
    ['RelayLog.gs', 'newRelayLog_', function () { return newRelayLog_; }],
    ['RelayLog.gs', 'actionListRelayLog_', function () { return actionListRelayLog_; }],
    ['Setup.gs', 'checkHeadersPresent_', function () { return checkHeadersPresent_; }],
    ['Store.gs', 'writeCells_', function () { return writeCells_; }],
    ['Store.gs', 'parseJsonObject_', function () { return parseJsonObject_; }],
    ['Track.gs', 'reduceTrack_', function () { return reduceTrack_; }],
    ['Track.gs', 'planTrackImport_', function () { return planTrackImport_; }],
    ['Uploads.gs', 'actionInitUpload_', function () { return actionInitUpload_; }],
    ['Users.gs', 'renameRunner_', function () { return renameRunner_; }],
    ['Validate.gs', 'isMapUrl_', function () { return isMapUrl_; }]
  ];
  var missing = required.filter(function (item) {
    try { return !item[2](); } catch (err) { return true; }
  }).map(function (item) { return item[0] + '（' + item[1] + '）'; });

  if (!missing.length) {
    try {
      var actions = getActions_();
      ['setPace', 'applyCalibration', 'listRelayLog'].concat(Object.keys(actions)).forEach(function (name) {
        if (!actions[name] || typeof actions[name].handler !== 'function') missing.push('Code.gs（操作 ' + name + '）');
      });
    } catch (err) { // 對照表引用了不存在的處理函式
      missing.push('Code.gs 對照表用到的函式（' + err.message + '）');
    }
  }
  if (missing.length) {
    throw new Error('程式檔案不完整，沒有做任何變更。請把所有 .gs 檔重新貼上並儲存後再執行。缺少或不是最新版：' + missing.join('、'));
  }
}

function previewRelayV2() {
  checkFilesComplete_();
  resetStore_();
  return withLock_(function () {
    var lines = planRelayV2_(openDatabase_()).lines;
    if (!lines.length) lines = ['已經是最新版本，不需要做任何事。'];
    lines.forEach(function (line) { Logger.log(line); });
    return lines;
  });
}

function upgradeRelayV2() {
  checkFilesComplete_();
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

  checkCells_(plan);
  planSlots_(spreadsheet, plan);
  planEvents_(spreadsheet, plan);
  if (!plan.isMarked) plan.lines.push('寫入升級完成標記 relaySchema=' + RELAY_SCHEMA);
  return plan;
}

/**
 * 找出讀不懂的距離、配速、車別（例如「約 8 km」）。它們會被當成空白，下次存檔就會清掉原文，
 * 所以升級前必須先修正；已升級過的只提醒，不擋住補匯入打卡。
 */
function checkCells_(plan) {
  var labels = { distanceKm: '距離', paceMinPerKm: '配速', car: '車別', ascentM: '上坡', descentM: '下坡' };
  var problems = [];
  readRecords_('Legs').forEach(function (record) {
    Object.keys(labels).forEach(function (field) {
      var text = cellText_(record[field]);
      var isReadable = field === 'car' ? CARS.indexOf(text) !== -1 : text.trim() === '' || cellNumber_(text) !== null;
      if (!isReadable) problems.push('第 ' + cellText_(record.leg) + ' 棒的' + labels[field] + '「' + text + '」');
    });
  });
  if (!problems.length) return;
  var message = 'Legs 表有看不懂的內容，會被當成空白：' + problems.join('、') + '。距離與配速只能填數字（配速 6 分 30 秒填 6.5），車別只能填 A 或 B；說明文字請移到備註。';
  if (!plan.isMarked) throw new Error(message + '請先修正再執行，目前沒有做任何變更。');
  plan.lines.push('【提醒】' + message);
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
  if (!plan.isMarked) remindBlankLegs_(legs, plan);
}

/** 原本空白的棒次升級後會顯示棒位值；儲存格本身不會改，但要讓隊長先知道。 */
function remindBlankLegs_(legs, plan) {
  var slots = plan.slots.slice();
  if (slots.length < SLOT_KEYS.length) { // 上次中斷前已建立部分棒位
    var saved = loadSlots_();
    slots = SLOT_KEYS.map(function (key, index) {
      return plan.slots.filter(function (slot) { return slot.slot === key; })[0] || saved[index];
    });
  }
  legs.forEach(function (leg) {
    var slot = slots[SLOT_KEYS.indexOf(slotKeyOf_(leg.leg))];
    var shown = [['runner', '跑者 ', ''], ['car', '', ' 車'], ['paceMinPerKm', '配速 ', '']].filter(function (item) {
      return isBlank_(leg[item[0]]) && !isBlank_(slot[item[0]]);
    }).map(function (item) { return item[1] + slot[item[0]] + item[2]; });
    if (shown.length) plan.lines.push('【提醒】第 ' + leg.leg + ' 棒原為空白，升級後將顯示為棒位值：' + shown.join('、'));
  });
}

/** 非空值中至少兩個相同者；沒有則為 null。 */
function majority_(legs, field) {
  var values = legs.map(function (leg) { return leg[field]; }).filter(function (value) { return !isBlank_(value); });
  var found = values.filter(function (value, index) { return values.indexOf(value) !== index; });
  return found.length ? found[0] : null;
}

/** 把舊版 trackLog 有、事件表沒有的打卡補進 TrackEvents；規則見 Track.gs 的 planTrackImport_。 */
function planEvents_(spreadsheet, plan) {
  var settings = readSettings_();
  var result = planTrackImport_(settings, spreadsheet.getSheetByName('TrackEvents') ? loadTrackEvents_() : []);
  if (result.mismatch) {
    throw new Error('Settings 的 trackLog 與 TrackEvents 的第 ' + result.mismatch + ' 筆不一致，後面卻又相同，可能是手動改過，沒有做任何變更。' +
      '請把 trackLog 那一格改回與 trackSynced 相同的內容再執行一次；要更正時間請由隊長在網站上操作。');
  }
  plan.events = result.events;
  plan.lines = plan.lines.concat(result.notes);
  var added = result.events.filter(function (event) { return event.kind === 'handoff'; }).length;
  if (added) plan.lines.push('匯入 ' + added + ' 筆交棒打卡');
  plan.trackLog = settings.trackLog || '[]';
  plan.needsSync = plan.trackLog !== (settings.trackSynced || '[]');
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
  if (plan.needsSync) writeSettings_({ trackSynced: plan.trackLog }); // 這份 trackLog 已全部反映在事件表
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
