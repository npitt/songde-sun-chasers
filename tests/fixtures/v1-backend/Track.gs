/**
 * 比賽當天的進度：交棒打卡（getTrack、checkIn、resetTrack）與
 * 各人的 Google 地圖位置分享連結（setShareLink）。
 *
 * 網站本身不讀取任何人的 GPS。真實位置由隊員自己在 Google 地圖 App 開啟分享，
 * 這裡只保存對方貼上的分享連結，而且只回給已核准的隊員。
 */

var TRACK_SLOTS = LEG_COUNT + 1; // 30 棒的出發時間，加上抵達終點的時間
var SHARE_LINK_PATTERN = /^https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]{5,64}(\?[A-Za-z0-9_=&.%-]{0,100})?$/;

/** 第 i 項是第 i+1 棒的出發時間；第 31 項是抵達終點的時間。格式不對的資料視為沒有紀錄。 */
function parseTrackLog_(text) {
  var value;
  try {
    value = JSON.parse(text || '[]');
  } catch (err) {
    return [];
  }
  if (!Array.isArray(value)) return [];
  var log = [];
  for (var i = 0; i < value.length && i < TRACK_SLOTS; i++) {
    if (typeof value[i] !== 'string' || isNaN(Date.parse(value[i]))) break;
    log.push(value[i]);
  }
  return log;
}

/** { email: 分享連結 }；格式不對的項目略過。 */
function parseShareLinks_(text) {
  var value;
  try {
    value = JSON.parse(text || '{}');
  } catch (err) {
    return {};
  }
  var links = {};
  if (!isPlainObject_(value)) return links;
  Object.keys(value).forEach(function (email) {
    if (typeof value[email] === 'string' && SHARE_LINK_PATTERN.test(value[email])) links[email] = value[email];
  });
  return links;
}

function checkShareLink_(value) {
  if (typeof value !== 'string' || value.length > LIMITS.url) throw badRequest_('連結格式有誤');
  var url = value.trim();
  if (url === '') return '';
  if (!SHARE_LINK_PATTERN.test(url)) {
    throw badRequest_('請貼上 Google 地圖 App「分享位置」產生的連結（開頭是 https://maps.app.goo.gl/）');
  }
  return url;
}

function actionGetTrack_(user) {
  var settings = readSettings_();
  var out = { log: parseTrackLog_(settings.trackLog), now: new Date().toISOString() };
  // 分享連結等同位置資訊，親友身分拿不到。
  if (ROLE_RANK[user.role] >= ROLE_RANK.member) {
    var links = parseShareLinks_(settings.shareLinks);
    out.myLink = links[user.email] || '';
    out.links = loadUsers_().filter(function (other) {
      return other.status === 'approved' && ROLE_RANK[other.role] >= ROLE_RANK.member &&
        other.nickname && links[other.email];
    }).map(function (other) {
      return { nickname: other.nickname, url: links[other.email] };
    });
  }
  return out;
}

/**
 * 打卡或復原。count 是呼叫端看到的打卡筆數，和目前不同表示別人剛按過，回 CONFLICT，
 * 避免兩個人同時按而跳過一棒。at 可補登較早的時間。
 */
function actionCheckIn_(user, params) {
  if (!isInteger_(params.count, 0, TRACK_SLOTS)) throw badRequest_('打卡資料有誤，請重新整理後再試');
  var undo = params.undo === true;
  if (params.undo !== undefined && typeof params.undo !== 'boolean') throw badRequest_('打卡資料有誤，請重新整理後再試');
  var at = null;
  if (!undo && params.at !== undefined && params.at !== null) at = Date.parse(checkStartTime_(params.at));

  return withLock_(function () {
    var log = parseTrackLog_(readSettings_().trackLog);
    if (params.count !== log.length) {
      throw new ApiError('CONFLICT', '其他人剛剛已經更新打卡紀錄，畫面已不是最新，請重新整理');
    }
    if (undo) {
      if (!log.length) throw badRequest_('目前沒有可以復原的打卡');
      log.pop();
    } else {
      if (log.length >= TRACK_SLOTS) throw badRequest_('已經抵達終點，沒有下一棒可以打卡');
      var now = Date.now();
      var time = at === null ? now : at;
      if (time > now + 60000) throw badRequest_('打卡時間不可以是未來的時間');
      if (log.length && time < Date.parse(log[log.length - 1])) {
        throw badRequest_('打卡時間不可以早於上一棒的出發時間');
      }
      log.push(new Date(time).toISOString());
    }
    writeSettings_({ trackLog: JSON.stringify(log) });
    return { log: log };
  });
}

/** 清除全部打卡紀錄（賽前演練後使用）。 */
function actionResetTrack_(admin) {
  return withLock_(function () {
    requireRole_(findByEmail_(loadUsers_(), admin.email) || newUser_(admin.identity), 'admin');
    writeSettings_({ trackLog: '[]' });
    return { log: [] };
  });
}

/** 儲存或清除自己的分享連結；只能改自己的。 */
function actionSetShareLink_(user, params) {
  var url = checkShareLink_(params.url);
  return withLock_(function () {
    var links = parseShareLinks_(readSettings_().shareLinks);
    if (url) links[user.email] = url;
    else delete links[user.email];
    writeSettings_({ shareLinks: JSON.stringify(links) });
    return { myLink: url };
  });
}
