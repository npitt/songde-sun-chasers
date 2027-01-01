/**
 * 棒次表：getLegs、saveLegs、setPace、applyCalibration。
 *
 * Slots 是棒位的「原定」跑者、車別、配速；Legs 同名欄位是「實際採用值」。
 * Legs 空白時採用 Slots 的值，有值且不同就是臨時換人或單棒覆寫。
 */

var LEG_NUMBER_FIELDS = ['distanceKm', 'paceMinPerKm', 'ascentM', 'descentM'];
var SLOT_FIELDS = ['runner', 'car', 'paceMinPerKm'];
var ROUTE_LABELS = {
  distanceKm: '距離', ascentM: '上坡', descentM: '下坡', start: '起點座標', end: '終點座標', mapUrl: '地圖連結'
};

/* ---------- 讀取 ---------- */

/**
 * 回傳依棒次排序、固定 30 筆的陣列；表格缺少的棒次以空白補上。
 * 內容是 Legs 表的原始值（不套用棒位），而且必須包含全部欄位：寫回時沒帶到的欄位會被清空。
 */
function loadLegs_() {
  var byLeg = {};
  readRecords_('Legs').forEach(function (record) {
    var leg = cellNumber_(record.leg);
    if (!isInteger_(leg, 1, LEG_COUNT) || byLeg[leg]) return;
    var out = { leg: leg };
    SHEET_HEADERS.Legs.slice(1).forEach(function (field) {
      out[field] = LEG_NUMBER_FIELDS.indexOf(field) === -1 ? cellText_(record[field]) : cellNumber_(record[field]);
    });
    if (CARS.indexOf(out.car) === -1) out.car = '';
    byLeg[leg] = out;
  });
  var legs = [];
  for (var n = 1; n <= LEG_COUNT; n++) legs.push(byLeg[n] || emptyLeg_(n));
  return legs;
}

function emptyLeg_(leg) {
  return {
    leg: leg, section: '', distanceKm: null, runner: '', car: '', paceMinPerKm: null, note: '',
    ascentM: null, descentM: null, start: '', end: '', mapUrl: ''
  };
}

/** 固定 10 筆，依 A–J 排序。 */
function loadSlots_() {
  var bySlot = {};
  readRecords_('Slots').forEach(function (record) {
    var slot = cellText_(record.slot);
    if (SLOT_KEYS.indexOf(slot) === -1 || bySlot[slot]) return;
    var car = cellText_(record.car);
    bySlot[slot] = {
      slot: slot,
      runner: cellText_(record.runner),
      car: CARS.indexOf(car) === -1 ? '' : car,
      paceMinPerKm: cellNumber_(record.paceMinPerKm)
    };
  });
  return SLOT_KEYS.map(function (slot) {
    return bySlot[slot] || { slot: slot, runner: '', car: '', paceMinPerKm: null };
  });
}

function slotKeyOf_(leg) {
  return SLOT_KEYS[(leg - 1) % SLOT_KEYS.length];
}

function isBlank_(value) {
  return value === null || value === undefined || value === '';
}

/** 給前端與計算用的生效值；被手改成其他網址的地圖連結不會送出去。 */
function effectiveLeg_(leg, slots) {
  var slot = slots[(leg.leg - 1) % SLOT_KEYS.length];
  var out = Object.assign({}, leg);
  SLOT_FIELDS.forEach(function (field) {
    if (isBlank_(out[field])) out[field] = slot[field];
  });
  if (!isMapUrl_(out.mapUrl)) out.mapUrl = '';
  return out;
}

/**
 * 缺少或超出範圍的欄位逐一退回預設值，不會丟錯。
 * 終點關門以 finishCutoffAt 為準；它與 finishLimitHours 可以是 null，代表不設定。
 */
