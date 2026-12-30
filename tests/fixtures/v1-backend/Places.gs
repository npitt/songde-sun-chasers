/**
 * 地點清單：美食、住宿、去程路線與休息點。listPlaces、savePlace、deletePlace。
 * 每一筆可以附一個 Google 地圖連結，前端用它開導航；沒有連結時用名稱搜尋。
 */

var PLACE_CATEGORIES = ['food', 'stay', 'trip', 'other'];
// 住宿與去程是隊伍的行蹤，親友身分看不到
var PLACE_MEMBER_ONLY = ['stay', 'trip'];
var PLACE_URL_PATTERN = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|www\.google\.com\/maps|maps\.google\.com)(\/[^\s<>"'`\\]*)?$/;

function loadPlaces_() {
  return readRecords_('Places').map(function (record) {
    var category = cellText_(record.category);
    var mapUrl = cellText_(record.mapUrl);
    return {
      row: record.row,
      id: cellText_(record.id),
      category: PLACE_CATEGORIES.indexOf(category) === -1 ? 'other' : category,
      name: cellText_(record.name),
      mapUrl: PLACE_URL_PATTERN.test(mapUrl) ? mapUrl : '', // 試算表被改成其他網址時不回給前端
      note: cellText_(record.note),
      addedBy: cellText_(record.addedBy),
      createdAt: cellText_(record.createdAt),
      deleted: cellBool_(record.deleted)
    };
  }).filter(function (place) { return !place.deleted; });
}

function canSeePlace_(user, place) {
  return ROLE_RANK[user.role] >= ROLE_RANK.member || PLACE_MEMBER_ONLY.indexOf(place.category) === -1;
}

/** 給前端的資料：不含信箱，只有新增者的暱稱。 */
function placeDto_(place, user, nicknames) {
  return {
    id: place.id,
    category: place.category,
    name: place.name,
    mapUrl: place.mapUrl,
    note: place.note,
    addedBy: nicknames[place.addedBy] || '未設定暱稱',
    mine: place.addedBy === user.email,
    createdAt: place.createdAt
  };
}

function nicknamesByEmail_() {
  var map = {};
  loadUsers_().forEach(function (user) { if (user.nickname) map[user.email] = user.nickname; });
  return map;
}

function actionListPlaces_(user) {
  var nicknames = nicknamesByEmail_();
  return {
    places: loadPlaces_().filter(function (place) { return canSeePlace_(user, place); })
      .map(function (place) { return placeDto_(place, user, nicknames); })
  };
}

function checkPlaceUrl_(value) {
  if (typeof value !== 'string' || value.length > LIMITS.placeUrl) throw badRequest_('地圖連結格式有誤');
  var url = value.trim();
  if (url === '') return '';
  if (!PLACE_URL_PATTERN.test(url)) {
    throw badRequest_('地圖連結請貼上 Google 地圖的分享連結（開頭是 https://maps.app.goo.gl/ 或 https://www.google.com/maps）');
  }
  return url;
}

/** 新增（不帶 id）或修改（帶 id；只能改自己新增的，管理員可改全部）。 */
function actionSavePlace_(user, params) {
  var id = params.id === undefined ? null : checkId_(params.id, '地點代號');
  var category = checkOneOf_(params.category, PLACE_CATEGORIES, '分類');
  var name = checkLine_(params.name, LIMITS.placeName, '名稱');
  if (!name) throw badRequest_('請填寫名稱');
  var mapUrl = checkPlaceUrl_(params.mapUrl === undefined ? '' : params.mapUrl);
  var note = checkLine_(params.note === undefined ? '' : params.note, LIMITS.placeNote, '備註');

  return withLock_(function () {
    var places = loadPlaces_();
    var place;
    if (id) {
      place = places.filter(function (p) { return p.id === id; })[0];
      if (!place) throw new ApiError('NOT_FOUND', '找不到這個地點，可能已被刪除');
      if (user.role !== 'admin' && place.addedBy !== user.email) {
        throw new ApiError('FORBIDDEN', '只能修改自己新增的地點');
      }
    } else {
      if (places.length >= LIMITS.places) throw new ApiError('QUOTA_EXCEEDED', '地點清單已滿，請先刪除不需要的項目');
      place = { row: null, id: Utilities.getUuid(), addedBy: user.email, createdAt: new Date().toISOString(), deleted: false };
    }
    place.category = category;
    place.name = name;
    place.mapUrl = mapUrl;
    place.note = note;
    if (place.row) writeRecords_('Places', place.row, [place]);
    else appendRecords_('Places', [place]);
    return placeDto_(place, user, nicknamesByEmail_());
  });
}

function actionDeletePlace_(user, params) {
  var id = checkId_(params.id, '地點代號');
  return withLock_(function () {
    var place = loadPlaces_().filter(function (p) { return p.id === id; })[0];
    if (!place) return {}; // 已被刪除
    if (user.role !== 'admin' && place.addedBy !== user.email) {
      throw new ApiError('FORBIDDEN', '只能刪除自己新增的地點');
    }
    place.deleted = true;
    writeRecords_('Places', place.row, [place]);
    return {};
  });
}

// ---- 貼上 Google 地圖連結，自動帶出店名與分類 ----
// 不需要 Google 的金鑰：短連結會轉址到含店名的完整網址，後端只讀轉址的目的地，不下載頁面內容。

var PLACE_SHORT_HOST = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//;
// 轉址只跟到 Google 地圖自己的網址，其他一律不連，避免被拿來探測別的網站
var PLACE_REDIRECT_OK = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|www\.google\.com\/maps|maps\.google\.com)[\/?]/;
var PLACE_MAX_HOPS = 3;
var PLACE_STAY_WORDS = /飯店|旅館|民宿|酒店|旅店|旅舍|會館|渡假|度假|青年旅|背包客|hotel|hostel|resort|villa|b&b|\binn\b/i;
var PLACE_TRIP_WORDS = /休息站|服務區|加油站|交流道|停車場|車站|轉運站|便利商店|7-eleven|全家便利|集合/i;

/** 沿著短連結的轉址走，回傳最後的完整網址；連不上或轉到別處時回傳目前拿到的網址。 */
function resolveMapUrl_(url) {
  var current = url;
  for (var hop = 0; hop < PLACE_MAX_HOPS && PLACE_SHORT_HOST.test(current); hop++) {
    var response;
    try {
      response = UrlFetchApp.fetch(current, { method: 'get', followRedirects: false, muteHttpExceptions: true });
    } catch (err) {
      break;
    }
    var status = response.getResponseCode();
    var next = headerValue_(response.getAllHeaders(), 'Location');
    if (status < 300 || status >= 400 || !PLACE_REDIRECT_OK.test(next) || next.length > 4000) break;
    current = next;
  }
  return current;
}

/** 從完整的 Google 地圖網址取出店名；取不到時回傳 ''。 */
function placeNameFromUrl_(url) {
  var raw = '';
  var place = /\/maps\/place\/([^\/@?#]+)/.exec(url);
  if (place) raw = place[1];
  else {
    var query = /[?&](?:q|query)=([^&#]+)/.exec(url);
    if (query) raw = query[1];
  }
  var name;
  try { name = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch (err) { return ''; }
  name = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  // 只有座標（例如 22.76,121.04）不算店名
  if (!name || /^[-\d.,\s°'"NSEW]+$/i.test(name)) return '';
  return truncate_(name, LIMITS.placeName).trim();
}

function guessPlaceCategory_(name) {
  if (PLACE_STAY_WORDS.test(name)) return 'stay';
  if (PLACE_TRIP_WORDS.test(name)) return 'trip';
  return 'food'; // 清單以美食為主；猜錯時隊員在儲存前可以改
}

/** 貼上連結後先查一次：回傳猜到的名稱與分類，由隊員確認、修改後再存。 */
function actionLookupPlace_(user, params) {
  var mapUrl = checkPlaceUrl_(params.mapUrl);
  if (!mapUrl) throw badRequest_('請貼上 Google 地圖的分享連結');
  var name = placeNameFromUrl_(resolveMapUrl_(mapUrl));
  return { mapUrl: mapUrl, name: name, category: name ? guessPlaceCategory_(name) : 'food' };
}
