/**
 * 初始化全新的資料庫：由擁有者在 Apps Script 編輯器手動執行，可重複執行。
 * 已經有資料的線上資料庫一律改用 upgradeRelayV2()，不要用這個函式升級。
 * 只補上缺少的東西，不會覆蓋既有資料或重建已存在的試算表與資料夾。
 */
function setup() {
  if (typeof checkFilesComplete_ !== 'function') throw new Error('程式檔案不完整，沒有做任何變更。缺少或不是最新版：Upgrade.gs');
  checkFilesComplete_();
  resetStore_();
  withLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var spreadsheet = ensureSpreadsheet_(props);
    openedSpreadsheet_ = spreadsheet;
    checkHeadersPresent_(spreadsheet);
    // 既有的資料庫必須先由升級流程備份與檢查，才能替 Legs 加欄位；全新的則先建好標題。
    var isNew = !spreadsheet.getSheetByName('Legs') || headerColumns_(getSheet_('Legs'), 'Legs') === 0;
    Object.keys(SHEET_HEADERS).forEach(function (name) {
      if (isNew || (name !== 'Legs' && RELAY_SHEETS.indexOf(name) === -1)) ensureSheet_(spreadsheet, name);
    });
    // 先備份再補設定的預設值。
    migrateRelayV2_(spreadsheet, isNew).forEach(function (line) { Logger.log(line); });
    ensureSettings_();
    Logger.log('試算表：' + spreadsheet.getUrl());
    Logger.log('媒體資料夾：https://drive.google.com/drive/folders/' + ensureMediaFolder_(props));
  });

  var missing = [];
  if (!getProp_(PROP_CLIENT_ID)) missing.push(PROP_CLIENT_ID + '（Google 登入的 OAuth Client ID）');
  if (!adminEmails_().length) missing.push(PROP_ADMIN_EMAILS + '（管理員信箱，多個以逗號分隔）');
  if (missing.length) {
    Logger.log('【尚未完成】請到「專案設定 → 指令碼屬性」新增：' + missing.join('、'));
  } else {
    Logger.log('設定完成。');
  }
}

function ensureSpreadsheet_(props) {
  var id = getProp_(PROP_SPREADSHEET_ID);
  if (id) {
    try {
      return SpreadsheetApp.openById(id);
    } catch (err) {
      // 不自動重建，避免暫時性錯誤造成資料庫被換成空的。
      throw new Error('無法開啟 SPREADSHEET_ID 指定的試算表。若確定要重建，請先刪除這個指令碼屬性再執行 setup()。');
    }
  }
  var spreadsheet = SpreadsheetApp.create('松德追日小隊 網站資料庫');
  props.setProperty(PROP_SPREADSHEET_ID, spreadsheet.getId());
  spreadsheet.setSpreadsheetTimeZone('Asia/Taipei');
  spreadsheet.getSheets()[0].setName('Users');
  return spreadsheet;
}

function ensureMediaFolder_(props) {
  var id = getProp_(PROP_MEDIA_FOLDER_ID);
  if (id) {
    var folder = getDriveFile_(id);
    if (!folder || folder.trashed) {
      throw new Error('MEDIA_FOLDER_ID 指定的資料夾不存在、在垃圾桶，或不是由本腳本建立。若確定要重建，請先刪除這個指令碼屬性再執行 setup()。');
    }
    return id;
  }
  id = createDriveFolder_('松德追日小隊 相簿');
  props.setProperty(PROP_MEDIA_FOLDER_ID, id);
  return id;
}

/** 標題列空白但底下有資料：可能是誤刪標題，不可當成新表處理。 */
function checkHeadersPresent_(spreadsheet) {
  Object.keys(SHEET_HEADERS).forEach(function (name) {
    var sheet = spreadsheet.getSheetByName(name);
    if (!sheet || sheet.getLastRow() < 2) return;
    var header = sheet.getDataRange().getValues()[0].map(cellText_).join('');
    if (header === '') throw new Error('工作表「' + name + '」的標題列是空白的，但底下還有資料，沒有做任何變更。請還原標題列為：' + SHEET_HEADERS[name].join(', '));
  });
}

function ensureSheet_(spreadsheet, name) {
  var headers = SHEET_HEADERS[name];
  var sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  // 使用者可能刪掉了右側的空白欄；先補足，否則取範圍會失敗。
  var lacking = sheet.getMaxColumns ? headers.length - sheet.getMaxColumns() : 0;
  if (lacking > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), lacking);
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  var current = headerRange.getValues()[0].map(cellText_);
  var kept = current.join('\n').replace(/\n+$/, '').split('\n');
  var isOlderVersion = kept.length < headers.length && kept.join('\n') === headers.slice(0, kept.length).join('\n');
  if (current.join('') === '' || isOlderVersion) { // 新表，或舊版缺少後來新增在最右側的欄位
    var existing = current.join('') === '' ? 0 : kept.length; // 既有欄位的格式與內容都不動
    var added = headers.length - existing;
    sheet.getRange(1, existing + 1, sheet.getMaxRows(), added).setNumberFormat('@');
    sheet.getRange(1, existing + 1, 1, added).setValues([headers.slice(existing)]);
    sheet.setFrozenRows(1);
  } else if (current.join('\n') !== headers.join('\n')) {
    throw new Error('工作表「' + name + '」的標題列被改過，請還原為：' + headers.join(', '));
  }
}

function ensureLegRows_() {
  var existing = readRecords_('Legs').map(function (record) { return cellNumber_(record.leg); });
  var missing = [];
  for (var n = 1; n <= LEG_COUNT; n++) {
    if (existing.indexOf(n) === -1) missing.push(emptyLeg_(n));
  }
  appendRecords_('Legs', missing);
}

function ensureSettings_() {
  var existing = readRecords_('Settings').map(function (record) { return cellText_(record.key); });
  appendRecords_('Settings', Object.keys(DEFAULT_SETTINGS)
    .filter(function (key) { return existing.indexOf(key) === -1; })
    .map(function (key) { return { key: key, value: DEFAULT_SETTINGS[key] }; }));
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_SETUP = 'relay-v2-20270102';
