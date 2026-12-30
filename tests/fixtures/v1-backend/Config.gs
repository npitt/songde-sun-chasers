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
  Legs: ['leg', 'section', 'distanceKm', 'runner', 'car', 'paceMinPerKm', 'note'],
  Settings: ['key', 'value'],
  Places: ['id', 'category', 'name', 'mapUrl', 'note', 'addedBy', 'createdAt', 'deleted'],
  Uploads: ['uploadId', 'email', 'size', 'mimeType', 'name', 'createdAt', 'expiresAt', 'status', 'lastActivityAt', 'progressBytes']
};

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

var ROLE_RANK = { guest: 1, member: 2, admin: 3 };
var STATUSES = ['approved', 'pending', 'revoked'];
var CARS = ['A', 'B', ''];
var LEG_COUNT = 30;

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
  placeName: 60,
  placeNote: 200,
  placeUrl: 2000, // 從瀏覽器網址列複製的 Google 地圖網址常常超過 500 字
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
