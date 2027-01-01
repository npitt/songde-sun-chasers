'use strict';
// 首頁橫幅設計第 4、8 節：每圈排程。固定亂數跑大量圈數，驗證規格的不變量。
// 已核可與設計文字不同處：遞水隊友在 carX − 28；極窄且極高的橫幅可以不抽補給；火車速度依同寬度路過汽車換算。
const { test, before } = require('node:test');
const assert = require('node:assert');

let P;
before(async () => { P = await import('../../docs/js/hero-plan.js'); });

const TONES = ['dawn', 'sunrise', 'day', 'sunset', 'dusk', 'night'];
const WIDTHS = [288, 320, 358, 398, 430, 500, 559, 560, 600, 736, 900, 960];
const HEIGHTS = [305, 340, 370, 400];
const EPS = 0.5;

/** 可重現的亂數（mulberry32）。 */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const carW = (width) => (width >= 560 ? 84 : 72);
/** 消波塊左緣（母圖寬 780／1920、x 540／1359，比例 = 高 ÷ 720），車要停在它左邊 6px 以外。 */
const blocksLeft = (width, height) => width - (width >= 560 ? 1920 - 1359 : 780 - 540) * (height / 720);
const EVENT_KEYS = { car: 'car', dog: 'dog', train: 'train', aid: 'aidCar' };
// 手機（排程寬度 <560）：跑速固定 34 px/秒，圈長跟著距離走；桌機 22／26 秒、減少動態 70 秒
const SPEED = 34;
const isPhone = (width) => width < 560;
const dogSeconds = (width) => (isPhone(width) ? 7 : 9);
/** 火車等速：同寬度路過汽車（7 秒走完 橫幅寬＋車寬＋12）的 2 倍（手機）、1.8 倍（桌機）。 */
const trainSpeed = (width) => ((width + (isPhone(width) ? 72 : 84) + 12) / 7) * (isPhone(width) ? 2 : 1.8);
/** 補給圈整串往後挪幾秒（跑者趕不到 6.9 秒時）。 */
const aidDelay = (width, stopX) => (isPhone(width) ? Math.max(0, (stopX + 42) / SPEED + 0.2 - 6.9) : 0);
/** 依規格算這一圈該多長。 */
function lapSeconds({ width, reduced }, { event, stop, stopX, buddy }) {
  if (reduced) return 70;
  if (!isPhone(width)) return stop ? 26 : 22;
  const distance = width + 50 + (buddy ? 30 : 0);
  if (event === 'aid') {
    const late = Math.max(0, 6.7 - (stopX + 42) / SPEED); // 跑者太早到就晚一點進場
    return Math.max(late + distance / SPEED + 4.4, 15.2 + aidDelay(width, stopX));
  }
  return stop ? distance / SPEED + 4.4 : Math.max(10, distance / SPEED);
}

