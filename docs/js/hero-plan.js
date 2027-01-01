// 首頁橫幅每一圈的排程：抽這一圈要演什麼，再換算成各角色的軌跡與喊話時刻。
// 全是純函式，不碰 DOM；亂數與時間由呼叫的人傳入。
// 抽籤（drawLap，和寬度無關）與換算像素（layoutLap）分開：寬度改變時用同一份抽籤結果重算。
// 時間單位是秒；x 是元素左緣相對橫幅左緣的像素。

// 新舊檔混用的防線：橫幅各檔互相匯入同一個版本名稱，對不上就整個匯入失敗、留在舊橫幅。由 publish.cjs 依內容填寫
export const BUILD_83049187 = true;
export const TONES = ['dawn', 'sunrise', 'day', 'sunset', 'dusk', 'night'];
const TRAIN_TONES = ['sunset', 'dusk'];
const BUDDY_TONES = ['dusk', 'night', 'dawn'];
const EVENTS = ['none', 'car', 'aid', 'dog', 'train'];

// cubic-bezier 的兩個控制點橫座標在 1/3、2/3，所以位置是時間的二次式：out 等減速、in 等加速
export const EASE = {
  linear: 'linear',
  out: 'cubic-bezier(0.333333, 0.666667, 0.666667, 1)',
  in: 'cubic-bezier(0.333333, 0, 0.666667, 0.333333)',
};

// 各角色的元素寬（px）；車寬分手機、桌機。火車寬跟著橫幅高度走（900 個母圖像素）。
export const SIZE = { runner: 38, photo: 42, crew: 38, dog: 34, carMobile: 72, carDesktop: 84, trainArt: 900 };
export const DESKTOP_WIDTH = 560; // 沒指定 desktop 時的分界：視窗 592 扣掉左右各 16
const MASTER = { mobile: { width: 780, blocksX: 540 }, desktop: { width: 1920, blocksX: 1359 } };

export const LAP = { stopped: 26, moving: 22, calm: 70 };
export const DURATION = { car: 7, dog: 9, dogMobile: 7 };
// 火車速度是同寬度路過汽車的幾倍（等速）；通過秒數由路程算：手機約 6–7 秒、桌機約 5–6 秒
export const TRAIN_RATIO = { mobile: 2, desktop: 1.8 };
// 手機寬度的跑速（px/秒）：圈長改由距離算（390 寬不停的一圈約 12 秒），腳步見 hero-art.js 的 JOG
export const MOBILE_SPEED = 34;
export const MOBILE_MIN_LAP = 10; // 極窄的橫幅：圈長不短於此，車才排得進去；多出的路程放在畫面外
// 停下來的那一圈：跑者開始減速、到位、起步、恢復等速、出畫面
export const RUNNER_TIMES = { brake: 6.5, arrive: 6.9, leave: 10.9, cruise: 11.3, exit: 24 };
export const AID_TIMES = { brake: 2.5, parked: 2.95, crewIn: 4, say: 7.2, crewOut: 11.6, go: 12.2, cruise: 12.55, exit: 15.2 };
export const CREW_GAP = 28; // 遞水隊友在車左緣往左多少
export const RUNNER_GAP = 62; // 停靠時跑者在車左緣往左多少
export const BUDDY_GAP = 30;
export const REPLY_DELAY = 1.1;
export const SAY = { aid: 2.6, other: 1.8 }; // 泡泡停留秒數
export const AID_MIN_CAR_X = 66; // 車左緣可放的位置小於這個值就擠不下補給
const CAR_FLOOR = 80;
// 事件間隔（秒）：第一次的範圍、之後每次的範圍
export const INTERVALS = {
  car: { first: [8, 16], again: [45, 90] },
  dog: { first: [30, 60], again: [80, 160] },
  train: { first: [40, 80], again: [120, 240] },
};

const between = ([low, high], random) => low + random() * (high - low);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const isDesktop = (geo) => geo.desktop ?? geo.width >= DESKTOP_WIDTH;
const carWidth = (geo) => (isDesktop(geo) ? SIZE.carDesktop : SIZE.carMobile);
/** 車最右可以停到哪（左緣）：消波塊左邊再讓 6px。 */
export function carLimit(geo) {
  const master = isDesktop(geo) ? MASTER.desktop : MASTER.mobile;
  return geo.width - (master.width - master.blocksX) * (geo.height / 720) - 6 - carWidth(geo);
}
/** 車停路邊的位置（左緣）；retreat 是 0–1 的往左退讓。 */
export function roadsideCarX(geo, retreat = 0) {
  const base = Math.min((isDesktop(geo) ? 0.62 : 0.58) * geo.width - carWidth(geo) / 2, carLimit(geo));
  return Math.min(Math.max(base - retreat * 0.08 * geo.width, CAR_FLOOR), carLimit(geo));
}
const sunReachable = (geo) => geo.sunX >= SIZE.runner / 2 && geo.sunX <= geo.width - SIZE.runner / 2;

/** 開頁時的事件狀態。first 可指定某個事件幾秒後到期（示範用），有指定就不固定第一圈是路過車。 */
export function initialState(now, random = Math.random, first = {}) {
  const state = { laps: Object.keys(first).length ? 1 : 0 };
  for (const [name, { first: range }] of Object.entries(INTERVALS)) {
    state[name] = now + (name in first ? first[name] : between(range, random));
  }
  return state;
}

/**
 * 抽一圈的籤。input：{ now, tone, width, height, desktop?, rain?, sunX?, reduced?, force?, state?, random? }
 * 回傳 { draw, state }；draw 只有選擇、0–1 的亂數和時刻，不含像素。
 */
export function drawLap(input) {
  const { now, tone, rain = false, reduced = false, force = {}, random = Math.random } = input;
  const state = { ...(input.state ?? initialState(now, random)) };
  const draw = {
    tone, reduced, event: 'none', stopKind: null, buddy: false, chase: false,
    stopAt: random(), retreat: random(), meet: random(), trainAt: random(),
  };
  if (reduced) return { draw, state };

  const stop = ['drink', 'photo', 'aid'].includes(force.stop) ? force.stop : null;
  const asked = EVENTS.includes(force.event) ? force.event : stop === 'aid' ? 'aid' : null;
  const allowed = {
    none: true, car: true, dog: true,
    aid: !rain && carLimit(input) >= AID_MIN_CAR_X,
    train: TRAIN_TONES.includes(tone),
  };
  const first = state.laps === 0;
  const canChase = tone === 'sunrise' && sunReachable(input);
  let event = asked && allowed[asked] ? asked : first ? 'car' : null;
  // 追太陽的那一圈不排車與狗；指定的事件與第一圈的路過車優先
  if (canChase && event !== 'car' && event !== 'dog') draw.chase = force.chase ?? random() < 0.6;
  if (!event && allowed.aid && !stop && random() < 1 / 3) event = 'aid';
  if (!event) {
    const due = Object.keys(INTERVALS)
      .filter((name) => allowed[name] && state[name] <= now && !(draw.chase && name !== 'train'))
      .sort((a, b) => state[a] - state[b]);
    event = due[0] ?? 'none';
  }
  draw.event = event;
  if (INTERVALS[event]) state[event] = now + between(INTERVALS[event].again, random);
  state.laps += 1;

  if (event === 'aid') draw.stopKind = 'drink';
  else if (!rain && (stop === 'drink' || stop === 'photo')) draw.stopKind = stop;
  else if (!rain && tone === 'day') draw.stopKind = random() < 0.5 ? 'drink' : 'photo';
  if (event !== 'aid') draw.buddy = force.buddy ?? (BUDDY_TONES.includes(tone) && random() < 0.3);
  // 路過車與狗的出發時間在抽籤時就定好，改寬度重算才不會跳位
  if (event === 'car' || event === 'dog') draw.passStart = layoutLap(draw, input).tracks[event]?.[0].t;
  return { draw, state };
}

