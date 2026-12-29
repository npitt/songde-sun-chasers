/**
 * 比賽當天的進度：交棒打卡（getTrack、checkIn、resetTrack）與
 * 各人的 Google 地圖位置分享連結（setShareLink）。
 *
 * 打卡是只增不改的事件流（TrackEvents）；目前狀態一律由 reduceTrack_ 歸納出來。
 * Settings 的 trackLog、racePlan 只是投影，寫入失敗時由下一次打卡或重送補正。
 * 交接編號 count：0 = 第 1 棒出發，n = 第 n 棒交給第 n+1 棒，30 = 抵達終點。
 *
 * 網站本身不讀取任何人的 GPS。真實位置由隊員自己在 Google 地圖 App 開啟分享，
 * 這裡只保存對方貼上的分享連結，而且只回給已核准的隊員。
 */

var TRACK_SLOTS = LEG_COUNT + 1; // 30 棒的出發時間，加上抵達終點的時間
var SHARE_LINK_PATTERN = /^https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]{5,64}(\?[A-Za-z0-9_=&.%-]{0,100})?$/;

/** 第 i 項是第 i+1 棒的出發時間；第 31 項是抵達終點的時間。格式不對的資料視為沒有紀錄。 */
function parseTrackLog_(text) {
  var value;
  try {
    value = JSON.parse(text || '[]');
  } catch (err) {
    return [];
  }
  if (!Array.isArray(value)) return [];
  var log = [];
  for (var i = 0; i < value.length && i < TRACK_SLOTS; i++) {
    if (typeof value[i] !== 'string' || isNaN(Date.parse(value[i]))) break;
    log.push(value[i]);
  }
  return log;
}

/** { email: 分享連結 }；格式不對的項目略過。 */
function parseShareLinks_(text) {
  var value;
  try {
    value = JSON.parse(text || '{}');
  } catch (err) {
    return {};
  }
  var links = {};
  if (!isPlainObject_(value)) return links;
  Object.keys(value).forEach(function (email) {
    if (typeof value[email] === 'string' && SHARE_LINK_PATTERN.test(value[email])) links[email] = value[email];
  });
  return links;
}

function checkShareLink_(value) {
  if (typeof value !== 'string' || value.length > LIMITS.url) throw badRequest_('連結格式有誤');
  var url = value.trim();
  if (url === '') return '';
  if (!SHARE_LINK_PATTERN.test(url)) {
    throw badRequest_('請貼上 Google 地圖 App「分享位置」產生的連結（開頭是 https://maps.app.goo.gl/）');
  }
  return url;
}

var EVENT_KINDS = ['handoff', 'undo', 'delay', 'ready', 'fix'];
var READY_FIELDS = ['arrived', 'ready'];
var SAME_REPORT_MS = 60 * 1000; // 兩筆回報相差在這之內視為同一次交接
var UNDO_WINDOW_MS = 35 * 1000; // 畫面是 30 秒，多留 5 秒
var CLOCK_SKEW_MS = 30 * 1000; // 裝置時鐘差超過這個值才校正
var RESET_GUARD_BEFORE_MS = 2 * 3600 * 1000;
var RESET_GUARD_AFTER_MS = 36 * 3600 * 1000;
var RESET_CONFIRM = '清除';

/* ---------- 歸納（純函式；與前端 track-core.js 以 tests/fixtures/track-vectors.json 對照） ---------- */

/** 目前場次中可用的事件，依列序；相同 id 只取第一筆，看不懂的資料略過。 */
function usableEvents_(events, run) {
  var seen = {};
  return events.filter(function (event) {
    if (seen['#' + event.id]) return false;
    seen['#' + event.id] = true;
    if (event.run !== run || EVENT_KINDS.indexOf(event.kind) === -1 || !isInteger_(event.count, 0, LEG_COUNT)) return false;
    if (event.kind === 'fix' && event.at === null) return true;
    return !isNaN(Date.parse(event.at));
  });
}

/**
 * 每個 count 目前未復原的回報，第一筆就是有效值。
 * fix 取代它之前的全部回報；at 為 null 的 fix 則是全部作廢。
 */