function checkLap(lap, input, label) {
  const { width, height, rain, tone, reduced } = input;
  const { tracks, event, buddy, chase, stop, stopX, carX, duration, says } = lap;
  assert.ok(['none', 'car', 'aid', 'dog', 'train'].includes(event), label);
  const want = lapSeconds(input, lap);
  assert.ok(Math.abs(duration - want) < 1e-9, `${label} 圈長 ${duration}，應為 ${want}`);
  const d = event === 'aid' ? aidDelay(width, stopX) : 0;
  // 每圈最多一件事：軌跡只有該事件的
  const moving = ['car', 'dog', 'train', 'aidCar'].filter((key) => tracks[key]);
  assert.deepEqual(moving, event === 'none' ? [] : [EVENT_KEYS[event]], `${label} ${event} 的軌跡`);
  assert.equal(Boolean(tracks.crew), event === 'aid', `${label} 隊友`);
  assert.equal(Boolean(tracks.buddy), Boolean(buddy), `${label} 陪跑軌跡`);
  for (const [name, track] of Object.entries(tracks)) {
    for (let i = 0; i < track.length; i += 1) {
      assert.ok(Number.isFinite(track[i].t) && Number.isFinite(track[i].x), `${label} ${name}[${i}] 不是數字`);
      assert.ok(track[i].t >= -1e-9 && track[i].t <= duration + 1e-9, `${label} ${name}[${i}] 時間超出這一圈 ${track[i].t}`);
      if (i) assert.ok(track[i].t > track[i - 1].t, `${label} ${name} 時間沒有遞增`);
    }
  }
  for (const name of ['runner', 'buddy', 'car', 'dog', 'aidCar']) {
    const track = tracks[name];
    if (track) for (let i = 1; i < track.length; i += 1) assert.ok(track[i].x >= track[i - 1].x - 1e-9, `${label} ${name} 倒退`);
  }
  // 跑者一圈從畫面外進、到畫面外出
  const runner = tracks.runner;
  assert.ok(runner[0].t === 0 && runner[0].x + 38 <= 0, `${label} 跑者起點`);
  assert.ok(runner.at(-1).t === duration && runner.at(-1).x >= width, `${label} 跑者終點`);
  // 手機：跑動段一律 34 px/秒（煞車、起步段平均一半），停住的段不動
  if (isPhone(width) && !reduced) {
    for (let i = 1; i < runner.length; i += 1) {
      const [a, b] = [runner[i - 1], runner[i]];
      const speed = (b.x - a.x) / (b.t - a.t);
      const waiting = Math.abs(b.x - a.x) < 1e-9; // 停靠，或晚進場時在畫面外等
      const easing = a.ease !== 'linear';
      if (!waiting) assert.ok(Math.abs(speed - (easing ? SPEED / 2 : SPEED)) < 1e-6, `${label} 第 ${i} 段跑速 ${speed}`);
    }
    const still = runner.slice(1).map((b, i) => [runner[i], b]).filter(([a, b]) => Math.abs(b.x - a.x) < 1e-9);
    const late = event === 'aid' ? Math.max(0, 6.7 - (stopX + 42) / SPEED) : 0;
    assert.equal(still.length, (stop ? 1 : 0) + (late > 0 ? 1 : 0), `${label} 只有停靠（與晚進場）時不動`);
    if (late > 0) assert.ok(Math.abs(still[0][1].t - late) < 1e-9, `${label} 晚 ${late} 秒進場`);
    if (!stop) {
      // 不足 10 秒時，起終點各往外推一半多出的路程
      const pad = (SPEED * duration - (width + 50 + (buddy ? 30 : 0))) / 2;
      assert.ok(Math.abs(runner[0].x - (-42 - pad)) < 1e-6 && Math.abs(runner.at(-1).x - (width + 8 + (buddy ? 30 : 0) + pad)) < 1e-6, `${label} 起終點`);
    }
  }
  if (buddy) {
    assert.ok(tracks.buddy.at(-1).x >= width, `${label} 陪跑要跑出畫面`);
    for (const t of [0.15, 0.45, 0.75].map((k) => k * duration)) assert.ok(Math.abs(P.xAt(runner, t) - P.xAt(tracks.buddy, t) - 30) < 1e-6, `${label} 陪跑在後面 30px`);
    assert.ok(['dusk', 'night', 'dawn'].includes(tone), `${label} 陪跑只在黃昏、夜晚、破曉`);
    assert.notEqual(event, 'aid', `${label} 補給圈不陪跑`);
  }
  if (event === 'train') assert.ok(['sunset', 'dusk'].includes(tone), `${label} 火車只在山景`);
  if (event === 'train') {
    const [from, to] = tracks.train;
    const seconds = Math.min((width + 16 + 900 * (height / 720)) / trainSpeed(width), duration);
    assert.ok(tracks.train.length === 2 && from.ease === 'linear', `${label} 火車等速`);
    assert.ok(Math.abs(to.t - from.t - seconds) < 1e-9, `${label} 火車 ${to.t - from.t} 秒，應為 ${seconds}`);
    assert.ok(Math.abs(from.x - (width + 8)) < 1e-9 && Math.abs(to.x - (-900 * (height / 720) - 8)) < 1e-9, `${label} 火車起訖`);
    assert.ok(from.x >= width && to.x + 900 * (height / 720) <= 0, `${label} 火車完整進出`);
  }
  for (const [name, seconds, size] of [['car', 7, carW(width)], ['dog', dogSeconds(width), 34]]) {
    const track = tracks[name];
    if (!track) continue;
    assert.ok(Math.abs(track.at(-1).t - track[0].t - seconds) < 1e-9, `${label} ${name} ${seconds} 秒通過`);
    assert.ok(track[0].x + size <= 0 && track.at(-1).x >= width, `${label} ${name} 完整進出`);
    assert.ok(track.length === 2 && track[0].ease === 'linear', `${label} ${name} 等速`);
  }
  if (rain) {
    assert.ok(!stop, `${label} 下雨不停`);
    assert.notEqual(event, 'aid', `${label} 下雨不補給`);
  }
  if (!rain && !reduced && tone === 'day') assert.ok(stop, `${label} 白天每圈停`);
  if (tone !== 'day') assert.equal(Boolean(stop), event === 'aid', `${label} 其他時段只有補給圈停`);
  if (stop) {
    assert.ok(['drink', 'photo'].includes(stop.kind), label);
    // 停住的期間跑者不動，且整個在畫面內
    assert.ok(Math.abs(P.xAt(runner, stop.from) - stopX) < 1e-6 && Math.abs(P.xAt(runner, stop.to) - stopX) < 1e-6, `${label} 停住`);
    assert.ok(stopX >= 4 - 1e-9 && stopX + 42 <= width + EPS, `${label} 停在畫面內 ${stopX}`);
  }
  if (event === 'aid') {
    assert.equal(stop.kind, 'drink', `${label} 補給圈喝水`);
    assert.ok(carX + carW(width) <= blocksLeft(width, height) - 6 + EPS, `${label} 車壓到消波塊 ${carX}`);
    const pct = width >= 560 ? 0.62 : 0.58;
    const base = Math.min(pct * width - carW(width) / 2, blocksLeft(width, height) - 6 - carW(width));
    assert.ok(carX <= base + EPS && carX >= base - 0.08 * width - EPS, `${label} 停靠位置 ${carX}，基準 ${base}`);
    assert.ok(carX >= Math.min(80, base) - EPS, `${label} 下限 ${carX}`);
    assert.equal(stopX, Math.max(4, carX - 62), `${label} 跑者位置`);
    assert.ok(Math.abs(P.xAt(tracks.crew, 7 + d) - (carX - 28)) < 1e-6 && carX - 28 >= 0, `${label} 隊友位置`);
    const aid = tracks.aidCar;
    const close = (got, expected) => got.length === expected.length && got.every((v, i) => Math.abs(v - expected[i]) < 1e-9);
    assert.ok(close(aid.map((k) => k.t), [0, 2.5 + d, 2.95 + d, 12.2 + d, 12.55 + d, 15.2 + d]), `${label} 車的時刻（延後 ${d}）${aid.map((k) => k.t)}`);
    for (const t of [2.95, 7, 12.2]) assert.ok(Math.abs(P.xAt(aid, t + d) - carX) < 1e-6, `${label} 車 ${t}+${d} 秒要停著`);
    assert.ok(P.xAt(aid, 2.5 + d) < carX && P.xAt(aid, 12.6 + d) > carX, `${label} 車 2.95 前進站、12.2 後開走`);
    assert.ok(aid[0].x + carW(width) <= 0 && Math.abs(aid.at(-1).t - 15.2 - d) < 1e-9 && aid.at(-1).x >= width, `${label} 車 15.2+${d} 秒離場`);
    assert.ok(close(lap.opacity.crew.flatMap((k) => [k.t, k.opacity]), [0, 0, 4 + d, 1, 11.6 + d, 0, duration, 0]), `${label} 隊友出現 4+${d} 秒、消失 11.6+${d} 秒`);
    assert.ok(close([stop.from, stop.to], [6.9 + d, 10.9 + d]), `${label} 跑者 6.9+${d} 到、10.9+${d} 走：${stop.from}, ${stop.to}`);
    assert.ok(close(says.filter((v) => v.who === 'aidCar').map((v) => v.at), [7.2 + d]), `${label} 遞水喊話時刻`);
  }
  if (chase) {
    assert.equal(tone, 'sunrise', `${label} 追太陽只在日出`);
    assert.ok(!['car', 'dog'].includes(event) || input.force, `${label} 追太陽那圈不排車與狗`);
    assert.ok(Math.abs(P.xAt(runner, chase.at) + 19 - input.sunX) < 1e-6, `${label} 追到的時刻`);
  }
  // 喊話：時間遞增、講話的當下人車都在框內
  const size = { runner: 38, car: carW(width), aidCar: carW(width), dog: 34 };
  for (let i = 0; i < says.length; i += 1) {
    const { who, at } = says[i];
    assert.ok(Number.isFinite(at) && at >= 0 && at <= duration, `${label} ${who} 喊話時刻 ${at}`);
    if (i) assert.ok(at >= says[i - 1].at, `${label} 喊話順序`);
    if (who === 'runner' && says[i].kind !== 'caught') continue; // 回話另行檢查
    const x = P.xAt(tracks[who], at);
    assert.ok(x >= -EPS && x + size[who] <= width + EPS, `${label} ${who} 喊話時在框外 x=${x}`);
  }
  for (const name of ['car', 'dog']) {
    if (event !== name) continue;
    const call = says.find((s) => s.who === name);
    const reply = says.find((s) => s.kind === `${name}Reply`);
    assert.ok(Math.abs(reply.at - call.at - 1.1) < 1e-9, `${label} 1.1 秒後回話`);
    assert.ok(Math.abs(P.xAt(tracks[name], call.at) + size[name] / 2 - (P.xAt(runner, call.at) + 19)) < 1e-6, `${label} 相遇時才喊`);
    for (const t of [call.at, reply.at]) {
      const x = P.xAt(runner, t);
      assert.ok(x >= -EPS && x + 38 <= width + EPS, `${label} 跑者回話時在框外`);
    }
  }
}

test('固定亂數連續跑上萬圈：寬 288–960、六時段、晴雨，都符合規格的不變量', () => {
  const random = seeded(20270410);
  const seen = new Map();
  let laps = 0;
  for (const tone of TONES) {
    for (const width of WIDTHS) {
      for (const height of HEIGHTS) {
        for (const rain of [false, true]) {
          let state; let now = 0;
          for (let i = 0; i < 30; i += 1) {
            const input = { now, tone, width, height, rain, sunX: width * 0.62, random, state };
            const lap = P.planLap(input);
            checkLap(lap, input, `${tone} ${width}x${height} 雨=${rain} 第${i}圈`);
            if (i === 0) assert.equal(lap.event, 'car', `${tone} ${width}x${height} 第一圈固定是路過車`);
            seen.set(`${tone}/${lap.event}`, (seen.get(`${tone}/${lap.event}`) || 0) + 1);
            state = lap.state; now += lap.duration; laps += 1;
          }
        }
      }
    }
  }
  assert.ok(laps > 10000, `圈數 ${laps}`);
  for (const tone of TONES) for (const event of ['none', 'car', 'aid', 'dog']) assert.ok(seen.get(`${tone}/${event}`), `${tone} 從沒出現 ${event}`);
  for (const tone of ['sunset', 'dusk']) assert.ok(seen.get(`${tone}/train`), `${tone} 從沒出現火車`);
});