const key = (t, x, ease = EASE.linear) => ({ t, x, ease });

/** 進站減速、停住、加速離開。times 是 [開始減速, 停住, 起步, 恢復等速, 出畫面]。 */
function stopTrack(from, stop, to, [brake, arrive, leave, cruise, exit]) {
  // 加減速段的距離是等速時的一半，段頭段尾速度才接得上
  const inShare = (arrive - brake) / 2 / (brake + (arrive - brake) / 2);
  const outShare = (cruise - leave) / 2 / (exit - cruise + (cruise - leave) / 2);
  return [
    key(0, from), key(brake, stop - (stop - from) * inShare, EASE.out), key(arrive, stop),
    key(leave, stop, EASE.in), key(cruise, stop + (to - stop) * outShare), key(exit, to),
  ];
}

/**
 * 手機版的停靠：跑動段一律 MOBILE_SPEED，停留秒數同 RUNNER_TIMES。
 * 補給時要配合車與隊友：跑得到得早就晚一點進場（到站時刻不變），到得晚就回傳 shift 讓補給往後挪。
 */
function pacedStop(from, stop, to, aid) {
  const { brake, arrive, leave, cruise } = RUNNER_TIMES;
  const [braking, stay, speeding] = [arrive - brake, leave - arrive, cruise - leave];
  const need = (stop - from) / MOBILE_SPEED + braking / 2; // 從畫面外到停住要幾秒
  const enter = aid ? Math.max(0, arrive - need) : 0;
  const at = enter + need;
  const off = at + stay + speeding;
  const times = { brake: at - braking, arrive: at, leave: at + stay, cruise: off };
  const rolled = stop + (MOBILE_SPEED * speeding) / 2;
  times.exit = off + (to - rolled) / MOBILE_SPEED;
  const track = [
    key(0, from), ...(enter > 0 ? [key(enter, from)] : []),
    key(times.brake, stop - (MOBILE_SPEED * braking) / 2, EASE.out), key(at, stop),
    key(times.leave, stop, EASE.in), key(off, rolled), key(times.exit, to),
  ];
  return { track, times, shift: aid ? Math.max(0, at - arrive) : 0 };
}

/** 軌跡在時刻 t 的位置；t 超出範圍就停在頭尾。 */
export function xAt(track, t) {
  if (t <= track[0].t) return track[0].x;
  for (let i = 1; i < track.length; i += 1) {
    const b = track[i];
    if (t > b.t) continue;
    const a = track[i - 1];
    const u = (t - a.t) / (b.t - a.t);
    const p = a.ease === EASE.out ? u * (2 - u) : a.ease === EASE.in ? u * u : u;
    return a.x + (b.x - a.x) * p;
  }
  return track[track.length - 1].x;
}

/**
 * 兩條軌跡第一次相遇的時刻；da、db 是各自要對齊的點離左緣多遠（通常是寬的一半）。
 * 只看兩者都有資料的時段；沒有相遇回傳 null。
 */
export function meetAt(a, b, da = 0, db = 0) {
  const start = Math.max(a[0].t, b[0].t);
  const end = Math.min(a[a.length - 1].t, b[b.length - 1].t);
  if (start > end) return null;
  const marks = [...new Set([start, end, ...[...a, ...b].map((k) => k.t).filter((t) => t > start && t < end)])]
    .sort((x, y) => x - y);
  const gap = (t) => xAt(a, t) + da - xAt(b, t) - db;
  if (Math.abs(gap(start)) < 1e-9) return start;
  for (let i = 1; i < marks.length; i += 1) {
    const [t0, t1] = [marks[i - 1], marks[i]];
    // 段內兩邊最多是二次式，取三點就能解出差值
    const [f0, fm, f1] = [gap(t0), gap((t0 + t1) / 2), gap(t1)];
    const qa = 2 * f0 - 4 * fm + 2 * f1;
    const qb = -3 * f0 + 4 * fm - f1;
    let roots = [];
    if (Math.abs(qa) < 1e-9) {
      if (Math.abs(qb) > 1e-12) roots = [-f0 / qb];
    } else if (qb * qb >= 4 * qa * f0) {
      const d = Math.sqrt(qb * qb - 4 * qa * f0);
      roots = [(-qb - d) / (2 * qa), (-qb + d) / (2 * qa)];
    }
    const hit = roots.filter((u) => u >= -1e-9 && u <= 1 + 1e-9).sort((x, y) => x - y)[0];
    if (hit !== undefined) return t0 + (t1 - t0) * clamp(hit, 0, 1);
  }
  return null;
}

/**
 * 排路過的車或狗：挑一個跑者在畫面裡的時刻相遇，往回推出發時間。
 * keep 是抽籤時定好的出發時間：仍合規就照用，否則換最接近的合法值。
 */
function passBy(runner, width, size, seconds, duration, pick, keep) {
  const from = -size - 6;
  const to = width + 6;
  const inside = (x, w) => x >= 0 && x + w <= width;
  // 在時刻 t 相遇時的出發時間；good 表示回話時車或狗還整個在畫面裡。不合規則回傳 null
  const at = (t) => {
    const center = xAt(runner, t) + SIZE.runner / 2;
    const start = t - (seconds * (center - size / 2 - from)) / (to - from);
    if (start < 0 || start + seconds > duration) return null;
    if (!inside(xAt(runner, t), SIZE.runner) || !inside(center - size / 2, size)) return null;
    if (!inside(xAt(runner, t + REPLY_DELAY), SIZE.runner)) return null;
    const later = center - size / 2 + ((to - from) / seconds) * REPLY_DELAY;
    return { start, good: inside(later, size) };
  };
  const options = [];
  const loose = []; // 回話時車或狗已經開出去一些的時刻，沒有更好的才用
  for (let i = 1; i < duration * 10; i += 1) {
    const found = at(i / 10);
    if (found) (found.good ? options : loose).push(found.start);
  }
  const list = options.length ? options : loose;
  if (!list.length) return null;
  let start;
  if (keep === undefined) {
    start = list[Math.floor(pick * list.length)];
  } else {
    const t = meetAt([key(keep, from), key(keep + seconds, to)], runner, size / 2, SIZE.runner / 2);
    const same = t === null ? null : at(t);
    start = same && (same.good || !options.length) ? keep
      : list.reduce((best, s) => (Math.abs(s - keep) < Math.abs(best - keep) ? s : best));
  }
  return [key(start, from), key(start + seconds, to)];
}

/**
 * 把抽籤結果換算成這個尺寸的軌跡。geo：{ width, height, desktop?, sunX? }
 * 回傳 { duration, stop, stopX, carX, event, buddy, chase, tracks, opacity, says }。
 * 寬度改變後擠不下補給時 event 變成 'none'。手機的圈長跟著寬度走，接回進行中的一圈要用 carryOver 換算時間。
 */
