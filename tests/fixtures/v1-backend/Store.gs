/**
 * 試算表存取層。所有儲存格都設成純文字格式，避免暱稱、說明被自動轉成日期或數字，
 * 讀取時再由 cellText_ / cellNumber_ / cellBool_ 轉回型別。
 */

var openedSpreadsheet_ = null;

/** 每次請求開始時呼叫；同一次請求內只開啟一次試算表。 */
function resetStore_() {
  openedSpreadsheet_ = null;
}

function getProp_(key) {
  return (PropertiesService.getScriptProperties().getProperty(key) || '').trim();
}

function requireProp_(key) {
  var value = getProp_(key);
  if (!value) throw new Error('Script Property 尚未設定：' + key);
  return value;
}

function getSheet_(name) {
  if (!openedSpreadsheet_) {
    openedSpreadsheet_ = SpreadsheetApp.openById(requireProp_(PROP_SPREADSHEET_ID));
  }
  var sheet = openedSpreadsheet_.getSheetByName(name);
  // 後來才新增的工作表（例如 Places）：第一次用到時自動建立，不必請擁有者重跑 setup()
  if (!sheet && SHEET_HEADERS[name]) {
    ensureSheet_(openedSpreadsheet_, name);
    sheet = openedSpreadsheet_.getSheetByName(name);
  }
  if (!sheet) throw new Error('找不到工作表：' + name + '，請重新執行 setup()');
  return sheet;
}

/** 一次讀取整張表，回傳 [{row, 欄位名: 原始值}]；略過第一欄空白的列。 */
function readRecords_(sheetName) {
  var values = getSheet_(sheetName).getDataRange().getValues();
  var headers = SHEET_HEADERS[sheetName];
  var records = [];
  for (var i = 1; i < values.length; i++) {
    if (cellText_(values[i][0]) === '') continue;
    var record = { row: i + 1 };
    for (var c = 0; c < headers.length; c++) record[headers[c]] = values[i][c];
    records.push(record);
  }
  return records;
}

function toRow_(sheetName, record) {
  return SHEET_HEADERS[sheetName].map(function (header) {
    var value = record[header];
    return value === null || value === undefined ? '' : escapeCell_(value);
  });
}

/** 從 firstRow 起寫入多筆；需要時先擴充列數。呼叫端必須持有鎖。 */
function writeRecords_(sheetName, firstRow, records) {
  if (!records.length) return;
  var sheet = getSheet_(sheetName);
  var missing = firstRow + records.length - 1 - sheet.getMaxRows();
  if (missing > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missing);
  sheet.getRange(firstRow, 1, records.length, SHEET_HEADERS[sheetName].length)
    .setNumberFormat('@')
    .setValues(records.map(function (record) { return toRow_(sheetName, record); }));
}

function appendRecords_(sheetName, records) {
  writeRecords_(sheetName, getSheet_(sheetName).getLastRow() + 1, records);
}

/**
 * 在腳本鎖內執行 fn。取得鎖後丟棄先前開啟的試算表，讓 fn 讀到前一個持鎖者寫入的資料；
 * 釋放前（包含發生例外時）把變更寫出。fn 內不可使用取得鎖之前讀到的列號或內容，
 * 也不應呼叫 Drive，以免長時間占用鎖。
 */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw new Error('等待鎖定逾時');
  try {
    SpreadsheetApp.flush();
    resetStore_();
    return fn();
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function readSettings_() {
  var raw = {};
  readRecords_('Settings').forEach(function (record) {
    raw[cellText_(record.key)] = record.value;
  });
  function limit(key) {
    var value = cellNumber_(raw[key]);
    return value !== null && value >= 0 ? value : DEFAULT_SETTINGS[key];
  }
  return {
    legsVersion: cellNumber_(raw.legsVersion) || DEFAULT_SETTINGS.legsVersion,
    startTime: cellText_(raw.startTime) || null,
    maxImageBytes: limit('maxImageBytes'),
    maxVideoBytes: limit('maxVideoBytes'),
    maxTotalBytes: limit('maxTotalBytes'),
    maxActiveUploads: limit('maxActiveUploads'),
    chatPerUserDaily: limit('chatPerUserDaily'),
    chatTotalDaily: limit('chatTotalDaily'),
    chatUsage: cellText_(raw.chatUsage),
    prepChecks: cellText_(raw.prepChecks),
    // 車輛分配：A、B 兩台車的駕駛與乘客說明，登入並核准的人都看得到。
    cars: { A: cellText_(raw.carA), B: cellText_(raw.carB) },
    // 隊員名單：核准時可直接挑選的暱稱，一行一個。只有管理員讀得到。
    // 進度打卡與位置分享連結的原始 JSON 文字，由 Track.gs 解析。
    trackLog: cellText_(raw.trackLog),
    shareLinks: cellText_(raw.shareLinks),
    roster: cellText_(raw.roster).split('\n').map(function (name) { return name.trim(); }).filter(Boolean),
    allowedOrigins: cellText_(raw.allowedOrigins).split(/[\s,]+/).filter(Boolean)
      .map(function (origin) { return origin.replace(/\/+$/, '').toLowerCase(); })
  };
}

/** 更新或新增設定值。呼叫端必須持有鎖。 */
function writeSettings_(changes) {
  var rows = {};
  readRecords_('Settings').forEach(function (record) {
    rows[cellText_(record.key)] = record.row;
  });
  Object.keys(changes).forEach(function (key) {
    var record = { key: key, value: changes[key] };
    if (rows[key]) writeRecords_('Settings', rows[key], [record]);
    else appendRecords_('Settings', [record]);
  });
}