test('寬度改變：同一份抽籤結果重算後仍符合不變量', () => {
  const random = seeded(7);
  for (let i = 0; i < 3000; i += 1) {
    const tone = TONES[i % 6];
    const before = { now: 500, tone, width: 960, height: 360, sunX: 595, random };
    const { draw } = P.drawLap(before);
    const width = WIDTHS[Math.floor(random() * WIDTHS.length)];
    const geo = { width, height: 340, sunX: width * 0.62 };
    const lap = P.layoutLap(draw, geo);
    checkLap(lap, { ...geo, tone, reduced: false, rain: false }, `${tone} 960→${width} #${i}`);
  }
});

test('各項機率與間隔：補給 1/3、陪跑 0.3、追太陽 0.6、喝水拍照各半；車狗火車的最短間隔', () => {
  const random = seeded(99);
  const run = (tone, count) => {
    let state; let now = 0; const out = [];
    for (let i = 0; i < count; i += 1) {
      const lap = P.planLap({ now, tone, width: 390, height: 360, sunX: 242, random, state });
      out.push({ ...lap, now });
      state = lap.state; now += lap.duration;
    }
    return out.slice(1);
  };
  const ratio = (list, pick) => list.filter(pick).length / list.length;
  const near = (value, expected, label) => assert.ok(Math.abs(value - expected) < 0.03, `${label}：${value.toFixed(3)} 應約 ${expected.toFixed(3)}`);
  const day = run('day', 12000);
  near(ratio(day, (l) => l.event === 'aid'), 1 / 3, '補給');
  near(ratio(day.filter((l) => l.event !== 'aid'), (l) => l.stop.kind === 'photo'), 0.5, '拍照');
  const night = run('night', 12000);
  near(ratio(night.filter((l) => l.event !== 'aid'), (l) => l.buddy), 0.3, '陪跑');
  near(ratio(run('sunrise', 12000), (l) => l.chase), 0.6, '追太陽');
  for (const [name, min] of [['car', 45], ['dog', 80], ['train', 120]]) {
    const times = run('dusk', 6000).filter((l) => l.event === name).map((l) => l.now);
    assert.ok(times.length > 20, `${name} 出現次數 ${times.length}`);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    assert.ok(Math.min(...gaps) >= min, `${name} 最短間隔 ${Math.min(...gaps)}`);
  }
});

test('示範指定參數：指定的事件與停靠照做，不合條件的不出現', () => {
  const random = seeded(5);
  const lap = (over) => P.planLap({ now: 0, tone: 'day', width: 390, height: 360, random, ...over });
  for (let i = 0; i < 300; i += 1) {
    for (const width of WIDTHS) {
      for (const tone of TONES) {
        for (const event of ['car', 'dog']) {
          const got = lap({ width, tone, force: { event } });
          assert.equal(got.event, event, `${width} ${tone} 指定 ${event}`);
        }
      }
      assert.equal(lap({ width, force: { stop: 'aid' } }).event, 'aid', `${width} stop=aid`);
      assert.equal(lap({ width, force: { stop: 'photo', event: 'none' } }).stop.kind, 'photo');
    }
    assert.equal(lap({ tone: 'dusk', force: { event: 'train' } }).event, 'train');
    assert.notEqual(lap({ tone: 'day', force: { event: 'train' } }).event, 'train', '海邊沒有火車');
    const rainy = lap({ rain: true, force: { stop: 'aid' } });
    assert.ok(rainy.event !== 'aid' && !rainy.stop, '下雨不停');
    const both = lap({ tone: 'night', force: { stop: 'aid', buddy: true } });
    assert.ok(both.event === 'aid' && !both.buddy, '補給與陪跑不同時');
    assert.equal(lap({ tone: 'night', force: { event: 'none', buddy: true } }).buddy, true);
  }
});

test('補給停靠：退讓 0 時停在規格公式的位置；極窄且極高的橫幅不抽補給', () => {
  const zero = () => 0;
  for (const [width, height] of [[288, 340], [358, 368], [430, 360], [560, 357], [960, 357]]) {
    const lap = P.planLap({ now: 0, tone: 'day', width, height, random: zero, force: { stop: 'aid' } });
    const pct = width >= 560 ? 0.62 : 0.58;
    const want = Math.min(pct * width - carW(width) / 2, blocksLeft(width, height) - 6 - carW(width));
    assert.ok(Math.abs(lap.carX - want) < 1e-6, `${width}x${height}：${lap.carX} 應為 ${want}`);
  }
  const random = seeded(3);
  let state; let now = 0;
  for (let i = 0; i < 500; i += 1) {
    const input = { now, tone: 'day', width: 288, height: 620, random, state };
    const lap = P.planLap(input);
    assert.notEqual(lap.event, 'aid');
    checkLap(lap, input, `極窄極高 #${i}`);
    state = lap.state; now += lap.duration;
  }
});

test('減少動態：70 秒慢跑，沒有事件、停靠、陪跑與喊話', () => {
  const random = seeded(11);
  for (const tone of TONES) {
    const lap = P.planLap({ now: 0, tone, width: 390, height: 360, sunX: 242, reduced: true, random, force: { event: 'car', stop: 'aid', buddy: true, chase: true } });
    assert.deepEqual([lap.duration, lap.event, lap.stop, lap.buddy, lap.chase, lap.says.length], [70, 'none', null, false, null, 0], tone);
    assert.deepEqual(Object.keys(lap.tracks), ['runner']);
  }
});

// ── 以下各條依設計第 4 節 ──

/** CSS cubic-bezier(x1,y1,x2,y2) 在時間比例 u 的進度（二分法解參數），不借用實作的公式。 */
function cssBezier(text, u) {
  const [x1, y1, x2, y2] = text.match(/cubic-bezier\(([^)]+)\)/)[1].split(',').map(Number);
  const at = (s, a, b) => 3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  let low = 0; let high = 1;
  for (let i = 0; i < 60; i += 1) { const mid = (low + high) / 2; if (at(mid, x1, x2) < u) low = mid; else high = mid; }
  return at(low, y1, y2);
}

test('車、狗、火車都到期時取最逾期的那一個', () => {
  for (const order of [['car', 'dog', 'train'], ['car', 'train', 'dog'], ['dog', 'car', 'train'], ['dog', 'train', 'car'], ['train', 'car', 'dog'], ['train', 'dog', 'car']]) {
    const state = { laps: 5 };
    order.forEach((name, i) => { state[name] = 10 + i * 20; }); // 排在前面的逾期最久
    // 下雨不抽補給
    const lap = P.planLap({ now: 500, tone: 'dusk', width: 390, height: 360, rain: true, random: seeded(1), state });
    assert.equal(lap.event, order[0], order.join(' > '));
  }
});