function liveReports_(usable) {
  var live = [];
  for (var count = 0; count <= LEG_COUNT; count++) live.push([]);
  usable.forEach(function (event) {
    if (event.kind === 'handoff') live[event.count].push(event);
    else if (event.kind === 'fix') live[event.count] = event.at === null ? [] : [event];
    else if (event.kind === 'undo') {
      live = live.map(function (reports) {
        return reports.filter(function (report) { return report.kind !== 'handoff' || report.id !== event.refId; });
      });
    }
  });
  return live;
}

/** 事件陣列 → { log, handoffs, missing, conflicts, ready, current }。 */
function reduceTrack_(events, run) {
  var usable = usableEvents_(events, run);
  var live = liveReports_(usable);
  var out = { log: [], handoffs: [], missing: [], conflicts: [], ready: {}, current: 0 };

  var delays = {};
  usable.forEach(function (event) {
    if (event.kind === 'delay') delays[event.count] = event;
    if (event.kind === 'ready') applyReady_(out.ready, event);
  });
  Object.keys(out.ready).forEach(function (count) {
    if (!out.ready[count].ready && !Object.keys(out.ready[count].arrived).length) delete out.ready[count];
  });

  var previous = -Infinity;
  live.forEach(function (reports, count) {
    if (!reports.length) return;
    var chosen = reports[0];
    var time = Date.parse(chosen.at);
    var inOrder = time >= previous;
    var disputed = reports.some(function (report) {
      return Math.abs(Date.parse(report.at) - time) > SAME_REPORT_MS;
    });
    if (!inOrder || disputed) {
      out.conflicts.push({
        count: count,
        reason: inOrder ? 'time' : 'order',
        reports: reports.map(function (report) {
          return { eventId: report.id, at: report.at, by: report.by, car: report.car, delayMin: report.delayMin || 0 };
        })
      });
    }
    if (!inOrder) return;
    previous = time;
    for (var gap = out.current; gap < count; gap++) out.missing.push(gap);
    out.current = count + 1;
    if (out.log.length === count) out.log.push(chosen.at);
    var delay = delays[count] || chosen;
    out.handoffs.push({
      count: count, at: chosen.at, eventId: chosen.id, by: chosen.by, car: chosen.car,
      delayMin: delay.delayMin || 0, reason: delay.reason || '',
      manual: chosen.manual === true, fixed: chosen.kind === 'fix'
    });
  });
  return out;
}

function applyReady_(ready, event) {
  var entry = ready[event.count] || (ready[event.count] = { arrived: {}, ready: null });
  var mark = event.value ? { by: event.by, at: event.at } : null;
  if (event.field === 'ready') entry.ready = mark;
  else if (event.field === 'arrived' && (event.car === 'A' || event.car === 'B')) {
    if (mark) entry.arrived[event.car] = mark;
    else delete entry.arrived[event.car];
  }
}

/** 把 event 接在 events 之後會得到的 outcome。 */
function trackOutcome_(events, run, event) {
  if (events.some(function (other) { return other.id === event.id; })) return 'replayed';
  if (event.run !== run) return 'stale';
  if (event.kind !== 'handoff' && event.kind !== 'fix') return 'accepted';

  var orderCounts = function (state) {
    return state.conflicts.filter(function (conflict) { return conflict.reason === 'order'; })
      .map(function (conflict) { return conflict.count; });
  };
  var before = orderCounts(reduceTrack_(events, run));
  var after = orderCounts(reduceTrack_(events.concat([event]), run));
  var brokeOrder = after.some(function (count) { return count === event.count || before.indexOf(count) === -1; });
  if (brokeOrder) return 'conflict';
  if (event.kind === 'fix') return 'accepted';

  var chosen = liveReports_(usableEvents_(events.concat([event]), run))[event.count][0];
  if (chosen.id === event.id) return 'accepted';
  return Math.abs(Date.parse(event.at) - Date.parse(chosen.at)) <= SAME_REPORT_MS ? 'duplicate' : 'conflict';
}

/* ---------- 讀寫 ---------- */

/** 讀取全部事件；names 是 email → 暱稱的函式，不需要顯示名稱時可省略。 */
function loadTrackEvents_(names) {
  return readRecords_('TrackEvents').map(function (record) { return toTrackEvent_(record, names); });
}

