/**
 * 身分驗證（Google ID token）與角色授權。
 */

/** 驗證 ID token，回傳 {email, name, picture}。 */
function verifyIdToken_(idToken) {
  if (typeof idToken !== 'string' || idToken.length > LIMITS.idToken ||
      !/^[A-Za-z0-9._-]+$/.test(idToken)) {
    throw unauthenticated_();
  }
  var clientId = requireProp_(PROP_CLIENT_ID);
  var cache = CacheService.getScriptCache();
  var cacheKey = 'token:' + sha256Hex_(idToken);
  var cached = cache.get(cacheKey);
  if (cached) return identityFromClaims_(JSON.parse(cached), clientId);

  var response = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { method: 'get', muteHttpExceptions: true }
  );
  var status = response.getResponseCode();
  if (status === 429 || status >= 500) throw new Error('tokeninfo 暫時無法使用：' + status);
  if (status !== 200) throw unauthenticated_();

  var info = JSON.parse(response.getContentText());
  var claims = {
    aud: info.aud,
    iss: info.iss,
    exp: info.exp,
    email: info.email,
    email_verified: info.email_verified,
    name: info.name,
    picture: info.picture
  };
  var identity = identityFromClaims_(claims, clientId);
  var ttl = Math.min(TOKEN_CACHE_SECONDS, Math.floor(Number(claims.exp) - Date.now() / 1000));
  if (ttl > 0) cache.put(cacheKey, JSON.stringify(claims), ttl);
  return identity;
}

/** 檢查 claims；快取命中時也會重新檢查一次。 */
function identityFromClaims_(claims, clientId) {
  var issuerOk = claims.iss === 'accounts.google.com' || claims.iss === 'https://accounts.google.com';
  var verified = claims.email_verified === true || claims.email_verified === 'true';
  var notExpired = Number(claims.exp) > Date.now() / 1000;
  if (claims.aud !== clientId || !issuerOk || !verified || !notExpired ||
      typeof claims.email !== 'string' || !claims.email) {
    throw unauthenticated_();
  }
  var picture = typeof claims.picture === 'string' ? claims.picture : '';
  return {
    email: claims.email.trim().toLowerCase(),
    name: truncate_(String(claims.name || '').replace(/\s+/g, ' ').trim(), LIMITS.accountName),
    picture: /^https:\/\/\S+$/.test(picture) && picture.length <= LIMITS.url ? picture : ''
  };
}

function unauthenticated_() {
  return new ApiError('UNAUTHENTICATED', '登入已失效，請重新登入');
}

function sha256Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); })
    .join('');
}

function adminEmails_() {
  return getProp_(PROP_ADMIN_EMAILS).split(/[\s,]+/).filter(Boolean)
    .map(function (email) { return email.toLowerCase(); });
}

/**
 * 讀取所有使用者並正規化；表格內無法辨識的角色或狀態視為未核准。
 * role / status 是實際生效的值：ADMIN_EMAILS 內的帳號（fixedAdmin）每次請求都推導為已核准的 admin。
 * storedRole / storedStatus 是表格內的值，寫回時只用這兩個，因此從 ADMIN_EMAILS 移除後會立即失去 admin。
 */
function loadUsers_() {
  var admins = adminEmails_();
  return readRecords_('Users').map(function (record) {
    var email = cellText_(record.email).trim().toLowerCase();
    var fixedAdmin = admins.indexOf(email) !== -1;
    var role = cellText_(record.role);
    var status = cellText_(record.status);
    if (!Object.prototype.hasOwnProperty.call(ROLE_RANK, role)) role = null;
    if (STATUSES.indexOf(status) === -1 || (status === 'approved' && !role)) status = 'pending';
    return {
      row: record.row,
      storedRole: role,
      storedStatus: status,
      fixedAdmin: fixedAdmin,
      email: email,
      name: cellText_(record.name),
      nickname: cellText_(record.nickname),
      picture: cellText_(record.picture),
      role: fixedAdmin ? 'admin' : role,
      status: fixedAdmin ? 'approved' : status,
      requestedAt: cellText_(record.requestedAt),
      approvedAt: cellText_(record.approvedAt),
      approvedBy: cellText_(record.approvedBy)
    };
  });
}

function findByEmail_(users, email) {
  return users.filter(function (user) { return user.email === email; })[0] || null;
}

/** 合併 token 身分與 Users 表；尚無資料列時 row 為 null。 */
function resolveUser_(identity) {
  var found = findByEmail_(loadUsers_(), identity.email);
  var user = found || newUser_(identity);
  user.identity = identity;
  return user;
}

function newUser_(identity) {
  var fixedAdmin = adminEmails_().indexOf(identity.email) !== -1;
  return {
    row: null,
    storedRole: null,
    storedStatus: 'pending',
    fixedAdmin: fixedAdmin,
    email: identity.email,
    name: identity.name,
    nickname: '',
    picture: identity.picture,
    role: fixedAdmin ? 'admin' : null,
    status: fixedAdmin ? 'approved' : 'pending',
    requestedAt: '',
    approvedAt: '',
    approvedBy: ''
  };
}

function requireRole_(user, minRole) {
  if (user.status === 'revoked') throw new ApiError('REVOKED', '帳號權限已被撤銷，如有疑問請聯絡隊長');
  if (user.status !== 'approved') throw new ApiError('PENDING', '已送出申請，等待隊長核准');
  if (!(ROLE_RANK[user.role] >= ROLE_RANK[minRole])) {
    throw new ApiError('FORBIDDEN', '你的身分沒有這項權限');
  }
}

/** 給其他隊員看的名稱；絕不使用 email 或 Google 帳號名稱。 */
function displayName_(user) {
  return (user && user.nickname) || '未設定暱稱';
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_AUTH = 'relay-v2-20270103';
