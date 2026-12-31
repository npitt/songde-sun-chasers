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
  // 第一次用到時自動建立，不必請擁有者重跑 setup()。只限清單內的工作表：棒次、設定、交棒紀錄等
  // 找不到時（例如被改名）必須報錯，自動補一張空的會讓升級預檢誤以為資料是空白的
  if (!sheet && AUTO_CREATED_SHEETS.indexOf(name) !== -1) {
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

/** 只寫入某一列的指定欄位，其他欄位不動。呼叫端必須持有鎖。 */
function writeCells_(sheetName, row, values) {
  var sheet = getSheet_(sheetName);
  Object.keys(values).forEach(function (field) {
    var column = SHEET_HEADERS[sheetName].indexOf(field) + 1;
    var value = values[field];
    sheet.getRange(row, column, 1, 1).setNumberFormat('@')
      .setValues([[value === null || value === undefined ? '' : escapeCell_(value)]]);
  });
}

/** 解析存在儲存格裡的 JSON 物件；空白或被手改壞時回傳 null。 */
function parseJsonObject_(text) {
  try {
    var value = JSON.parse(text);
    return isPlainObject_(value) ? value : null;
  } catch (err) {
    return null;
  }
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
    // 進度打卡與位置分享連結的原始 JSON 文字，由 Track.gs 解析。
    trackLog: cellText_(raw.trackLog),
    shareLinks: cellText_(raw.shareLinks),
    // 隊伍通話的 Google Meet 連結，直接填在試算表；只回給隊員。格式不對就當成沒有。
    meetUrl: isMeetUrl_(cellText_(raw.meetUrl)) ? cellText_(raw.meetUrl) : '',
    // trackLog 上次與事件表一致時的內容；和 trackLog 不同代表舊版後端之後又改過。
    trackSynced: cellText_(raw.trackSynced),
    // 棒次表 v2。relaySchema 由升級函式最後寫入；沒有它就視為尚未升級。
    relayReady: cellNumber_(raw.relaySchema) === RELAY_SCHEMA,
    relayConfig: parseRelayConfig_(cellText_(raw.relayConfig)),
    captains: parseCaptains_(cellText_(raw.captains)),
    trackRun: /^[A-Za-z0-9-]{1,64}$/.test(cellText_(raw.trackRun)) ? cellText_(raw.trackRun) : DEFAULT_RUN,
    racePlan: parseRacePlan_(cellText_(raw.racePlan)),
    routeUnlockUntil: isIsoTime_(cellText_(raw.routeUnlockUntil)) ? cellText_(raw.routeUnlockUntil) : null,
    // 隊員名單：核准時可直接挑選的暱稱，一行一個。只有管理員讀得到。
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

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_STORE = 'relay-v2-20270106';
