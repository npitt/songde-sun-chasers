/**
 * 比賽當天的進度：交棒打卡（getTrack、checkIn、resetTrack）、
 * 各人的 Google 地圖位置分享連結（setShareLink），以及免登入的公開進度（publicProgress）。
 *
 * 打卡是只增不改的事件流（TrackEvents）；目前狀態一律由 reduceTrack_ 歸納出來。
 * Settings 的 trackLog、racePlan 只是投影，寫入失敗時由下一次打卡或重送補正。
 * trackLog 同時是舊版後端的紀錄；它和 trackSynced 不同時表示舊版又打過卡，覆寫前必須先匯入。
 * 交接編號 count：0 = 第 1 棒出發，n = 第 n 棒交給第 n+1 棒，30 = 抵達終點。
 *
 * 網站本身不讀取任何人的 GPS。真實位置由隊員自己在 Google 地圖 App 開啟分享，
 * 這裡只保存對方貼上的分享連結，而且只回給已核准的隊員。
 */

// 30 棒的出發時間，加上抵達終點的時間。寫成常數：載入時引用其他檔案，漏貼 Config.gs 時會連檢查都跑不了。
var TRACK_SLOTS = 31;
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
var CLOCK_SKEW_MS = 120 * 1000; // 超過這個值才認定是裝置時鐘不準；以內可能只是網路延遲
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
 * 依收到的順序逐筆推進，回傳 { live, adopted, delays }；前端 track-core.js 的 foldTrack 必須相同。
 * live[count]：未復原的回報，依收到的順序。adopted[count]：採用的那一筆或 null；採用的時間必須隨 count 遞增（可相等）。
 *   - 一般回報：這個 count 還沒有採用的，而且時間在前後已採用的交接之間，才採用；它不會影響別的交接。
 *   - undo：拿掉那一筆回報。
 *   - fix：取代這個 count 之前的全部回報，at 為 null 則是全部作廢。早於前面已採用的時間就不採用；
 *     否則採用，並讓後面時間較早的交接失去採用。只有 fix 能讓別的交接失去採用。
 *   - undo 與 fix 之後，依收到的順序逐一檢查沒有採用的回報，補進空的位置；不會擠掉任何已採用的。
 */
function foldTrack_(usable) {
  var live = [];
  var adopted = [];
  var delays = {};
  for (var n = 0; n <= LEG_COUNT; n++) { live.push([]); adopted.push(null); }
  var time = function (event) { return Date.parse(event.at); };
  var clashes = function (event, side) { // side：-1 看前面、1 看後面
    return adopted.filter(function (other) {
      return other && (side < 0 ? other.count < event.count && time(other) > time(event) : other.count > event.count && time(other) < time(event));
    });
  };
  var adoptIfFits = function (event) {
    if (!adopted[event.count] && !clashes(event, -1).length && !clashes(event, 1).length) adopted[event.count] = event;
  };

  usable.forEach(function (event, index) {
    var count = event.count;
    if (event.kind === 'handoff') {
      live[count].push(event);
      adoptIfFits(event);
    } else if (event.kind === 'delay') {
      delays[count] = event;
    } else if (event.kind === 'undo' || event.kind === 'fix') {
      if (event.kind === 'undo') {
        live = live.map(function (reports, at) {
          var target = reports.filter(function (report) { return report.kind === 'handoff' && report.id === event.refId; })[0];
          if (!target) return reports;
          // 延誤屬於被復原的那次交棒，重新交棒不可沿用；復原沒有採用的回報則不影響。
          if (target === (adopted[at] || reports[0])) delete delays[at];
          if (target === adopted[at]) adopted[at] = null;
          return reports.filter(function (report) { return report !== target; });
        });
      } else {
        live[count] = event.at === null ? [] : [event];
        adopted[count] = null;
        if (event.at === null) delete delays[count];
        else if (!clashes(event, -1).length) {
          clashes(event, 1).forEach(function (other) { adopted[other.count] = null; });
          adopted[count] = event;
        }
      }
      usable.slice(0, index + 1).forEach(function (earlier) {
        if (live[earlier.count].indexOf(earlier) !== -1) adoptIfFits(earlier);
      });
    }
  });
  return { live: live, adopted: adopted, delays: delays };
}

