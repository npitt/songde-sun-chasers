/**
 * 上傳流程：initUpload、uploadChunk、uploadStatus、completeUpload、cancelUpload，以及逾期上傳的清理。
 *
 * 每個上傳在建立 session 前先登記到 Uploads 表（status: active），登記中的大小計入總量；
 * 之後變成 completed（已寫入 Media），或 expired（逾時、閒置、失敗或取消，釋放配額）；
 * expired 在確認 Drive 沒有殘留檔、也不可能再產生之後，才變成終態 cleaned。
 * 上傳檔案只能經由 discardFile_ 移除，它保證不會動到已在 Media 的檔案。
 * uploadId 完成後直接成為 Media 的 id，因此即使快取過期，重複 completeUpload 仍然冪等。
 */

function loadUploads_() {
  return readRecords_('Uploads').map(function (record) {
    return {
      row: record.row,
      uploadId: cellText_(record.uploadId),
      email: cellText_(record.email).toLowerCase(),
      size: cellNumber_(record.size) || 0,
      mimeType: cellText_(record.mimeType),
      name: cellText_(record.name),
      createdAt: cellText_(record.createdAt),
      createdMs: Date.parse(cellText_(record.createdAt)) || 0,
      expiresAt: cellText_(record.expiresAt),
      expiresMs: Date.parse(cellText_(record.expiresAt)) || 0,
      status: cellText_(record.status),
      lastActivityAt: cellText_(record.lastActivityAt),
      lastActivityMs: Date.parse(cellText_(record.lastActivityAt)) || 0,
      progressBytes: cellNumber_(record.progressBytes) || 0
    };
  });
}

function isActiveUpload_(upload) {
  return upload.status === UPLOAD_ACTIVE && upload.expiresMs > Date.now();
}

function activeUploads_() {
  return loadUploads_().filter(isActiveUpload_);
}

function setUploadStatus_(upload, status) {
  upload.status = status;
  writeRecords_('Uploads', upload.row, [upload]);
}

/** 已用 = 相簿內的檔案 + 進行中的上傳（excludeId 除外）。必須在鎖內呼叫。 */
function checkQuota_(extraBytes, settings, excludeId) {
  var active = activeUploads_().filter(function (upload) { return upload.uploadId !== excludeId; });
  if (totalBytes_(loadMedia_()) + totalBytes_(active) + extraBytes > settings.maxTotalBytes) {
    throw new ApiError('QUOTA_EXCEEDED', '雲端空間已達上限。請聯絡隊長');
  }
}

/** 檢查配額並登記一筆進行中的上傳，兩者在同一把鎖內完成。 */
function reserveUpload_(uploadId, record) {
  withLock_(function () {
    var settings = readSettings_();
    var mine = activeUploads_().filter(function (upload) { return upload.email === record.email; });
    if (mine.length >= settings.maxActiveUploads) {
      throw new ApiError('QUOTA_EXCEEDED', '你有 ' + mine.length +
        ' 個上傳尚未完成，請先完成或取消。若是中斷的上傳，請約 ' + UPLOAD_IDLE_MS / 60000 + ' 分鐘後再試');
    }
    checkQuota_(record.size, settings);
    var now = Date.now();
    appendRecords_('Uploads', [{
      uploadId: uploadId,
      email: record.email,
      size: record.size,
      mimeType: record.mimeType,
      name: record.name,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + UPLOAD_TTL_SECONDS * 1000).toISOString(),
      status: UPLOAD_ACTIVE,
      lastActivityAt: new Date(now).toISOString(),
      progressBytes: 0
    }]);
  });
}

/**
 * 釋放進行中登記的名額與配額，回傳是否真的釋放了一筆。呼叫端須先確認權限。
 * mayRelease(upload)（可省略）在鎖內以最新資料判斷：回傳 false 表示放棄，也可拋出 ApiError。
 * 已不是進行中的登記不做任何事；已在 Media 的（前次完成到一半）改標為 completed，不算釋放。
 */