export function layoutLap(draw, geo) {
  const { width } = geo;
  const car = carWidth(geo);
  let { event, buddy } = draw;
  if (event === 'aid' && carLimit(geo) < AID_MIN_CAR_X) event = 'none';
  const carX = event === 'aid' ? roadsideCarX(geo, draw.retreat) : null;

  let stopX = null;
  if (draw.stopKind) {
    const low = buddy ? BUDDY_GAP + 4 : 4;
    stopX = carX === null
      ? clamp(width * (0.14 + 0.48 * draw.stopAt), low, width - SIZE.photo - 4)
      : Math.max(4, carX - RUNNER_GAP);
  }
  const from = -SIZE.runner - 4;
  const to = width + 8 + (buddy ? BUDDY_GAP : 0); // 陪跑的人也要跑出畫面
  const jog = !draw.reduced && !isDesktop(geo); // 手機：跑動段固定速度，圈長跟著距離走
  const paced = jog && stopX !== null ? pacedStop(from, stopX, to, event === 'aid') : null;
  const stopTimes = paced?.times ?? RUNNER_TIMES;
  // 跑者比較晚到停靠點時，整串補給跟著往後挪
  const aidTimes = paced?.shift ? Object.fromEntries(Object.entries(AID_TIMES).map(([name, t]) => [name, t + paced.shift])) : AID_TIMES;
  let duration = draw.reduced ? LAP.calm : draw.stopKind ? LAP.stopped : LAP.moving;
  const run = (to - from) / MOBILE_SPEED; // 手機不停的圈跑完全程要幾秒
  if (jog) duration = paced ? Math.max(paced.times.exit, event === 'aid' ? aidTimes.exit : 0) : Math.max(MOBILE_MIN_LAP, run);
  let runner;
  if (paced) {
    runner = [...paced.track, ...(duration > paced.times.exit ? [key(duration, to)] : [])];
  } else if (stopX === null) {
    const pad = jog ? (MOBILE_SPEED * (duration - run)) / 2 : 0; // 圈長墊到下限時，起終點往畫面外推，跑速不變
    runner = [key(0, from - pad), key(duration, to + pad)];
  } else {
    const { brake, arrive, leave, cruise, exit } = RUNNER_TIMES;
    runner = [...stopTrack(from, stopX, to, [brake, arrive, leave, cruise, exit]), key(duration, to)];
  }

  const tracks = { runner };
  const opacity = {};
  const says = [];
  let chase = null;
  let stop = null;
  if (draw.stopKind) {
    const { arrive, leave } = stopTimes;
    stop = { kind: draw.stopKind, from: arrive, to: leave, flashes: draw.stopKind === 'photo' ? [arrive + 1.5, arrive + 2.5] : [] };
  }
  if (buddy) tracks.buddy = runner.map((k) => ({ ...k, x: k.x - BUDDY_GAP }));

  if (event === 'aid') {
    const t = aidTimes;
    tracks.aidCar = stopTrack(-car - 6, carX, width + 6, [t.brake, t.parked, t.go, t.cruise, t.exit]);
    tracks.crew = [key(t.crewIn, carX - CREW_GAP), key(t.crewOut, carX - CREW_GAP)];
    const step = (at, value) => ({ t: at, opacity: value, ease: 'step-end' });
    opacity.crew = [step(0, 0), step(t.crewIn, 1), step(t.crewOut, 0), step(duration, 0)];
    says.push({ who: 'aidCar', at: t.say, kind: 'aid' });
  } else if (event === 'car' || event === 'dog') {
    const size = event === 'car' ? car : SIZE.dog;
    const seconds = event === 'dog' && !isDesktop(geo) ? DURATION.dogMobile : DURATION[event]; // 手機的圈短，狗跑快一點，出發時間才有得挑
    const track = passBy(runner, width, size, seconds, duration, draw.meet, draw.passStart);
    if (track) {
      tracks[event] = track;
      const at = meetAt(track, runner, size / 2, SIZE.runner / 2);
      says.push({ who: event, at, kind: event }, { who: 'runner', at: at + REPLY_DELAY, kind: `${event}Reply` });
    } else {
      event = 'none';
    }
  } else if (event === 'train') {
    const train = SIZE.trainArt * (geo.height / 720);
    const speed = ((width + car + 12) / DURATION.car) * TRAIN_RATIO[isDesktop(geo) ? 'desktop' : 'mobile'];
    const seconds = Math.min((width + train + 16) / speed, duration);
    const start = draw.trainAt * (duration - seconds);
    tracks.train = [key(start, width + 8), key(start + seconds, -train - 8)];
  }

  if (draw.chase && sunReachable(geo)) {
    const at = meetAt(runner, [key(0, geo.sunX), key(duration, geo.sunX)], SIZE.runner / 2);
    chase = { at, x: geo.sunX };
    says.push({ who: 'runner', at, kind: 'caught' });
  }
  says.sort((a, b) => a.at - b.at);
  return { duration, stop, stopX, carX, event, buddy, chase, tracks, opacity, says };
}

/** 圈長與停靠時刻都沒變（例如桌機拉寬）：進行中的一圈原樣沿用。 */
export const sameTiming = (a, b) => a.duration === b.duration && a.stop?.from === b.stop?.from && a.stop?.to === b.stop?.to;

/**
 * 圈長或停靠時刻變了（手機轉向）：回傳新排程的第幾秒，只以跑者為準。
 * 不停的圈按時間比例（跑者等速，等於走過的比例）；停靠圈分停靠前、中、後三段各按比例；
 * 補給圈再對齊補給車離場，停靠到車開走之間兩邊秒數相同。
 * 路過車、狗、火車、追太陽不在這裡換算，由呼叫的人用 dropPassing 取消。
 */
export function carryOver(old, next, t) {
  if (sameTiming(old, next)) return t;
  const points = [[0, 0]];
  if (old.stop && next.stop) {
    points.push([old.stop.from, next.stop.from], [old.stop.to, next.stop.to]);
    const [a, b] = [old, next].map(({ tracks: { aidCar } }) => aidCar?.[aidCar.length - 1].t);
    if (a < old.duration - 1e-9 && b < next.duration - 1e-9) points.push([a, b]);
  }
  points.push([old.duration, next.duration]);
  const at = clamp(t, 0, old.duration);
  const i = Math.max(1, points.findIndex(([x]) => x >= at));
  const [[a0, b0], [a1, b1]] = [points[i - 1], points[i]];
  return b0 + ((at - a0) / (a1 - a0)) * (b1 - b0);
}

/** 圈長變了時，這一圈剩下的路過車、狗、火車、追太陽（連同喊話）都取消，免得跳位或重播；補給、停靠、陪跑照舊。下一圈照常抽籤。 */
export const dropPassing = (draw) => ({ ...draw, event: draw.event === 'aid' ? 'aid' : 'none', chase: false });

/** 排一圈：抽籤加換算。多回傳 draw（改寬度時交給 layoutLap）和新的事件狀態 state。 */
export function planLap(input) {
  const { draw, state } = drawLap(input);
  return { ...layoutLap(draw, input), draw, state };
}

// ── 浪花 ──
// 每道浪結束、整組都看不見的時候才抽下一道：位置、大小、方向、間隔都重抽，沒有固定循環。
// x 是相對消波塊左緣的母圖像素、y 是水面高度；時間和場景時鐘相同。

/** 一道浪推到岸邊（濺起）的時刻佔整道的比例，同 hero-banner.css 的 sb-wave、sb-burst。 */
export const SURF_HIT = 0.21;
export const SURF_ROCKS = 2; // 前兩道打消波塊，其餘在岸邊
export const SURF_WARM = 20; // 開場先往前排幾秒，第一眼就有浪
/** 撞點：左緣、三個縫隙、右緣。flip 固定的兩處，浪頭要留在石頭外側才看得到。 */
export const SURF_POINTS = [
  { x: 2, y: 643, flip: 1, front: 44 },
  { x: 52, y: 633, front: 62 },
  { x: 92, y: 631, front: 84 },
  { x: 138, y: 633, front: 122 },
  { x: 190, y: 643, flip: -1, front: 158 },
];