test('開頁指定了某事件幾秒後到期：第一圈不再固定是路過車', () => {
  for (const name of ['dog', 'train']) {
    const random = seeded(2);
    const state = P.initialState(0, random, { [name]: 0 });
    assert.equal(P.planLap({ now: 0, tone: 'dusk', width: 390, height: 360, rain: true, random, state }).event, name);
  }
  const random = seeded(2);
  const plain = P.planLap({ now: 0, tone: 'dusk', width: 390, height: 360, rain: true, random, state: P.initialState(0, random) });
  assert.equal(plain.event, 'car', '沒指定時第一圈是路過車');
});

test('減速與加速段的位置和交給瀏覽器的 CSS 緩動一致', () => {
  for (const [ease, formula] of [['out', (u) => u * (2 - u)], ['in', (u) => u * u]]) {
    const track = [{ t: 0, x: 0, ease: P.EASE[ease] }, { t: 2, x: 100, ease: P.EASE.linear }];
    for (const u of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      assert.ok(Math.abs(P.xAt(track, u * 2) - 100 * formula(u)) < 1e-6, `${ease} u=${u}`);
      assert.ok(Math.abs(100 * cssBezier(P.EASE[ease], u) - P.xAt(track, u * 2)) < 0.01, `${ease} u=${u} 與 CSS 不一致`);
    }
  }
});

test('進站前後速度接得上：開始減速、停住、起步、恢復等速都沒有突然變速', () => {
  const speed = (track, t, side) => (side * (P.xAt(track, t + side * 1e-4) - P.xAt(track, t))) / 1e-4;
  for (const width of [288, 390, 736, 960]) {
    for (const force of [{ stop: 'aid' }, { stop: 'drink', event: 'none' }]) {
      const lap = P.planLap({ now: 0, tone: 'day', width, height: 357, random: seeded(width), force });
      const { from, to } = lap.stop;
      const cases = [['runner', [from - 0.4, from, to, to + 0.4]]];
      const d = lap.event === 'aid' ? aidDelay(width, lap.stopX) : 0;
      if (lap.event === 'aid') cases.push(['aidCar', [2.5 + d, 2.95 + d, 12.2 + d, 12.55 + d]]);
      if (!isPhone(width)) assert.deepEqual([from, to], [6.9, 10.9], `${width} 桌機停靠時刻`);
      for (const [name, times] of cases) {
        for (const t of times) {
          const before = speed(lap.tracks[name], t, -1);
          const after = speed(lap.tracks[name], t, 1);
          assert.ok(Math.abs(before - after) < 0.5, `${width} ${name} ${t} 秒：${before.toFixed(1)} → ${after.toFixed(1)} px/s`);
        }
      }
    }
  }
});

test('路過車與狗的相遇時刻有隨機性', () => {
  for (const event of ['car', 'dog']) {
    const random = seeded(13);
    const starts = Array.from({ length: 200 }, () => P.planLap({ now: 0, tone: 'night', width: 390, height: 360, rain: true, random, force: { event } }).tracks[event][0].t);
    const distinct = new Set(starts.map((t) => t.toFixed(1))).size;
    assert.ok(distinct > 20, `${event} 只有 ${distinct} 種出發時間`);
    assert.ok(Math.max(...starts) - Math.min(...starts) > 3, `${event} 出發時間範圍太窄`);
  }
});

test('沒有理想時刻（回話時車已開出去一些）時，車照樣經過並相遇', () => {
  // 寬 96：車 72px，1.1 秒後一定已經超出右緣，只剩「回話時車開出去一些」的時刻
  const random = seeded(17);
  for (let i = 0; i < 50; i += 1) {
    const lap = P.planLap({ now: 0, tone: 'night', width: 96, height: 100, rain: true, random, force: { event: 'car' } });
    assert.equal(lap.event, 'car', `第 ${i} 圈沒有車`);
    const at = lap.says.find((s) => s.who === 'car').at;
    const car = P.xAt(lap.tracks.car, at);
    assert.ok(Math.abs(car + 36 - P.xAt(lap.tracks.runner, at) - 19) < 1e-6 && car >= -EPS && car + 72 <= 96 + EPS, `相遇位置 ${car}`);
  }
});

test('拍照閃兩下，喝水不閃', () => {
  for (const width of [288, 390, 960]) {
    const lap = (stop) => P.planLap({ now: 0, tone: 'day', width, height: 357, random: seeded(3), force: { stop, event: 'none' } }).stop;
    const photo = lap('photo');
    assert.equal(photo.flashes.length, 2);
    assert.ok(photo.flashes[0] >= photo.from && photo.flashes[1] > photo.flashes[0] && photo.flashes[1] <= photo.to, `${photo.flashes}`);
    assert.deepEqual(lap('drink').flashes, []);
  }
});

test('改寬度 358→380→700→358：原出發時間仍合規就不變；改回原寬度，軌跡相同', () => {
  for (const [event, secondsAt] of [['car', () => 7], ['dog', dogSeconds]]) {
    const random = seeded(23);
    let legal = 0;
    for (let i = 0; i < 300; i += 1) {
      const tone = TONES[i % 6];
      const geo = (width) => ({ width, height: 357, sunX: width * 0.62 });
      const lap = P.planLap({ now: 0, tone, ...geo(358), rain: true, random, force: { event } });
      const departure = lap.draw.passStart;
      assert.equal(departure, lap.tracks[event][0].t, `${event} #${i} 抽籤記下的出發時間`);
      for (const width of [380, 700, 358]) {
        const next = P.layoutLap(lap.draw, geo(width));
        assert.equal(next.event, event, `${event} #${i} 寬 ${width} 車狗不見了`);
        checkLap(next, { ...geo(width), tone, rain: true, reduced: false }, `${event} #${i} →${width}`);
        // 以「原出發時間」在新寬度是否合規：相遇、回話時跑者與車狗都整個在畫面內
        const size = event === 'dog' ? 34 : carW(width);
        const seconds = secondsAt(width);
        const track = [{ t: departure, x: -size - 6, ease: 'linear' }, { t: departure + seconds, x: width + 6, ease: 'linear' }];
        const at = P.meetAt(track, next.tracks.runner, size / 2, 19);
        const inside = (tr, t, w) => P.xAt(tr, t) >= 0 && P.xAt(tr, t) + w <= width;
        const ok = at !== null && departure >= 0 && departure + seconds <= next.duration
          && [at, at + 1.1].every((t) => inside(next.tracks.runner, t, 38) && inside(track, t, size));
        if (ok) { legal += 1; assert.equal(next.tracks[event][0].t, departure, `${event} #${i} 寬 ${width} 原時刻仍合規卻被改掉`); }
      }
      assert.deepEqual(P.layoutLap(lap.draw, geo(358)).tracks, lap.tracks, `${event} #${i} 改回原寬度`);
    }
    assert.ok(legal > 300, `${event} 合規的情況只有 ${legal} 次，檢查不夠`);
  }
});