function releaseUpload_(uploadId, mayRelease) {
  var released = withLock_(function () {
    var upload = loadUploads_().filter(function (u) { return u.uploadId === uploadId; })[0];
    if (!upload || (mayRelease && !mayRelease(upload)) || upload.status !== UPLOAD_ACTIVE) return false;
    var inMedia = isInMedia_(uploadId);
    setUploadStatus_(upload, inMedia ? UPLOAD_COMPLETED : UPLOAD_EXPIRED);
    return !inMedia;
  });
  // 讓仍在傳送的分頁立即收到 NOT_FOUND，而不是傳完才發現失效。
  if (released) CacheService.getScriptCache().remove('upload:' + uploadId);
  return released;
}

/** 記錄上傳活動。為了少寫試算表，一分鐘內不重複記錄；失敗不影響上傳。 */
function touchUpload_(uploadId, progressBytes) {
  function find() {
    return activeUploads_().filter(function (upload) {
      return upload.uploadId === uploadId && Date.now() - upload.lastActivityMs >= UPLOAD_TOUCH_MS;
    })[0];
  }
  try {
    if (!find()) return;
    withLock_(function () {
      var upload = find();
      if (!upload) return;
      upload.lastActivityAt = new Date().toISOString();
      upload.progressBytes = Math.max(upload.progressBytes, progressBytes);
      writeRecords_('Uploads', upload.row, [upload]);
    });
  } catch (err) {
    logInternal_(err);
  }
}

/**
 * 本人名額已滿時，清除自己閒置超過 30 分鐘的上傳（例如手機重新整理後遺留的）。
 * 瀏覽器直傳時後端看不到活動，所以先向 session 查詢：進度比已知的多就視為有活動，重新計時。
 * 寧可多占名額也不中斷慢速直傳，因此查詢失敗，或沒有前進但可能仍在直傳
 * （從未中繼、且建立未滿 2 小時）時一律保留。
 */
function releaseIdleUploads_(user, maxActive) {
  var mine = activeUploads_().filter(function (upload) { return upload.email === user.email; });
  if (mine.length < maxActive) return;
  mine.forEach(function (seen) {
    try {
      if (isInMedia_(seen.uploadId)) {
        releaseUpload_(seen.uploadId); // 只會改標為 completed
        return;
      }
      if (Date.now() - seen.lastActivityMs < UPLOAD_IDLE_MS) return;
      var record = cachedUpload_(seen.uploadId);
      // 快取已遺失時 completeUpload 不可能成功，不必保留。
      if (record) {
        var relayed = CacheService.getScriptCache().get('relay:' + seen.uploadId);
        var result = putToSession_(record.sessionUrl, record.size, 0, null);
        if (result.state === 'error') return;
        if (result.state !== 'gone') {
          if (result.nextOffset > Math.max(seen.progressBytes, Number(relayed) || 0)) {
            touchUpload_(seen.uploadId, result.nextOffset);
            return;
          }
          if (relayed === null && Date.now() - seen.createdMs < DIRECT_GRACE_MS) return;
        }
      }
      var released = releaseUpload_(seen.uploadId, function (upload) {
        return upload.lastActivityAt === seen.lastActivityAt; // 查詢期間又有活動就不清除
      });
      if (released) deleteSessionFile_(seen.uploadId, record);
    } catch (err) {
      logInternal_(err);
    }
  });
}

function actionInitUpload_(user, params) {
  var name = sanitizeFileName_(params.name);
  var type = mediaTypeOf_(params.mimeType);
  if (!isInteger_(params.size, 1, Number.MAX_SAFE_INTEGER)) throw badRequest_('檔案是空的或無法讀取大小，請重新選擇檔案');
  if (typeof params.origin !== 'string') throw badRequest_('無法辨識網站來源，請從活動網站上傳');

  var settings = readSettings_();
  var origin = params.origin.toLowerCase();
  if (settings.allowedOrigins.indexOf(origin) === -1) throw badRequest_('這個網址不允許上傳，請從活動網站上傳');
  var maxBytes = type === 'image' ? settings.maxImageBytes : settings.maxVideoBytes;
  if (params.size > maxBytes) {
    throw new ApiError('TOO_LARGE', '檔案超過大小上限：' + (type === 'image' ? '照片' : '影片') +
      '不可超過 ' + Math.floor(maxBytes / MB_) + ' MB');
  }
  tryCleanupUploads_();
  releaseIdleUploads_(user, settings.maxActiveUploads);

  var record = {
    email: user.email,
    name: name,
    mimeType: params.mimeType.toLowerCase(),
    size: params.size
  };
  var uploadId = Utilities.getUuid();
  reserveUpload_(uploadId, record);
  try {
    record.sessionUrl = createUploadSession_(uploadId, record, origin);
  } catch (err) {
    releaseUpload_(uploadId);
    throw err;
  }
  CacheService.getScriptCache().put('upload:' + uploadId, JSON.stringify(record), UPLOAD_TTL_SECONDS);
  return { uploadId: uploadId, sessionUrl: record.sessionUrl, chunkSize: CHUNK_SIZE };
}