/** 固定種子的亂數（0–1）。 */
export function seededRandom(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 看得到的海岸範圍（母圖像素）與同時最多幾道浪。 */
export function surfArea(geo) {
  const desktop = isDesktop(geo);
  const master = desktop ? MASTER.desktop : MASTER.mobile;
  const right = master.width - master.blocksX;
  return { left: right - geo.width / (geo.height / 720), right, lanes: SURF_ROCKS + (desktop ? 6 : 3) };
}

export const surfState = (start) => ({ start, lanes: [], calmUntil: start, pace: 1, rocks: [], recent: [] });

const hitAt = (wave) => wave.at + wave.t * SURF_HIT;
/** 間隔：多半短、偶爾很長。 */
const pause = (mean, [low, high], random) => clamp(-Math.log(1 - random() * 0.999) * mean, low, high);

/** 海況每十幾秒變一次：偶爾幾乎平靜，偶爾一陣一陣。 */
function seaPace(state, time, random) {
  if (time >= state.calmUntil) {
    const roll = random();
    state.pace = roll < 0.2 && state.pace > 0.5 ? 0.3 : roll < 0.7 ? 1 : 1.7;
    state.calmUntil = time + (state.pace < 0.5 ? between([7, 12], random) : between([10, 26], random));
  }
  return state.pace;
}

function rockWave(state, lane, from, random) {
  const pace = seaPace(state, from, random);
  const t = between([5.3, 7], random);
  let at = from + pause(2.6 / pace, [0.3, 9], random);
  const other = state.lanes[1 - lane];
  // 兩道不同時撞上；前後兩次也不打同一個撞點（before 是同一道的上一個）
  if (other && Math.abs(at + t * SURF_HIT - hitAt(other)) < 1.5) at = hitAt(other) + 1.5 + random() - t * SURF_HIT;
  at = Math.max(at, from + 0.1);
  const free = SURF_POINTS.map((_, i) => i).filter((i) => i !== state.lanes[lane]?.point && i !== other?.point && i !== other?.before);
  const point = free[Math.floor(random() * free.length)];
  const spot = SURF_POINTS[point];
  const edge = !!spot.flip;
  // 大浪不連兩次：看濺起的先後（不是產生的先後），前一道與後一道都不是大浪才可以
  const hit = at + t * SURF_HIT;
  const past = state.rocks.filter((w) => w.hit <= hit);
  const later = state.rocks.filter((w) => w.hit > hit);
  const near = past[past.length - 1]?.big || later[0]?.big;
  const big = !near && random() < 0.34;
  state.rocks = [...past, { hit, big }, ...later].slice(-6);
  const power = (big ? between([0.9, 1.06], random) : between([0.46, 0.76], random)) + (edge ? 0 : 0.2); // 縫隙的水花要高過石頭的腰才看得到
  const flip = spot.flip ?? (random() < 0.5 ? 1 : -1);
  return {
    at, t, point, before: state.lanes[lane]?.point, hit: 'burst', x: spot.x + between([-5, 5], random), y: spot.y, flip,
    size: (edge ? 1 : 0.88) * between([0.86, 1.08], random), tall: between([0.85, 1.1], random), drift: between([-34, 30], random),
    power: [power * between([0.94, 1.22], random), power], wave: random() < 0.5 ? 'a' : 'b', wash: 'abc'[Math.floor(random() * 3)],
    // 撞上之後才從縫隙擠到石頭前面的小水花
    front: {
      at: at + between([0.32, 0.62], random), x: clamp(spot.front + between([-16, 16], random), 26, 172), y: 651, flip: random() < 0.5 ? 1 : -1,
      size: between([0.4, 0.6], random) * (big ? 1.15 : 1), tall: 1, drift: 0, hit: big || random() < 0.65 ? 'slap' : null, power: [1, between([0.7, 1.1], random)],
      wash: 'abc'[Math.floor(random() * 3)],
    },
  };
}

function shoreWave(state, lane, from, { left, right }, random) {
  const pace = seaPace(state, from, random);
  const t = between([5, 7.4], random);
  const size = between([0.58, 1.08], random);
  let at = from + pause(2.3 / pace, [0.3, 13], random);
  const others = state.lanes.filter((wave, i) => wave && i !== lane);
  let x = 0;
  for (let tries = 1; ; tries += 1) {
    // 消波塊佔掉 -85 到 265；其餘岸線任何地方都可以，含只露出一半的畫面邊緣
    const [west, east] = [-85 - (left - 40), Math.max(0, right + 40 - 265)];
    const roll = random() * (west + east);
    x = roll < west ? left - 40 + roll : 265 + roll - west;
    const clash = others.some((o) => at < o.at + o.t && o.at < at + t && Math.abs(o.x - x) < 125 * (o.size + size))
      || others.some((o) => Math.abs(hitAt(o) - at - t * SURF_HIT) < 0.45)
      || (tries < 40 && state.recent.some((old) => Math.abs(old - x) < 45));
    if (!clash || tries > 200) break;
    if (tries % 6 === 0) at += between([0.3, 1.1], random); // 沒地方放就晚一點來
  }
  state.recent = [x, ...state.recent].slice(0, 3);
  return {
    at, t, x, y: between([646, 650], random), size, tall: between([0.72, 1.12], random), flip: random() < 0.5 ? 1 : -1, drift: between([-52, 52], random),
    hit: random() < 0.5 ? 'slap' : null, power: [between([0.75, 1.25], random), between([0.6, 1.2], random)],
    wave: random() < 0.5 ? 'a' : 'b', wash: 'abc'[Math.floor(random() * 3)],
  };
}

/** 把到 time 為止已經結束的浪都換成下一道（直接改 state），回傳換過的是第幾道。同一種子、同一範圍，結果只和時間有關。 */
export function stepSurf(state, time, area, random) {
  const changed = new Set();
  const end = (i) => (state.lanes[i] ? state.lanes[i].at + state.lanes[i].t : state.start);
  for (;;) {
    let lane = 0;
    for (let i = 1; i < area.lanes; i += 1) if (end(i) < end(lane)) lane = i;
    if (end(lane) > time) return [...changed];
    state.lanes[lane] = lane < SURF_ROCKS ? rockWave(state, lane, end(lane), random) : shoreWave(state, lane, end(lane), area, random);
    changed.add(lane);
  }
}

/** 減少動態時的靜止畫面：岸邊稀疏地留幾片碎浪。 */
export function stillSurf({ left, right, lanes }) {
  const base = { at: 0, t: 6, y: 648, tall: 0.9, flip: 1, drift: 0, hit: null, power: [1, 1] };
  const front = { ...base, y: 651, size: 0.55 };
  const rocks = [{ ...base, x: 2, y: 643, size: 0.9, wave: 'a', wash: 'b', front: { ...front, x: 58, wash: 'a' } }, { ...base, x: 120, y: 634, size: 0.7, wave: 'b', wash: 'c', front: { ...front, x: 150, size: 0.45, wash: 'b' } }];
  const count = lanes - SURF_ROCKS;
  const east = right > 400 ? 1 : 0; // 桌機的消波塊右邊也放一片
  return [...rocks, ...Array.from({ length: count }, (_, i) => ({
    ...base, flip: i % 2 ? -1 : 1, size: [0.95, 0.7, 0.85][i % 3], wave: i % 2 ? 'b' : 'a', wash: 'abc'[i % 3],
    x: east && i === count - 1 ? 400 : left + ((-90 - left) * (i + 0.35 + (i % 2) * 0.25)) / (count - east),
  }))];
}

// ── 海鷗 ──
// 一群鳥抽一次籤（drawFlock），再換算成像素軌跡（layoutFlock）；改寬度時用同一份籤重算，位置按比例接上。
// 翅膀是一排連續姿勢：0 是滑翔，1–9 是拍一下（1 最高、2–4 下拍、5–9 收腕上舉），見 hero-art.js。
export const BIRD_TONES = ['sunrise', 'day'];
export const BIRD_MAX = 5;
const BIRD_MARGIN = 40; // 畫面外起訖的餘裕
const BEAT = [0.08, 0.09, 0.09, 0.12, 0.124, 0.124, 0.124, 0.124, 0.124]; // 各姿勢占一下的比例：下拍快、上拍慢
const DOWN = 0.38; // 下拍結束的位置
const COUNTS = [0.24, 0.54, 0.79, 0.92, 1]; // 1–5 隻的累積機率

/** 拍 2–5 下、滑翔一段，交替到 seconds 秒。回傳翅膀姿勢 wings 與身體升降 lift（單位：翼展，負的是往上）。 */
function rhythm(seconds, depth, random) {
  const beat = between([0.5, 0.6], random) + 0.1 * depth; // 近的大鳥拍得慢一點
  const wings = [];
  const lift = [{ t: 0, y: 0, tilt: 0 }];
  let t = 0;
  let flapping = random() < 0.5;
  let climb = between([0.35, 0.65], random);
  let first = true;
  while (t < seconds) {
    if (flapping) {
      const beats = 2 + Math.floor(random() * 4);
      climb = between([0.35, 0.65], random);
      for (let i = 0; i < beats; i += 1) {
        let at = t;
        BEAT.forEach((share, frame) => { wings.push({ t: at, frame: frame + 1 }); at += share * beat; });
        const rise = (climb * (i + DOWN)) / beats;
        lift.push({ t: t + DOWN * beat, y: -rise - 0.06, tilt: -6 }, { t: t + beat, y: -(climb * (i + 1)) / beats + 0.04, tilt: -3 });
        t += beat;
      }
    } else {
      const glide = between([1.2, 3.4], random) * (first ? random() : 1); // 第一段長短不一，各隻錯開
      const from = lift[lift.length - 1].y;
      wings.push({ t, frame: 0 });
      lift.push({ t: t + glide * 0.35, y: from * 0.7, tilt: 3 }, { t: t + glide * 0.7, y: from * 0.3, tilt: 4 }, { t: t + glide, y: 0, tilt: 0 });
      t += glide;
    }
    first = false;
    flapping = !flapping;
  }
  return { wings, lift };
}

/** 抽一群鳥。width 只用來決定速度與出場秒數；first 是開頁後的第一群（很快就來）。 */
export function drawFlock({ width, random = Math.random, first = false }) {
  const count = 1 + COUNTS.findIndex((p) => random() < p);
  const scale = clamp(Math.sqrt(width / 390), 1, 1.8); // 寬橫幅飛快一點
  const direction = random() < 0.5 ? 1 : -1;
  const band = random() < 0.6 ? 'low' : 'high'; // low：倒數卡與海平線之間；high：標題兩側
  const level = random();
  const arc = { size: between([8, 20], random), turns: between([0.8, 1.6], random), phase: random() };
  const depth = random();
  const span = width + 2 * BIRD_MARGIN;
  let back = 0; // 落後帶頭那隻的距離（px）
  const members = Array.from({ length: count }, (_, i) => {
    const near = clamp(depth + between([-0.14, 0.14], random), 0, 1);
    const size = 17 + 19 * near;
    if (i) back += size * between([1.1, 2.6], random);
    const speed = (26 + 24 * (depth * 0.85 + near * 0.15)) * scale * between([0.97, 1.03], random);
    return { depth: near, size, speed, back, dy: i ? between([-1.1, 1.1], random) * size : 0, phase: arc.phase + between([-0.1, 0.1], random) };
  });
  const seconds = Math.max(...members.map((m) => (span + m.back + 16) / m.speed));
  const birds = members.map(({ speed, back: behind, ...m }) => ({ ...m, rate: speed / span, behind: behind / span, ...rhythm(seconds, m.depth, random) }));
  const lead = first ? between([0.6, 2], random) : 0;
  const gap = random() < 0.15 ? between([18, 32], random) : between([4, 15], random); // 飛完後天空空多久
  return { direction, band, level, arc, seconds, birds, lead, gap };
}

/**
 * geo：{ width, height, boxes: 文字與倒數方塊的框, sun?: { x, y, r } }。
 * 回傳各隻的 size（翼展 px）、wings 與 keys（每個時刻的中心位置、傾角、不透明度）。
 */
export function layoutFlock(draw, { width, height, boxes = [], sun = null }) {
  const horizon = height * (1 - 215 / 720);
  const textBottom = boxes.length ? Math.max(...boxes.map((b) => b.bottom)) : height * 0.5;
  const narrow = width < DESKTOP_WIDTH;
  // 手機的低空帶只有倒數方塊到海平線這一窄條：起伏與隊形上下散開都收小
  const flat = narrow && draw.band === 'low' ? 0.4 : 1;
  const [low, high] = draw.band === 'low'
    ? [narrow ? Math.min(textBottom + 20, horizon - 24) : horizon - 90, horizon - 16]
    : [24, narrow ? 92 : horizon * 0.5];
  const base = low + (high - low) * draw.level;
  const span = width + 2 * BIRD_MARGIN;
  const waveOf = (bird, t) => draw.arc.size * flat * Math.sin(2 * Math.PI * ((t / draw.seconds) * draw.arc.turns + bird.phase));
  // 高空群有任何一隻會從太陽旁邊擦過：整群一起上移或下移同一段（隊形不拆散）；兩邊都放不下就從太陽前面飛過。
  // 低空群不避讓、直接從太陽前飛過：日出的太陽就在低空帶，往上讓會飛到文字行後面
  let shift = 0;
  if (sun && draw.band === 'high') {
    const passes = draw.birds.map((bird) => {
      const pass = ((draw.direction > 0 ? sun.x : width - sun.x) + BIRD_MARGIN) / span;
      const y = base + bird.dy * flat + waveOf(bird, (pass + bird.behind) / bird.rate);
      return { y, clear: sun.r + bird.size * 0.9, top: bird.size * 0.4 + 2, bottom: horizon - bird.size * 0.3 };
    });
    if (passes.some((p) => Math.abs(p.y - sun.y) < p.clear)) {
      const up = Math.min(...passes.map((p) => sun.y - p.clear - p.y));
      const down = Math.max(...passes.map((p) => sun.y + p.clear - p.y));
      // 移過去不可超出天空，也不可讓更多隻飛到文字或倒數方塊的高度裡
      const covered = (move) => passes.filter((p) => boxes.some((b) => p.y + move > b.top - 4 && p.y + move < b.bottom + 4)).length;
      const fits = [up, down].filter((move) => passes.every((p) => p.y + move >= p.top && p.y + move <= p.bottom) && covered(move) <= covered(0));
      if (fits.length) shift = fits.reduce((best, move) => (Math.abs(move) < Math.abs(best) ? move : best));
    }
  }
  const birds = draw.birds.map((bird) => {
    const wave = (t) => waveOf(bird, t);
    const along = (t) => {
      const x = (bird.rate * t - bird.behind) * span - BIRD_MARGIN;
      return draw.direction > 0 ? x : width - x;
    };
    const center = base + bird.dy * flat + shift;
    // 取樣時刻：升降的轉折點，中間最多隔 0.3 秒
    const keys = [];
    let from = bird.lift[0];
    for (const to of bird.lift.slice(1)) {
      const steps = Math.max(1, Math.ceil((to.t - from.t) / 0.3));
      for (let i = 0; i < steps; i += 1) {
        const u = i / steps;
        const t = from.t + (to.t - from.t) * u;
        if (t >= draw.seconds) break;
        keys.push({ t, lift: from.y + (to.y - from.y) * u, tilt: from.tilt + (to.tilt - from.tilt) * u });
      }
      from = to;
      if (from.t >= draw.seconds) break;
    }
    keys.push({ t: draw.seconds, lift: 0, tilt: 0 });
    const opacity = 0.62 + 0.38 * bird.depth;
    return {
      size: bird.size,
      wings: bird.wings.filter((w) => w.t < draw.seconds),
      keys: keys.map(({ t, lift, tilt }) => {
        const x = along(t);
        const y = clamp(center + wave(t) + lift * bird.size, bird.size * 0.4 + 2, horizon - bird.size * 0.3);
        // 離文字越近越淡（鳥本來就在文字後面）
        const near = Math.min(24, ...boxes.map((b) => Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom))));
        return { t, x, y, tilt: tilt * draw.direction, opacity: opacity * (0.3 + (0.7 * near) / 24) };
      }),
    };
  });
  return { seconds: draw.seconds, direction: draw.direction, birds };
}