function parseRelayConfig_(text) {
  var raw = parseJsonObject_(text) || {};
  var out = {};
  Object.keys(DEFAULT_RELAY_CONFIG).forEach(function (key) {
    var value = raw[key];
    var range = RELAY_CONFIG_RANGES[key];
    var ok;
    if (range) {
      ok = (typeof value === 'number' && value >= range[0] && value <= range[1]) ||
        (key === 'finishLimitHours' && value === null);
    } else if (key === 'mainScenario') {
      ok = SCENARIOS.indexOf(value) !== -1;
    } else if (key === 'finishCutoffAt') {
      if (value === '') value = null; // 清空代表不設定，不退回預設
      ok = value === null || isIsoTime_(value);
    } else {
      ok = false; // cutoffs 在下面處理
    }
    out[key] = ok ? value : DEFAULT_RELAY_CONFIG[key];
  });
  out.cutoffs = {};
  for (var n = 1; n < LEG_COUNT; n++) {
    if (isPlainObject_(raw.cutoffs) && isIsoTime_(raw.cutoffs[n])) out.cutoffs[n] = raw.cutoffs[n];
  }
  return out;
}

/** { A: [email], B: [email] }。 */
function parseCaptains_(text) {
  var raw = parseJsonObject_(text) || {};
  var out = {};
  ['A', 'B'].forEach(function (car) {
    out[car] = (Array.isArray(raw[car]) ? raw[car] : []).filter(function (email) {
      return typeof email === 'string' && email !== '';
    }).slice(0, MAX_CAPTAINS_PER_CAR);
  });
  return out;
}

/** 目前仍有效的車長（已核准且隊員以上）；被撤銷或降為 guest（親友）者自動失效。 */
function activeCaptains_(settings, users) {
  var out = {};
  ['A', 'B'].forEach(function (car) {
    out[car] = settings.captains[car].map(function (email) { return findByEmail_(users, email); })
      .filter(isActiveMember_);
  });
  return out;
}

function isActiveMember_(user) {
  return !!user && user.status === 'approved' && ROLE_RANK[user.role] >= ROLE_RANK.member;
}

/** 使用者擔任車長的車；不是車長時為空字串。 */
function captainCar_(settings, users, user) {
  var captains = activeCaptains_(settings, users);
  return ['A', 'B'].filter(function (car) {
    return captains[car].some(function (captain) { return captain.email === user.email; });
  })[0] || '';
}

function actionGetLegs_(user) {
  // 在鎖內讀取，避免讀到「新版本號配舊內容」。
  return withLock_(function () {
    var settings = readSettings_();
    var users = loadUsers_();
    var legs = loadLegs_();
    var out = {
      version: settings.legsVersion,
      startTime: settings.startTime,
      cars: settings.cars,
      runners: users.filter(function (other) {
        return isActiveMember_(other) && other.nickname;
      }).map(function (other) { return other.nickname; })
    };
    if (!settings.relayReady) { // 尚未升級：維持舊格式，前端以沒有 schema 判斷
      out.legs = legs.map(function (leg) {
        var old = {};
        SHEET_HEADERS.Legs.slice(0, LEGS_V1_COLUMNS).forEach(function (field) { old[field] = leg[field]; });
        return old;
      });
      return out;
    }

    var slots = loadSlots_();
    var captains = activeCaptains_(settings, users);
    var car = captainCar_(settings, users, user);
    out.legs = legs.map(function (leg) { return effectiveLeg_(leg, slots); });
    out.schema = RELAY_SCHEMA;
    out.slots = slots;
    out.config = settings.relayConfig;
    out.captains = { A: captains.A.map(displayName_), B: captains.B.map(displayName_) };
    out.routeUnlockUntil = isRouteUnlocked_(settings) ? settings.routeUnlockUntil : null;
    out.perms = {
      admin: user.role === 'admin',
      captain: car !== '',
      car: car,
      slots: slots.filter(function (slot) { return ownsSlot_(user, slot); }).map(function (slot) { return slot.slot; })
    };
    if (user.role === 'admin') out.roster = settings.roster;
    return out;
  });
}

function isRouteUnlocked_(settings) {
  return settings.routeUnlockUntil !== null && Date.parse(settings.routeUnlockUntil) > Date.now();
}

function ownsSlot_(user, slot) {
  return ROLE_RANK[user.role] >= ROLE_RANK.member && !!user.nickname && slot.runner === user.nickname;
}