/** 快取中的 {email, name, mimeType, size, sessionUrl}；不存在時回傳 null。 */
function cachedUpload_(uploadId) {
  var cached = CacheService.getScriptCache().get('upload:' + uploadId);
  return cached ? JSON.parse(cached) : null;
}

/** 取得本人的上傳紀錄；別人的 uploadId 與不存在的回應相同。 */
function loadUpload_(user, uploadId) {
  var record = cachedUpload_(uploadId);
  if (!record) {
    // 快取可能提早被清掉，session 網址就找不回來了；釋放本人的登記讓他能重新上傳。
    if (activeUploads_().some(function (upload) {
      return upload.uploadId === uploadId && upload.email === user.email;
    })) releaseUpload_(uploadId);
    throw uploadGone_();
  }
  if (record.email !== user.email) throw uploadGone_();
  record.uploadId = uploadId;
  return record;
}

function uploadGone_() {
  return new ApiError('NOT_FOUND', '這次上傳已失效，請重新上傳');
}

function sessionGone_(record) {
  releaseUpload_(record.uploadId);
  return uploadGone_();
}

function querySession_(record) {
  var result = putToSession_(record.sessionUrl, record.size, 0, null);
  if (result.state === 'gone') throw sessionGone_(record);
  if (result.state === 'error') throw new Error('查詢續傳 session 失敗：' + result.status);
  return result;
}

function toProgress_(result) {
  return { done: result.state === 'done', nextOffset: result.nextOffset };
}

function actionUploadStatus_(user, params) {
  var record = loadUpload_(user, checkId_(params.uploadId, '上傳代號'));
  var result = querySession_(record);
  touchUpload_(record.uploadId, result.nextOffset);
  return toProgress_(result);
}

function actionUploadChunk_(user, params) {
  var record = loadUpload_(user, checkId_(params.uploadId, '上傳代號'));
  if (!isInteger_(params.offset, 0, record.size - 1)) throw badRequest_('上傳進度有誤，請重新上傳');
  var bytes = decodeChunk_(params.dataBase64);
  var end = params.offset + bytes.length;
  if (end > record.size) throw badRequest_('上傳內容超出檔案大小，請重新上傳');
  if (end < record.size && bytes.length % CHUNK_UNIT !== 0) {
    throw badRequest_('上傳分段大小有誤，請重新上傳');
  }
  var result = putToSession_(record.sessionUrl, record.size, params.offset, bytes);
  if (result.state === 'gone') throw sessionGone_(record);
  if (result.state === 'error') {
    // 可能是暫時錯誤或重送已收過的區段：以 session 的實際進度為準，沒有前進才算失敗。
    var failedStatus = result.status;
    result = querySession_(record);
    if (result.state !== 'done' && result.nextOffset <= params.offset) {
      throw new Error('中繼上傳失敗：' + failedStatus);
    }
  }
  // 記下中繼的進度，讓閒置判斷能分辨「中繼中斷」與「可能仍在直傳」。
  CacheService.getScriptCache().put('relay:' + record.uploadId, String(result.nextOffset), UPLOAD_TTL_SECONDS);
  touchUpload_(record.uploadId, result.nextOffset);
  return toProgress_(result);
}

/**
 * 取消上傳。順序是先在鎖內釋放登記，再刪除 Drive 檔案：completeUpload 只接受進行中的登記，
 * 所以釋放成功後這個檔案就不可能再進入相簿，可以安全刪除。
 */