/** 事件陣列 → { log, handoffs, missing, conflicts, ready, current }。 */
function reduceTrack_(events, run) {
  var usable = usableEvents_(events, run);
  var fold = foldTrack_(usable);
  var out = { log: [], handoffs: [], missing: [], conflicts: [], ready: {}, current: 0 };

  usable.forEach(function (event) { if (event.kind === 'ready') applyReady_(out.ready, event); });
  Object.keys(out.ready).forEach(function (count) {
    if (!out.ready[count].ready && !Object.keys(out.ready[count].arrived).length) delete out.ready[count];
  });

  fold.live.forEach(function (reports, count) {
    if (!reports.length) return;
    var chosen = fold.adopted[count];
    // 採用的排第一筆，其餘依收到的順序。
    if (chosen) reports = [chosen].concat(reports.filter(function (report) { return report !== chosen; }));
    var disputed = chosen && reports.some(function (report) {
      return Math.abs(Date.parse(report.at) - Date.parse(chosen.at)) > SAME_REPORT_MS;
    });
    if (!chosen || disputed) {
      out.conflicts.push({
        count: count,
        reason: chosen ? 'time' : 'order',
        reports: reports.map(function (report) {
          return { eventId: report.id, at: report.at, by: report.by, car: report.car, delayMin: report.delayMin || 0 };
        })
      });
    }
    if (!chosen) return;
    for (var gap = out.current; gap < count; gap++) out.missing.push(gap);
    out.current = count + 1;
    if (out.log.length === count) out.log.push(chosen.at);
    var delay = fold.delays[count] || chosen;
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

/**
 * 把 event 接在 events 之後會得到的 outcome。
 * conflict 包含：交棒或更正沒有被採用、讓別的交接失去採用，以及復原後剩下的回報都不能採用。
 */
function trackOutcome_(events, run, event) {
  // 先看場次：清除紀錄前就存下的事件，重送時也要回 stale，才不會被當成已計入目前進度。
  if (event.run !== run) return 'stale';
  if (events.some(function (other) { return other.id === event.id; })) return 'replayed';
  if (['handoff', 'fix', 'undo'].indexOf(event.kind) === -1) return 'accepted';

  var before = reduceTrack_(events, run);
  var after = reduceTrack_(events.concat([event]), run);
  var isUnadopted = function (state, count) {
    return state.conflicts.some(function (conflict) { return conflict.reason === 'order' && conflict.count === count; });
  };
  var isDropped = before.handoffs.some(function (handoff) {
    return isUnadopted(after, handoff.count) || (handoff.count !== event.count &&
      !after.handoffs.some(function (other) { return other.eventId === handoff.eventId; }));
  });
  if (isDropped || (event.kind !== 'undo' && isUnadopted(after, event.count))) return 'conflict';
  if (event.kind !== 'handoff') return 'accepted';

  var chosen = after.handoffs.filter(function (handoff) { return handoff.count === event.count; })[0];
  if (!chosen || chosen.eventId === event.id) return 'accepted';
  return Math.abs(Date.parse(event.at) - Date.parse(chosen.at)) <= SAME_REPORT_MS ? 'duplicate' : 'conflict';
}

/* ---------- 讀寫 ---------- */

/** 讀取全部事件；names 是 email → 暱稱的函式，不需要顯示名稱時可省略。 */
function loadTrackEvents_(names) {
  return readRecords_('TrackEvents').map(function (record) { return toTrackEvent_(record, names); });
}

/**
 * 目前應採用的全部事件：事件表，加上舊版後端記在 trackLog 而尚未匯入的打卡。
 * imported 是還沒寫進事件表的部分，任何會更新投影的動作都必須先附加它；
 * problem 是無法安全匯入時給使用者看的原因，此時 events 只有事件表的內容。
 * newRun 表示舊網站清除過全部紀錄，要換場次；傳入的 settings 會直接改成新場次。
 */
function readTrackEvents_(settings, names) {
  var events = loadTrackEvents_(names);
  var plan = planTrackImport_(settings, events);
  if (plan.newRun) {
    settings.trackRun = plan.newRun;
    settings.racePlan = null;
  }
  return { events: events.concat(plan.events), imported: plan.events, newRun: plan.newRun, problem: plan.problem };
}

/** 把 readTrackEvents_ 算出的匯入結果，連同這次新增的事件寫進試算表。必須在鎖內呼叫。 */
function saveTrackEvents_(track, added) {
  // 換場次要先寫：之後才寫的事件都屬於新場次。
  if (track.newRun) startRun_(track.newRun);
  appendRecords_('TrackEvents', track.imported.concat(added).map(toTrackRecord_));
}

/**
 * 換場次；舊事件留在表內但不再計入。
 * 順序不可調換：先換場次再清 trackLog、最後才是 trackSynced，任何一步中斷都不會把舊紀錄帶進新場次。
 */
function startRun_(run) {
  writeSettings_({ racePlan: '', trackRun: run, trackLog: '[]', trackSynced: '[]' });
}

/** 兩份時間是否逐筆相同。 */
function sameLog_(a, b) {
  return a.length === b.length && a.every(function (at, index) { return Date.parse(at) === Date.parse(b[index]); });
}

/**
 * 比對 trackLog 與事件，算出要補進事件表的內容 → { events, notes, newRun, problem }，不寫入。
 * 舊版後端只會在尾端增加或拿掉，所以尾端的差異可以完整重現成復原與交棒事件。
 * problem 是無法判定的原因（空字串 = 沒有），寫明隊長怎麼解除：
 *   - 中間不同、後面卻相同：多半是手動改過，不猜哪邊正確。
 *   - 有漏報時舊版又新增打卡：舊版看不到缺口之後的交接，會記到錯的棒次。
 *   - 舊版的紀錄變成空的，但還有舊版看不到的交接：可能只是復原一次，不能當成清除全部。
 */
function planTrackImport_(settings, events) {
  var out = { events: [], notes: [], newRun: '', problem: '' };
  var run = settings.trackRun;
  var text = settings.trackLog || '[]';
  if (settings.relayReady && text === (settings.trackSynced || '[]')) return out; // 舊版沒有動過
  var log = parseTrackLog_(text).map(function (at) { return new Date(at).toISOString(); });
  var projected = reduceTrack_(events, run).log;
  if (sameLog_(log, projected)) return out;

  var usable = usableEvents_(events, run);
  var live = foldTrack_(usable).live;
  var add = function (id, values) {
    var unique = id;
    var taken = function (event) { return event.id === unique; };
    for (var n = 2; events.concat(out.events).some(taken); n++) unique = id + '-' + n;
    out.events.push(newTrackEvent_(Object.assign({ id: unique, run: run }, values)));
  };
  var addHandoff = function (count) {
    add('import-' + count + '-' + log[count], { kind: 'handoff', count: count, at: log[count] });
  };

  // 事件表在上次一致之後又有變動，或 trackLog 被改壞：無法得知舊版拿掉了什麼，
  // 只補事件表沒有的時間，和既有回報不同時會成為待隊長確認的衝突。
  var parsed = null;
  try { parsed = JSON.parse(text); } catch (err) { /* 視為改壞 */ }
  var isIntact = Array.isArray(parsed) && parsed.length === log.length && (settings.trackLog !== '' || !settings.relayReady);
  // 舊網站的紀錄變成空的：它看得到的就是全部時，視為清除全部而換場次。ID 由內容決定，每次算出來都相同。
  var syncedCount = parseTrackLog_(settings.trackSynced).length;
  if (isIntact && settings.relayReady && !log.length && syncedCount) {
    // 沒有採用的回報（待確認的衝突）也算：換場次會讓它們一起消失。
    var hidden = live.map(function (reports, count) { return reports.length ? count : -1; })
      .filter(function (count) { return count >= syncedCount; });
    if (hidden.length) {
      out.problem = '舊網站上的打卡已被清空，但還有 ' + hidden.length + ' 次舊網站看不到的交接（第一筆是' + handoffLabel_(hidden[0]) +
        '），無法判斷是復原一次還是清除全部。要保留目前進度，請隊長把試算表 Settings 的 trackLog 改成與 trackSynced 相同，' +
        '再到網站補登漏報的交接、處理待確認的交接；若要放棄目前進度，可在網站清除全部紀錄';
      return out;
    }
    out.newRun = 'r-' + sha256Hex_(run + settings.trackSynced).slice(0, 32);
    out.notes.push('舊網站已清除全部打卡，換新場次');
    return out;
  }
  var hasGap = live.some(function (reports, count) { return count > projected.length && reports.length; });
  var stopAtGap = function () {
    out.events = [];
    out.notes = [];
    out.problem = '有漏報的交接時，舊網站又新增了打卡，無法判斷是第幾棒。請隊長先記下試算表 Settings 的 trackLog 最後幾筆時間，' +
      '把 trackLog 改成與 trackSynced 相同，再到網站補登；若要放棄目前進度，可在網站清除全部紀錄';
    return out;
  };
  if (!isIntact || (settings.relayReady && !sameLog_(projected, parseTrackLog_(settings.trackSynced)))) {
    log.forEach(function (at, count) {
      var known = usable.some(function (event) {
        return event.count === count && (event.kind === 'handoff' || event.kind === 'fix') && Date.parse(event.at) === Date.parse(at);
      });
      if (!known) addHandoff(count);
    });
    return hasGap && out.events.length ? stopAtGap() : out;
  }

  var same = 0;
  while (same < log.length && same < projected.length && Date.parse(log[same]) === Date.parse(projected[same])) same++;
  for (var i = same + 1; i < log.length && i < projected.length; i++) {
    if (Date.parse(log[i]) === Date.parse(projected[i])) {
      out.problem = '試算表 Settings 的 trackLog 與打卡事件的第 ' + (same + 1) + ' 筆不一致，後面卻又相同，可能是手動改過。' +
        '請隊長把 trackLog 改成與 trackSynced 相同，再到網站更正時間；若要放棄目前進度，可在網站清除全部紀錄';
      return out;
    }
  }
  for (var count = projected.length - 1; count >= same; count--) {
    var reports = live[count];
    var id = 'import-undo-' + count + '-' + projected[count];
    if (reports.length === 1 && reports[0].kind === 'handoff') {
      add(id, { kind: 'undo', count: count, at: new Date().toISOString(), refId: reports[0].id });
    } else {
      add(id, { kind: 'fix', count: count, at: null }); // 有多筆回報或更正過：舊版拿掉的是整個交接
    }
    live[count] = [];
    out.notes.push('取消第 ' + (count + 1) + ' 筆打卡（舊網站上已復原）');
  }
  for (var next = same; next < log.length; next++) {
    var exists = live[next].some(function (report) { return Date.parse(report.at) === Date.parse(log[next]); });
    if (!exists) addHandoff(next);
  }
  if (hasGap && out.events.some(function (event) { return event.kind === 'handoff'; })) return stopAtGap();
  return out;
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
 * 呼叫前必須先把 readTrackEvents_ 的 imported 寫進事件表，否則會蓋掉舊版後端的打卡。
 */
function syncTrack_(settings, state) {
  var changes = {};
  var log = JSON.stringify(state.log);
  if (log !== (settings.trackLog || '[]')) changes.trackLog = settings.trackLog = log;
  // 必須排在 trackLog 之後：中途失敗時寧可多比對一次，也不可把舊版的紀錄當成已匯入。
  if (log !== (settings.trackSynced || '[]')) changes.trackSynced = settings.trackSynced = log;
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
  // 已核准的隊員都能交棒；車長只決定回報算哪一台車，以及能不能套用建議配速。
  return ROLE_RANK[user.role] >= ROLE_RANK.member;
}

function actionGetTrack_(user) {
  var settings = readSettings_();
  var users = loadUsers_();
  var out = settings.relayReady
    ? trackDto_(user, users, settings, reduceTrack_(readTrackEvents_(settings, nicknamesByEmail_(users)).events, settings.trackRun))
    : { log: parseTrackLog_(settings.trackLog), now: new Date().toISOString() };
  // 分享連結等同位置資訊，只給隊員。getTrack 本身已要求隊員以上，這裡是第二道檢查。
  if (ROLE_RANK[user.role] >= ROLE_RANK.member) {
    var links = parseShareLinks_(settings.shareLinks);
    out.myLink = links[user.email] || '';
    out.meetUrl = settings.meetUrl;
    out.links = users.filter(function (other) {
      return isActiveMember_(other) && other.nickname && links[other.email];
    }).map(function (other) {
      return { nickname: other.nickname, url: links[other.email] };
    });
  }
  return out;
}

function notReady_(message) {
  return new ApiError('NOT_READY', message);
}

/** 補登的時間必須在前後兩個有效交接之間，否則後面的交棒會全部失效。 */
function checkManualRange_(context, count, time) {
  var previous = null;
  var next = null;
  reduceTrack_(context.events, context.run).handoffs.forEach(function (handoff) {
    if (handoff.count < count) previous = handoff;
    if (handoff.count > count && !next) next = handoff;
  });
  if ((!previous || time >= Date.parse(previous.at)) && (!next || time <= Date.parse(next.at))) return;
  var text = function (handoff) { return new Date(Date.parse(handoff.at) + 8 * 3600000).toISOString().slice(5, 19).replace('-', '/').replace('T', ' '); };
  throw badRequest_('補登的時間必須' + (previous ? '不早於 ' + text(previous) : '') + (previous && next ? '、' : '') +
    (next ? '不晚於 ' + text(next) : '') + '（台灣時間），才不會影響前後的交棒紀錄');
}

function handoffLabel_(count) {
  if (count === 0) return '第 1 棒出發';
  return count === LEG_COUNT ? '抵達終點' : '第 ' + count + ' 次交接';
}

/** 隊長更正的時間造成順序衝突時的說明；before、after 是更正前後的狀態。更正本身仍然會存下來。 */
function fixWarning_(before, after, fix) {
  var time = Date.parse(fix.at);
  var later = before.handoffs.filter(function (handoff) {
    return handoff.count < fix.count && Date.parse(handoff.at) > time;
  });
  if (later.length) {
    return '這個時間早於' + handoffLabel_(later[later.length - 1].count) + '，因此沒有採用，這次交接已標示為待確認';
  }
  var broken = before.handoffs.filter(function (handoff) {
    return handoff.count > fix.count && Date.parse(handoff.at) < time;
  });
  if (!broken.length) return '更正後的時間順序不合，相關的交接已標示為待確認';
  var isMarked = after.conflicts.some(function (conflict) {
    return broken.some(function (handoff) { return handoff.count === conflict.count; });
  });
  return '這個時間晚於' + handoffLabel_(broken[0].count) + (isMarked ? '，後面的交接已標示為待確認' : '，那次交接已改用另一筆回報的時間');
}

/** 復原後，同一次交接剩下的回報都不能採用時的說明。 */
function undoWarning_(count) {
  return '已復原，但' + handoffLabel_(count) + '剩下的回報時間和前後的交接不合，因此沒有採用，已標示為待確認';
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
  input.receivedAt = Date.now(); // 在等鎖之前取，等待的時間才不會被當成時鐘偏差

  var isChanged = false; // 會不會影響公開進度
  try {
    return withLock_(function () {
      var users = loadUsers_();
      var user = recheckUser_(users, caller, 'member');
      var settings = readSettings_();
      requireRelayReady_(settings);
      if (!canHandoff_(user, users, settings)) throw forbidden_('只有隊員可以打卡');
      if (input.kind === 'fix' && user.role !== 'admin') throw forbidden_('只有隊長可以更正交棒時間');

      var names = nicknamesByEmail_(users);
      var track = readTrackEvents_(settings, names);
      if (track.problem) throw notReady_('暫時不能打卡：' + track.problem);
      var events = track.events;
      var context = { user: user, car: captainCar_(settings, users, user), events: events, run: settings.trackRun };
      var result = isLegacy ? legacyEvents_(context, input) : newEvents_(context, input);

      result.events.forEach(function (event) { event.by = names(event.byEmail); });
      isChanged = result.events.some(function (event) {
        return event.run === settings.trackRun && ['handoff', 'undo', 'fix'].indexOf(event.kind) !== -1;
      });
      saveTrackEvents_(track, result.events);
      var state = reduceTrack_(events.concat(result.events), settings.trackRun);
      syncTrack_(settings, state);
      var out = Object.assign(trackDto_(user, users, settings, state), { outcome: result.outcome });
      if (input.kind === 'fix' && result.outcome === 'conflict') {
        out.warning = fixWarning_(reduceTrack_(events, settings.trackRun), state, result.events[0]);
      }
      if (input.kind === 'undo' && result.outcome === 'conflict') out.warning = undoWarning_(input.count);
      return out;
    });
  } finally { // 事件已存但後面寫入失敗時也要更新
    if (isChanged) expirePublicProgress_();
  }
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
    return { events: [], outcome: trackOutcome_(context.events, context.run, event) }; // replayed，或舊場次的 stale
  }

  // 「已抵達」的車是被回報的那台，任一車長都可代為勾選；其他事件的車是回報人的車，車長一律用自己的。
  if (!event.car || (user.role !== 'admin' && event.field !== 'arrived')) event.car = context.car;
  if (event.field === 'arrived' && !event.car) throw badRequest_('請指定是哪一台車');
  if (event.kind === 'undo' && event.run === context.run) checkUndo_(context, event);
  if (event.manual && event.run === context.run) checkManualRange_(context, event.count, Date.parse(event.at));

  var outcome = trackOutcome_(context.events, context.run, event);
  return { events: [event], outcome: outcome };
}

/**
 * 採用的時間：指定的時間優先，否則用裝置按下的時間。不晚於現在。
 * 收到與送出相差超過 CLOCK_SKEW_MS 才認定裝置時鐘不準，以送出當刻校正。
 */
function eventTime_(input, now) {
  if (input.at !== null) return Math.min(input.at, now);
  var skew = input.receivedAt - input.sentAt;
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
  var handoffs = reduceTrack_(context.events, context.run).handoffs;
  var isAdopted = handoffs.some(function (handoff) { return handoff.eventId === target.id; });
  var hasNext = handoffs.some(function (handoff) { return handoff.count === event.count + 1; });
  // 沒有被採用的回報不影響後面的棒次，隨時可以復原。
  if (isAdopted && hasNext) throw badRequest_('下一棒已經交接，不能復原，請聯絡隊長更正');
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
    var reports = foldTrack_(usableEvents_(context.events, context.run)).live[count];
    // 舊畫面看不到衝突與裁決，不能讓車長在不知情下作廢別人的紀錄。
    if (context.user.role !== 'admin' && (reports.length !== 1 || reports[0].kind !== 'handoff' ||
        reports[0].byEmail !== context.user.email)) {
      throw forbidden_('只能復原自己回報的打卡；兩車都有回報或隊長已更正時，請聯絡隊長處理');
    }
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
  checkManualRange_(context, log.length, time);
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

/** 換新場次（賽前演練後使用）。舊事件留在表內但不再計入。已有交棒或在比賽時段內必須帶確認字串。 */
function actionResetTrack_(caller, params) {
  var isChanged = false; // 會不會影響公開進度
  try {
    return withLock_(function () {
      var users = loadUsers_();
      var user = recheckUser_(users, caller, 'admin');
      var settings = readSettings_();
      requireRelayReady_(settings);
      var start = Date.parse(settings.startTime || '');
      var now = Date.now();
      var isRaceTime = now >= start - RESET_GUARD_BEFORE_MS && now <= start + RESET_GUARD_AFTER_MS;
      var track = readTrackEvents_(settings);
      // 對不起來時也可以清除，這是隊長不碰試算表就能解除的方法；原本的 trackLog 留在修改紀錄備查。
      var hasHandoff = track.problem !== '' ||
        foldTrack_(usableEvents_(track.events, settings.trackRun)).live.some(function (reports) { return reports.length > 0; });
      if ((hasHandoff || isRaceTime) && params.confirm !== RESET_CONFIRM) {
        throw badRequest_((hasHandoff ? '已經有交棒紀錄' : '現在是比賽時段') + '，清除全部打卡紀錄前請輸入「' + RESET_CONFIRM + '」確認');
      }
      var log = newRelayLog_(user, 'resetTrack');
      var run = 'r-' + Utilities.getUuid();
      log.add('交棒紀錄', 'run', settings.trackRun, run);
      if (track.problem) log.add('交棒紀錄', 'trackLog', settings.trackLog, '[]');
      log.write();
      isChanged = true;
      if (!track.newRun) saveTrackEvents_(track, []); // 舊版的打卡也留在舊場次備查
      startRun_(run);
      settings.trackRun = run;
      settings.racePlan = null;
      return trackDto_(user, users, settings, reduceTrack_([], run));
    });
  } finally { // 事件已存但後面寫入失敗時也要更新
    if (isChanged) expirePublicProgress_();
  }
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

/* ---------- 免登入的公開進度 ---------- */

var PUBLIC_CACHE_KEY = 'publicProgress:2'; // { id, savedAt, mark, progress }
var PUBLIC_MARK_KEY = 'publicProgress:mark'; // 世代碼：進度每次有變動就換一個
var PUBLIC_REFRESH_KEY = 'publicProgress:refresh'; // 「更新中」：{ id: 要換掉的那一份, startedAt }
var PUBLIC_FRESH_MS = 25 * 1000; // 滿這個時間就該更新
var PUBLIC_REFRESH_MS = 10 * 1000; // 有人在更新時，其他人最多先拿舊值這麼久
var PUBLIC_KEEP_SECONDS = 40; // 舊值留著給更新期間用
var PUBLIC_MARK_SECONDS = 21600;

/**
 * 給沒有登入的人看的進度：第幾棒、跑者暱稱、完成幾棒。不驗身分，任何人都能一直呼叫，所以：
 *   - 只讀不寫，不拿鎖，也不呼叫 syncTrack_。
 *   - 回應只由 publicDto_ 逐欄列出；新增欄位前先想清楚能不能公開。
 *   - 結果放快取；now 不進快取，每次重算。
 * 快取滿 25 秒或世代碼不同就該更新：第一個請求留下「更新中」再重算，其他人在 10 秒內先拿舊值。
 * 每一份舊值只有一次 10 秒的寬限，而且滿 35 秒就不再給；更新失敗或太慢時，之後的請求都自己算，舊值不會一直延用下去。
 * （快取沒有「不存在才寫入」的操作，幾乎同時到的請求可能都去重算，結果仍正確。）
 */
function actionPublicProgress_() {
  var startedAt = Date.now(); // 時間與世代碼都在讀試算表之前取；讀取途中有人打卡，存回去的結果就會被視為該更新
  var mark = readPublicCache_(PUBLIC_MARK_KEY) || '';
  var saved = readPublicProgress_(startedAt);
  var age = saved ? startedAt - saved.savedAt : Infinity;
  if (saved && ((saved.mark === mark && age < PUBLIC_FRESH_MS) ||
      (age < PUBLIC_FRESH_MS + PUBLIC_REFRESH_MS && isPublicRefreshing_(saved, startedAt)))) {
    return publicDto_(saved.progress);
  }
  var progress = loadPublicProgress_();
  // 算得比較慢時，別人可能已經存了更新的結果，不要蓋回舊的。
  var latest = readPublicProgress_(Date.now());
  if (!latest || latest.savedAt <= startedAt || latest.mark !== (readPublicCache_(PUBLIC_MARK_KEY) || '')) {
    writePublicCache_(PUBLIC_CACHE_KEY, { id: Utilities.getUuid(), savedAt: startedAt, mark: mark, progress: progress }, PUBLIC_KEEP_SECONDS);
  }
  return publicDto_(progress);
}

/** 這份舊值是不是有別人正在更新；還沒有人更新過就留下記號，由這次請求負責。 */
function isPublicRefreshing_(saved, now) {
  var refresh = readPublicCache_(PUBLIC_REFRESH_KEY);
  if (isPlainObject_(refresh) && refresh.id === saved.id) {
    return now - refresh.startedAt >= 0 && now - refresh.startedAt < PUBLIC_REFRESH_MS;
  }
  writePublicCache_(PUBLIC_REFRESH_KEY, { id: saved.id, startedAt: now }, PUBLIC_KEEP_SECONDS);
  return false;
}

/** 公開回應的白名單。 */
function publicDto_(progress) {
  return {
    status: progress.status,
    leg: progress.leg,
    runner: progress.runner,
    done: progress.done,
    total: LEG_COUNT,
    updatedAt: progress.updatedAt,
    now: new Date().toISOString(),
    startAt: progress.startAt,
    totalMs: progress.totalMs
  };
}

/**
 * 目前第幾棒，和隊員畫面（track-core.js 的 reduceTrack、relay-calc.js 的 currentLeg）同一條規則：
 * 看「有採用的交接」裡編號 count 最大的那一次，目前棒次 = count + 1；中間漏報的不影響。
 *   例：只有第 3、5 次交接 → 第 6 棒正在跑，已完成 5 棒（漏報的第 1、2、4 棒也算跑完了）。
 *   都沒有 → 還沒起跑；count 是 0（第 1 棒出發）→ 第 1 棒在跑，完成 0 棒；count 是 30 → 已抵達終點。
 * 沒有採用的回報（待確認的衝突）、已復原與舊場次的都不算。
 * 尚未升級，或找不到事件表時，改看舊版紀錄 trackLog：它從第 1 棒出發起連續記錄，筆數就是目前棒次。
 */
function loadPublicProgress_() {
  // 還沒設定好（沒有試算表編號、沒有 Settings）就當作還沒起跑。試算表一時打不開則照常丟錯：
  // 比賽中回「還沒起跑」會誤導人，不如讓前端保留上一次的畫面。
  var settings = getProp_(PROP_SPREADSHEET_ID) && hasSheet_('Settings') ? readSettings_() : null;
  var handoffs = settings ? publicHandoffs_(settings) : [];
  var last = handoffs.length ? handoffs[handoffs.length - 1] : null;
  var current = last ? last.count + 1 : 0;
  var isRacing = current >= 1 && current <= LEG_COUNT;
  var start = last && handoffs[0].count === 0 ? publicTime_(handoffs[0].at) : null;
  var finish = last && last.count === LEG_COUNT ? publicTime_(last.at) : null;
  var total = start && finish ? Date.parse(finish) - Date.parse(start) : -1;
  return {
    status: current === 0 ? 'before' : isRacing ? 'race' : 'done',
    leg: isRacing ? current : null,
    runner: isRacing ? publicRunner_(settings, current) : '',
    done: Math.max(0, current - 1),
    updatedAt: last ? publicTime_(last.at) : null,
    // 沒有第 1 棒出發的紀錄時用預定時間；預定時間寫壞了就是 null。
    startAt: start || (settings && isIsoTime_(settings.startTime) ? publicTime_(settings.startTime) : null),
    totalMs: total >= 0 ? total : null
  };
}

/** 有採用的交接 [{ count, at }]，依 count 由小到大；和 getTrack 用同樣的資料，但不需要知道是誰回報的。 */
function publicHandoffs_(settings) {
  if (settings.relayReady && hasSheet_('TrackEvents')) {
    return reduceTrack_(readTrackEvents_(settings).events, settings.trackRun).handoffs;
  }
  return parseTrackLog_(settings.trackLog).map(function (at, count) { return { count: count, at: at }; });
}

/** 這一棒實際要跑的人：單棒有指定（換人）用單棒的，空白才用棒位的。 */
function publicRunner_(settings, number) {
  if (!hasSheet_('Legs')) return '';
  var leg = loadLegs_()[number - 1];
  if (settings.relayReady && hasSheet_('Slots')) leg = effectiveLeg_(leg, loadSlots_());
  return publicNickname_(leg.runner);
}

// 跑者欄不可公開的內容：信箱、(at)、網址、Google Meet 代碼。「阿@傑」「J.Lin/Ann」這類暱稱不受影響，所以網域只認常見結尾。
var PUBLIC_RUNNER_FORBIDDEN = [
  /@\s*[a-z0-9]{3}|[^\s@]\s*@\s*[^\s@]+\.[a-z]{2,}/i,
  /[(\[]\s*at\s*[)\]]/i,
  /:\/\/|\bwww\./i,
  /[a-z0-9-]\.(com|net|org|tw|io|me|app|gov|edu|gl|page|dev|link|info|cc|ly)(:\d+)?\//i,
  /(^|[^a-z])[a-z]{3}-[a-z]{4}-[a-z]{3}(?![a-z])/i
];

/** 檢查用的寫法：去掉看不見的字元，全形轉半形，各種橫線統一成「-」。 */
function plainRunner_(name) {
  return name.replace(/[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe0e\ufe0f\ufeff]/g, '')
    .normalize('NFKC').replace(/[\u2010-\u2015\u2043\u2212\u30fc]/g, '-');
}

/** 試算表可以手改，跑者欄可能被填成信箱、電話或連結；不像暱稱的一律當作沒有填。 */
function publicNickname_(value) {
  if (typeof value !== 'string') return '';
  var name = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  var plain = plainRunner_(name);
  var isForbidden = name.length > LIMITS.nickname ||
    /\d{8}/.test(plain.replace(/[\s\-._\/()\[\]]/g, '')) ||
    PUBLIC_RUNNER_FORBIDDEN.some(function (pattern) { return pattern.test(plain); });
  return isForbidden ? '' : name;
}

/** 重新產生 ISO 字串，儲存格裡夾帶的其他文字不會跟著出去；讀不懂時為 null。 */
function publicTime_(value) {
  var time = typeof value === 'string' ? Date.parse(value) : NaN;
  return isNaN(time) ? null : new Date(time).toISOString();
}

function hasSheet_(name) {
  return !!(openedSpreadsheet_ || openDatabase_()).getSheetByName(name);
}

/** 快取只用來加速：讀不到或壞掉都回傳 null。 */
function readPublicCache_(key) {
  try {
    return JSON.parse(CacheService.getScriptCache().get(key));
  } catch (err) {
    return null;
  }
}

function writePublicCache_(key, value, seconds) {
  try {
    CacheService.getScriptCache().put(key, JSON.stringify(value), seconds);
  } catch (err) { /* 存不進去就下次再算 */ }
}

/** 快取中可用的進度（可能已該更新）：{ id, savedAt, mark, progress }；沒有、太舊或內容不對時為 null。 */
function readPublicProgress_(now) {
  var saved = readPublicCache_(PUBLIC_CACHE_KEY);
  if (!isPlainObject_(saved) || typeof saved.id !== 'string' || typeof saved.savedAt !== 'number') return null;
  var age = now - saved.savedAt; // 自己也檢查：CacheService 不保證準時清掉
  var progress = age >= 0 && age < PUBLIC_KEEP_SECONDS * 1000 ? checkPublicProgress_(saved.progress) : null;
  return progress && { id: saved.id, savedAt: saved.savedAt, mark: saved.mark, progress: progress };
}

/**
 * 公開內容有變動時呼叫：換世代碼，讓下一個請求重算；舊值留給更新期間的其他人。
 * 必須在釋放鎖之後，否則別人可能把還沒寫完的舊進度當成新的存起來。
 * 絕不丟錯，不影響打卡結果；標記失敗時，公開進度最慢在 25 秒後的下一次查詢更新。
 */
function expirePublicProgress_() {
  try {
    writePublicCache_(PUBLIC_MARK_KEY, Utilities.getUuid(), PUBLIC_MARK_SECONDS);
  } catch (err) { /* 等時間到再更新 */ }
}

/** 在鎖內執行 fn，再讓公開進度重算（寫到一半失敗也要）；給會改到跑者或起跑時間的操作用。 */
function withLockThenExpire_(fn) {
  try {
    return withLock_(fn);
  } finally {
    expirePublicProgress_();
  }
}

/** 從快取讀出的內容逐欄檢查，欄位之間也要說得通；有一項不對就回傳 null，多餘的欄位不帶出來。 */
function checkPublicProgress_(value) {
  if (!isPlainObject_(value)) return null;
  var isTime = function (time) { return time === null || (typeof time === 'string' && publicTime_(time) === time); };
  var isRacing = value.status === 'race';
  var done = { before: 0, race: value.leg - 1, done: LEG_COUNT }[value.status];
  var ok = ['before', 'race', 'done'].indexOf(value.status) !== -1 &&
    (isRacing ? isInteger_(value.leg, 1, LEG_COUNT) : value.leg === null) &&
    typeof value.runner === 'string' && publicNickname_(value.runner) === value.runner && (isRacing || value.runner === '') &&
    value.done === done &&
    isTime(value.updatedAt) && (value.updatedAt === null) === (value.status === 'before') &&
    isTime(value.startAt) &&
    (value.totalMs === null || (value.status === 'done' && isInteger_(value.totalMs, 0, Number.MAX_SAFE_INTEGER)));
  if (!ok) return null;
  return {
    status: value.status, leg: value.leg, runner: value.runner, done: value.done,
    updatedAt: value.updatedAt, startAt: value.startAt, totalMs: value.totalMs
  };
}

/** 檔案版本；升級前會比對每個檔案是否都是同一版（見 Upgrade.gs）。放在檔尾，沒有貼完整也查得出來。 */
var FILE_VERSION_TRACK = 'relay-v2-20270107';
