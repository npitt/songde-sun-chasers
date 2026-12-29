/**
 * 網站自己的登入憑證（session token）。
 *
 * Google 的 ID token 一小時就過期，而且在 iPhone 上無法自動延續，比賽中會一直被要求重新登入。
 * 所以使用者用 Google 登入一次後，後端簽發一張 3 天有效的憑證，之後的請求改帶這張憑證。
 * 每次打開網站（呼叫 me）時，憑證若已使用超過 6 小時就換發一張新的，時效重新起算 3 天；
 * 但距離上次用 Google 登入滿 30 天後不再換發，必須重新用 Google 登入，
 * 避免外流的憑證被無限延長。
 *
 * 憑證只證明「這個信箱通過了 Google 登入」。核准、撤銷與角色仍然每個請求都查 Users 表，
 * 所以撤銷立刻生效。格式：s1.<內容>.<HMAC-SHA256 簽章>，簽章金鑰只存在指令碼屬性。
 * 需要讓所有人的憑證立刻失效時，刪除指令碼屬性 SESSION_SECRET 即可。
 */

var PROP_SESSION_SECRET = 'SESSION_SECRET';
var SESSION_TTL_SECONDS = 3 * 24 * 3600;
var SESSION_MAX_SECONDS = 30 * 24 * 3600; // 從用 Google 登入那一刻起算的上限
var SESSION_RENEW_AFTER_SECONDS = 6 * 3600; // 憑證用超過這麼久，下次開站時換發
var SESSION_PATTERN = /^s1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** 簽章金鑰；第一次使用時產生。金鑰絕不可回給前端或寫進記錄。 */
function sessionSecret_() {
  var secret = getProp_(PROP_SESSION_SECRET);
  if (secret) return secret;
  return withLock_(function () {
    var existing = getProp_(PROP_SESSION_SECRET);
    if (existing) return existing;
    var made = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
    PropertiesService.getScriptProperties().setProperty(PROP_SESSION_SECRET, made);
    return made;
  });
}

function sessionSignature_(body) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, sessionSecret_()))
    .replace(/=+$/, '');
}

/** 逐字元比較且不提早結束，避免從回應時間推測簽章。 */
function sameText_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** first：使用者用 Google 登入的時間（秒）；換發時沿用，新登入時省略。 */
function issueSession_(identity, first) {
  var now = Math.floor(Date.now() / 1000);
  var login = first || now;
  var expires = Math.min(now + SESSION_TTL_SECONDS, login + SESSION_MAX_SECONDS);
  var claims = JSON.stringify({ e: identity.email, n: identity.name, p: identity.picture, i: login, t: now, x: expires });
  var body = 's1.' + Utilities.base64EncodeWebSafe(claims, Utilities.Charset.UTF_8).replace(/=+$/, '');
  return {
    sessionToken: body + '.' + sessionSignature_(body),
    expiresAt: new Date(expires * 1000).toISOString()
  };
}

/** 驗證憑證，回傳 {email, name, picture}；任何不符都當作未登入。 */
function verifySession_(token) {
  if (typeof token !== 'string' || token.length > LIMITS.idToken || !SESSION_PATTERN.test(token)) {
    throw unauthenticated_();
  }
  var cut = token.lastIndexOf('.');
  var body = token.slice(0, cut);
  if (!sameText_(sessionSignature_(body), token.slice(cut + 1))) throw unauthenticated_();
  var claims;
  try {
    var encoded = body.slice(3);
    while (encoded.length % 4) encoded += '=';
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(encoded)).getDataAsString());
  } catch (err) {
    throw unauthenticated_();
  }
  if (!isPlainObject_(claims) || typeof claims.e !== 'string' || !claims.e ||
      !(Number(claims.x) > Date.now() / 1000)) {
    throw unauthenticated_();
  }
  return {
    email: claims.e,
    name: typeof claims.n === 'string' ? claims.n : '',
    picture: typeof claims.p === 'string' ? claims.p : '',
    session: { first: Number(claims.i) || 0, issued: Number(claims.t) || 0 }
  };
}

/**
 * me：除了身分資料，憑證夠舊時順便換發（放在 session 欄位），讓「打開網站」就延長時效。
 * 用 Google ID token 呼叫時不換發；被撤銷的帳號也不換發。
 */
function actionMeRenewing_(user, params) {
  var out = actionMe_(user, params);
  var session = user.identity.session;
  if (!session || user.status === 'revoked') return out;
  var now = Math.floor(Date.now() / 1000);
  var worthRenewing = now - session.issued >= SESSION_RENEW_AFTER_SECONDS;
  var withinLimit = session.first > 0 && now < session.first + SESSION_MAX_SECONDS;
  if (worthRenewing && withinLimit) out.session = issueSession_(user.identity, session.first);
  return out;
}

/**
 * 用 Google ID token 換一張網站憑證。只接受 ID token，30 天的上限從這裡重新起算；
 * 拿舊憑證延長時效只能透過 me，而且受 30 天上限限制。
 */
function actionSignIn_(user, params) {
  if (params.sessionToken !== undefined) throw unauthenticated_();
  var session = issueSession_(user.identity);
  return { sessionToken: session.sessionToken, expiresAt: session.expiresAt, me: actionMe_(user) };
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_SESSION = 'relay-v2-20270106';