function actionCancelUpload_(user, params) {
  var uploadId = checkId_(params.uploadId, '上傳代號');
  var cached = cachedUpload_(uploadId);
  var completed = false;
  var released = releaseUpload_(uploadId, function (upload) {
    if (user.role !== 'admin' && upload.email !== user.email) {
      throw new ApiError('FORBIDDEN', '只能取消自己的上傳');
    }
    completed = upload.status === UPLOAD_COMPLETED || isInMedia_(uploadId);
    return true;
  });
  if (completed) throw new ApiError('CONFLICT', '這個檔案已上傳完成，如要移除請到相簿刪除');
  if (released) deleteSessionFile_(uploadId, cached);
  return {};
}

/** 所有已登記到相簿的 id（含已標記刪除的）：{id: true}。 */
function mediaIds_() {
  var ids = {};
  readRecords_('Media').forEach(function (record) { ids[cellText_(record.id)] = true; });
  return ids;
}

/** 是否已登記到相簿（含已標記刪除的）；fileId 可省略。 */
function isInMedia_(uploadId, fileId) {
  return readRecords_('Media').some(function (record) {
    return cellText_(record.id) === uploadId || (fileId && cellText_(record.fileId) === fileId);
  });
}

/**
 * 移除未進入相簿的上傳檔案；所有移除上傳檔案的路徑都必須經過這裡。
 * 只能在登記已不是 active 之後、鎖外呼叫：completeUpload 只接受進行中的登記，
 * 所以這時不在 Media 的檔案之後也不會再進入 Media。
 * remove 是 deleteDriveFileForever_ 或 removeDriveFile_。回傳是否已移除。
 */
function discardFile_(uploadId, fileId, remove) {
  resetStore_(); // 重新讀取，不使用先前開啟的內容
  if (isInMedia_(uploadId, fileId)) {
    console.error('略過移除：檔案已在相簿中，上傳代號 ' + uploadId);
    return false;
  }
  remove(fileId);
  return true;
}

/**
 * 釋放登記後，永久刪除 session 已產生的檔案。
 * 失敗或仍在傳輸中時只記錄；登記仍是 expired，cleanupUploads_ 之後會再清除。
 */
function deleteSessionFile_(uploadId, record) {
  if (!record) return;
  try {
    var result = putToSession_(record.sessionUrl, record.size, 0, null);
    if (result.state !== 'done' || !result.fileId) return;
    if (discardFile_(uploadId, result.fileId, deleteDriveFileForever_)) {
      var outcome = {};
      outcome[uploadId] = UPLOAD_CLEANED;
      settleExpired_(outcome);
    }
  } catch (err) {
    logInternal_(err);
  }
}

/** 釋放登記並把不合格的檔案移到垃圾桶；若登記已被其他請求處理，就不動檔案。 */
function rejectUpload_(uploadId, fileId) {
  if (!releaseUpload_(uploadId)) return;
  try {
    discardFile_(uploadId, fileId, removeDriveFile_);
  } catch (err) {
    logInternal_(err); // 登記已是 expired，之後由 cleanupUploads_ 清除
  }
}

function decodeChunk_(dataBase64) {
  if (typeof dataBase64 !== 'string' || dataBase64 === '') throw badRequest_('沒有收到上傳內容，請重新上傳');
  if (dataBase64.length > Math.ceil(CHUNK_SIZE / 3) * 4) {
    throw new ApiError('TOO_LARGE', '上傳分段過大，請重新上傳');
  }
  var bytes;
  try {
    bytes = Utilities.base64Decode(dataBase64);
  } catch (err) {
    throw badRequest_('上傳內容有誤，請重新上傳');
  }
  if (!bytes.length || bytes.length > CHUNK_SIZE) throw badRequest_('上傳分段大小有誤，請重新上傳');
  return bytes;
}

