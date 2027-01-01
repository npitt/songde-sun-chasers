/**
 * 使用者：me、listUsers、setUser、adminStats。
 */

function actionMe_(user) {
  var identity = user.identity;
  var inSync = user.row && user.name === identity.name && user.picture === identity.picture;
  if (!inSync) user = withLock_(function () { return syncUserRow_(identity); });
  var approved = user.status === 'approved';
  return {
    status: user.status,
    role: approved ? user.role : null,
    email: user.email,
    name: user.name,
    nickname: user.nickname,
    picture: user.picture
  };
}

/** 建立首次登入的資料列，或更新 Google 帳號的名稱與頭像。必須在鎖內呼叫。 */
function syncUserRow_(identity) {
  var users = loadUsers_();
  var user = findByEmail_(users, identity.email);
  if (!user) {
    user = newUser_(identity);
    var pending = users.filter(function (u) { return u.status === 'pending'; }).length;
    if (user.status === 'pending' && pending >= LIMITS.pendingUsers) {
      throw new ApiError('QUOTA_EXCEEDED', '待核准的申請過多，請聯絡隊長');
    }
    user.requestedAt = new Date().toISOString();
  }
  user.name = identity.name;
  user.picture = identity.picture;
  saveUser_(user);
  return user;
}

/** 寫入表格內的角色與狀態（stored*），不寫入由 ADMIN_EMAILS 推導的值。 */
function saveUser_(user) {
  var record = Object.assign({}, user, { role: user.storedRole, status: user.storedStatus });
  if (user.row) writeRecords_('Users', user.row, [record]);
  else appendRecords_('Users', [record]);
}

function toUserDto_(user) {
  return {
    email: user.email,
    name: user.name,
    nickname: user.nickname,
    role: user.role,
    status: user.status,
    fixedAdmin: user.fixedAdmin,
    requestedAt: user.requestedAt || null,
    approvedAt: user.approvedAt || null
  };
}

function actionListUsers_() {
  return { users: loadUsers_().map(toUserDto_), roster: readSettings_().roster };
}

/** 整份取代隊員名單。名單只是核准時的暱稱建議，不影響任何人的權限。 */
function actionSetRoster_(admin, params) {
  if (!Array.isArray(params.names) || params.names.length > LIMITS.rosterSize) {
    throw badRequest_('名單最多 ' + LIMITS.rosterSize + ' 人');
  }
  var seen = {};
  var names = [];
  params.names.forEach(function (value) {
    var name = checkLine_(value, LIMITS.nickname, '名單上的名字');
    if (!name || seen[nicknameKey_(name)]) return;
    seen[nicknameKey_(name)] = true;
    names.push(name);
  });
  return withLock_(function () {
    requireRole_(findByEmail_(loadUsers_(), admin.email) || newUser_(admin.identity), 'admin');
    writeSettings_({ roster: names.join('\n') });
    return { roster: names };
  });
}

function actionSetUser_(admin, params) {
  var email = checkEmail_(params.email);
  var status = checkOneOf_(params.status, STATUSES, '狀態');
  // 尚未核准的人沒有身分，拒絕或撤銷時允許不帶 role（維持原值）。
  var roleOmitted = params.role === undefined || params.role === null;
  var role = roleOmitted && status !== 'approved'
    ? null : checkOneOf_(params.role, Object.keys(ROLE_RANK), '身分');
  var nickname = params.nickname === undefined || params.nickname === null
    ? null : checkLine_(params.nickname, LIMITS.nickname, '暱稱');

  return withLockThenExpire_(function () {
    var users = loadUsers_();
    // 取得鎖之後再確認一次，避免剛被撤銷的管理員趁空檔寫入。
    requireRole_(findByEmail_(users, admin.email) || newUser_(admin.identity), 'admin');
    var user = findByEmail_(users, email);
    if (!user) throw new ApiError('NOT_FOUND', '找不到這位使用者');

    var newRole = role || user.role;
    var staysAdmin = status === 'approved' && newRole === 'admin';
    if (!staysAdmin && user.fixedAdmin) {
      throw new ApiError('FORBIDDEN', '主要管理員不可被降級或撤銷');
    }
    var otherAdmins = users.filter(function (u) {
      return u.email !== email && u.role === 'admin' && u.status === 'approved';
    });
    var isAdminNow = user.role === 'admin' && user.status === 'approved';
    if (isAdminNow && !staysAdmin && !otherAdmins.length && !adminEmails_().length) {
      throw new ApiError('FORBIDDEN', '至少要保留一位管理員');
    }

    if (status === 'approved') checkApprovedNickname_(users, user, nickname);

    if (!user.fixedAdmin) {
      if (status === 'approved' && (user.status !== 'approved' || !user.approvedAt)) {
        user.approvedAt = new Date().toISOString();
        user.approvedBy = admin.email;
      } else if (status === 'pending') {
        user.approvedAt = '';
        user.approvedBy = '';
      }
      user.status = user.storedStatus = status;
      user.role = user.storedRole = newRole;
    }
    // 撤銷或退回時帶空字串代表不變更，讓舊照片仍顯示原本的暱稱。
    if (nickname && nickname !== user.nickname) {
      renameRunner_(users, user, nickname);
      user.nickname = nickname;
    }
    saveUser_(user);
    return toUserDto_(user);
  });
}

function nicknameKey_(nickname) {
  return nickname.trim().toLowerCase();
}

/** 是否有 user 以外的已核准使用者使用這個暱稱。 */
function nicknameTaken_(users, user, nickname) {
  return users.some(function (other) {
    return other.email !== user.email && other.status === 'approved' &&
      nicknameKey_(other.nickname) === nicknameKey_(nickname);
  });
}

function checkApprovedNickname_(users, user, nickname) {
  if (!nickname) throw badRequest_('請填寫暱稱（1 到 ' + LIMITS.nickname + ' 字）');
  if (nicknameTaken_(users, user, nickname)) {
    throw new ApiError('CONFLICT', '暱稱「' + nickname + '」已有人使用，請換一個');
  }
}

/** 改暱稱時同步棒次表。必須在鎖內、寫入新暱稱之前呼叫。 */
function renameRunner_(users, user, nickname) {
  // 未核准者的舊暱稱可能與某位隊員相同，此時棒次表上的名字屬於那位隊員，不可更動。
  if (!user.nickname || nicknameTaken_(users, user, user.nickname)) return;
  var settings = readSettings_();
  // 即使沒有棒次使用舊暱稱也遞增版本，避免正在編輯的人用舊名單存檔。
  writeSettings_({ legsVersion: settings.legsVersion + 1 });
  // 只改跑者那一格；中途失敗時使用者的暱稱還沒變，重做一次即可補完。
  (settings.relayReady ? ['Legs', 'Slots'] : ['Legs']).forEach(function (sheetName) {
    readRecords_(sheetName).forEach(function (record) {
      if (cellText_(record.runner) === user.nickname) writeCells_(sheetName, record.row, { runner: nickname });
    });
  });
}

function actionAdminStats_() {
  tryCleanupUploads_();
  var users = loadUsers_();
  var media = loadMedia_();
  return {
    totalBytes: totalBytes_(media) + totalBytes_(activeUploads_()), // 含進行中的上傳
    limitBytes: readSettings_().maxTotalBytes,
    mediaCount: media.length,
    userCount: users.length,
    pendingCount: users.filter(function (u) { return u.status === 'pending'; }).length
  };
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_USERS = 'relay-v2-20270107';