test('手機圈長：390 寬不停約 12 秒；不足 10 秒墊到 10 秒、速度不變；補給遠近兩種對齊；560 起回到 22／26 秒', () => {
  const lap = (width, force, random = () => 0.5) => P.planLap({ now: 0, tone: 'night', width, height: 357, random, force });
  const none = { event: 'none', buddy: false };
  assert.ok(Math.abs(lap(358, none).duration - 408 / 34) < 1e-9);
  assert.ok(Math.abs(lap(358, { ...none, buddy: true }).duration - 438 / 34) < 1e-9);
  for (const width of [100, 200, 288, 289]) assert.equal(lap(width, none).duration, 10, `${width} 下限`);
  assert.ok(Math.abs(lap(291, none).duration - 341 / 34) < 1e-9);
  assert.ok(Math.abs(lap(559, none).duration - 609 / 34) < 1e-9);
  assert.equal(lap(560, none).duration, 22);
  assert.equal(lap(560, { stop: 'drink', event: 'none' }).duration, 26);
  // 窄：跑者太早到，晚進場、車照原時刻；寬：跑者趕不到，車與隊友一起延後
  const early = lap(288, { stop: 'aid' });
  const late = lap(559, { stop: 'aid' });
  assert.ok((early.stopX + 42) / 34 < 6.7 && early.tracks.runner[1].x === -42 && Math.abs(early.stop.from - 6.9) < 1e-9);
  assert.ok((late.stopX + 42) / 34 > 6.7 && late.stop.from > 6.9 + 0.5);
  checkLap(early, { width: 288, height: 357, tone: 'night' }, '288 補給');
  checkLap(late, { width: 559, height: 357, tone: 'night' }, '559 補給');
});

test('手機的狗與車：各寬度出發時間仍有足夠的隨機範圍', () => {
  for (const event of ['car', 'dog']) {
    // 規格沒有給秒數；門檻 2 秒、20 種是本測試自訂的下限（改短圈長前約 8 秒）
    for (const width of [320, 358, 430, 559]) {
      const random = seeded(width);
      const starts = Array.from({ length: 200 }, () => P.planLap({ now: 0, tone: 'night', width, height: 357, rain: true, random, force: { event } }).tracks[event][0].t);
      const distinct = new Set(starts.map((t) => t.toFixed(1))).size;
      assert.ok(distinct > 20 && Math.max(...starts) - Math.min(...starts) > 2, `${event} ${width}：${distinct} 種、範圍 ${(Math.max(...starts) - Math.min(...starts)).toFixed(1)} 秒`);
    }
  }
});

// ── 重排（手機轉向）時逐階段銜接 ──
const WIDE = { width: 812, height: 357, desktop: true, sunX: 600 };
const NARROW = { width: 358, height: 368, desktop: false, sunX: 250 };
const phaseOf = (lap, t) => (!lap.stop ? 'run' : t < lap.stop.from ? 'before' : t <= lap.stop.to ? 'during' : 'after');
/** 跑者在這一段路程裡走了幾成：整圈，或停靠點前後各一段。 */
function progress(lap, t, phase) {
  const r = lap.tracks.runner;
  const x = P.xAt(r, t);
  const [from, to] = [r[0].x, r.at(-1).x];
  if (phase === 'run') return (x - from) / (to - from);
  if (phase === 'before') return (x - from) / (lap.stopX - from);
  if (phase === 'during') return (x - lap.stopX) / (to - from);
  return (x - lap.stopX) / (to - lap.stopX);
}
/**
 * 容許的相對位置誤差。不停的圈兩邊都是等速，按時間比例就等於走過的比例，應該一致。
 * 停靠圈三段各按時間比例：停靠前桌機的煞車段佔時間與路程的比例和手機略有出入（4% 內）；
 * 停靠後桌機的圈在跑者出畫面後還有約 2 秒空檔、手機沒有（14% 內）。補給圈另有車離場要對齊（20% 內）。
 */
const CARRY = [
  ['一般圈', 'night', { event: 'none', buddy: false }, { run: 0.001 }],
  ['陪跑', 'night', { event: 'none', buddy: true }, { run: 0.001 }],
  ['追太陽', 'sunrise', { event: 'none', chase: true }, { run: 0.001 }],
  ['停靠', 'day', { event: 'none', stop: 'drink' }, { before: 0.04, during: 1e-6, after: 0.14 }],
  ['有車', 'night', { event: 'car', buddy: false }, { run: 0.001 }],
  ['有狗', 'night', { event: 'dog', buddy: false }, { run: 0.001 }],
  ['有火車', 'dusk', { event: 'train', buddy: false }, { run: 0.001 }],
  ['停靠＋車', 'day', { event: 'car', stop: 'drink' }, { before: 0.04, during: 1e-6, after: 0.14 }],
  ['停靠＋狗', 'day', { event: 'dog', stop: 'photo' }, { before: 0.04, during: 1e-6, after: 0.14 }],
  ['補給（停靠中與之後）', 'day', { stop: 'aid' }, { during: 1e-6, after: 0.2 }], // 停靠前轉向是已知例外：手機版刻意晚進場
];
/** 和場景一樣：圈長或停靠時刻變了才取消路過的事件重排，否則原樣沿用同一份抽籤。 */
function eachCarry(force, tone, run) {
  const random = seeded(31);
  for (let i = 0; i < 100; i += 1) {
    for (const [dir, a, b] of [['812→358', WIDE, NARROW], ['358→812', NARROW, WIDE]]) {
      const { draw } = P.drawLap({ now: 0, tone, ...a, random, force, state: { laps: 3, car: 1e9, dog: 1e9, train: 1e9 } });
      const old = P.layoutLap(draw, a);
      let next = P.layoutLap(draw, b);
      assert.equal(P.sameTiming(old, next), false, '手機與桌機的圈長或停靠時刻一定不同');
      next = P.layoutLap(P.dropPassing(draw), b);
      // 路過的車、狗、火車、追太陽與它們的喊話都取消；補給、停靠、陪跑照舊
      assert.deepEqual(Object.keys(next.tracks).filter((k) => ['car', 'dog', 'train'].includes(k)), [], `${dir} #${i}`);
      assert.equal(next.chase, null, `${dir} #${i} 追太陽`);
      assert.deepEqual(next.says.map((v) => v.kind).filter((k) => k !== 'aid'), [], `${dir} #${i} 喊話`);
      assert.deepEqual([next.event === 'aid', Boolean(next.stop), Boolean(next.buddy)], [old.event === 'aid', Boolean(old.stop), Boolean(old.buddy)], `${dir} #${i} 補給、停靠、陪跑`);
      run(old, next, `${dir} #${i}`);
    }
  }
}
for (const [name, tone, force, allow] of CARRY) {
  test(`carryOver ${name}：停留前中後不互換、喊過的不重播、走掉的車不再來、不提早結束`, () => {
    eachCarry(force, tone, (old, next, label) => {
      let last = 0;
      for (let t = 0; t < old.duration; t += 0.05) {
        const u = P.carryOver(old, next, t);
        const at = `${label} t=${t.toFixed(2)}→${u.toFixed(2)}`;
        assert.ok(u >= last - 1e-9, `${at} 倒退`);
        assert.ok(u < next.duration, `${at} 提早結束這一圈`);
        last = u;
        // 恰好落在時刻上的不算
        const side = (x, mark) => (Math.abs(x - mark) < 1e-6 ? 0 : Math.sign(x - mark));
        const same = (a, b, what) => { if (a !== undefined && b !== undefined && side(t, a)) assert.equal(side(u, b), side(t, a), `${at} ${what}`); };
        same(old.stop?.from, next.stop?.from, '停靠開始');
        same(old.stop?.to, next.stop?.to, '停靠結束');
        for (const say of old.says) {
          const other = next.says.find((v) => v.kind === say.kind);
          const long = say.kind === 'aid' ? P.SAY.aid : P.SAY.other;
          same(say.at, other?.at, `喊話 ${say.kind} 開始`);
          same(say.at + long, other && other.at + long, `喊話 ${say.kind} 結束`);
        }
        for (const car of ['car', 'dog', 'aidCar']) same(old.tracks[car]?.at(-1).t, next.tracks[car]?.at(-1).t, `${car} 走掉`);
      }
    });
  });
  test(`carryOver ${name}：跑者相對位置連續`, () => {
    const worst = {};
    eachCarry(force, tone, (old, next, label) => {
      for (let t = 0; t < old.duration; t += 0.05) {
        const phase = phaseOf(old, t);
        if (!(phase in allow)) continue;
        const u = P.carryOver(old, next, t);
        const off = Math.abs(progress(old, t, phase) - progress(next, u, phase));
        if (off > (worst[phase]?.off ?? allow[phase])) worst[phase] = { off: Number(off.toFixed(3)), where: `${label} t=${t.toFixed(2)}→${u.toFixed(2)}` };
      }
    });
    assert.deepEqual(worst, {});
  });
}

