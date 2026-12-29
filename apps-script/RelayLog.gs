/**
 * 棒次表的修改紀錄：只增不改，只有管理員讀得到。
 */

/**
 * 建立一次操作的紀錄收集器。add() 只記有變的欄位，write() 一次寫入。
 * target 是可直接顯示的名稱（例如「第 5 棒」「棒位 A」）；field 是欄位鍵。
 */
function newRelayLog_(user, action) {
  var entries = [];
  var at = new Date().toISOString();
  function text(value) {
    if (value === null || value === undefined) return '';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  return {
    add: function (target, field, oldValue, newValue) {
      if (text(oldValue) === text(newValue)) return;
      entries.push({
        at: at, byEmail: user.email, action: action, target: target, field: field,
        oldValue: text(oldValue), newValue: text(newValue)
      });
    },
    /** 呼叫端必須持有鎖。 */
    write: function () { appendRecords_('RelayLog', entries); }
  };
}

function actionListRelayLog_(admin, params) {
  var limit = params.limit === undefined || params.limit === null ? 100 : params.limit;
  if (!isInteger_(limit, 1, LIMITS.relayLog)) throw badRequest_('筆數必須是 1 到 ' + LIMITS.relayLog + ' 的整數');
  if (!readSettings_().relayReady) return { entries: [] };
  var names = nicknamesByEmail_(loadUsers_());
  var entries = readRecords_('RelayLog').slice(-limit).reverse().map(function (record) {
    return {
      at: cellText_(record.at),
      by: names(cellText_(record.byEmail)),
      action: cellText_(record.action),
      target: cellText_(record.target),
      field: cellText_(record.field),
      oldValue: cellText_(record.oldValue),
      newValue: cellText_(record.newValue)
    };
  });
  return { entries: entries };
}

/** 回傳 email → 暱稱的函式；空白 email（升級匯入的紀錄）回傳空字串。 */
function nicknamesByEmail_(users) {
  var byEmail = {};
  users.forEach(function (user) { byEmail[user.email] = user; });
  return function (email) { return email ? displayName_(byEmail[email]) : ''; };
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_RELAY_LOG = 'relay-v2-20270104';
