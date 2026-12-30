// 棒次表的全部計算：純函式，不 import、不碰 DOM，也不讀目前時間（now 一律由呼叫端傳入）。
// 時間一律用毫秒；時區固定台灣（UTC+8，沒有日光節約時間）。

export const LEGS = 30;
export const SLOTS = [...'ABCDEFGHIJ'];
const TZ = 8 * 3600e3;
const DAY = 24 * 3600e3;
const HOUR = 3600e3;
const MINUTE = 60e3;

export const DEFAULT_CONFIG = Object.freeze({
  round2: 1.03, round3: 1.06, night: 1.03, descent: 1.03, descentMinM: 150,
  cap: 1.15, bufferMin: 1, standbyMin: 20, mainScenario: 'sheet',
  finishLimitHours: 28, finishCutoffAt: '2027-04-11T13:00:00+08:00', cutoffs: Object.freeze({}),
});
// 數字欄位的允許範圍，與後端相同
export const CONFIG_RANGE = Object.freeze({
  round2: [1, 2], round3: [1, 2], night: [1, 2], descent: [1, 2], descentMinM: [0, 5000],
  cap: [1, 2], bufferMin: [0, 30], standbyMin: [0, 120], finishLimitHours: [1, 72],
});

/** 缺少或壞掉的欄位逐一退回預設值。 */
export function normalizeConfig(value) {
  const input = value && typeof value === 'object' ? value : {};
  const out = { ...DEFAULT_CONFIG, cutoffs: {} };
  for (const [key, [min, max]] of Object.entries(CONFIG_RANGE)) {
    const n = input[key];
    if (typeof n === 'number' && n >= min && n <= max) out[key] = n;
  }
  if (input.mainScenario === 'conservative') out.mainScenario = 'conservative';
  if (input.finishCutoffAt === null || input.finishCutoffAt === '') out.finishCutoffAt = null;
  else if (toMs(input.finishCutoffAt) !== null) out.finishCutoffAt = input.finishCutoffAt;
  for (const [key, at] of Object.entries(input.cutoffs || {})) {
    if (/^([1-9]|[12]\d)$/.test(key) && toMs(at) !== null) out.cutoffs[key] = at;
  }
  return out;
}

export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const t = Date.parse(value ?? '');
  return Number.isNaN(t) ? null : t;
}

// ---- 棒位 ----
export const slotOf = (leg) => SLOTS[(leg - 1) % 10];
export const roundOf = (leg) => Math.ceil(leg / 10);
export const codeOf = (leg) => `${slotOf(leg)}${roundOf(leg)}`;
export const legsOfSlot = (slot) => [0, 10, 20].map((n) => n + SLOTS.indexOf(slot) + 1);

/** 生效值：棒次有填就用棒次的，空白才用棒位的原定值。 */
export function effectiveLegs(legs, slots = []) {
  const bySlot = new Map(slots.map((s) => [s.slot, s]));
  return legs.map((leg) => {
    const slot = bySlot.get(slotOf(leg.leg)) || {};
    return {
      ...leg,
      runner: leg.runner || slot.runner || '',
      car: leg.car || slot.car || '',
      paceMinPerKm: num(leg.paceMinPerKm) ?? num(slot.paceMinPerKm),
    };
  });
}

/** 舊後端沒有棒位資料時，從 30 棒推回：三棒中至少兩棒相同才採用。 */
export function deriveSlots(legs) {
  return SLOTS.map((slot, i) => {
    const mine = legsOfSlot(slot).map((n) => legs[n - 1] || {});
    const common = (key) => {
      const values = mine.map((l) => l[key]).filter((v) => v !== '' && v !== null && v !== undefined);
      return values.find((v) => values.filter((x) => x === v).length >= 2);
    };
    return { slot, runner: common('runner') || '', car: common('car') || (i < 5 ? 'A' : 'B'), paceMinPerKm: common('paceMinPerKm') ?? null };
  });
}