test('dropPassing 只取消路過的事件與追太陽，抽籤的其他內容不動、原物件不改', () => {
  for (const event of ['none', 'car', 'aid', 'dog', 'train']) {
    const draw = { tone: 'dusk', event, chase: true, buddy: true, stopKind: 'drink', stopAt: 0.3, retreat: 0.4, meet: 0.5, trainAt: 0.6, passStart: 3, reduced: false };
    const copy = { ...draw };
    assert.deepEqual(P.dropPassing(draw), { ...copy, event: event === 'aid' ? 'aid' : 'none', chase: false });
    assert.deepEqual(draw, copy);
  }
});

test('時刻沒變（桌機拉寬）就原樣沿用：sameTiming、carryOver 不動時間', () => {
  for (const [force, tone] of [[{ event: 'car' }, 'night'], [{ event: 'dog', stop: 'drink' }, 'day'], [{ stop: 'aid' }, 'day'], [{ event: 'train' }, 'dusk']]) {
    const { draw } = P.drawLap({ now: 0, tone, width: 960, height: 357, desktop: true, random: seeded(4), force, state: { laps: 3, car: 1e9, dog: 1e9, train: 1e9 } });
    const a = P.layoutLap(draw, { width: 960, height: 357, desktop: true });
    for (const width of [592, 700, 812]) {
      const b = P.layoutLap(draw, { width, height: 357, desktop: true });
      assert.equal(P.sameTiming(a, b), true, `${tone} ${width}`);
      for (const t of [0, 3.3, 9, a.duration]) assert.equal(P.carryOver(a, b, t), t);
    }
    assert.equal(P.sameTiming(a, P.layoutLap(draw, { width: 358, height: 368, desktop: false })), false);
  }
});

// ── 火車 ──
test('火車速度是同寬度路過汽車的 2 倍（手機）、1.8 倍（桌機）；出發時間仍隨機；比一圈長時不超過圈長', () => {
  const speed = (track) => (track.at(-1).x - track[0].x) / (track.at(-1).t - track[0].t);
  for (const width of [288, 358, 559, 560, 812, 1248]) {
    const height = 357;
    const car = P.planLap({ now: 0, tone: 'dusk', width, height, random: seeded(1), force: { event: 'car' } });
    const random = seeded(2);
    const starts = [];
    for (let i = 0; i < 100; i += 1) {
      const lap = P.planLap({ now: 0, tone: 'dusk', width, height, random, force: { event: 'train', buddy: false } });
      assert.ok(Math.abs(-speed(lap.tracks.train) / speed(car.tracks.car) - (isPhone(width) ? 2 : 1.8)) < 1e-9, `${width}：${-speed(lap.tracks.train)} vs ${speed(car.tracks.car)}`);
      assert.ok(lap.tracks.train[0].t >= 0 && lap.tracks.train.at(-1).t <= lap.duration + 1e-9);
      starts.push(lap.tracks.train[0].t);
    }
    // 出發時間可落在 0 到（圈長 − 通過秒數）之間，要真的用到大部分範圍
    const room = P.planLap({ now: 0, tone: 'dusk', width, height, random: seeded(4), force: { event: 'train', buddy: false } }).duration
      - (width + 16 + 900 * (height / 720)) / trainSpeed(width);
    assert.ok(new Set(starts.map((t) => t.toFixed(2))).size > 80 && Math.max(...starts) - Math.min(...starts) > 0.9 * room && room > 2, `${width} 出發時間：可用 ${room}、實際 ${Math.max(...starts) - Math.min(...starts)}`);
  }
  // 極高的橫幅火車很長：秒數以圈長為上限
  const long = P.planLap({ now: 0, tone: 'dusk', width: 288, height: 4000, random: seeded(3), force: { event: 'train', buddy: false } });
  assert.ok((288 + 16 + 5000) / trainSpeed(288) > long.duration);
  assert.deepEqual(long.tracks.train.map((k) => k.t), [0, long.duration]);
});

// ── 浪花 ──
const AREAS = [{ width: 288, height: 340 }, { width: 358, height: 368 }, { width: 812, height: 357 }, { width: 1248, height: 357 }];
/** 跑一段很長的時間，收下每一道浪。step 是取樣間隔。 */
function surfRun(geo, seed, seconds = 600, step = 0.25) {
  const area = P.surfArea(geo);
  const state = P.surfState(0);
  const random = P.seededRandom(seed);
  const waves = Array.from({ length: area.lanes }, () => []);
  for (let time = 0; time <= seconds; time += step) {
    const before = [...state.lanes];
    const changed = P.stepSurf(state, time, area, random);
    for (let i = 0; i < area.lanes; i += 1) {
      if (!changed.includes(i)) { assert.equal(state.lanes[i], before[i], `第 ${i} 道沒列在變動裡卻換了`); continue; }
      // 看得見的時候不換：上一道整個播完才換，下一道不早於上一道結束
      if (before[i]) {
        assert.ok(before[i].at + before[i].t <= time + 1e-9, `第 ${i} 道還在播就被換掉`);
        assert.ok(state.lanes[i].at >= before[i].at + before[i].t - 1e-9, `第 ${i} 道兩次重疊`);
      }
      waves[i].push(state.lanes[i]);
    }
  }
  return { area, state, waves };
}
const hit = (wave) => wave.at + wave.t * P.SURF_HIT;

test('浪花：道數手機 5、桌機 8；同一種子結果只和時間有關，不同種子不同；不用 Math.random', () => {
  assert.deepEqual(AREAS.map((g) => P.surfArea(g).lanes), [5, 5, 8, 8]);
  const real = Math.random;
  Math.random = () => { throw new Error('浪花用了 Math.random'); };
  try {
    for (const geo of AREAS) {
      const fine = surfRun(geo, 9, 120, 0.05);
      const once = P.surfState(0);
      P.stepSurf(once, 120, fine.area, P.seededRandom(9));
      assert.deepEqual(once.lanes, fine.state.lanes, `${geo.width} 一步走到和逐格走到不一樣`);
      assert.notDeepEqual(surfRun(geo, 10, 120).state.lanes, fine.state.lanes);
    }
  } finally { Math.random = real; }
});

