/**
 * Google Drive REST API 呼叫。
 *
 * 不使用 DriveApp：DriveApp 需要完整的 drive 權限（可存取擁有者整個雲端硬碟），
 * 這裡只用 drive.file（僅限本腳本建立的檔案）。因此媒體資料夾必須由 setup() 建立。
 *
 * OAuth access token 只在本檔案使用，不寫入記錄、快取或任何回應。
 */

var DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
var DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';

/** 呼叫 Drive API，回傳 {status, body}；allowed 以外的狀態碼視為錯誤。 */
function driveRequest_(method, path, payload, allowed) {
  var options = {
    method: method,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  };
  if (payload) {
    options.contentType = 'application/json; charset=UTF-8';
    options.payload = JSON.stringify(payload);
  }
  var response = UrlFetchApp.fetch(DRIVE_FILES_URL + path, options);
  var status = response.getResponseCode();
  if ((status < 200 || status >= 300) && (allowed || []).indexOf(status) === -1) {
    throw new Error('Drive API ' + method + ' 失敗：' + status + ' ' +
      String(response.getContentText()).slice(0, 300));
  }
  var text = response.getContentText();
  return { status: status, body: status < 300 && text ? JSON.parse(text) : null };
}

function createDriveFolder_(name) {
  return driveRequest_('post', '?fields=id', {
    name: name,
    mimeType: 'application/vnd.google-apps.folder'
  }).body.id;
}

/**
 * 依建立時間由新到舊列出媒體資料夾內的檔案，最多 maxPages 頁（每頁 1000 筆）。
 * 回傳 {files: [{id, uploadId}], complete}；complete 表示已列完整個資料夾。uploadId 來自建立 session 時寫入的 appProperties。
 */
function listMediaFolder_(maxPages) {
  var query = "'" + requireProp_(PROP_MEDIA_FOLDER_ID) + "' in parents and trashed = false";
  var files = [];
  var pageToken = '';
  for (var page = 0; page < maxPages; page++) {
    var body = driveRequest_('get', '?q=' + encodeURIComponent(query) +
      '&orderBy=' + encodeURIComponent('createdTime desc') + '&pageSize=1000&fields=' +
      encodeURIComponent('nextPageToken,files(id,appProperties)') +
      (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '')).body;
    (body.files || []).forEach(function (file) {
      files.push({ id: file.id, uploadId: (file.appProperties || {}).uploadId || '' });
    });
    pageToken = body.nextPageToken;
    if (!pageToken) return { files: files, complete: true };
  }
  return { files: files, complete: false };
}

/** 永久刪除（不進垃圾桶）。只用於從未登記到相簿的上傳殘留檔，讓空間立即釋出。 */
function deleteDriveFileForever_(fileId) {
  driveRequest_('delete', '/' + encodeURIComponent(fileId), null, [404]);
}

/** 找不到（或本腳本無權存取）時回傳 null。 */
function getDriveFile_(fileId) {
  return driveRequest_('get', '/' + encodeURIComponent(fileId) +
    '?fields=id,mimeType,size,parents,trashed', null, [404]).body;
}

function shareWithLink_(fileId) {
  driveRequest_('post', '/' + encodeURIComponent(fileId) + '/permissions?fields=id', {
    type: 'anyone',
    role: 'reader',
    allowFileDiscovery: false
  });
}

/**
 * 移到垃圾桶。垃圾桶內的檔案在永久刪除前仍可能透過連結開啟，所以先取消連結共用。
 * 檔案或權限已不存在時視為成功，讓呼叫端可以重試。
 */
function removeDriveFile_(fileId) {
  var path = '/' + encodeURIComponent(fileId);
  driveRequest_('delete', path + '/permissions/anyoneWithLink', null, [404]);
  driveRequest_('patch', path + '?fields=id', { trashed: true }, [404]);
}

/**
 * 建立續傳 session，回傳 session 網址。uploadId 寫入檔案的 appProperties，供清理殘留檔時辨識。
 *
 * 未實測的假設：帶上瀏覽器的 Origin 後，Google 會允許該來源直接 PUT 到 session。
 * UrlFetchApp 可能拒絕（拋出例外）或忽略 Origin 標頭；拋出例外時改為不帶 Origin 重試，
 * 此時瀏覽器直傳會因 CORS 失敗，前端須改走 uploadChunk 中繼。
 */
function createUploadSession_(uploadId, file, origin) {
  var headers = {
    Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
    'X-Upload-Content-Type': file.mimeType,
    'X-Upload-Content-Length': String(file.size),
    Origin: origin
  };
  var options = {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    headers: headers,
    payload: JSON.stringify({
      name: file.name,
      mimeType: file.mimeType,
      parents: [requireProp_(PROP_MEDIA_FOLDER_ID)],
      appProperties: { uploadId: uploadId }
    }),
    muteHttpExceptions: true
  };
  var response;
  try {
    response = UrlFetchApp.fetch(DRIVE_UPLOAD_URL, options);
  } catch (err) {
    logInternal_(err);
    delete headers.Origin;
    response = UrlFetchApp.fetch(DRIVE_UPLOAD_URL, options);
  }
  var status = response.getResponseCode();
  if (status !== 200) {
    var text = String(response.getContentText());
    if (text.indexOf('storageQuotaExceeded') !== -1) {
      throw new ApiError('QUOTA_EXCEEDED', '雲端硬碟空間不足，請聯絡隊長');
    }
    throw new Error('建立續傳 session 失敗：' + status + ' ' + text.slice(0, 300));
  }
  var sessionUrl = headerValue_(response.getAllHeaders(), 'Location');
  if (!/^https:\/\/([a-z0-9-]+\.)*googleapis\.com\//.test(sessionUrl)) {
    throw new Error('續傳 session 回應缺少有效的 Location');
  }
  return sessionUrl;
}

/**
 * 對 session 送出 PUT。bytes 為 null 時只查詢進度。
 * 回傳 {state: 'done'|'active'|'gone'|'error', nextOffset, fileId, status}。
 */
function putToSession_(sessionUrl, size, offset, bytes) {
  var range = bytes ? offset + '-' + (offset + bytes.length - 1) : '*';
  var response = UrlFetchApp.fetch(sessionUrl, {
    method: 'put',
    contentType: 'application/octet-stream',
    headers: { 'Content-Range': 'bytes ' + range + '/' + size },
    payload: bytes || '',
    followRedirects: false, // 308 在這裡代表「尚未完成」，不是轉址
    muteHttpExceptions: true
  });
  var status = response.getResponseCode();
  if (status === 200 || status === 201) {
    var body = JSON.parse(response.getContentText());
    return { state: 'done', nextOffset: size, fileId: body.id, status: status };
  }
  if (status === 308) {
    var next = nextOffsetFromRange_(headerValue_(response.getAllHeaders(), 'Range'));
    return { state: 'active', nextOffset: next, status: status };
  }
  return { state: status === 404 || status === 410 ? 'gone' : 'error', status: status };
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_DRIVE = 'relay-v2-20270104';