function toTrackEvent_(record, names) {
  var kind = cellText_(record.kind);
  var field = cellText_(record.field);
  var byEmail = cellText_(record.byEmail);
  var car = cellText_(record.byCar);
  var isHandoff = kind === 'handoff';
  return {
    id: cellText_(record.id),
    run: cellText_(record.run),
    kind: kind,
    count: cellNumber_(record.count),
    at: cellText_(record.at) || null,
    deviceAt: cellText_(record.deviceAt),
    receivedAt: cellText_(record.receivedAt),
    byEmail: byEmail,
    by: names ? names(byEmail) : '',
    car: CARS.indexOf(car) === -1 ? '' : car,
    delayMin: cellNumber_(record.delayMin),
    reason: cellText_(record.reason),
    refId: cellText_(record.refId),
    // 補登的交棒以 field = manual 記在表裡，對外則是獨立的布林。
    field: isHandoff ? '' : field,
    value: !isHandoff && cellBool_(record.value),
    manual: isHandoff && field === 'manual'
  };
}

function toTrackRecord_(event) {
  return Object.assign({}, event, {
    byCar: event.car,
    field: event.manual ? 'manual' : event.field,
    value: event.manual || event.kind === 'ready' ? event.manual || event.value : ''
  });
}

/** 補齊沒有用到的欄位。 */
function newTrackEvent_(values) {
  return Object.assign({
    id: '', run: '', kind: '', count: 0, at: null, deviceAt: '', receivedAt: new Date().toISOString(),
    byEmail: '', by: '', car: '', delayMin: null, reason: '', refId: '', field: '', value: false, manual: false
  }, values);
}

/** 起跑時凍結的計算輸入；被手改壞時視為沒有。 */
function parseRacePlan_(text) {
  var plan = parseJsonObject_(text);
  if (!plan || typeof plan.eventId !== 'string' || !Array.isArray(plan.legs) || plan.legs.length !== LEG_COUNT) return null;
  var valid = plan.legs.every(function (leg) {
    return Array.isArray(leg) && leg.length === 4 && leg.every(function (value) {
      return value === null || typeof value === 'number';
    });
  });
  if (!valid) return null;
  return {
    eventId: plan.eventId,
    startTime: isIsoTime_(plan.startTime) ? plan.startTime : null,
    config: parseRelayConfig_(JSON.stringify(plan.config || {})),
    legs: plan.legs
  };
}

function buildRacePlan_(settings, eventId) {
  var slots = loadSlots_();
  return {
    eventId: eventId,
    startTime: settings.startTime,
    config: settings.relayConfig,
    legs: loadLegs_().map(function (raw) {
      var leg = effectiveLeg_(raw, slots);
      return [leg.distanceKm, leg.ascentM, leg.descentM, leg.paceMinPerKm];
    })
  };
}

function firstHandoff_(state) {
  return state.handoffs.length && state.handoffs[0].count === 0 ? state.handoffs[0] : null;
}

/**
 * 讓 trackLog 與 racePlan 跟上事件：第 1 棒出發生效時凍結原計畫，出發被復原則清掉，
 * 下次出發再重新凍結。內容已一致時不寫入。必須在鎖內呼叫，並會更新傳入的 settings。
 */
function syncTrack_(settings, state) {
  var changes = {};
  var log = JSON.stringify(state.log);
  if (log !== (settings.trackLog || '[]')) changes.trackLog = settings.trackLog = log;
  var start = firstHandoff_(state);
  if (start && !settings.racePlan) {
    settings.racePlan = buildRacePlan_(settings, start.eventId);
    changes.racePlan = JSON.stringify(settings.racePlan);
  } else if (!start && settings.racePlan) {
    settings.racePlan = null;
    changes.racePlan = '';
  }
  if (Object.keys(changes).length) writeSettings_(changes);
}

/* ---------- action ---------- */

/** getTrack 與 checkIn 共用的內容；絕不包含 email。 */
function trackDto_(user, users, settings, state) {
  var isMember = ROLE_RANK[user.role] >= ROLE_RANK.member;
  var out = {
    log: state.log,
    now: new Date().toISOString(),
    v: RELAY_SCHEMA,
    run: settings.trackRun,
    legsVersion: settings.legsVersion,
    canHandoff: canHandoff_(user, users, settings),
    plan: firstHandoff_(state) ? settings.racePlan : null,
    handoffs: state.handoffs,
    missing: state.missing,
    ready: state.ready
  };
  if (isMember) out.conflicts = state.conflicts;
  return out;
}

function canHandoff_(user, users, settings) {
  return user.role === 'admin' || captainCar_(settings, users, user) !== '';
}