/* ---------- 輸入驗證（不讀取任何資料） ---------- */

/** 只回傳有帶的欄位；沒帶的欄位在儲存時維持原值。 */
function checkLegInput_(input, index) {
  if (!isPlainObject_(input) || !isInteger_(input.leg, 1, LEG_COUNT)) {
    throw badRequest_('第 ' + (index + 1) + ' 筆資料的棒次必須是 1 到 ' + LEG_COUNT + ' 的整數');
  }
  var prefix = '第 ' + input.leg + ' 棒的';
  var out = { leg: input.leg };
  if (input.section !== undefined) out.section = checkText_(input.section, LIMITS.section, prefix + '區段');
  if (input.distanceKm !== undefined) out.distanceKm = checkNumberOrNull_(input.distanceKm, 0, 300, prefix + '距離');
  if (input.note !== undefined) out.note = checkText_(input.note, LIMITS.note, prefix + '備註');
  ['ascentM', 'descentM'].forEach(function (field) {
    if (input[field] === undefined) return;
    out[field] = checkIntegerOrNull_(input[field], 0, LIMITS.climbM, prefix + ROUTE_LABELS[field]);
  });
  ['start', 'end'].forEach(function (field) {
    if (input[field] === undefined) return;
    out[field] = checkLine_(input[field], LIMITS.coordinate, prefix + ROUTE_LABELS[field]);
  });
  if (input.mapUrl !== undefined) out.mapUrl = checkMapUrl_(input.mapUrl, prefix + ROUTE_LABELS.mapUrl);
  return Object.assign(out, checkAssignment_(input, prefix));
}

/** 棒位與單棒共用的跑者、車別、配速。 */
function checkAssignment_(input, prefix) {
  var out = {};
  if (input.runner !== undefined) out.runner = checkLine_(input.runner, LIMITS.nickname, prefix + '跑者');
  if (input.car !== undefined) out.car = checkOneOf_(input.car, CARS, prefix + '車別');
  if (input.paceMinPerKm !== undefined) {
    out.paceMinPerKm = checkNumberOrNull_(input.paceMinPerKm, 1, 60, prefix + '配速');
  }
  return out;
}

function checkSlotInput_(input) {
  if (!isPlainObject_(input)) throw badRequest_('棒位資料有誤，請重新載入後再試');
  var slot = checkOneOf_(input.slot, SLOT_KEYS, '棒位');
  var out = checkAssignment_(input, '棒位 ' + slot + ' 的');
  out.slot = slot;
  out.overwrite = checkFlag_(input.overwrite) === true;
  return out;
}

/** 選填的布林；沒帶時回傳 undefined。 */
function checkFlag_(value) {
  if (value !== undefined && typeof value !== 'boolean') throw badRequest_('棒次表資料有誤，請重新載入後再試');
  return value;
}

function checkUniqueList_(list, max, check, keyOf, label) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > max) {
    throw badRequest_('棒次表資料有誤，最多 ' + max + ' 筆' + label + '，請重新載入後再試');
  }
  var seen = {};
  return list.map(function (input, index) {
    var item = check(input, index);
    var key = keyOf(item);
    if (seen[key]) throw badRequest_(key + '重複出現');
    seen[key] = true;
    return item;
  });
}

/** 車輛分配說明；只回傳有帶的那台車，沒帶的維持原值。回傳值的鍵是 Settings 的鍵。 */
function checkCars_(input) {
  if (!isPlainObject_(input)) throw badRequest_('車輛分配資料有誤，請重新載入後再試');
  var out = {};
  if (input.A !== undefined) out.carA = checkLine_(input.A, LIMITS.carInfo, 'A 車的說明');
  if (input.B !== undefined) out.carB = checkLine_(input.B, LIMITS.carInfo, 'B 車的說明');
  return out;
}