// ---- 基本量 ----
export const paceSec = (pace) => (num(pace) === null ? null : Math.round(num(pace) * 60));
export const eqOf = (leg) => (num(leg.distanceKm) === null ? null : num(leg.distanceKm) + (num(leg.ascentM) ?? 0) / 100);
export const eqFatigueOf = (leg) => (eqOf(leg) === null ? null : eqOf(leg) + (num(leg.descentM) ?? 0) / 200);
export function baseMs(leg) {
  const eq = eqOf(leg);
  const pace = paceSec(leg.paceMinPerKm);
  return eq === null || pace === null ? null : eq * pace * 1000;
}

const minuteOfDay = (ms) => ((ms + TZ) % DAY) / MINUTE;
/** 夜間時段 17:00–07:00。 */
export const isNight = (ms) => { const m = minuteOfDay(ms); return m >= 17 * 60 || m < 7 * 60; };
/** [start, start+duration) 與夜間時段有沒有重疊。 */
export function overlapsNight(start, duration) {
  if (isNight(start)) return true;
  return start + (17 * 60 - minuteOfDay(start)) * MINUTE < start + duration;
}

/** 單棒係數；sheet 情境固定為 1。 */
export function factorOf(leg, { night }, config, scenario) {
  if (scenario !== 'conservative') return 1;
  const round = [1, config.round2, config.round3][roundOf(leg.leg) - 1];
  const descent = (num(leg.descentM) ?? 0) >= config.descentMinM ? config.descent : 1;
  return Math.min(config.cap, round * (night ? config.night : 1) * descent);
}

/** 交接紀錄轉成以 count 為索引的毫秒陣列（沒有紀錄為 null）。 */
export function actualTimes(handoffs = []) {
  const at = Array(LEGS + 1).fill(null);
  for (const item of handoffs) {
    if (item.count >= 0 && item.count <= LEGS) at[item.count] = toMs(item.at);
  }
  return at;
}
/** 目前棒次：0 尚未起跑，1–30 進行中，31 已抵達終點。 */
export const currentLeg = (at) => at.reduce((last, t, i) => (t === null ? last : i + 1), 0);

/**
 * 推算 30 棒的起跑與交接時間。
 * legs：30 棒生效值；handoffs：[{count, at}]；now 為 null 時不做「進行中」修正。
 */
export function project({ legs, startTime, handoffs = [], config: rawConfig, scenario = 'sheet', now = null }) {
  const config = normalizeConfig(rawConfig);
  const buffer = scenario === 'conservative' ? config.bufferMin * MINUTE : 0;
  const at = actualTimes(handoffs);
  const current = currentLeg(at);
  let clock = null;
  if (current === 0) {
    clock = toMs(startTime);
    if (clock !== null && now !== null && now > clock && now < clock + config.finishLimitHours * HOUR) clock = now;
  }
  const rows = legs.map((leg, i) => {
    const n = i + 1;
    // 交接已經過了卻沒有紀錄：不知道實際時間，不猜
    const start = at[n - 1] ?? (n < current ? null : clock);
    const base = baseMs(leg);
    const night = start !== null && base !== null ? overlapsNight(start, base) : start !== null && isNight(start);
    const factor = factorOf(leg, { night }, config, scenario);
    const run = base === null ? null : base * factor;
    let end = at[n];
    let overdue = false;
    if (end === null && n >= current && start !== null && run !== null) {
      end = start + run;
      if (n === current && now !== null && now > end) { end = now; overdue = true; }
    }
    clock = end === null || at[n] !== null || n === LEGS ? end : end + buffer;
    return {
      leg: n, start, end, base, run, factor, night, overdue,
      startActual: at[n - 1] !== null, endActual: at[n] !== null,
      state: n < current ? 'done' : n === current ? 'now' : 'todo',
    };
  });
  const finish = rows.length ? rows[rows.length - 1].end : null;
  const start = rows.length ? rows[0].start : null;
  return {
    rows, start, finish, current, at,
    total: finish !== null && start !== null ? finish - start : null,
    nightLegs: rows.filter((r) => r.night).length,
  };
}

/** 兩個情境一起算。main 是目前選用的情境。 */
export function outlook(input, scenario) {
  const config = normalizeConfig(input.config);
  const sheet = project({ ...input, config, scenario: 'sheet' });
  const conservative = project({ ...input, config, scenario: 'conservative' });
  const picked = scenario === 'sheet' || scenario === 'conservative' ? scenario : config.mainScenario;
  return { sheet, conservative, scenario: picked, main: picked === 'conservative' ? conservative : sheet, config };
}