function actionCompleteUpload_(user, params) {
  var uploadId = checkId_(params.uploadId, '上傳代號');
  var caption = params.caption === undefined || params.caption === null
    ? '' : checkText_(params.caption, LIMITS.caption, '說明');
  var leg = params.leg === undefined ? null : checkLegOrNull_(params.leg);

  repairCompleted_(uploadId);
  var existing = findCompleted_(user, uploadId);
  if (existing) return mediaDtoFor_(existing, user);

  var record = loadUpload_(user, uploadId);
  var session = querySession_(record);
  if (session.state !== 'done') throw badRequest_('檔案尚未上傳完成');
  var file = checkUploadedFile_(record, session.fileId);
  shareWithLink_(file.id);

  var item;
  try {
    item = withLock_(function () {
      var done = findCompleted_(user, uploadId);
      if (done) return done;
      // 登記可能剛被清理標為逾期，此時檔案即將被刪除，不可再寫入相簿。
      var upload = activeUploads_().filter(function (u) { return u.uploadId === uploadId; })[0];
      if (!upload) throw uploadGone_();
      checkQuota_(record.size, readSettings_(), uploadId);
      var created = {
        id: uploadId,
        fileId: file.id,
        type: mediaTypeOf_(file.mimeType),
        mimeType: file.mimeType,
        name: record.name,
        caption: caption,
        leg: leg,
        uploaderEmail: user.email,
        createdAt: new Date().toISOString(),
        size: record.size,
        hidden: false,
        deleted: false
      };
      // 兩筆寫入在同一把鎖、同一次 flush。先寫 Media：若第二筆失敗，重試時由 repairCompleted_ 補標。
      appendRecords_('Media', [created]);
      setUploadStatus_(upload, UPLOAD_COMPLETED);
      return created;
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === 'QUOTA_EXCEEDED') rejectUpload_(uploadId, file.id);
    throw err;
  }
  return mediaDtoFor_(item, user);
}

/** 前次完成時若已寫入 Media 卻沒能標記登記，在這裡補標為 completed。失敗不影響回應。 */
function repairCompleted_(uploadId) {
  try {
    var unfinished = loadUploads_().some(function (upload) {
      return upload.uploadId === uploadId && upload.status === UPLOAD_ACTIVE;
    });
    if (unfinished && isInMedia_(uploadId)) releaseUpload_(uploadId);
  } catch (err) {
    logInternal_(err);
  }
}

/** 這個 uploadId 是否已登記；已刪除或被隱藏的回 NOT_FOUND，避免重複登記。 */
function findCompleted_(user, uploadId) {
  var row = readRecords_('Media').filter(function (record) {
    return cellText_(record.id) === uploadId;
  })[0];
  if (!row) return null;
  if (cellText_(row.uploaderEmail).toLowerCase() !== user.email) throw uploadGone_();
  return findVisibleMedia_(user, uploadId);
}

/**
 * 以 Drive 的實際資料確認檔案位置、大小與類型；不符者移到垃圾桶。
 *
 * MIME 刻意只比對大類（image/ 或 video/）與宣告一致，不要求子類型相同：
 * 不同手機與瀏覽器對同一種檔案的子類型寫法不一（例如 image/jpg 與 image/jpeg、HEIC、MOV），
 * Drive 也可能正規化。相簿的顯示方式只取決於大類，內容由 Google 的網域提供。
 */
function checkUploadedFile_(record, fileId) {
  if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(fileId)) {
    throw new Error('續傳 session 未回傳有效的 fileId');
  }
  var file = getDriveFile_(fileId);
  if (!file || file.trashed) throw sessionGone_(record);
  if ((file.parents || []).indexOf(requireProp_(PROP_MEDIA_FOLDER_ID)) === -1) {
    throw new Error('上傳的檔案不在媒體資料夾內');
  }
  var sameType = String(file.mimeType).toLowerCase().split('/')[0] === record.mimeType.split('/')[0];
  if (Number(file.size) !== record.size || !sameType) {
    rejectUpload_(record.uploadId, file.id);
    throw sameType
      ? badRequest_('收到的檔案大小不符，請重新上傳')
      : new ApiError('UNSUPPORTED_TYPE', '收到的檔案類型不符，請重新上傳');
  }
  return file;
}