/** 只回傳有帶的欄位；cutoffs 有帶時整份取代，值為 null 或空字串的接力區視為不設定。 */
function checkConfigInput_(input) {
  if (!isPlainObject_(input)) throw badRequest_('預估係數資料有誤，請重新載入後再試');
  var out = {};
  Object.keys(RELAY_CONFIG_RANGES).forEach(function (key) {
    if (input[key] === undefined) return;
    var range = RELAY_CONFIG_RANGES[key];
    if (input[key] === null && key !== 'finishLimitHours') throw badRequest_('請填寫' + range[2]);
    out[key] = checkNumberOrNull_(input[key], range[0], range[1], range[2]);
  });
  if (input.mainScenario !== undefined) out.mainScenario = checkOneOf_(input.mainScenario, SCENARIOS, '主要情境');
  if (input.finishCutoffAt !== undefined) out.finishCutoffAt = checkCutoff_(input.finishCutoffAt, '終點');
  if (input.cutoffs !== undefined) {
    if (!isPlainObject_(input.cutoffs)) throw badRequest_('關門時間資料有誤，請重新載入後再試');
    out.cutoffs = {};
    Object.keys(input.cutoffs).forEach(function (key) {
      if (!/^([1-9]|1\d|2\d)$/.test(key)) throw badRequest_('關門時間的接力區必須是 1 到 ' + (LEG_COUNT - 1));
      var value = checkCutoff_(input.cutoffs[key], '第 ' + key + ' 接力區');
      if (value !== null) out.cutoffs[key] = value;
    });
  }
  return out;
}

function checkCutoff_(value, label) {
  if (value === null || value === '') return null;
  if (!isIsoTime_(value)) throw badRequest_(label + '的關門時間格式錯誤，請重新選擇日期與時間');
  return value;
}

/** 只回傳有帶的那台車；暱稱是否存在要等取得鎖之後才查。 */
function checkCaptainsInput_(input) {
  if (!isPlainObject_(input)) throw badRequest_('車長資料有誤，請重新載入後再試');
  var out = {};
  ['A', 'B'].forEach(function (car) {
    if (input[car] === undefined) return;
    if (!Array.isArray(input[car]) || input[car].length > MAX_CAPTAINS_PER_CAR) {
      throw badRequest_('每台車最多指定 ' + MAX_CAPTAINS_PER_CAR + ' 位車長');
    }
    out[car] = input[car].map(function (name) { return checkLine_(name, LIMITS.nickname, car + ' 車車長'); })
      .filter(Boolean);
  });
  return out;
}

function checkPace_(value) {
  if (value === null || value === undefined) throw badRequest_('請填寫配速');
  return checkNumberOrNull_(value, 1, 60, '配速');
}

/* ---------- 比對與套用 ---------- */

function paceSeconds_(pace) {
  return isBlank_(pace) ? null : Math.round(pace * 60);
}

/** 兩個值是否視為相同；容許試算表手改造成的空白差異，以及配速顯示到秒造成的誤差。 */
function sameValue_(field, a, b) {
  if (isBlank_(a) || isBlank_(b)) return isBlank_(a) && isBlank_(b);
  if (field === 'paceMinPerKm') return paceSeconds_(a) === paceSeconds_(b);
  if (typeof a === 'number' || field === 'section' || field === 'note') return a === b;
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
}

/** 以時間點比較；無法解析的內容視同沒有設定。 */
function sameTime_(a, b) {
  var x = a ? Date.parse(a) : NaN;
  var y = b ? Date.parse(b) : NaN;
  return isNaN(x) || isNaN(y) ? isNaN(x) && isNaN(y) : x === y;
}

function requireRelayReady_(settings) {
  if (!settings.relayReady) throw new ApiError('NOT_READY', '後端尚未完成升級，請聯絡隊長');
}

function forbidden_(message) {
  return new ApiError('FORBIDDEN', message);
}

function locked_(message) {
  return new ApiError('LOCKED', message);
}

/** 取得鎖之後重新讀取使用者並確認角色，避免剛被撤銷的人趁空檔寫入。回傳最新的使用者資料。 */
function recheckUser_(users, caller, minRole) {
  var user = findByEmail_(users, caller.email) || newUser_(caller.identity);
  requireRole_(user, minRole);
  return user;
}

