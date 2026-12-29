/**
 * 初始化：由擁有者在 Apps Script 編輯器手動執行，可重複執行。
 * 只補上缺少的東西，不會覆蓋既有資料或重建已存在的試算表與資料夾。
 */
function setup() {
  resetStore_();
  withLock_(function () {
    var props = PropertiesService.getScriptProperties();
    var spreadsheet = ensureSpreadsheet_(props);
    openedSpreadsheet_ = spreadsheet;
    Object.keys(SHEET_HEADERS).forEach(function (name) { ensureSheet_(spreadsheet, name); });
    ensureLegRows_();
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

function ensureSheet_(spreadsheet, name) {
  var headers = SHEET_HEADERS[name];
  var sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  var headerRange = sheet.getRange(1, 1, 1, headers.length);
  var current = headerRange.getValues()[0].map(cellText_);
  var kept = current.join('\n').replace(/\n+$/, '').split('\n');
  var isOlderVersion = kept.length < headers.length && kept.join('\n') === headers.slice(0, kept.length).join('\n');
  if (current.join('') === '' || isOlderVersion) { // 新表，或舊版缺少後來新增在最右側的欄位
    sheet.getRange(1, 1, sheet.getMaxRows(), headers.length).setNumberFormat('@');
    headerRange.setValues([headers]);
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
