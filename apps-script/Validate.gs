/**
 * 純邏輯：輸入驗證、字串安全化與型別轉換。不呼叫任何 Google 服務。
 */

function badRequest_(message) {
  return new ApiError('BAD_REQUEST', message);
}

function isPlainObject_(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInteger_(value, min, max) {
  return typeof value === 'number' && isFinite(value) &&
    Math.floor(value) === value && value >= min && value <= max;
}

/** 必須是字串且不超過 maxLength；移除不可見控制字元（保留 tab 與換行）。 */
function checkText_(value, maxLength, label) {
  if (typeof value !== 'string') throw badRequest_(label + '必須是文字');
  if (value.length > maxLength) throw badRequest_(label + '不可超過 ' + maxLength + ' 字');
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** 單行文字：另外把連續空白合併並去除頭尾空白。 */
function checkLine_(value, maxLength, label) {
  return checkText_(value, maxLength, label).replace(/\s+/g, ' ').trim();
}

/** null 表示不指定棒次。 */
function checkLegOrNull_(value) {
  if (value === null) return null;
  if (!isInteger_(value, 1, LEG_COUNT)) throw badRequest_('棒次必須是 1 到 ' + LEG_COUNT + ' 的整數');
  return value;
}

function checkNumberOrNull_(value, min, max, label) {
  if (value === null) return null;
  if (typeof value !== 'number' || !isFinite(value) || value < min || value > max) {
    throw badRequest_(label + '必須是 ' + min + ' 到 ' + max + ' 的數字');
  }
  return value;
}

function checkOneOf_(value, allowed, label) {
  if (typeof value !== 'string' || allowed.indexOf(value) === -1) {
    throw badRequest_(label + '不是有效的值');
  }
  return value;
}

function checkIntegerOrNull_(value, min, max, label) {
  if (value !== null && !isInteger_(value, min, max)) {
    throw badRequest_(label + '必須是 ' + min + ' 到 ' + max + ' 的整數');
  }
  return value;
}

/**
 * Google 地圖連結白名單，棒次表與地點清單共用；前端 relay-calc.js 的 isMapUrl 必須用完全相同的三條規則：
 *   1. 整串符合 MAP_URL_PATTERN（www 與 maps.google.com 的路徑須以 /maps 開頭；maps.google.com 另可只有根路徑）。
 *   2. 不含 MAP_URL_FORBIDDEN：「..」、百分比編碼的 . 與 \。%2F 可以：店家頁的網址常有 !16s%2Fg%2F…。
 *   3. 問號之前的路徑必須是有效的編碼。反覆還原 ASCII 的百分比編碼直到不再變化（最多 5 次，仍在變化就不收），
 *      結果不可含 MAP_URL_UNSAFE：「..」、反斜線、控制字元、名為 url 的區段（Google 的轉址頁；後面接 ; ? # 也算）。
 */
var MAP_URL_PATTERN = /^https:\/\/((maps\.app\.goo\.gl|goo\.gl\/maps)\/[A-Za-z0-9_-]+\/?|(www|maps)\.google\.com\/maps(\/[A-Za-z0-9\-._~:\/@!$&()*+,;=%]*)?|maps\.google\.com\/?)(\?[A-Za-z0-9\-._~:\/?@!$&()*+,;=%]*)?$/;
var MAP_URL_FORBIDDEN = /\.\.|\\|%(2e|5c)/i;
var MAP_URL_UNSAFE = /\.\.|[\\\u0000-\u001f\u007f]|\/url([\/;?#]|$)/i;
var MAP_URL_DECODE_LIMIT = 5;

function isMapUrl_(value) {
  if (typeof value !== 'string' || value.length > LIMITS.url || !MAP_URL_PATTERN.test(value) || MAP_URL_FORBIDDEN.test(value)) return false;
  var path = value.split('?')[0];
  try {
    decodeURIComponent(path);
  } catch (err) {
    return false;
  }
  for (var i = 0; i < MAP_URL_DECODE_LIMIT; i++) {
    var next = path.replace(/%[0-7][0-9a-f]/gi, function (code) { return String.fromCharCode(parseInt(code.slice(1), 16)); });
    if (next === path) return !MAP_URL_UNSAFE.test(path);
    path = next;
  }
  return false;
}

/** 隊伍通話只收 Google Meet 的會議連結；前端 track.js 的 MEET_LINK 必須用相同的規則。 */
function isMeetUrl_(value) {
  return typeof value === 'string' && /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(value);
}

/** 空字串代表清除。 */
function checkMapUrl_(value, label) {
  if (typeof value === 'string' && value.trim() === '') return '';
  if (!isMapUrl_(value)) throw badRequest_(label + '必須是 Google 地圖的連結');
  return value;
}

/** Media 的 id 與 uploadId 都是後端產生的 UUID。 */
function checkId_(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(value)) {
    throw badRequest_(label + '有誤，請重新整理頁面');
  }
  return value;
}

function checkEmail_(value) {
  if (typeof value !== 'string' || value.length > LIMITS.email ||
      !/^[^\s@]+@[^\s@]+$/.test(value.trim())) {
    throw badRequest_('電子郵件格式錯誤');
  }
  return value.trim().toLowerCase();
}

function isIsoTime_(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !isNaN(Date.parse(value));
}

/** 帶時區的 ISO 8601 字串，或 null。 */
function checkStartTime_(value) {
  if (value === null) return null;
  if (!isIsoTime_(value)) {
    throw badRequest_('出發時間格式錯誤，請重新選擇日期與時間');
  }
  return value;
}

/** 回傳 'image' 或 'video'。 */
function mediaTypeOf_(mimeType) {
  var match = typeof mimeType === 'string' &&
    /^(image|video)\/[a-z0-9][a-z0-9.+-]{0,99}$/i.exec(mimeType);
  if (!match) throw new ApiError('UNSUPPORTED_TYPE', '只能上傳照片或影片');
  return match[1].toLowerCase();
}

/** 去除路徑、控制與雙向文字控制字元；過長時截短主檔名並保留副檔名。 */
function sanitizeFileName_(value) {
  if (typeof value !== 'string' || value.length > 1000) throw badRequest_('檔名有誤或過長，請重新命名後再上傳');
  var name = value
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim();
  if (!name) name = 'upload';
  if (name.length > LIMITS.fileName) {
    var match = /\.[A-Za-z0-9]{1,10}$/.exec(name);
    var ext = match ? match[0] : '';
    name = truncate_(name, LIMITS.fileName - ext.length) + ext;
  }
  return name;
}

/** 截短字串，不留下半個代理對（例如被切開的 emoji）。 */
function truncate_(text, maxLength) {
  return text.slice(0, maxLength).replace(/[\ud800-\udbff]$/, '');
}

/** 防公式注入：危險開頭的字串前面加上單引號。 */
function escapeCell_(value) {
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
}

/**
 * escapeCell_ 的反向。試算表視儲存格格式，可能吃掉也可能保留開頭的單引號，
 * 兩種情況讀出來都要得到使用者原本輸入的文字。
 */
function cellText_(value) {
  if (value === null || value === undefined) return '';
  if (Object.prototype.toString.call(value) === '[object Date]') return value.toISOString();
  return String(value).replace(/^'(?=[=+\-@\t\r])/, '');
}

function cellNumber_(value) {
  var text = cellText_(value).trim();
  if (text === '') return null;
  var number = Number(text);
  return isFinite(number) ? number : null;
}

function cellBool_(value) {
  return value === true || /^true$/i.test(cellText_(value));
}

/** 不分大小寫取得回應標頭；找不到時回傳 ''。 */
function headerValue_(headers, name) {
  var keys = Object.keys(headers || {});
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === name.toLowerCase()) {
      var value = headers[keys[i]];
      return String(Array.isArray(value) ? value[0] : value);
    }
  }
  return '';
}

/** 'bytes=0-42' → 43；沒有 Range 表示尚未收到任何位元組。 */
function nextOffsetFromRange_(range) {
  var match = /(\d+)-(\d+)\s*$/.exec(range || '');
  return match ? Number(match[2]) + 1 : 0;
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_VALIDATE = 'relay-v2-20270106';