/**
 * 讀取一次規劃異動需要的全部資料。必須在鎖內呼叫。
 * 之後對 legs、slots 的修改由 commitRelay_ 一次寫回。
 */
function openRelay_(caller, action) {
  var users = loadUsers_();
  var user = recheckUser_(users, caller, 'member');
  var settings = readSettings_();
  requireRelayReady_(settings);
  var legs = loadLegs_();
  var slots = loadSlots_();
  return {
    user: user,
    users: users,
    isAdmin: user.role === 'admin',
    settings: settings,
    legs: legs,
    slots: slots,
    currentLeg: reduceTrack_(readTrackEvents_(settings).events, settings.trackRun).current, // 0 = 尚未出發
    log: newRelayLog_(user, action),
    savedLegs: JSON.stringify(legs),
    savedSlots: JSON.stringify(slots)
  };
}

function isStarted_(relay, leg) {
  return leg <= relay.currentLeg;
}

/** 沒有任何改變時不寫入也不升版（force 除外）。回傳目前版本。 */
function commitRelay_(relay, settingChanges, force) {
  var legsChanged = JSON.stringify(relay.legs) !== relay.savedLegs;
  var slotsChanged = JSON.stringify(relay.slots) !== relay.savedSlots;
  var version = relay.settings.legsVersion;
  if (!force && !legsChanged && !slotsChanged && !Object.keys(settingChanges).length) return version;
  // 先更新版本再寫內容：若中途失敗，持有舊版本的人會收到 CONFLICT 而不是覆蓋半套資料。
  writeSettings_(Object.assign({ legsVersion: version + 1 }, settingChanges));
  relay.log.write();
  // 先寫三棒再寫棒位：中途失敗時棒位還是舊值，重試會再做一次，不會誤判成已完成。
  if (legsChanged) writeRecords_('Legs', 2, relay.legs);
  if (slotsChanged) writeRecords_('Slots', 2, relay.slots);
  return version + 1;
}

/**
 * 修改棒位的原定值並帶到三棒：只寫「未開始」且「空白或等於舊棒位值」的棒次，
 * 不同的值視為單棒指定而保留，除非 overwrite。回傳有寫入且生效值改變的棒次。
 * 隊員只能動到自己跑的棒次：不可 overwrite，已換人的棒次維持原樣。
 */
function assignSlot_(relay, slot, field, value, overwrite) {
  var old = slot[field];
  if (!relay.isAdmin) overwrite = false;
  if (sameValue_(field, old, value) && !overwrite) return [];
  var changed = [];
  relay.legs.forEach(function (leg) {
    if (slotKeyOf_(leg.leg) !== slot.slot) return;
    var blank = isBlank_(leg[field]);
    if (isStarted_(relay, leg.leg)) {
      if (blank) leg[field] = old; // 固定住舊值，已開始的棒次才不會跟著棒位改變
      return;
    }
    // 已換人：隊員不寫入這一棒。原本空白（跟著棒位）的維持空白，不可變成固定的舊值。
    if (!relay.isAdmin && !isBlank_(leg.runner) && !sameValue_('runner', leg.runner, slot.runner)) return;
    if (!blank && !overwrite && !sameValue_(field, leg[field], old)) return;
    var before = blank ? old : leg[field];
    leg[field] = value;
    if (sameValue_(field, before, value)) return;
    relay.log.add('第 ' + leg.leg + ' 棒', field, before, value);
    changed.push(leg.leg);
  });
  if (!sameValue_(field, old, value)) {
    slot[field] = value;
    relay.log.add('棒位 ' + slot.slot, field, old, value);
  }
  return changed;
}

function applySlotChange_(relay, change) {
  var slot = relay.slots[SLOT_KEYS.indexOf(change.slot)];
  SLOT_FIELDS.forEach(function (field) {
    if (change[field] === undefined) return;
    if (sameValue_(field, slot[field], change[field]) && !change.overwrite) return;
    if (!relay.isAdmin && field !== 'paceMinPerKm') throw forbidden_('棒位的跑者與車別只有隊長可以修改');
    if (!relay.isAdmin && !ownsSlot_(relay.user, slot)) throw forbidden_('只能修改自己棒位的配速');
    if (!relay.isAdmin && change[field] === null) throw badRequest_('請填寫配速，不可清空');
    assignSlot_(relay, slot, field, change[field], change.overwrite);
  });
}

