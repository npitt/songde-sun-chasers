/**
 * 棒次表：getLegs、saveLegs。
 */

/** 回傳依棒次排序、固定 30 筆的陣列；表格缺少的棒次以空白補上。 */
function loadLegs_() {
  var byLeg = {};
  readRecords_('Legs').forEach(function (record) {
    var leg = cellNumber_(record.leg);
    if (!isInteger_(leg, 1, LEG_COUNT) || byLeg[leg]) return;
    var car = cellText_(record.car);
    byLeg[leg] = {
      leg: leg,
      section: cellText_(record.section),
      distanceKm: cellNumber_(record.distanceKm),
      runner: cellText_(record.runner),
      car: CARS.indexOf(car) === -1 ? '' : car,
      paceMinPerKm: cellNumber_(record.paceMinPerKm),
      note: cellText_(record.note)
    };
  });
  var legs = [];
  for (var n = 1; n <= LEG_COUNT; n++) legs.push(byLeg[n] || emptyLeg_(n));
  return legs;
}

function emptyLeg_(leg) {
  return { leg: leg, section: '', distanceKm: null, runner: '', car: '', paceMinPerKm: null, note: '' };
}

function actionGetLegs_() {
  // 在鎖內讀取，避免讀到「新版本號配舊內容」。
  return withLock_(function () {
    var settings = readSettings_();
    return {
      version: settings.legsVersion,
      startTime: settings.startTime,
      cars: settings.cars,
      legs: loadLegs_(),
      runners: loadUsers_().filter(function (user) {
        return user.status === 'approved' && ROLE_RANK[user.role] >= ROLE_RANK.member && user.nickname;
      }).map(function (user) { return user.nickname; })
    };
  });
}

/** 寫入 30 棒並更新版本。必須在鎖內呼叫。 */
function saveLegRows_(legs, version, startTime) {
  // 先更新版本再寫內容：若中途失敗，持有舊版本的人會收到 CONFLICT 而不是覆蓋半套資料。
  var settings = { legsVersion: version };
  if (startTime !== undefined) settings.startTime = startTime;
  writeSettings_(settings);
  writeRecords_('Legs', 2, legs);
}

/** 只回傳有帶的欄位；沒帶的欄位在儲存時維持原值。 */
function checkLegInput_(input, index) {
  if (!isPlainObject_(input) || !isInteger_(input.leg, 1, LEG_COUNT)) {
    throw badRequest_('第 ' + (index + 1) + ' 筆資料的棒次必須是 1 到 ' + LEG_COUNT + ' 的整數');
  }
  var prefix = '第 ' + input.leg + ' 棒的';
  var out = { leg: input.leg };
  if (input.section !== undefined) out.section = checkText_(input.section, LIMITS.section, prefix + '區段');
  if (input.distanceKm !== undefined) out.distanceKm = checkNumberOrNull_(input.distanceKm, 0, 300, prefix + '距離');
  if (input.runner !== undefined) out.runner = checkLine_(input.runner, LIMITS.nickname, prefix + '跑者');
  if (input.car !== undefined) out.car = checkOneOf_(input.car, CARS, prefix + '車別');
  if (input.paceMinPerKm !== undefined) {
    out.paceMinPerKm = checkNumberOrNull_(input.paceMinPerKm, 1, 60, prefix + '配速');
  }
  if (input.note !== undefined) out.note = checkText_(input.note, LIMITS.note, prefix + '備註');
  return out;
}

/** 車輛分配說明；只回傳有帶的那台車，沒帶的維持原值。回傳值的鍵是 Settings 的鍵。 */
function checkCars_(input) {
  if (!isPlainObject_(input)) throw badRequest_('車輛分配資料有誤，請重新載入後再試');
  var out = {};
  if (input.A !== undefined) out.carA = checkLine_(input.A, LIMITS.carInfo, 'A 車的說明');
  if (input.B !== undefined) out.carB = checkLine_(input.B, LIMITS.carInfo, 'B 車的說明');
  return out;
}

function actionSaveLegs_(user, params) {
  if (!isInteger_(params.version, 0, Number.MAX_SAFE_INTEGER)) throw badRequest_('棒次表資料有誤，請重新載入後再試');
  if (!Array.isArray(params.legs) || params.legs.length > LEG_COUNT) {
    throw badRequest_('棒次表資料有誤，最多 ' + LEG_COUNT + ' 棒，請重新載入後再試');
  }
  var seen = {};
  var changes = params.legs.map(function (input, index) {
    var leg = checkLegInput_(input, index);
    if (seen[leg.leg]) throw badRequest_('第 ' + leg.leg + ' 棒重複出現');
    seen[leg.leg] = true;
    return leg;
  });
  var startTime = params.startTime === undefined ? undefined : checkStartTime_(params.startTime);
  var cars = params.cars === undefined ? undefined : checkCars_(params.cars);

  return withLock_(function () {
    var current = readSettings_().legsVersion;
    if (params.version !== current) {
      throw new ApiError('CONFLICT', '棒次表已被其他人更新，請重新載入後再編輯');
    }
    var legs = loadLegs_();
    changes.forEach(function (change) { Object.assign(legs[change.leg - 1], change); });
    saveLegRows_(legs, current + 1, startTime); // 先更新版本
    if (cars) writeSettings_(cars);
    return { version: current + 1 };
  });
}
