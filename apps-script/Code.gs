/**
 * Web App 入口：解析請求、驗證身分、檢查角色、分派 action、統一錯誤格式。
 */

/** 可以安全回給前端的錯誤；其他例外一律轉成 INTERNAL。 */
function ApiError(code, message) {
  this.name = 'ApiError';
  this.code = code;
  this.message = message;
}

/**
 * action 對照表。minRole 為 null 表示只要登入（不論是否核准）即可呼叫。
 * handler(user, params) 的 user 已完成驗證與角色檢查。
 * isPublic: true 是唯一免登入的標記，目前只有 publicProgress；handler 不會收到請求內容，回應只能放可以公開的欄位。
 * 隊內資料一律要 member 以上：guest 角色仍保留（隊長可再改成 member），但看不到任何隊內資料。
 */
function getActions_() {
  return {
    publicProgress: { isPublic: true, minRole: null, handler: actionPublicProgress_ },
    me: { minRole: null, handler: actionMeRenewing_ },
    signIn: { minRole: null, handler: actionSignIn_ },
    listMedia: { minRole: 'member', handler: actionListMedia_ },
    initUpload: { minRole: 'member', handler: actionInitUpload_ },
    uploadChunk: { minRole: 'member', handler: actionUploadChunk_ },
    uploadStatus: { minRole: 'member', handler: actionUploadStatus_ },
    completeUpload: { minRole: 'member', handler: actionCompleteUpload_ },
    cancelUpload: { minRole: 'member', handler: actionCancelUpload_ },
    updateMedia: { minRole: 'member', handler: actionUpdateMedia_ },
    deleteMedia: { minRole: 'member', handler: actionDeleteMedia_ },
    setMediaHidden: { minRole: 'admin', handler: actionSetMediaHidden_ },
    getLegs: { minRole: 'member', handler: actionGetLegs_ },
    saveLegs: { minRole: 'member', handler: actionSaveLegs_ },
    setPace: { minRole: 'member', handler: actionSetPace_ },
    applyCalibration: { minRole: 'member', handler: actionApplyCalibration_ },
    listRelayLog: { minRole: 'admin', handler: actionListRelayLog_ },
    listPlaces: { minRole: 'member', handler: actionListPlaces_ },
    lookupPlace: { minRole: 'member', handler: actionLookupPlace_ },
    savePlace: { minRole: 'member', handler: actionSavePlace_ },
    deletePlace: { minRole: 'member', handler: actionDeletePlace_ },
    chat: { minRole: 'member', handler: actionChat_ },
    getPrep: { minRole: 'member', handler: actionGetPrep_ },
    setPrepCheck: { minRole: 'member', handler: actionSetPrepCheck_ },
    getTrack: { minRole: 'member', handler: actionGetTrack_ },
    checkIn: { minRole: 'member', handler: actionCheckIn_ },
    setShareLink: { minRole: 'member', handler: actionSetShareLink_ },
    resetTrack: { minRole: 'admin', handler: actionResetTrack_ },
    listUsers: { minRole: 'admin', handler: actionListUsers_ },
    setUser: { minRole: 'admin', handler: actionSetUser_ },
    setRoster: { minRole: 'admin', handler: actionSetRoster_ },
    adminStats: { minRole: 'admin', handler: actionAdminStats_ }
  };
}

function doPost(e) {
  try {
    resetStore_();
    return jsonOutput_({ ok: true, data: dispatch_(parseBody_(e)) });
  } catch (err) {
    return jsonOutput_({ ok: false, error: toPublicError_(err) });
  }
}

/** 健康檢查，不讀取也不洩漏任何資料。 */
function doGet() {
  return jsonOutput_({ ok: true, data: { status: 'up' } });
}

function parseBody_(e) {
  var raw = e && e.postData && e.postData.contents;
  if (typeof raw !== 'string' || raw === '') {
    throw new ApiError('BAD_REQUEST', '請求內容有誤，請重新整理頁面');
  }
  if (raw.length > LIMITS.body) {
    throw new ApiError('TOO_LARGE', '送出的內容過大，請重新整理頁面後再試');
  }
  var body;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    throw new ApiError('BAD_REQUEST', '請求內容有誤，請重新整理頁面');
  }
  if (!isPlainObject_(body)) {
    throw new ApiError('BAD_REQUEST', '請求內容有誤，請重新整理頁面');
  }
  return body;
}

function dispatch_(body) {
  var actions = getActions_();
  if (typeof body.action !== 'string' ||
      !Object.prototype.hasOwnProperty.call(actions, body.action)) {
    throw new ApiError('BAD_REQUEST', '不支援的操作，請重新整理頁面');
  }
  var action = actions[body.action];
  // 公開的操作在驗身分之前就分出去：帶不帶憑證、憑證對不對都不看，回應才會完全相同。
  if (action.isPublic === true) return action.handler();
  // 帶網站憑證就驗憑證，否則驗 Google ID token；兩者都只確認身分，權限一律再查 Users 表。
  var identity = body.sessionToken !== undefined ? verifySession_(body.sessionToken) : verifyIdToken_(body.idToken);
  var user = resolveUser_(identity);
  if (action.minRole) requireRole_(user, action.minRole);
  return action.handler(user, body);
}

function toPublicError_(err) {
  if (err instanceof ApiError) {
    return { code: err.code, message: err.message };
  }
  logInternal_(err);
  return { code: 'INTERNAL', message: '系統發生錯誤，請稍後再試' };
}

/** 記錄內部錯誤；網址的查詢字串可能含 ID token 或續傳 session，先去除。 */
function logInternal_(err) {
  var text = String((err && err.stack) || err).replace(/\?[^\s'")]*/g, '?[已遮蔽]');
  console.error(text);
}

function jsonOutput_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_CODE = 'relay-v2-20270107';