function actionGetTrack_(user) {
  var settings = readSettings_();
  var users = loadUsers_();
  var out = settings.relayReady
    ? trackDto_(user, users, settings, reduceTrack_(loadTrackEvents_(nicknamesByEmail_(users)), settings.trackRun))
    : { log: parseTrackLog_(settings.trackLog), now: new Date().toISOString() };
  // 分享連結等同位置資訊，親友身分拿不到。
  if (ROLE_RANK[user.role] >= ROLE_RANK.member) {
    var links = parseShareLinks_(settings.shareLinks);
    out.myLink = links[user.email] || '';
    out.links = users.filter(function (other) {
      return isActiveMember_(other) && other.nickname && links[other.email];
    }).map(function (other) {
      return { nickname: other.nickname, url: links[other.email] };
    });
  }
  return out;
}

function badTrack_() {
  return badRequest_('打卡資料有誤，請重新整理後再試');
}

/** 可被復原的事件 ID：前端產生的 ID，或升級時匯入的 import-<count>-<ISO>。 */
function checkRefId_(value) {
  if (typeof value === 'string' && /^import-\d{1,2}-[0-9TZ:.-]{20,30}$/.test(value)) return value;
  return checkId_(value, '打卡資料');
}

/** 新格式：只驗格式，不看目前狀態。 */
function checkEventInput_(params) {
  var kind = checkOneOf_(params.kind, EVENT_KINDS, '打卡類型');
  if (!isInteger_(params.count, 0, LEG_COUNT)) throw badTrack_();
  if (!isIsoTime_(params.deviceAt) || !isIsoTime_(params.sentAt)) throw badTrack_();
  var has = function (key) { return params[key] !== undefined && params[key] !== null; };
  var out = {
    id: checkId_(params.eventId, '打卡資料'),
    run: checkId_(params.run, '打卡資料'),
    kind: kind,
    count: params.count,
    deviceAt: new Date(params.deviceAt).toISOString(),
    sentAt: Date.parse(params.sentAt),
    at: null, // 指定的時間；沒指定時由裝置時間換算
    car: has('car') ? checkOneOf_(params.car, CARS, '車別') : '',
    delayMin: null,
    reason: '',
    refId: '',
    field: '',
    value: false,
    manual: false
  };
  if (kind === 'handoff' || kind === 'fix') {
    if (kind === 'fix' && params.at === undefined) throw badRequest_('請選擇要採用的時間');
    if (has('at')) {
      if (!isIsoTime_(params.at)) throw badRequest_('時間格式錯誤，請重新選擇日期與時間');
      out.at = Date.parse(params.at);
    }
    out.manual = kind === 'handoff' && out.at !== null;
  }
  if (kind === 'delay' || (kind === 'handoff' && has('delayMin'))) {
    if (!isInteger_(params.delayMin, 0, LIMITS.delayMin)) {
      throw badRequest_('延誤分鐘必須是 0 到 ' + LIMITS.delayMin + ' 的整數');
    }
    out.delayMin = params.delayMin;
  }
  if ((kind === 'delay' || kind === 'handoff') && has('reason')) {
    out.reason = checkLine_(params.reason, LIMITS.reason, '延誤原因');
  }
  if (kind === 'undo') out.refId = checkRefId_(params.refId);
  if (kind === 'ready') {
    out.field = checkOneOf_(params.field, READY_FIELDS, '準備狀態');
    if (typeof params.value !== 'boolean') throw badTrack_();
    out.value = params.value;
  }
  return out;
}

/** 舊格式（沒有 eventId）：{ count, undo?, at? }。 */
function checkLegacyInput_(params) {
  if (!isInteger_(params.count, 0, TRACK_SLOTS)) throw badTrack_();
  if (params.undo !== undefined && typeof params.undo !== 'boolean') throw badTrack_();
  var undo = params.undo === true;
  var at = null;
  if (!undo && params.at !== undefined && params.at !== null) at = Date.parse(checkStartTime_(params.at));
  return { count: params.count, undo: undo, at: at };
}

/**
 * 唯一的打卡入口。先附加事件（權威紀錄），再更新投影；投影失敗時前端重送會得到 replayed 並補正。
 * 兩車回報不同不是錯誤：事件一定存下來，由 outcome 告訴前端結果。
 */