function applyLegChange_(relay, change, options) {
  var leg = relay.legs[change.leg - 1];
  var label = '第 ' + leg.leg + ' 棒';
  var shown = effectiveLeg_(leg, relay.slots);
  Object.keys(change).forEach(function (field) {
    var value = change[field];
    // 等於原始值或畫面上的生效值都算沒改：舊版前端會把整張表送回來。
    if (field === 'leg' || sameValue_(field, value, leg[field]) || sameValue_(field, value, shown[field])) return;
    if (ROUTE_FIELDS.indexOf(field) !== -1) {
      if (!relay.isAdmin) throw forbidden_(label + '的' + ROUTE_LABELS[field] + '只有隊長可以修改');
      if (relay.currentLeg > 0 && !options.routeUnlocked) {
        throw locked_('比賽已開始，路段資料已鎖定，請先解鎖再修改');
      }
    } else if (SLOT_FIELDS.indexOf(field) !== -1) {
      if (!relay.isAdmin && field !== 'paceMinPerKm') throw forbidden_(label + '的跑者與車別只有隊長可以修改');
      // 以這一棒實際由誰跑為準，而不是棒位的原定跑者。
      if (!relay.isAdmin && !(relay.user.nickname && sameValue_('runner', shown.runner, relay.user.nickname))) {
        throw forbidden_(ownsSlot_(relay.user, relay.slots[(leg.leg - 1) % SLOT_KEYS.length])
          ? label + '已改由「' + shown.runner + '」跑，不能修改這一棒的配速'
          : '只能修改自己要跑的棒次的配速（' + label + '由隊長修改）');
      }
      if (isStarted_(relay, leg.leg) && !(relay.isAdmin && options.fixStarted)) {
        throw locked_(label + '已經開始，只有隊長可以更正');
      }
      if (!relay.isAdmin && value === null) throw badRequest_('請填寫' + label + '的配速，不可清空');
    }
    relay.log.add(label, field, shown[field], value);
    leg[field] = value;
  });
}

/** 暱稱轉成 email；必須是已核准的隊員以上。回傳要存的 { A, B }。 */
function resolveCaptains_(relay, input) {
  var out = {};
  var seen = {};
  var active = activeCaptains_(relay.settings, relay.users);
  ['A', 'B'].forEach(function (car) {
    var members = input[car] === undefined ? active[car] : input[car].map(function (name) {
      var found = relay.users.filter(function (user) {
        return isActiveMember_(user) && user.nickname && nicknameKey_(user.nickname) === nicknameKey_(name);
      })[0];
      if (!found) throw badRequest_('找不到隊員「' + name + '」，車長必須是已核准的隊員');
      return found;
    });
    out[car] = members.map(function (user) {
      if (seen[user.email]) throw badRequest_('「' + displayName_(user) + '」重複指定，每人只能擔任一台車的車長');
      seen[user.email] = true;
      return user.email;
    });
  });
  return out;
}

