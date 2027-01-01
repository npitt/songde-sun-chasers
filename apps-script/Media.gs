/**
 * 媒體清單與管理：listMedia、updateMedia、deleteMedia、setMediaHidden。
 */

/** 讀取所有未刪除的媒體。 */
function loadMedia_() {
  return readRecords_('Media')
    .filter(function (record) { return !cellBool_(record.deleted); })
    .map(function (record) {
      var createdAt = cellText_(record.createdAt);
      return {
        row: record.row,
        id: cellText_(record.id),
        fileId: cellText_(record.fileId),
        type: cellText_(record.type),
        mimeType: cellText_(record.mimeType),
        name: cellText_(record.name),
        caption: cellText_(record.caption),
        leg: cellNumber_(record.leg),
        uploaderEmail: cellText_(record.uploaderEmail).toLowerCase(),
        createdAt: createdAt,
        createdMs: Date.parse(createdAt) || 0,
        size: cellNumber_(record.size) || 0,
        hidden: cellBool_(record.hidden),
        deleted: false
      };
    });
}

function totalBytes_(media) {
  return media.reduce(function (sum, item) { return sum + item.size; }, 0);
}

/** 不含上傳者 email；hidden 只有 admin 會收到 true。 */
function toMediaDto_(item, viewer, uploader) {
  return {
    id: item.id,
    fileId: item.fileId,
    type: item.type,
    name: item.name,
    caption: item.caption,
    leg: item.leg,
    uploaderNickname: displayName_(uploader),
    mine: item.uploaderEmail === viewer.email,
    createdAt: item.createdAt,
    size: item.size,
    hidden: viewer.role === 'admin' && item.hidden
  };
}

function mediaDtoFor_(item, viewer) {
  return toMediaDto_(item, viewer, findByEmail_(loadUsers_(), item.uploaderEmail));
}

/** 新到舊；同一毫秒以 id 決定順序，讓分頁穩定。 */
function compareMedia_(a, b) {
  if (a.createdMs !== b.createdMs) return b.createdMs - a.createdMs;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** cursor 是上一頁最後一筆的「毫秒_id」，新增或刪除項目不會造成重複或遺漏。 */
function parseCursor_(cursor) {
  if (cursor === undefined || cursor === null) return null;
  var match = typeof cursor === 'string' && /^(\d{1,15})_([A-Za-z0-9-]{1,64})$/.exec(cursor);
  if (!match) throw badRequest_('相簿分頁資料有誤，請重新整理頁面');
  return { createdMs: Number(match[1]), id: match[2] };
}

function actionListMedia_(user, params) {
  var limit = params.limit === undefined || params.limit === null ? 30 : params.limit;
  if (!isInteger_(limit, 1, Number.MAX_SAFE_INTEGER)) throw badRequest_('每頁數量有誤，請重新整理頁面');
  limit = Math.min(limit, 60);
  var cursor = parseCursor_(params.cursor);
  var type = params.type === undefined || params.type === null
    ? null : checkOneOf_(params.type, ['image', 'video'], '類型');
  var leg = params.leg === undefined ? null : checkLegOrNull_(params.leg);
  var uploader = params.uploader === undefined || params.uploader === null
    ? null : checkLine_(params.uploader, LIMITS.nickname, '上傳者');

  var usersByEmail = {};
  loadUsers_().forEach(function (u) { usersByEmail[u.email] = u; });

  var matches = loadMedia_().filter(function (item) {
    return (user.role === 'admin' || !item.hidden) &&
      (type === null || item.type === type) &&
      (leg === null || item.leg === leg) &&
      (uploader === null || displayName_(usersByEmail[item.uploaderEmail]) === uploader) &&
      (cursor === null || compareMedia_(cursor, item) < 0);
  }).sort(compareMedia_);

  var page = matches.slice(0, limit);
  var last = page[page.length - 1];
  return {
    items: page.map(function (item) {
      return toMediaDto_(item, user, usersByEmail[item.uploaderEmail]);
    }),
    nextCursor: matches.length > limit ? last.createdMs + '_' + last.id : null
  };
}

/** 對看不到的項目（不存在、已刪除、被隱藏）一律回 NOT_FOUND。 */
function findVisibleMedia_(user, id) {
  var item = loadMedia_().filter(function (m) { return m.id === id; })[0];
  if (!item || (item.hidden && user.role !== 'admin')) {
    throw new ApiError('NOT_FOUND', '找不到這個檔案');
  }
  return item;
}

function findEditableMedia_(user, id) {
  var item = findVisibleMedia_(user, id);
  if (user.role !== 'admin' && item.uploaderEmail !== user.email) {
    throw new ApiError('FORBIDDEN', '只能修改自己上傳的檔案');
  }
  return item;
}

function saveMedia_(item) {
  writeRecords_('Media', item.row, [item]);
}

function actionUpdateMedia_(user, params) {
  var id = checkId_(params.id, '檔案代號');
  if (params.caption === undefined && params.leg === undefined) throw badRequest_('沒有要更新的內容');
  var caption = params.caption === undefined
    ? undefined : checkText_(params.caption, LIMITS.caption, '說明');
  var leg = params.leg === undefined ? undefined : checkLegOrNull_(params.leg);
  var item = withLock_(function () {
    var found = findEditableMedia_(user, id);
    if (caption !== undefined) found.caption = caption;
    if (leg !== undefined) found.leg = leg;
    saveMedia_(found);
    return found;
  });
  return mediaDtoFor_(item, user);
}

function actionDeleteMedia_(user, params) {
  var id = checkId_(params.id, '檔案代號');
  // 先處理雲端硬碟再標記：若中途失敗，項目仍在清單中，可以重試。
  removeDriveFile_(findEditableMedia_(user, id).fileId);
  withLock_(function () {
    var item = loadMedia_().filter(function (m) { return m.id === id; })[0];
    if (!item) return; // 已被同時進行的另一個請求標記
    item.deleted = true;
    saveMedia_(item);
  });
  return {};
}

function actionSetMediaHidden_(user, params) {
  var id = checkId_(params.id, '檔案代號');
  if (typeof params.hidden !== 'boolean') throw badRequest_('隱藏設定有誤，請重新整理頁面');
  var item = withLock_(function () {
    var found = findVisibleMedia_(user, id);
    found.hidden = params.hidden;
    saveMedia_(found);
    return found;
  });
  return mediaDtoFor_(item, user);
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_MEDIA = 'relay-v2-20270107';
