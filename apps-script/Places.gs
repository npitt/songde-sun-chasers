/**
 * 地點清單：美食、住宿、去程路線與休息點。listPlaces、savePlace、deletePlace。
 * 每一筆可以附一個 Google 地圖連結，前端用它開導航；沒有連結時用名稱搜尋。
 */

var PLACE_CATEGORIES = ['food', 'stay', 'trip', 'other'];
// 住宿與去程是隊伍的行蹤，親友身分看不到
var PLACE_MEMBER_ONLY = ['stay', 'trip'];
var PLACE_SHORT_URL_PATTERN = /^https:\/\/goo\.gl\/maps\/[A-Za-z0-9_-]+$/;

/** 與棒次表的地圖連結同一套規則（isMapUrl_），另外接受舊式短網址；前端 relay-calc.js 的 isPlaceUrl 必須相同。 */
function isPlaceUrl_(value) {
  return isMapUrl_(value) ||
    (typeof value === 'string' && value.length <= LIMITS.url && PLACE_SHORT_URL_PATTERN.test(value));
}

function loadPlaces_() {
  return readRecords_('Places').map(function (record) {
    var category = cellText_(record.category);
    var mapUrl = cellText_(record.mapUrl);
    return {
      row: record.row,
      id: cellText_(record.id),
      category: PLACE_CATEGORIES.indexOf(category) === -1 ? 'other' : category,
      name: cellText_(record.name),
      mapUrl: isPlaceUrl_(mapUrl) ? mapUrl : '', // 試算表被改成其他網址時不回給前端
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

function placeNicknames_() {
  var map = {};
  loadUsers_().forEach(function (user) { if (user.nickname) map[user.email] = user.nickname; });
  return map;
}

function actionListPlaces_(user) {
  var nicknames = placeNicknames_();
  return {
    places: loadPlaces_().filter(function (place) { return canSeePlace_(user, place); })
      .map(function (place) { return placeDto_(place, user, nicknames); })
  };
}

function checkPlaceUrl_(value) {
  if (typeof value !== 'string' || value.length > LIMITS.url) throw badRequest_('地圖連結格式有誤');
  var url = value.trim();
  if (url === '') return '';
  if (!isPlaceUrl_(url)) {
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
    return placeDto_(place, user, placeNicknames_());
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

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_PLACES = 'relay-v2-20270102';