/** 起跑時間、係數、車長、車輛說明、解鎖：回傳要寫入 Settings 的變更。 */
function collectSettingChanges_(relay, input, fixStarted) {
  var settings = relay.settings;
  var changes = {};
  function adminOnly(message) {
    if (!relay.isAdmin) throw forbidden_(message);
  }

  if (input.startTime !== undefined && !sameTime_(input.startTime, settings.startTime)) {
    // 舊版前端的時間欄位只到分鐘，隊員整表送回時會少掉秒數，不算修改。
    var minute = function (value) { return value ? Math.floor(Date.parse(value) / 60000) : null; };
    if (relay.isAdmin || minute(input.startTime) !== minute(settings.startTime)) {
      adminOnly('出發時間只有隊長可以修改');
      if (relay.currentLeg > 0 && !fixStarted) throw locked_('比賽已開始，出發時間已鎖定，請確認要更正後再儲存');
      relay.log.add('設定', 'startTime', settings.startTime, input.startTime);
      changes.startTime = input.startTime;
    }
  }
  if (input.config) {
    var config = Object.assign({}, settings.relayConfig, input.config);
    Object.keys(input.config).forEach(function (key) {
      if (JSON.stringify(config[key]) === JSON.stringify(settings.relayConfig[key])) return;
      adminOnly('預估係數與關門時間只有隊長可以修改');
      relay.log.add('設定', key, settings.relayConfig[key], config[key]);
      changes.relayConfig = JSON.stringify(config);
    });
  }
  if (input.captains) {
    adminOnly('車長只有隊長可以指定');
    var captains = resolveCaptains_(relay, input.captains);
    var names = nicknamesByEmail_(relay.users);
    if (JSON.stringify(captains) !== JSON.stringify(settings.captains)) {
      ['A', 'B'].forEach(function (car) {
        relay.log.add(car + ' 車', 'captains', settings.captains[car].map(names).join('、'), captains[car].map(names).join('、'));
      });
      changes.captains = JSON.stringify(captains);
    }
  }
  if (input.unlockRoute !== undefined) {
    adminOnly('路段資料只有隊長可以解鎖');
    changes.routeUnlockUntil = input.unlockRoute ? new Date(Date.now() + ROUTE_UNLOCK_MS).toISOString() : '';
    relay.log.add('設定', 'unlockRoute', settings.routeUnlockUntil, changes.routeUnlockUntil);
  }
  Object.keys(input.cars || {}).forEach(function (key) {
    var car = key === 'carA' ? 'A' : 'B';
    var old = settings.cars[car];
    if (old === input.cars[key]) return;
    relay.log.add(car + ' 車', 'cars', old, input.cars[key]);
    changes[key] = input.cars[key];
  });
  return changes;
}

/* ---------- action ---------- */

/** 逐欄授權；有任何一欄無權就整筆拒絕，不寫入任何東西。 */
function actionSaveLegs_(caller, params) {
  if (!isInteger_(params.version, 0, Number.MAX_SAFE_INTEGER)) throw badRequest_('棒次表資料有誤，請重新載入後再試');
  var legChanges = checkUniqueList_(params.legs, LEG_COUNT, checkLegInput_,
    function (item) { return '第 ' + item.leg + ' 棒'; }, '棒次');
  var slotChanges = checkUniqueList_(params.slots, SLOT_KEYS.length, checkSlotInput_,
    function (item) { return '棒位 ' + item.slot + ' '; }, '棒位');
  var input = {
    startTime: params.startTime === undefined ? undefined : checkStartTime_(params.startTime),
    cars: params.cars === undefined ? undefined : checkCars_(params.cars),
    config: params.config === undefined ? undefined : checkConfigInput_(params.config),
    captains: params.captains === undefined ? undefined : checkCaptainsInput_(params.captains),
    unlockRoute: checkFlag_(params.unlockRoute)
  };
  var fixStarted = checkFlag_(params.fixStarted) === true;
  var isOldFormat = ['slots', 'config', 'captains', 'unlockRoute', 'fixStarted'].every(function (key) {
    return params[key] === undefined;
  });

  return withLockThenExpire_(function () {
    var relay = openRelay_(caller, 'saveLegs');
    if (params.version !== relay.settings.legsVersion) {
      throw new ApiError('CONFLICT', '棒次表已被其他人更新，請重新載入後再編輯');
    }
    var settingChanges = collectSettingChanges_(relay, input, fixStarted);
    var options = {
      fixStarted: fixStarted,
      routeUnlocked: input.unlockRoute === undefined ? isRouteUnlocked_(relay.settings) : input.unlockRoute
    };
    slotChanges.forEach(function (change) { applySlotChange_(relay, change); });
    legChanges.forEach(function (change) { applyLegChange_(relay, change, options); });
    return { version: commitRelay_(relay, settingChanges, isOldFormat) };
  });
}