/** 起跑時凍結的原計畫；還沒起跑或沒有凍結資料時回傳 null。 */
export function planProjection(plan, scenario) {
  if (!plan || !Array.isArray(plan.legs) || plan.legs.length !== LEGS) return null;
  const legs = plan.legs.map((row, i) => {
    const [distanceKm, ascentM, descentM, paceMinPerKm] = Array.isArray(row) ? row : [];
    return { leg: i + 1, distanceKm, ascentM, descentM, paceMinPerKm };
  });
  return project({ legs, startTime: plan.startTime, config: plan.config, scenario });
}

/** 最後一次實際交接比原計畫慢多少（毫秒，負值為快）；沒有可比的紀錄時為 null。 */
export function deviation(at, plan) {
  if (!plan) return null;
  for (let n = LEGS; n >= 0; n -= 1) {
    if (at[n] !== null) {
      const planned = n === 0 ? plan.rows[0].start : plan.rows[n - 1].end;
      return planned === null ? null : { count: n, ms: at[n] - planned };
    }
  }
  return null;
}
export const totalDelayMin = (handoffs = []) => handoffs.reduce((sum, h) => sum + (num(h.delayMin) ?? 0), 0);

// ---- 校準 ----
/**
 * 第 n 棒跑完後的建議配速。不建議時回傳 null。
 * 回傳 { runner, afterLeg, paceSec, measured, suggested, targets:[{leg, paceMinPerKm}] }。
 */
export function calibrate(n, { legs, handoffs = [], conflicts = [] }) {
  const leg = legs[n - 1];
  const at = actualTimes(handoffs);
  const current = currentLeg(at);
  if (!leg || !leg.runner || at[n - 1] === null || at[n] === null) return null;
  if (conflicts.some((c) => c.count === n || c.count === n - 1)) return null;
  const eq = eqOf(leg);
  const pace = paceSec(leg.paceMinPerKm);
  if (!eq || pace === null) return null;
  const delay = num(handoffs.find((h) => h.count === n)?.delayMin) ?? 0;
  const seconds = (at[n] - at[n - 1]) / 1000 - delay * 60;
  if (seconds <= 0) return null;
  const measured = seconds / eq;
  if (measured < 180 || measured > 900) return null;
  const suggested = Math.round((pace + measured) / 2);
  if (Math.abs(suggested - pace) < 5) return null;
  // 「未開始」以交接紀錄為準：第 k 棒的 count = k-1 已有紀錄就算開始
  const targets = legs.filter((l) => l.leg > n && l.leg > current && l.runner === leg.runner)
    .map((l) => ({ leg: l.leg, paceMinPerKm: num(l.paceMinPerKm) }));
  if (!targets.length || targets.every((t) => paceSec(t.paceMinPerKm) === suggested)) return null;
  return { runner: leg.runner, afterLeg: n, paceSec: pace, measured, suggested, targets };
}
/** 每位跑者最近完成的一棒若有建議就列出。 */
export function calibrations(input) {
  const done = currentLeg(actualTimes(input.handoffs)) - 1;
  const seen = new Set();
  const out = [];
  for (let n = Math.min(done, LEGS); n >= 1; n -= 1) {
    const { runner } = input.legs[n - 1];
    if (!runner || seen.has(runner)) continue;
    seen.add(runner);
    const item = calibrate(n, input);
    if (item) out.push(item);
  }
  return out;
}
export const secToPace = (sec) => Math.round((sec / 60) * 1000) / 1000;