/** 順帶清理：每次只處理少量，失敗只記錄，不影響使用者的操作。 */
function tryCleanupUploads_() {
  try {
    cleanupUploads_(20, 1, 5);
  } catch (err) {
    logInternal_(err);
  }
}

/** 供擁有者手動執行，或在編輯器設定時間觸發器（建議每天一次）。 */
function cleanupUploads() {
  resetStore_();
  var result = cleanupUploads_(500, 20, 100);
  Logger.log('標記逾期 ' + result.expired + ' 筆，刪除殘留檔 ' + result.deleted + ' 個。');
}

/**
 * 1. 把逾時未完成的登記標為 expired，釋放配額；已在 Media 的改標為 completed。
 * 2. 刪除屬於 expired 登記、且不在 Media 表的 Drive 檔案。瀏覽器手上的 session 在登記逾期後仍可能
 *    寫入檔案，所以每次都重新檢查，直到確認清除為止。
 * 只刪除能對應到 expired 登記的檔案；來源不明的檔案一律不動。
 */
function cleanupUploads_(maxRows, maxPages, maxFiles) {
  var now = Date.now();
  function isOverdue(upload) { return upload.status === UPLOAD_ACTIVE && upload.expiresMs <= now; }

  var expired = 0;
  if (loadUploads_().some(isOverdue)) {
    expired = withLock_(function () {
      var overdue = loadUploads_().filter(isOverdue).slice(0, maxRows);
      var inMedia = mediaIds_();
      return overdue.filter(function (upload) {
        // 前次完成到一半的，檔案其實已在相簿（含已標記刪除），補標即可。
        setUploadStatus_(upload, inMedia[upload.uploadId] ? UPLOAD_COMPLETED : UPLOAD_EXPIRED);
        return upload.status === UPLOAD_EXPIRED;
      }).length;
    });
  }

  // 最久沒處理的排前面；刪除失敗的會更新時間而排到後面，不會擋住其他檔案。
  var pending = loadUploads_()
    .filter(function (upload) { return upload.status === UPLOAD_EXPIRED; })
    .sort(function (a, b) { return a.lastActivityMs - b.lastActivityMs; });
  if (!pending.length) return { expired: expired, deleted: 0 };

  var listing = listMediaFolder_(maxPages);
  var fileIds = {};
  listing.files.forEach(function (file) { fileIds[file.uploadId] = file.id; });

  var inMedia = mediaIds_();
  var outcome = {};
  var attempts = 0;
  var deleted = 0;
  pending.forEach(function (upload) {
    if (inMedia[upload.uploadId]) {
      outcome[upload.uploadId] = UPLOAD_COMPLETED;
      return;
    }
    var fileId = fileIds[upload.uploadId];
    if (!fileId) {
      // 已列完整個資料夾都沒有檔案，且 session 已失效：不可能再有殘留。
      if (listing.complete && now - upload.createdMs > SESSION_LIFETIME_MS) {
        outcome[upload.uploadId] = UPLOAD_CLEANED;
      }
      return;
    }
    if (attempts >= maxFiles) return;
    attempts++;
    try {
      if (discardFile_(upload.uploadId, fileId, deleteDriveFileForever_)) {
        deleted++;
        outcome[upload.uploadId] = UPLOAD_CLEANED;
      } else {
        outcome[upload.uploadId] = UPLOAD_COMPLETED; // 其實已在相簿中
      }
    } catch (err) {
      logInternal_(err);
      outcome[upload.uploadId] = UPLOAD_EXPIRED; // 保留，下次再試
    }
  });
  settleExpired_(outcome);
  return { expired: expired, deleted: deleted };
}

/** 記錄清理結果 {uploadId: 新狀態}；只更新仍是 expired 的登記，並把處理時間寫入 lastActivityAt。 */
function settleExpired_(outcome) {
  if (!Object.keys(outcome).length) return;
  withLock_(function () {
    var now = new Date().toISOString();
    loadUploads_().forEach(function (upload) {
      if (upload.status !== UPLOAD_EXPIRED || !outcome[upload.uploadId]) return;
      upload.lastActivityAt = now;
      setUploadStatus_(upload, outcome[upload.uploadId]);
    });
  });
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_UPLOADS = 'relay-v2-20270107';