/** 改自己棒位的配速。只比對這個棒位目前的配速，不必搶整張表的版本。 */
function actionSetPace_(caller, params) {
  var slotKey = checkOneOf_(params.slot, SLOT_KEYS, '棒位');
  var pace = checkPace_(params.paceMinPerKm);
  if (params.expected === undefined) throw badRequest_('配速資料有誤，請重新載入後再試');
  var expected = checkNumberOrNull_(params.expected, 0, 1000, '原本的配速');

  return withLock_(function () {
    var relay = openRelay_(caller, 'setPace');
    var slot = relay.slots[SLOT_KEYS.indexOf(slotKey)];
    if (!relay.isAdmin && !ownsSlot_(relay.user, slot)) throw forbidden_('只能修改自己棒位的配速');
    // 已經是這個值：重送的請求，不需要再做一次。
    if (sameValue_('paceMinPerKm', slot.paceMinPerKm, pace)) return { version: relay.settings.legsVersion, changed: [] };
    if (!sameValue_('paceMinPerKm', slot.paceMinPerKm, expected)) {
      throw new ApiError('CONFLICT', '這個棒位的配速剛剛已被修改，請重新載入後再試');
    }
    var changed = assignSlot_(relay, slot, 'paceMinPerKm', pace, false);
    return { version: commitRelay_(relay, {}, false), changed: changed };
  });
}

/** 確認校準建議：只改這位跑者後面尚未開始的棒次，棒位的原定配速不變。 */
function actionApplyCalibration_(caller, params) {
  var runner = checkLine_(params.runner, LIMITS.nickname, '跑者');
  if (!runner) throw badRequest_('請指定跑者');
  if (!isInteger_(params.afterLeg, 1, LEG_COUNT)) throw badRequest_('棒次必須是 1 到 ' + LEG_COUNT + ' 的整數');
  var pace = checkPace_(params.paceMinPerKm);
  if (!Array.isArray(params.expected) || params.expected.length > LEG_COUNT) {
    throw badRequest_('配速資料有誤，請重新載入後再試');
  }
  var expected = {};
  params.expected.forEach(function (item) {
    if (!isPlainObject_(item) || !isInteger_(item.leg, 1, LEG_COUNT) || item.paceMinPerKm === undefined) {
      throw badRequest_('配速資料有誤，請重新載入後再試');
    }
    expected[item.leg] = checkNumberOrNull_(item.paceMinPerKm, 0, 1000, '原本的配速');
  });

  return withLock_(function () {
    var relay = openRelay_(caller, 'applyCalibration');
    if (!relay.isAdmin && !captainCar_(relay.settings, relay.users, relay.user)) {
      throw forbidden_('只有隊長或車長可以套用建議配速');
    }
    var targets = relay.legs.filter(function (leg) {
      return leg.leg > params.afterLeg && !isStarted_(relay, leg.leg) &&
        sameValue_('runner', effectiveLeg_(leg, relay.slots).runner, runner);
    });
    var pending = targets.filter(function (leg) {
      return !sameValue_('paceMinPerKm', effectiveLeg_(leg, relay.slots).paceMinPerKm, pace);
    });
    if (!pending.length && targets.length) return { version: relay.settings.legsVersion, changed: [] };
    var matches = targets.length === Object.keys(expected).length && targets.every(function (leg) {
      return expected[leg.leg] !== undefined && (pending.indexOf(leg) === -1 ||
        sameValue_('paceMinPerKm', effectiveLeg_(leg, relay.slots).paceMinPerKm, expected[leg.leg]));
    });
    if (!matches) throw new ApiError('CONFLICT', '後面的棒次或配速剛剛已有變動，請重新載入後再確認');
    pending.forEach(function (leg) {
      relay.log.add('第 ' + leg.leg + ' 棒', 'paceMinPerKm', effectiveLeg_(leg, relay.slots).paceMinPerKm, pace);
      leg.paceMinPerKm = pace;
    });
    return { version: commitRelay_(relay, {}, false), changed: pending.map(function (leg) { return leg.leg; }) };
  });
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_LEGS = 'relay-v2-20270107';