// ---- 待命、休息、車輛 ----
/** 交接點 n 的最晚待命時間；n = 0 是起點。 */
export function standbyAt(n, { sheet, startTime, config }) {
  const base = n === 0 ? (sheet.rows[0]?.start ?? toMs(startTime)) : sheet.rows[n - 1]?.end ?? null;
  return base === null ? null : base - config.standbyMin * MINUTE;
}
/** 同一跑者相鄰兩棒之間的休息，取兩情境較短者。 */
export function rests(legs, sheet, conservative) {
  const last = new Map();
  const out = [];
  for (const { leg, runner } of legs) {
    if (!runner) continue;
    const from = last.get(runner);
    if (from) {
      const gaps = [sheet, conservative]
        .map((p) => [p.rows[from - 1].end, p.rows[leg - 1].start])
        .filter(([a, b]) => a !== null && b !== null).map(([a, b]) => b - a);
      out.push({ runner, from, to: leg, ms: gaps.length ? Math.min(...gaps) : null });
    }
    last.set(runner, leg);
  }
  return out;
}
/** X 車接下來的交接點（預設兩個）。send：送下一棒跑者；否則是接跑完的人。 */
export function carPoints(car, { legs, sheet, startTime, config }, limit = 2) {
  const out = [];
  for (let n = sheet.current; n <= LEGS && out.length < limit; n += 1) {
    const incoming = legs[n - 1] || null;
    const outgoing = legs[n] || null;
    const send = outgoing?.car === car;
    if (!send && incoming?.car !== car) continue;
    const arrive = n === 0 ? null : sheet.rows[n - 1].end;
    out.push({ count: n, send, due: send ? standbyAt(n, { sheet, startTime, config }) : arrive, incoming, outgoing });
  }
  return out;
}

// ---- 負荷檢查 ----
/** 從「駕駛 …；」之間找出隊員暱稱；判讀不到回傳 null。 */
export function driversOf(text, names) {
  const match = String(text || '').match(/駕駛([^；;]*)/);
  if (!match) return null;
  let rest = match[1];
  const found = [];
  // 長的先比對，避免「隊員一」誤中「隊員一號」
  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (rest.includes(name)) { found.push(name); rest = rest.split(name).join('\u0000'); }
  }
  return found.length ? found : null;
}
/** 回傳提示清單；只提示，不擋儲存。 */
export function loadChecks({ legs, sheet, conservative, cars = {} }) {
  const out = [];
  for (let i = 1; i < legs.length; i += 1) {
    if (legs[i].runner && legs[i].runner === legs[i - 1].runner) {
      out.push({ type: 'consecutive', runner: legs[i].runner, from: i, to: i + 1 });
    }
  }
  for (const rest of rests(legs, sheet, conservative)) {
    if (rest.ms !== null && rest.ms < 2 * HOUR && rest.to - rest.from > 1) out.push({ type: 'rest', ...rest });
  }
  const byRunner = new Map();
  let total = 0;
  for (const leg of legs) {
    const eq = eqOf(leg) ?? 0;
    total += eq;
    if (leg.runner) byRunner.set(leg.runner, [...(byRunner.get(leg.runner) || []), leg]);
  }
  const average = byRunner.size ? total / byRunner.size : 0;
  for (const [runner, mine] of byRunner) {
    const eq = mine.reduce((sum, leg) => sum + (eqOf(leg) ?? 0), 0);
    if (average > 0 && eq / average >= 1.2) out.push({ type: 'load', runner, eq, ratio: eq / average });
  }
  for (const car of ['A', 'B']) {
    const drivers = driversOf(cars[car], byRunner.keys());
    if (!drivers) { out.push({ type: 'driver-unknown', car }); continue; }
    if (drivers.length !== 1) continue;
    const climb = (leg) => Math.max(num(leg.ascentM) ?? 0, num(leg.descentM) ?? 0);
    const hardest = byRunner.get(drivers[0]).reduce((a, b) => (climb(b) > climb(a) ? b : a));
    if (climb(hardest) >= 150 && hardest.car === car) out.push({ type: 'driver', runner: drivers[0], car, leg: hardest.leg, climb: climb(hardest) });
  }
  return out;
}
export function loadRatio(runner, legs) {
  const runners = new Set(legs.map((l) => l.runner).filter(Boolean));
  const sum = (list) => list.reduce((n, l) => n + (eqOf(l) ?? 0), 0);
  const average = runners.size ? sum(legs) / runners.size : 0;
  return average ? sum(legs.filter((l) => l.runner === runner)) / average : null;
}