test('浪花：長時間沒有固定的週期與位置；前排晚後排 0.32–0.62 秒；撞點在消波塊五處且連續兩次不同', () => {
  assert.equal(P.SURF_POINTS.length, 5);
  for (const geo of AREAS) {
    const points = new Set();
    for (let seed = 1; seed <= 20; seed += 1) {
      const { area, waves } = surfRun(geo, seed);
      waves.forEach((list, lane) => {
        assert.ok(list.length > 30, `第 ${lane} 道只來 ${list.length} 次`);
        const distinct = (pick) => new Set(list.map(pick)).size / list.length;
        assert.ok(distinct((w) => w.x.toFixed(1)) > 0.6, `第 ${lane} 道位置重複`);
        assert.ok(distinct((w) => w.t.toFixed(6)) > 0.99, `第 ${lane} 道長度重複`);
        const gaps = list.slice(1).map((w, i) => w.at - list[i].at - list[i].t);
        assert.ok(new Set(gaps.map((g) => g.toFixed(2))).size > gaps.length * 0.5 && Math.max(...gaps) - Math.min(...gaps) > 3, `第 ${lane} 道間隔固定`);
        assert.ok(new Set(list.map((w) => w.flip)).size === 2 || (lane < 2), `第 ${lane} 道方向不變`);
      });
      const rocks = [...waves[0], ...waves[1]].sort((a, b) => hit(a) - hit(b));
      rocks.forEach((w, i) => {
        points.add(w.point);
        assert.ok(Math.abs(w.x - P.SURF_POINTS[w.point].x) <= 5, '撞點位置');
        if (i) assert.notEqual(w.point, rocks[i - 1].point, `種子 ${seed}：連續兩次撞同一點（${hit(w).toFixed(1)} 秒）`);
        const lag = w.front.at - w.at;
        assert.ok(lag >= 0.32 - 1e-9 && lag <= 0.62 + 1e-9, `前排晚 ${lag}`);
      });
      for (const wave of waves.slice(2).flat()) {
        assert.equal(wave.front, undefined, '沿岸的浪沒有前排');
        assert.ok(wave.x <= -85 || wave.x >= 265, `沿岸浪跑到消波塊上 ${wave.x}`);
        assert.ok(wave.x >= area.left - 41 && wave.x <= Math.max(area.right + 41, -85), `沿岸浪在畫面外 ${wave.x}`);
      }
    }
    assert.equal(points.size, 5);
  }
});

test('浪花：不連續兩次大浪（依濺起的先後）', () => {
  const big = (w) => w.power[1] - (P.SURF_POINTS[w.point].flip ? 0 : 0.2) >= 0.89;
  for (const geo of AREAS) {
    const bad = [];
    let bigs = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const { waves } = surfRun(geo, seed);
      const rocks = [...waves[0], ...waves[1]].sort((a, b) => hit(a) - hit(b));
      rocks.forEach((w, i) => {
        if (!big(w)) return;
        bigs += 1;
        if (i && big(rocks[i - 1])) bad.push(`種子 ${seed}：${hit(rocks[i - 1]).toFixed(1)} 與 ${hit(w).toFixed(1)} 秒`);
      });
    }
    assert.ok(bigs > 200, `大浪太少 ${bigs}`);
    assert.deepEqual(bad.slice(0, 3), [], `${geo.width}：${bad.length} 次`);
  }
});

test('浪花：沿岸同時在場的浪不重疊', () => {
  for (const geo of AREAS) {
    for (let seed = 1; seed <= 20; seed += 1) {
      const shore = surfRun(geo, seed).waves.slice(2).flat().sort((a, b) => a.at - b.at);
      for (let i = 0; i < shore.length; i += 1) {
        for (let j = i + 1; j < shore.length && shore[j].at < shore[i].at + shore[i].t; j += 1) {
          assert.ok(Math.abs(shore[i].x - shore[j].x) >= 125 * (shore[i].size + shore[j].size) - 1e-6, `${geo.width} 種子 ${seed}：${shore[j].at.toFixed(1)} 秒重疊`);
        }
      }
    }
  }
});

test('減少動態的靜止碎浪：片數等於道數，沒有濺起', () => {
  for (const geo of AREAS) {
    const still = P.stillSurf(P.surfArea(geo));
    assert.equal(still.length, P.surfArea(geo).lanes);
    assert.ok(still.every((w) => !w.hit && !w.front?.hit));
  }
});

// ── 海鷗 ──
const FLOCK_GEO = (width) => ({ width, height: 360, boxes: [{ left: width / 2 - 100, right: width / 2 + 100, top: 40, bottom: 200 }], sun: { x: width - 40, y: 60, r: 20 } });

test('海鳥只在日出與白天；抽籤不用 Math.random', () => {
  assert.deepEqual([...P.BIRD_TONES].sort(), ['day', 'sunrise']);
  assert.equal(P.BIRD_MAX, 5);
  const real = Math.random;
  Math.random = () => { throw new Error('海鳥用了 Math.random'); };
  try { P.layoutFlock(P.drawFlock({ width: 358, random: seeded(1), first: true }), FLOCK_GEO(358)); } finally { Math.random = real; }
  assert.deepEqual(P.drawFlock({ width: 358, random: seeded(5) }), P.drawFlock({ width: 358, random: seeded(5) }));
});

test('海鳥：一群 1–5 隻、兩個方向、飛完有空檔；從一側外飛到另一側外，中途等速、不瞬移、不消失', () => {
  for (const width of [288, 358, 812, 1248]) {
    const random = seeded(width);
    const counts = new Set();
    const directions = new Set();
    const gaps = [];
    for (let i = 0; i < 600; i += 1) {
      const draw = P.drawFlock({ width, random });
      const flock = P.layoutFlock(draw, FLOCK_GEO(width));
      counts.add(flock.birds.length);
      directions.add(flock.direction);
      gaps.push(draw.gap);
      assert.ok(flock.birds.length >= 1 && flock.birds.length <= 5);
      assert.ok(draw.gap >= 4 && draw.gap <= 32, `空檔 ${draw.gap}`);
      for (const bird of flock.birds) {
        const { keys, size } = bird;
        const label = `${width} #${i}`;
        const outside = (k, side) => (side < 0 ? k.x + size / 2 < 0 : k.x - size / 2 > width);
        assert.equal(keys[0].t, 0, label);
        assert.equal(keys.at(-1).t, flock.seconds, label);
        assert.ok(outside(keys[0], -flock.direction), `${label} 起點在畫面裡 ${keys[0].x}`);
        assert.ok(outside(keys.at(-1), flock.direction), `${label} 終點在畫面裡 ${keys.at(-1).x}`);
        const speed = (keys.at(-1).x - keys[0].x) / flock.seconds;
        assert.ok(Math.sign(speed) === flock.direction && Math.abs(speed) >= 25 && Math.abs(speed) <= 95, `${label} 速度 ${speed}`);
        for (let k = 1; k < keys.length; k += 1) {
          const [a, b] = [keys[k - 1], keys[k]];
          assert.ok(b.t > a.t, `${label} 時間沒有遞增`);
          assert.ok(Math.abs(b.x - a.x - speed * (b.t - a.t)) < 1e-6, `${label} 水平瞬移`);
          const onScreen = [a, b].some((q) => q.x + size / 2 > 0 && q.x - size / 2 < width);
          if (!onScreen) continue;
          assert.ok(Math.abs(b.y - a.y) <= 60 * (b.t - a.t) + 0.01, `${label} ${b.t.toFixed(2)} 秒上下跳 ${(b.y - a.y).toFixed(1)}px`);
          assert.ok(b.opacity >= 0.18 && b.opacity <= 1, `${label} 不透明度 ${b.opacity}`);
        }
        assert.ok(bird.wings.every((w, k) => w.frame >= 0 && w.frame <= 9 && w.t < flock.seconds && (!k || w.t > bird.wings[k - 1].t)), `${label} 翅膀姿勢`);
      }
    }
    assert.deepEqual([...counts].sort(), [1, 2, 3, 4, 5], `${width} 隻數`);
    assert.equal(directions.size, 2);
    assert.ok(new Set(gaps.map((g) => g.toFixed(1))).size > 80, '空檔不固定');
  }
  const first = P.drawFlock({ width: 358, random: seeded(2), first: true });
  assert.ok(first.lead > 0 && first.lead <= 2 && P.drawFlock({ width: 358, random: seeded(2) }).lead === 0);
});