// ── 停靠時的關節動作（喝水、拍照、補給遞水）──
// 人物拆成骨架（hero-art.js 的 rig），這裡算每一刻各關節的角度。座標是人物框的單位（40×48、面向右、腳底 y=46）。
// u 是離跑者停妥那一刻的秒數。手臂給「手要到哪裡」，肩肘用反解算出；手肘比肩晚一點跟上、手腕上的東西再晚一點。
export const AID_SPOT = -12; // 隊友走到遞水點：相對排程給的隊友位置往跑者移幾 px（兩人框左緣相距 22px）
const DOOR = 24; // 下車處：相對排程位置往車移幾 px
export const FIG_SCALE = 0.95; // 一單位幾 px
export const RIG_LEAD = 0.35; // 停妥前多久換成骨架（這時還在減速）
export const RIG_TAIL = 0.1; // 起步後多久換回跑步圖
/** 水瓶換手的時刻（u）：跑者接過、交還。 */
export const HAND_OVER = { take: 0.65, give: 3.15 };
/**
 * 手上東西看得到的時刻：[u, 1|0] 清單，step 切換。換手兩邊用同一個時刻，任何一刻都剛好一個水瓶。
 * held 是手裡的水瓶，stowed 是後腰那瓶（自己停下喝水），phone 是手機。
 */
