'use strict';
// 首頁橫幅設計第 4、8 節：每圈排程。固定亂數跑大量圈數，驗證規格的不變量。
// 已核可與設計文字不同處：遞水隊友在 carX − 28；極窄且極高的橫幅可以不抽補給；火車 18 秒。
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

function checkLap(lap, input, label) {
  const { width, height, rain, tone, reduced } = input;
  const { tracks, event, buddy, chase, stop, stopX, carX, duration, says } = lap;
  assert.ok(['none', 'car', 'aid', 'dog', 'train'].includes(event), label);
  assert.equal(duration, reduced ? 70 : stop ? 26 : 22, `${label} 圈長`);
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
  if (buddy) {
    assert.ok(tracks.buddy.at(-1).x >= width, `${label} 陪跑要跑出畫面`);
    for (const t of [3, 9, 15]) assert.ok(Math.abs(P.xAt(runner, t) - P.xAt(tracks.buddy, t) - 30) < 1e-6, `${label} 陪跑在後面 30px`);
    assert.ok(['dusk', 'night', 'dawn'].includes(tone), `${label} 陪跑只在黃昏、夜晚、破曉`);
    assert.notEqual(event, 'aid', `${label} 補給圈不陪跑`);
  }
  if (event === 'train') assert.ok(['sunset', 'dusk'].includes(tone), `${label} 火車只在山景`);
  if (event === 'train') {
    const [from, to] = tracks.train;
    assert.ok(Math.abs(to.t - from.t - 18) < 1e-9, `${label} 火車 18 秒`);
    assert.ok(from.x >= width && to.x + 900 * (height / 720) <= 0, `${label} 火車完整進出`);
  }
  for (const [name, seconds, size] of [['car', 7, carW(width)], ['dog', 9, 34]]) {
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
    assert.ok(Math.abs(P.xAt(tracks.crew, 7) - (carX - 28)) < 1e-6 && carX - 28 >= 0, `${label} 隊友位置`);
    const aid = tracks.aidCar;
    for (const t of [2.95, 7, 12.2]) assert.ok(Math.abs(P.xAt(aid, t) - carX) < 1e-6, `${label} 車 ${t} 秒要停著`);
    assert.ok(P.xAt(aid, 2.5) < carX && P.xAt(aid, 12.6) > carX, `${label} 車 2.95 前進站、12.2 後開走`);
    assert.ok(aid[0].x + carW(width) <= 0 && Math.abs(aid.at(-1).t - 15.2) < 1e-9 && aid.at(-1).x >= width, `${label} 車 15.2 秒離場`);
    assert.deepEqual(lap.opacity.crew.map((k) => [k.t, k.opacity]), [[0, 0], [4, 1], [11.6, 0], [duration, 0]], `${label} 隊友出現 4 秒、消失 11.6 秒`);
    assert.deepEqual([stop.from, stop.to], [6.9, 10.9], `${label} 跑者 6.9 到、10.9 走`);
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
      const cases = [['runner', [6.5, 6.9, 10.9, 11.3]]];
      if (lap.event === 'aid') cases.push(['aidCar', [2.5, 2.95, 12.2, 12.55]]);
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
  for (const [event, seconds] of [['car', 7], ['dog', 9]]) {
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