/** 棒位三棒合計。任一棒缺距離時相關欄位為 null。 */
export function slotSummary(slot, legs, view) {
  const numbers = legsOfSlot(slot);
  const mine = numbers.map((n) => legs[n - 1]);
  const total = (pick) => mine.reduce((sum, leg) => (sum === null || pick(leg) === null ? null : sum + pick(leg)), 0);
  const gaps = [view.sheet, view.conservative].flatMap((p) => [[0, 1], [1, 2]]
    .map(([a, b]) => [p.rows[numbers[a] - 1].end, p.rows[numbers[b] - 1].start])
    .filter(([a, b]) => a !== null && b !== null).map(([a, b]) => b - a));
  return {
    slot, legs: numbers,
    distanceKm: total((l) => num(l.distanceKm)),
    ascentM: total((l) => num(l.ascentM) ?? 0), descentM: total((l) => num(l.descentM) ?? 0),
    eq: total(eqOf), eqFatigue: total(eqFatigueOf),
    runMs: numbers.reduce((sum, n) => (sum === null || view.main.rows[n - 1].run === null ? null : sum + view.main.rows[n - 1].run), 0),
    nightLegs: numbers.filter((n) => view.main.rows[n - 1].night).length,
    minRestMs: gaps.length ? Math.min(...gaps) : null,
  };
}

// ---- 關門 ----
/**
 * 終點關門以官方時刻為準（at）；沒有填官方時刻才用「起跑後時限」。
 * limitEarlier：依時限計算比官方時刻早，只用來顯示提醒，不參與緩衝計算。
 */
export function finishCutoff(startTime, config) {
  const start = toMs(startTime);
  const byLimit = start === null ? null : start + config.finishLimitHours * HOUR;
  const byClock = toMs(config.finishCutoffAt);
  return { byLimit, byClock, at: byClock ?? byLimit, limitEarlier: byLimit !== null && byClock !== null && byLimit < byClock };
}
/** 尚未完成且有設定關門時間的站，與緩衝最小的一站。 */
export function cutoffReport(projection, startTime, config) {
  const points = [];
  for (let n = Math.max(1, projection.current); n <= LEGS; n += 1) {
    const cutoff = n === LEGS ? finishCutoff(startTime, config).at : toMs(config.cutoffs[n]);
    const { end } = projection.rows[n - 1];
    if (cutoff !== null) points.push({ count: n, cutoff, end, buffer: end === null ? null : cutoff - end });
  }
  const known = points.filter((p) => p.buffer !== null);
  return { points, min: known.length ? known.reduce((a, b) => (b.buffer < a.buffer ? b : a)) : null };
}