function actionCheckIn_(caller, params) {
  var isLegacy = params.eventId === undefined && params.kind === undefined;
  var input = isLegacy ? checkLegacyInput_(params) : checkEventInput_(params);

  return withLock_(function () {
    var users = loadUsers_();
    var user = recheckUser_(users, caller, 'member');
    var settings = readSettings_();
    requireRelayReady_(settings);
    if (!canHandoff_(user, users, settings)) throw forbidden_('只有隊長或車長可以打卡');
    if (input.kind === 'fix' && user.role !== 'admin') throw forbidden_('只有隊長可以更正交棒時間');

    var names = nicknamesByEmail_(users);
    var events = loadTrackEvents_(names);
    var context = { user: user, car: captainCar_(settings, users, user), events: events, run: settings.trackRun };
    var result = isLegacy ? legacyEvents_(context, input) : newEvents_(context, input);

    result.events.forEach(function (event) { event.by = names(event.byEmail); });
    appendRecords_('TrackEvents', result.events.map(toTrackRecord_));
    var state = reduceTrack_(events.concat(result.events), settings.trackRun);
    syncTrack_(settings, state);
    return Object.assign(trackDto_(user, users, settings, state), { outcome: result.outcome });
  });
}

/** 新格式 → { events: 要附加的事件, outcome }。 */
function newEvents_(context, input) {
  var now = Date.now();
  var user = context.user;
  if (input.at !== null && input.at > now + 60000) throw badRequest_('打卡時間不可以是未來的時間');
  var event = newTrackEvent_({
    id: input.id, run: input.run, kind: input.kind, count: input.count,
    at: input.kind === 'fix' && input.at === null ? null : new Date(eventTime_(input, now)).toISOString(),
    deviceAt: input.deviceAt, receivedAt: new Date(now).toISOString(), byEmail: user.email,
    car: input.car, delayMin: input.delayMin, reason: input.reason, refId: input.refId,
    field: input.field, value: input.value, manual: input.manual
  });

  var existing = context.events.filter(function (other) { return other.id === event.id; })[0];
  if (existing) {
    if (!isSameEvent_(existing, event, input)) throw badTrack_();
    return { events: [], outcome: 'replayed' };
  }

  // 「已抵達」的車是被回報的那台，任一車長都可代為勾選；其他事件的車是回報人的車，車長一律用自己的。
  if (!event.car || (user.role !== 'admin' && event.field !== 'arrived')) event.car = context.car;
  if (event.field === 'arrived' && !event.car) throw badRequest_('請指定是哪一台車');
  if (event.kind === 'undo' && event.run === context.run) checkUndo_(context, event);

  var outcome = trackOutcome_(context.events, context.run, event);
  return { events: [event], outcome: outcome };
}

/** 採用的時間：指定的時間優先，否則用裝置按下的時間；裝置時鐘明顯不準時以送出當刻校正。不晚於現在。 */
function eventTime_(input, now) {
  if (input.at !== null) return Math.min(input.at, now);
  var skew = now - input.sentAt;
  var pressed = Date.parse(input.deviceAt);
  return Math.min(Math.abs(skew) > CLOCK_SKEW_MS ? pressed + skew : pressed, now);
}

/** 重送的內容必須和第一次相同。換算出來的時間每次不同，只有指定時間才比對。 */
function isSameEvent_(existing, event, input) {
  var same = ['run', 'kind', 'count', 'deviceAt', 'byEmail', 'delayMin', 'reason', 'refId', 'field', 'value', 'manual']
    .every(function (key) { return existing[key] === event[key]; });
  if (!same || (input.field === 'arrived' && input.car && input.car !== existing.car)) return false;
  if (input.at === null) return event.kind !== 'fix' || existing.at === null;
  return existing.at !== null &&
    Date.parse(existing.at) === Math.min(input.at, Date.parse(existing.receivedAt));
}

/** 復原的限制；管理員不受「本人」與時間限制。 */
function checkUndo_(context, event) {
  var target = context.events.filter(function (other) {
    return other.id === event.refId && other.run === event.run && other.kind === 'handoff' && other.count === event.count;
  })[0];
  if (!target) throw badRequest_('找不到要復原的打卡紀錄，請重新整理後再試');
  if (context.user.role !== 'admin') {
    if (target.byEmail !== context.user.email) throw forbidden_('只能復原自己回報的打卡');
    if (!(Math.abs(Date.parse(event.deviceAt) - Date.parse(target.deviceAt)) <= UNDO_WINDOW_MS)) {
      throw badRequest_('已超過可以復原的時間，請聯絡隊長更正');
    }
  }
  var next = liveReports_(usableEvents_(context.events, context.run))[event.count + 1];
  if (next && next.length) throw badRequest_('下一棒已經交接，不能復原，請聯絡隊長更正');
}

