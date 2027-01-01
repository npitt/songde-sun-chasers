/**
 * 常數。只有純資料，載入時沒有副作用。
 * 需要由擁有者設定的值（Client ID、管理員信箱）放在 Script Properties，不寫在程式裡。
 */

var KB_ = 1024;
var MB_ = 1024 * 1024;

var PROP_CLIENT_ID = 'GOOGLE_CLIENT_ID';
var PROP_ADMIN_EMAILS = 'ADMIN_EMAILS';
var PROP_SPREADSHEET_ID = 'SPREADSHEET_ID';
var PROP_MEDIA_FOLDER_ID = 'MEDIA_FOLDER_ID';

/** 欄位順序就是試算表的欄位順序，不可任意調換。 */
var SHEET_HEADERS = {
  Users: ['email', 'name', 'nickname', 'picture', 'role', 'status', 'requestedAt', 'approvedAt', 'approvedBy'],
  Media: ['id', 'fileId', 'type', 'mimeType', 'name', 'caption', 'leg', 'uploaderEmail', 'createdAt', 'size', 'hidden', 'deleted'],
  Legs: ['leg', 'section', 'distanceKm', 'runner', 'car', 'paceMinPerKm', 'note',
    'ascentM', 'descentM', 'start', 'end', 'mapUrl'],
  Slots: ['slot', 'runner', 'car', 'paceMinPerKm'],
  TrackEvents: ['id', 'run', 'kind', 'count', 'at', 'deviceAt', 'receivedAt', 'byEmail', 'byCar',
    'delayMin', 'reason', 'refId', 'field', 'value'],
  RelayLog: ['at', 'byEmail', 'action', 'target', 'field', 'oldValue', 'newValue'],
  Settings: ['key', 'value'],
  Places: ['id', 'category', 'name', 'mapUrl', 'note', 'addedBy', 'createdAt', 'deleted'],
  Uploads: ['uploadId', 'email', 'size', 'mimeType', 'name', 'createdAt', 'expiresAt', 'status', 'lastActivityAt', 'progressBytes']
};
/** 缺少時在第一次使用時自動建立的工作表；其他工作表只由 setup() 或 upgradeRelayV2() 建立。 */
var AUTO_CREATED_SHEETS = ['Places'];

var DEFAULT_SETTINGS = {
  legsVersion: 1,
  startTime: '',
  maxImageBytes: 20 * MB_,
  maxVideoBytes: 200 * MB_,
  maxTotalBytes: 5 * 1024 * MB_,
  maxActiveUploads: 5, // 每人同時進行中的上傳數
  chatPerUserDaily: 30, // AI 小幫手：每人每天可問幾則
  chatTotalDaily: 300, // AI 小幫手：全隊每天合計
  allowedOrigins: 'https://npitt.github.io'
};

// guest（親友）只保留身分，不能讀任何隊內資料；外人看的進度走免登入的 publicProgress。
var ROLE_RANK = { guest: 1, member: 2, admin: 3 };
var STATUSES = ['approved', 'pending', 'revoked'];
var CARS = ['A', 'B', ''];
var LEG_COUNT = 30;

/** 棒次表 v2。棒位由棒次推導：第 1、11、21 棒是 A，依此類推。 */
var RELAY_SCHEMA = 2;
var LEGS_V1_COLUMNS = 7; // v2 之前 Legs 表的欄數
var SLOT_KEYS = 'ABCDEFGHIJ'.split('');
var DEFAULT_PACE = 6;
var DEFAULT_RUN = 'r0';
var ROUTE_FIELDS = ['distanceKm', 'ascentM', 'descentM', 'start', 'end', 'mapUrl'];
var ROUTE_UNLOCK_MS = 15 * 60 * 1000;
var MAX_CAPTAINS_PER_CAR = 2;

/** 預估用的係數；Settings 的 relayConfig 缺少或寫壞的欄位逐一用這裡的值。 */
var DEFAULT_RELAY_CONFIG = {
  round2: 1.03,
  round3: 1.06,
  night: 1.03,
  descent: 1.03,
  descentMinM: 150,
  cap: 1.15,
  bufferMin: 1,
  standbyMin: 20,
  mainScenario: 'sheet',
  finishLimitHours: 28,
  finishCutoffAt: '2027-04-11T13:00:00+08:00',
  cutoffs: {}
};
var RELAY_CONFIG_RANGES = {
  round2: [1, 2, '第二輪係數'],
  round3: [1, 2, '第三輪係數'],
  night: [1, 2, '夜間係數'],
  descent: [1, 2, '長下坡係數'],
  descentMinM: [0, 5000, '長下坡門檻'],
  cap: [1, 2, '係數上限'],
  bufferMin: [0, 30, '交棒緩衝分鐘'],
  standbyMin: [0, 120, '待命提前分鐘'],
  finishLimitHours: [1, 72, '終點關門時數']
};
var SCENARIOS = ['sheet', 'conservative'];

var LIMITS = {
  caption: 500,
  note: 200,
  section: 200,
  nickname: 30,
  fileName: 200,
  accountName: 100,
  url: 500,
  email: 254,
  idToken: 4096,
  body: 8 * MB_,
  pendingUsers: 500,
  rosterSize: 50,
  carInfo: 200,
  coordinate: 60,
  climbM: 5000,
  reason: 100,
  delayMin: 600,
  relayLog: 200,
  placeName: 60,
  placeNote: 200,
  places: 200,
  chatTurns: 12, // 一次帶上來的對話則數
  chatQuestion: 500,
  chatAnswer: 4000
};

var CHUNK_UNIT = 256 * KB_;
var CHUNK_SIZE = 5 * MB_; // 必須是 CHUNK_UNIT 的倍數
var UPLOAD_TTL_SECONDS = 21600; // 登記與快取都是 6 小時（CacheService 上限）
// Google 的續傳 session 約一週後失效；超過這段時間才能認定不會再產生檔案。
var SESSION_LIFETIME_MS = 8 * 24 * 3600 * 1000;
var UPLOAD_IDLE_MS = 30 * 60 * 1000; // 名額已滿時，超過這段時間沒有進度的上傳可被清除
var DIRECT_GRACE_MS = 2 * 3600 * 1000; // 可能是慢速直傳的上傳，建立後至少保留這麼久
var UPLOAD_TOUCH_MS = 60 * 1000; // 活動時間最多每分鐘寫入一次
var UPLOAD_ACTIVE = 'active';
var UPLOAD_COMPLETED = 'completed';
var UPLOAD_EXPIRED = 'expired';
var UPLOAD_CLEANED = 'cleaned';
var TOKEN_CACHE_SECONDS = 300;
var LOCK_WAIT_MS = 20000;

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_CONFIG = 'relay-v2-20270107';