// ---- 顯示與輸入格式 ----
const two = (n) => String(n).padStart(2, '0');
/** 台灣時間 HH:MM（或含秒）。 */
export function clock(ms, { seconds = false } = {}) {
  if (ms === null || ms === undefined) return '—';
  const d = new Date((seconds ? Math.round(ms / 1000) * 1000 : ms) + TZ);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}${seconds ? `:${two(d.getUTCSeconds())}` : ''}`;
}
/** 台灣時間 MM/DD HH:MM。 */
export function dateClock(ms, options) {
  if (ms === null || ms === undefined) return '—';
  const d = new Date(ms + TZ);
  return `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())} ${clock(ms, options)}`;
}
/** 區間：同一天時後半省略日期。 */
export function clockRange(a, b) {
  if (a === null || b === null) return '—';
  const [low, high] = a <= b ? [a, b] : [b, a];
  if (clock(low) === clock(high) && high - low < DAY) return clock(low);
  const sameDay = Math.floor((low + TZ) / DAY) === Math.floor((high + TZ) / DAY);
  return `${clock(low)}–${sameDay ? clock(high) : dateClock(high)}`;
}
/** 區間前面加上日期。 */
export const dateRange = (a, b) => (a === null || b === null ? '—' : `${dateClock(Math.min(a, b)).slice(0, 5)} ${clockRange(a, b)}`);
/** H:MM:SS。 */
export function hms(ms) {
  if (ms === null || ms === undefined) return '—';
  const s = Math.round(Math.abs(ms) / 1000);
  return `${ms < 0 && s ? '-' : ''}${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
/** 「3 小時 5 分」。 */
export function span(ms) {
  if (ms === null || ms === undefined) return '—';
  const minutes = Math.round(Math.abs(ms) / MINUTE);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} 小時 ${minutes % 60} 分` : `${minutes} 分`;
}
export function formatPace(pace) {
  const total = paceSec(pace);
  return total === null ? '' : `${Math.floor(total / 60)}:${two(total % 60)}`;
}
/** 接受「6:30」或「6.5」；空白為 null，格式錯誤或超出 1–60 為 NaN。 */
export function parsePace(text) {
  const value = String(text).trim().replace('：', ':');
  if (!value) return null;
  const match = value.match(/^(\d{1,2}):([0-5]\d)$/);
  const pace = match ? Number(match[1]) + Number(match[2]) / 60 : Number(value);
  return pace >= 1 && pace <= 60 ? Math.round(pace * 1000) / 1000 : NaN;
}
// datetime-local 一律視為台灣時間；seconds 給需要秒的更正欄位
export const toLocalInput = (value, seconds = false) => {
  const t = toMs(value);
  return t === null ? '' : new Date(t + TZ).toISOString().slice(0, seconds ? 19 : 16);
};
export const fromLocalInput = (value) => (value ? `${value.length > 16 ? value.slice(0, 19) : `${value}:00`}+08:00` : null);
export const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);
export const round2 = (n) => (n === null ? null : Math.round(n * 100) / 100);

// ---- 連結與座標（組成網址前一律先過這裡）----
// 與後端 Validate.gs 的 isMapUrl_ 是同一套規則：只收 Google 地圖路徑，不收可轉到別處的網址。棒次表與地點清單共用。
const MAP_URL = /^https:\/\/((maps\.app\.goo\.gl|goo\.gl\/maps)\/[A-Za-z0-9_-]+\/?|(www|maps)\.google\.com\/maps(\/[A-Za-z0-9\-._~:\/@!$&()*+,;=%]*)?|maps\.google\.com\/?)(\?[A-Za-z0-9\-._~:\/?@!$&()*+,;=%]*)?$/;
const MAP_URL_FORBIDDEN = /\.\.|\\|%(2e|5c)/i; // 「..」與編碼過的 . \ 會被瀏覽器正規化成別的路徑
// 路徑完全解碼後不可有的內容；/url 是 Google 的轉址頁
const MAP_URL_UNSAFE = /\.\.|[\\\u0000-\u001f\u007f]|\/url([\/;?#]|$)/i;
const MAP_URL_DECODE_LIMIT = 5;
export function isMapUrl(url) {
  if (typeof url !== 'string' || url.length > 500 || !MAP_URL.test(url) || MAP_URL_FORBIDDEN.test(url)) return false;
  let [path] = url.split('?');
  try { decodeURIComponent(path); } catch { return false; }
  // 反覆還原 ASCII 的百分比編碼直到不再變化，擋下 %75rl、%2575rl 這類寫法；名稱裡的 %25 不受影響
  for (let i = 0; i < MAP_URL_DECODE_LIMIT; i += 1) {
    const next = path.replace(/%[0-7][0-9a-f]/gi, (code) => String.fromCharCode(parseInt(code.slice(1), 16)));
    if (next === path) return !MAP_URL_UNSAFE.test(path);
    path = next;
  }
  return false;
}

/** 解析「22°45'49.2"N 121°02'22.1"E」或「22.76, 121.03」；失敗回傳 null。 */
export function parseCoord(text) {
  const value = String(text ?? '').trim().replace(/[′’]/g, "'").replace(/[″”]/g, '"');
  const dms = value.match(/^(\d{1,2})°(\d{1,2})'(\d{1,2}(?:\.\d+)?)"([NS])[\s,]+(\d{1,3})°(\d{1,2})'(\d{1,2}(?:\.\d+)?)"([EW])$/);
  let point = null;
  if (dms) {
    const part = (d, m, s, sign) => (Number(d) + Number(m) / 60 + Number(s) / 3600) * sign;
    point = [part(dms[1], dms[2], dms[3], dms[4] === 'S' ? -1 : 1), part(dms[5], dms[6], dms[7], dms[8] === 'W' ? -1 : 1)];
  } else {
    const plain = value.match(/^(-?\d{1,2}(?:\.\d+)?)[\s,]+(-?\d{1,3}(?:\.\d+)?)$/);
    if (plain) point = [Number(plain[1]), Number(plain[2])];
  }
  return point && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180 ? point : null;
}