/** 舊格式 → 事件。count 是呼叫端看到的打卡筆數，和目前不同表示別人剛按過，回 CONFLICT。 */
function legacyEvents_(context, input) {
  var log = reduceTrack_(context.events, context.run).log;
  if (input.count !== log.length) {
    throw new ApiError('CONFLICT', '其他人剛剛已經更新打卡紀錄，畫面已不是最新，請重新整理');
  }
  var now = Date.now();
  var make = function (values) {
    return newTrackEvent_(Object.assign({
      id: Utilities.getUuid(), run: context.run, byEmail: context.user.email, car: context.car,
      receivedAt: new Date(now).toISOString(), deviceAt: new Date(now).toISOString()
    }, values));
  };

  if (input.undo) {
    if (!log.length) throw badRequest_('目前沒有可以復原的打卡');
    var count = log.length - 1;
    var reports = liveReports_(usableEvents_(context.events, context.run))[count];
    var at = new Date(now).toISOString();
    // 只有一筆一般回報時復原它；有多筆或經隊長更正過時整個作廢，才會和舊版一樣少掉最後一筆。
    var event = reports.length === 1 && reports[0].kind === 'handoff'
      ? make({ kind: 'undo', count: count, at: at, refId: reports[0].id })
      : make({ kind: 'fix', count: count, at: null });
    return { events: [event], outcome: 'accepted' };
  }

  if (log.length >= TRACK_SLOTS) throw badRequest_('已經抵達終點，沒有下一棒可以打卡');
  var time = input.at === null ? now : input.at;
  if (time > now + 60000) throw badRequest_('打卡時間不可以是未來的時間');
  if (log.length && time < Date.parse(log[log.length - 1])) throw badRequest_('打卡時間不可以早於上一棒的出發時間');
  var iso = new Date(time).toISOString();
  var handoff = make({
    kind: 'handoff', count: log.length, at: iso, deviceAt: iso,
    manual: Math.abs(now - time) > SAME_REPORT_MS // 舊前端一律帶 at，差很多才是補登
  });
  if (reduceTrack_(context.events.concat([handoff]), context.run).log.length <= log.length) {
    throw new ApiError('CONFLICT', '這一棒的回報有衝突，請等隊長確認後重新整理');
  }
  return { events: [handoff], outcome: trackOutcome_(context.events, context.run, handoff) };
}

/** 換新場次（賽前演練後使用）。舊事件留在表內但不再計入。比賽時段內必須帶確認字串。 */
function actionResetTrack_(caller, params) {
  return withLock_(function () {
    var users = loadUsers_();
    var user = recheckUser_(users, caller, 'admin');
    var settings = readSettings_();
    requireRelayReady_(settings);
    var start = Date.parse(settings.startTime || '');
    var now = Date.now();
    var isRaceTime = now >= start - RESET_GUARD_BEFORE_MS && now <= start + RESET_GUARD_AFTER_MS;
    if (isRaceTime && params.confirm !== RESET_CONFIRM) {
      throw badRequest_('現在是比賽時段，清除全部打卡紀錄前請輸入「' + RESET_CONFIRM + '」確認');
    }
    var log = newRelayLog_(user, 'resetTrack');
    var run = 'r-' + Utilities.getUuid();
    log.add('交棒紀錄', 'run', settings.trackRun, run);
    log.write();
    // 場次最後才換：中途失敗時仍是舊場次，重做一次即可。
    writeSettings_({ trackLog: '[]', racePlan: '' });
    writeSettings_({ trackRun: run });
    settings.trackRun = run;
    settings.racePlan = null;
    return trackDto_(user, users, settings, reduceTrack_([], run));
  });
}

/** 儲存或清除自己的分享連結；只能改自己的。 */
function actionSetShareLink_(user, params) {
  var url = checkShareLink_(params.url);
  return withLock_(function () {
    var links = parseShareLinks_(readSettings_().shareLinks);
    if (url) links[user.email] = url;
    else delete links[user.email];
    writeSettings_({ shareLinks: JSON.stringify(links) });
    return { myLink: url };
  });
}
