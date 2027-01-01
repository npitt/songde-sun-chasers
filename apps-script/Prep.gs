/**
 * 「準備」頁的共用清單：補給車 A、補給車 B、行前要辦的事、重要期限。getPrep、setPrepCheck。
 * 全隊共用一份，一個人勾了大家都看得到；個人裝備的勾選只留在各自的瀏覽器，不經過後端。
 */

// 清單項目寫在網頁裡，後端只認得開頭：a- 補給車 A、b- 補給車 B、t- 要辦的事、d- 重要期限
var PREP_KEY_PATTERN = /^[abtd]-[a-z0-9]{1,20}$/;
var PREP_MAX_KEYS = 200;

/** 存在 Settings 的 JSON：{ 項目代號: 勾選者信箱 }。內容壞掉時當作都沒勾。 */
function parsePrepChecks_(text) {
  var raw = null;
  try { raw = JSON.parse(text); } catch (err) { raw = null; }
  var checks = {};
  if (!isPlainObject_(raw)) return checks;
  Object.keys(raw).slice(0, PREP_MAX_KEYS).forEach(function (key) {
    if (PREP_KEY_PATTERN.test(key) && typeof raw[key] === 'string') checks[key] = raw[key];
  });
  return checks;
}

/** 給前端的資料：{ 項目代號: 勾選者暱稱 }，不含信箱。 */
function prepDto_(checks) {
  var nicknames = placeNicknames_();
  var out = {};
  Object.keys(checks).forEach(function (key) { out[key] = nicknames[checks[key]] || '隊員'; });
  return { checks: out };
}

function actionGetPrep_() {
  return prepDto_(parsePrepChecks_(readSettings_().prepChecks));
}

function actionSetPrepCheck_(user, params) {
  if (typeof params.key !== 'string' || !PREP_KEY_PATTERN.test(params.key)) throw badRequest_('清單項目有誤，請重新整理頁面');
  if (typeof params.checked !== 'boolean') throw badRequest_('清單項目有誤，請重新整理頁面');
  return withLock_(function () {
    var checks = parsePrepChecks_(readSettings_().prepChecks);
    if (params.checked) {
      if (!checks[params.key] && Object.keys(checks).length >= PREP_MAX_KEYS) throw badRequest_('清單項目有誤，請重新整理頁面');
      if (!checks[params.key]) checks[params.key] = user.email; // 已經有人勾了就保留原本的人
    } else {
      delete checks[params.key];
    }
    writeSettings_({ prepChecks: JSON.stringify(checks) });
    return prepDto_(checks);
  });
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_PREP = 'relay-v2-20270107';