export function heldSteps(kind, who, stay) {
  const { take, give } = HAND_OVER;
  if (who === 'crew') return { held: [[take, 0], [give, 1]], first: { held: 1 } };
  if (kind === 'aid') return { held: [[take, 1], [give, 0]], first: {} };
  if (kind === 'drink') return { held: [[0.45, 1], [stay - 0.6, 0]], stowed: [[0.45, 0], [stay - 0.6, 1]], first: { stowed: 1 } };
  return { phone: [[0.32, 1], [stay - 0.58, 0]], first: {} };
}
const ARM = [6.4, 6.6];
const LEG = 9.9;
const HIP_AT = [18, 26.4];
const MEET = [31.5, 20.5]; // 兩手交會點（跑者的座標）
// 隊友面向左（整個框鏡射），同一點在他自己的座標裡
const MEET_CREW = [(RUNNER_GAP - CREW_GAP + AID_SPOT) / FIG_SCALE + 40 - MEET[0], MEET[1]];
const RAD = Math.PI / 180;
const ramp = (u, a, b) => { const k = clamp((u - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
const mix = (a, b, k) => a + (b - a) * k;

/** 關鍵點 [時刻, 值, 'over'?]；值是數字或 [x, y]。每段起停都緩衝，over 的段落稍微衝過頭再回來。 */
function track(keys, u, solve = (v) => v) {
  let i = 1;
  while (i < keys.length - 1 && u > keys[i][0]) i += 1;
  const [t0, v0] = keys[i - 1];
  const [t1, v1, over] = keys[i];
  const k = clamp((u - t0) / (t1 - t0), 0, 1);
  let s = k * k * k * (k * (6 * k - 15) + 10);
  if (over && k > 0.6) s += 0.07 * Math.sin((Math.PI * (k - 0.6)) / 0.4);
  const [a, b] = [solve(v0), solve(v1)];
  return Array.isArray(a) ? [mix(a[0], b[0], s), mix(a[1], b[1], s)] : mix(a, b, s);
}
const turned = ([x, y], deg) => [x * Math.cos(deg * RAD) - y * Math.sin(deg * RAD), x * Math.sin(deg * RAD) + y * Math.cos(deg * RAD)];
/** 肩膀與嘴的位置（框座標），隨軀幹與頭的角度走。 */
const joint = (hip, torso, [x, y]) => { const [dx, dy] = turned([x, y], torso); return [hip[0] + dx, hip[1] + dy]; };
const mouthAt = (hip, torso, head) => { const neck = joint(hip, torso, [0.4, -11]); const [dx, dy] = turned([3.6, -1.7], torso + head); return [neck[0] + dx, neck[1] + dy]; };

/** 手臂反解：回傳 [上臂, 前臂相對上臂] 的角度（往下為 0、往前為正），手肘朝下後方。 */
function reach(shoulder, [x, y]) {
  const [l1, l2] = ARM;
  const dx = x - shoulder[0];
  const dy = y - shoulder[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(l2 - l1) + 0.4, l1 + l2 - 0.01);
  const base = Math.atan2(dx, dy) / RAD;
  const upper = base - Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1)) / RAD;
  const elbow = [shoulder[0] + l1 * Math.sin(upper * RAD), shoulder[1] + l1 * Math.cos(upper * RAD)];
  const end = [shoulder[0] + d * Math.sin(base * RAD), shoulder[1] + d * Math.cos(base * RAD)];
  const fore = Math.atan2(end[0] - elbow[0], end[1] - elbow[1]) / RAD;
  return [upper, ((fore - upper + 540) % 360) - 180];
}
/** 膝蓋彎了腳踝會抬高：把髖往下放到較低的那隻腳剛好著地。 */
const grounded = (legs) => 46 - HIP_AT[1] - Math.max(...legs.map(([thigh, knee]) => LEG * (Math.cos(thigh * RAD) + Math.cos((thigh - knee) * RAD))));

/**
 * 把姿勢參數換成各節要轉的角度（CSS 順時針為正）。p：{ torso, head, sink, legs: [[大腿,膝]遠, 近], hands: [遠, 近]（函式：肩→目標）,
 * swing: [[上臂, 前臂, 權重]遠, 近]（跑步、走路的擺臂，依權重蓋掉反解）, tilt: 手上東西的角度 }
 */
function assemble(p) {
  const down = HIP_AT[1] + grounded(p.legs) + p.sink;
  const hip = [HIP_AT[0], p.run ? mix(down, p.run.hip[1], p.run.k) : down];
  const out = { hip: [hip[0] - HIP_AT[0], hip[1] - HIP_AT[1]], torso: p.torso, head: p.head, lift: [0, 0] };
  if (p.run) {
    // 換成跑步姿勢時，整個上半身挪到讓頭正好在跑步圖的位置
    const neck = joint(hip, p.torso, [0.4, -11]);
    const head = joint(neck, p.torso + p.head, [0.4, -4.8]);
    out.lift = [p.run.k * (p.run.head[0] - head[0]), p.run.k * (p.run.head[1] - head[1])];
  }
  ['F', 'N'].forEach((side, i) => {
    const at = joint(hip, p.torso, [i ? 0.8 : 0.2, -9.4]);
    const shoulder = [at[0] + out.lift[0], at[1] + out.lift[1]];
    let upper = reach(shoulder, p.hands[i](0))[0];
    let fore = reach(shoulder, p.hands[i](0.08))[1];
    const [su, sf, w] = p.swing[i];
    if (!i) {
      // 遠手垂放：角度相對軀幹給，整隻略小（遠側），肘藏在軀幹裡、手藏在短褲後面
      const r = p.rest ?? 0;
      upper = mix(upper, REST_ARM[0] - p.torso, r);
      fore = mix(fore, REST_ARM[1], r);
      out.shrink = 1 - (1 - REST_SCALE) * r * (1 - w);
    }
    upper = mix(upper, su, w);
    fore = mix(fore, sf, w);
    out[`u${side}`] = -upper - p.torso;
    out[`f${side}`] = -fore;
    const [thigh, knee] = p.legs[i];
    out[`t${side}`] = -thigh;
    out[`k${side}`] = knee;
    out[`s${side}`] = thigh - knee + (p.run ? p.run.k * p.run.pitch[i] : 0);
  });
  out.item = p.tilt - (p.torso + out.uN + out.fN);
  return out;
}

/** 跑步與走路的腿：phase 是弧度、k 是幅度 0–1。 */
const stride = (phase, k, thigh, knee, rest) => [0, 1].map((i) => {
  const a = phase + (i ? 0 : Math.PI);
  return [mix(rest[i], thigh * Math.sin(a), k), k * (knee * 0.3 + knee * 0.7 * Math.max(0, Math.cos(a)))];
});

const IDLE = [[19.8, 26.4], [21.8, 29]]; // 遠手垂在軀幹後面（反解的目標，實際角度用 REST_ARM）、近手自然垂著
const REST_ARM = [-16, 51]; // 上臂往後、前臂相對上臂往前彎（度）
const REST_SCALE = 0.82;

// ── 和跑步圖接上 ──
const angle = (a, b) => Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD; // 往下為 0、往前為正
const wrap = (deg) => ((deg + 540) % 360) - 180;
/** 跑步圖一格的關節位置（hero-art.js 的 spriteFrames）換成角度。 */
export const spriteAngles = ({ hip, head, arms, legs }) => ({
  hip, head,
  arms: arms.map(([s, e, h]) => { const upper = angle(s, e); return [upper, wrap(angle(e, h) - upper)]; }),
  legs: legs.map(([top, knee, ankle]) => { const thigh = angle(top, knee); return [thigh, wrap(thigh - angle(knee, ankle))]; }),
  pitch: legs.map((leg) => leg[3]),
});
const STAND = spriteAngles({ hip: [18, 25.5], head: [24, 10], arms: [0, 1].map(() => [[21.5, 16], [21, 22], [25, 24]]), legs: [0, 1].map(() => [[18, 25.5], [20, 35], [18, 44.5], 0]) });
/** 兩格之間內插；pos 是格數，整數加 0.5 剛好是某一格。 */
function between2(frames, pos) {
  const n = frames.length;
  const at = pos - 0.5;
  const i = Math.floor(at);
  const k = at - i;
  const [a, b] = [frames[((i % n) + n) % n], frames[(((i + 1) % n) + n) % n]];
  const blend = (x, y) => (Array.isArray(x) ? x.map((v, j) => blend(v, y[j])) : mix(x, y, k));
  return { hip: blend(a.hip, b.hip), head: blend(a.head, b.head), arms: blend(a.arms, b.arms), legs: blend(a.legs, b.legs), pitch: blend(a.pitch, b.pitch) };
}
/** 跑者在停靠前後的姿勢。kind 是 'aid'、'drink'（喝自己的）、'photo'；stay 是停留秒數。 */
export function runnerPose(kind, u, stay, sprite) {
  const L = stay; // 起步的時刻
  const back = L + RIG_TAIL - 0.07; // 最後這一小段停在換回時跑步圖的那一格，跳格取樣才不會差半格
  const run = Math.max(1 - ramp(u, -RIG_LEAD, 0.15), ramp(u, L - 0.15, back));
  // sprite：{ frames（spriteAngles 的清單）, cycle, first, last }；first、last 是換手與換回那一刻跑步圖停在哪一格
  const { frames, cycle, first, last } = sprite ?? { frames: [STAND], cycle: 1, first: 0, last: 0 };
  const rate = frames.length / cycle;
  const since = Math.min(u + RIG_LEAD, 0.5);
  const step = u < L / 2 ? first + 0.5 + rate * (since - since * since) : last + 0.5 + rate * Math.min(0, u - back); // 停下前步子慢下來
  const frame = between2(frames, step);
  let torso;
  let head;
  const sink = track([[-RIG_LEAD, 0], [0.02, 0], [0.16, 1.5], [0.42, 0], [L - 0.35, 0], [L - 0.08, 1.6], [L + RIG_TAIL, 0.3]], u);
  let near;
  let far;
  let tilt = 0;
  const targets = (keys, t) => track(keys, t, (v) => (v === 'mouth' ? null : v));
  if (kind === 'aid') {
    torso = track([[-RIG_LEAD, 13], [0.08, 0], [0.18, -2], [0.6, 9], [0.8, 8], [1.35, -7], [2.2, -7], [2.55, 1], [2.75, 6], [3.1, 10], [3.25, 9], [3.55, 2], [L - 0.35, 3], [L, 15], [L + RIG_TAIL, 16]], u);
    head = track([[-RIG_LEAD, 5], [0.2, 0], [0.62, 8], [0.8, 5], [1.35, -20], [1.55, -25], [1.75, -19], [1.98, -26], [2.2, -20], [2.55, 2], [2.8, 10], [3.1, 5], [L, 3]], u);
  } else if (kind === 'drink') {
    torso = track([[-RIG_LEAD, 13], [0.1, 0], [0.45, 4], [1.15, -7], [2.4, -7], [2.75, 5], [3.2, 2], [L - 0.35, 3], [L, 15], [L + RIG_TAIL, 16]], u);
    head = track([[-RIG_LEAD, 5], [0.2, 0], [0.45, 7], [1.15, -20], [1.45, -26], [1.75, -19], [2.1, -26], [2.4, -20], [2.75, 10], [3.15, 2], [L, 3]], u);
  } else {
    torso = track([[-RIG_LEAD, 13], [0.1, 0], [0.9, -3], [1.4, -3], [1.52, -5], [1.75, -3], [2.4, -3], [2.52, -5], [2.75, -3], [3.5, 2], [L - 0.35, 3], [L, 15], [L + RIG_TAIL, 16]], u);
    head = track([[-RIG_LEAD, 5], [0.3, 7], [0.9, -3], [3.0, -3], [3.5, 2], [L, 3]], u);
  }
  const hipAt = [HIP_AT[0], HIP_AT[1] + sink];
  const toward = (keys) => (lag) => {
    const at = u - lag;
    return track(keys, at, (v) => {
      if (v !== 'mouth') return v;
      // 瓶口在手的上方 5 單位：手放在「嘴往前下方」才對得上
      const [x, y] = mouthAt(hipAt, torso, head);
      return [x + 4.4, y - 1.4];
    });
  };
  if (kind === 'aid') {
    near = toward([[-0.06, IDLE[1]], [0.55, MEET, 'over'], [0.76, MEET], [1.32, 'mouth'], [2.2, 'mouth'], [2.55, [27, 22.5]], [2.6, [27, 22.5]], [3.05, MEET, 'over'], [3.24, MEET], [3.62, IDLE[1]]]);
    far = toward([[0, IDLE[0]], [1, IDLE[0]]]);
    tilt = track([[0.95, 0], [1.35, -112], [1.55, -122], [1.75, -106], [1.98, -124], [2.2, -112], [2.52, 0]], u);
  } else if (kind === 'drink') {
    // 水瓶插在後腰，拿出來喝、喝完插回去
    near = toward([[0.05, IDLE[1]], [0.45, [15.6, 24.8]], [0.55, [15.6, 24.8]], [1.15, 'mouth'], [2.45, 'mouth'], [L - 0.62, [15.6, 24.8]], [L - 0.5, [15.6, 24.8]], [L - 0.2, IDLE[1]]]);
    far = toward([[0, IDLE[0]], [1, IDLE[0]]]);
    tilt = track([[0.75, 0], [1.2, -112], [1.45, -124], [1.75, -106], [2.1, -124], [2.4, -112], [2.85, 0]], u);
  } else {
    near = toward([[0.05, IDLE[1]], [0.35, [17, 26.5]], [0.95, [30.6, 13], 'over'], [2.78, [30.6, 13]], [3.42, [17, 26.5]], [3.7, IDLE[1]]]);
    far = toward([[0.4, IDLE[0]], [1.05, [29.4, 15], 'over'], [2.78, [29.4, 15]], [3.5, IDLE[0]]]);
  }
  // 跑步圖的上身前傾 18 度、頭抬著看前面
  // 只有拍照要用到遠手（雙手舉手機），其餘時間垂著
  const rest = kind === 'photo' ? 1 - Math.min(ramp(u, 0.4, 1.05), 1 - ramp(u, 2.78, 3.5)) : 1;
  torso = mix(torso, 18, run);
  head = mix(head, -14, run);
  const pose = assemble({
    torso, head, sink, tilt, rest,
    legs: [5, -3].map((rest, i) => [mix(rest, frame.legs[i][0], run), run * frame.legs[i][1]]),
    // 手臂比腿早一點開始往跑步姿勢帶，起步那一下手才不會甩太快
    hands: [far, near], swing: frame.arms.map(([upper, fore]) => [upper, fore, Math.max(run, ramp(u, L - 0.42, back))]),
    run: { k: run, hip: frame.hip, head: frame.head, pitch: frame.pitch },
  });
  // 頭燈（連光束）與後腰紅燈跟著頭和軀幹走：相對跑步圖上原位置的偏移（px）
  const hip = [HIP_AT[0] + pose.hip[0], HIP_AT[1] + pose.hip[1]];
  const neck = joint([hip[0] + pose.lift[0], hip[1] + pose.lift[1]], torso, [0.4, -11]);
  const lamp = joint(joint(neck, torso, [0.4, -4.8]), torso + head, [3.6, -3.8]);
  const tail = joint(hip, torso, [-4.2, -2.6]);
  pose.lamp = [lamp[0] * FIG_SCALE - 27, lamp[1] * FIG_SCALE + 2.2 - 6.4];
  pose.tail = [tail[0] * FIG_SCALE - 12.2, tail[1] * FIG_SCALE + 2.2 - 23.9];
  return pose;
}

/** 隊友轉身（u）：先轉頭看鏡頭、身體轉到正面跨一步、再轉成面向車的側身。 */
export const TURN = { head: 3.5, body: 3.62, side: 3.8 };
/** 轉身時哪一組圖看得到，格式同 heldSteps。 */
export const turnSteps = () => ({
  'head-side': [[TURN.head, 0], [TURN.side, 1]], 'head-front': [[TURN.head, 1], [TURN.side, 0]],
  'side-on': [[TURN.body, 0], [TURN.side, 1]], 'face-on': [[TURN.body, 1], [TURN.side, 0]],
  first: { 'head-side': 1, 'side-on': 1 },
});

/** 隊友：下車、走到遞水點、遞出、收手加油、收回、轉身上車。回傳姿勢再加 x（相對排程位置的 px）、face（-1 朝左）。 */
export function crewPose(u) {
  const out = ramp(u, -2.85, -1.75);
  const back = ramp(u, 3.68, 4.55);
  const x = mix(mix(DOOR, AID_SPOT, out), DOOR, back);
  const walking = u < 0 ? Math.min(ramp(u, -2.9, -2.65), 1 - ramp(u, -2.0, -1.72)) : Math.min(ramp(u, 3.62, 3.85), 1 - ramp(u, 4.4, 4.6));
  const phase = (Math.PI * (u < 0 ? DOOR - x : x - AID_SPOT)) / 9; // 一步 9px，跟著位移走，腳不打滑
  const breath = Math.sin((2 * Math.PI * u) / 1.7);
  const calm = 1 - walking;
  const torso = track([[-2.9, 5], [-1.6, 2], [-0.45, 2], [0.28, 10], [0.75, 9], [1.2, 1], [2.6, 1], [3.02, 10], [3.23, 9], [3.6, 2], [3.9, 5]], u) + breath * 0.9 * calm;
  const head = track([[-0.5, 0], [0.3, 6], [0.9, 2], [1.35, -2], [1.55, 11], [1.75, -1], [1.98, 10], [2.2, -1], [2.65, 2], [3.05, 6], [3.5, 0]], u);
  const chest = [26.5, 22.5];
  const near = (lag) => track([[-0.45, chest], [0.32, MEET_CREW, 'over'], [0.76, MEET_CREW], [1.18, [22.6, 29]], [2.45, [22.6, 29]], [3.04, MEET_CREW, 'over'], [3.24, MEET_CREW], [3.6, [21.5, 23]]], u - lag); // 收到身體中線，轉身翻面時手和水瓶才不會跳
  // 跑者喝水時握拳加油兩下
  const far = (lag) => track([[0.93, IDLE[0]], [1.57, [23.5, 14]], [1.77, [23, 17]], [1.98, [23.5, 13]], [2.2, [23, 17]], [2.85, IDLE[0]]], u - lag);
  const swing = -24 * Math.sin(phase);
  const pose = assemble({
    torso, head, sink: walking * 0.7 * Math.abs(Math.sin(phase)) - walking * 0.4 + 0.3 * breath * calm, tilt: 0,
    legs: stride(phase, walking, 24, 52, [4, -3]),
    rest: 1 - Math.min(ramp(u, 0.93, 1.57), 1 - ramp(u, 2.2, 2.85)), // 握拳加油以外遠手垂著
    hands: [far, near], swing: [[-swing, 85, walking], [swing, 30, 0]], // 走路時遠手抬高在腰側，不從兩腿間露出
  });
  pose.x = x;
  pose.face = u < (TURN.body + TURN.side) / 2 ? -1 : 1; // 翻面藏在正面那一段裡
  return pose;
}