test('海鳥避太陽：高空群整群共用同一個上下位移，隊形不拆散', () => {
  for (const [width, height] of [[288, 340], [358, 368], [1248, 357]]) {
    const boxes = [{ left: width / 2 - 90, right: width / 2 + 90, top: 40, bottom: 200 }];
    const horizon = height * (1 - 215 / 720);
    const random = seeded(width);
    let shifted = 0;
    let grouped = 0;
    for (let i = 0; i < 3000; i += 1) {
      const draw = P.drawFlock({ width, random });
      if (draw.band !== 'high') continue;
      const sun = { x: width * 0.8, y: 30 + (i % 9) * 12, r: 20 };
      const plain = P.layoutFlock(draw, { width, height, boxes });
      const moved = P.layoutFlock(draw, { width, height, boxes, sun });
      const deltas = [];
      moved.birds.forEach((bird, b) => bird.keys.forEach((key, k) => {
        const [low, high] = [bird.size * 0.4 + 2, horizon - bird.size * 0.3];
        const base = plain.birds[b].keys[k];
        assert.ok(Math.abs(key.x - base.x) < 1e-9, '避讓不改水平位置');
        if ([key.y, base.y].some((y) => y <= low + 1e-9 || y >= high - 1e-9)) return; // 貼到天空邊界的點另計
        deltas.push(key.y - base.y);
      }));
      assert.ok(deltas.every((d) => Math.abs(d - deltas[0]) < 1e-9), `寬 ${width} 第 ${i} 群位移不一致：${Math.min(...deltas)} ~ ${Math.max(...deltas)}`);
      if (Math.abs(deltas[0] ?? 0) > 1) { shifted += 1; if (draw.birds.length > 1) grouped += 1; }
    }
    assert.ok(shifted > 60 && grouped > 30, `寬 ${width} 有避讓的只有 ${shifted}（多隻 ${grouped}），檢查不夠`);
  }
});

test('海鳥低空群不避太陽：直接從日盤前飛過，不會被推進文字行', () => {
  // 日出時實際量到的版面（390、1280 視窗）：文字行的上下緣、太陽位置
  const REAL = [
    { width: 358, height: 368, rows: [[10, 52], [58, 78], [82, 102], [113, 133]], cards: 198, sun: { x: 236, y: 238, r: 24 } },
    { width: 960, height: 357, rows: [[25, 84], [97, 117], [141, 161]], cards: 245, sun: { x: 703, y: 211, r: 32 } },
  ];
  for (const { width, height, rows, cards, sun } of REAL) {
    const boxes = [...rows, [cards - 60, cards]].map(([top, bottom]) => ({ left: width / 2 - 170, right: width / 2 + 170, top, bottom }));
    const random = seeded(width);
    let low = 0;
    let passing = 0;
    for (let i = 0; i < 1500; i += 1) {
      const draw = P.drawFlock({ width, random });
      if (draw.band !== 'low') continue;
      low += 1;
      const flock = P.layoutFlock(draw, { width, height, boxes, sun });
      assert.deepEqual(flock, P.layoutFlock(draw, { width, height, boxes }), `寬 ${width} 第 ${i} 群被太陽推開`);
      if (flock.birds.some((bird) => bird.keys.some((k) => Math.hypot(k.x - sun.x, k.y - sun.y) < sun.r))) passing += 1;
      // 手機的低空帶在文字行下方，一隻都不進去
      if (width < 560) for (const bird of flock.birds) for (const k of bird.keys) assert.ok(rows.every(([top, bottom]) => k.y <= top || k.y >= bottom), `進了文字行 y=${k.y}`);
    }
    assert.ok(low > 500 && passing > low / 2, `寬 ${width}：低空 ${low} 群、飛過日盤 ${passing} 群`);
  }
});

// ── 停靠時的手上東西與轉身 ──
/** [時刻, 開關] 清單在 u 時的值。 */
const stepAt = (steps, first, u) => steps.reduce((on, [t, v]) => (u >= t ? v : on), first ?? 0);

test('遞水：任一刻隊友和跑者手上合起來剛好一個水瓶；隊友先拿、接過、交還', () => {
  const me = P.heldSteps('aid', 'me', 4);
  const crew = P.heldSteps('aid', 'crew');
  for (let u = -3; u <= 5; u += 0.005) {
    assert.equal(stepAt(me.held, me.first.held, u) + stepAt(crew.held, crew.first.held, u), 1, `u=${u.toFixed(3)}`);
    assert.equal(stepAt(me.held, me.first.held, u), u >= P.HAND_OVER.take && u < P.HAND_OVER.give ? 1 : 0, `u=${u.toFixed(3)}`);
  }
  assert.ok(P.HAND_OVER.take > 0 && P.HAND_OVER.give < 4, '換手都在停留的 4 秒內');
  assert.deepEqual([RUNNER_STAY(), me.stowed, me.phone], [4, undefined, undefined]);
});
const RUNNER_STAY = () => P.RUNNER_TIMES.leave - P.RUNNER_TIMES.arrive > 3.999 && P.RUNNER_TIMES.leave - P.RUNNER_TIMES.arrive < 4.001 ? 4 : 0;

test('自己喝水：手上與後腰剛好一個水瓶；拍照只有手機、沒有水瓶', () => {
  const drink = P.heldSteps('drink', 'me', 4);
  for (let u = -0.4; u <= 4.1; u += 0.005) assert.equal(stepAt(drink.held, drink.first.held, u) + stepAt(drink.stowed, drink.first.stowed, u), 1, `u=${u.toFixed(3)}`);
  const photo = P.heldSteps('photo', 'me', 4);
  assert.deepEqual(Object.keys(photo).filter((k) => k !== 'first'), ['phone']);
});

test('轉身：任一刻頭與身體各只有一組圖；翻面只有 -1、1，且藏在正面那一段裡', () => {
  const { first, ...turn } = P.turnSteps();
  let face = -1;
  let flips = 0;
  for (let u = -3; u <= 5; u += 0.005) {
    const on = Object.fromEntries(Object.entries(turn).map(([k, v]) => [k, stepAt(v, first[k], u)]));
    assert.equal(on['head-side'] + on['head-front'], 1, `頭 u=${u.toFixed(3)}`);
    assert.equal(on['side-on'] + on['face-on'], 1, `身體 u=${u.toFixed(3)}`);
    const next = P.crewPose(u).face;
    assert.ok(next === 1 || next === -1, `face=${next}`);
    if (next !== face) { flips += 1; assert.equal(on['face-on'], 1, `翻面時側身還看得到 u=${u.toFixed(3)}`); face = next; }
  }
  assert.deepEqual([flips, face], [1, 1]);
});
