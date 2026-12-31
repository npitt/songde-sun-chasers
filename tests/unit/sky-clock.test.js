'use strict';
// 首頁橫幅設計第 3、8 節：時間 → 天色、太陽、月亮、示範參數。預期值一律由規格的公式手算。
const { test, before } = require('node:test');
const assert = require('node:assert');

let C;
before(async () => { C = await import('../../docs/js/sky-clock.js'); });

const H = (h, m = 0) => h + m / 60;
const close = (actual, expected, label, eps = 1e-9) => assert.ok(Math.abs(actual - expected) <= eps, `${label}：${actual} 應為 ${expected}`);

test('六段天色的邊界：分界的那一分鐘算下一段', () => {
  const cases = [
    [0, 0, 'night'], [4, 29, 'night'], [4, 30, 'dawn'], [5, 59, 'dawn'], [6, 0, 'sunrise'], [7, 29, 'sunrise'],
    [7, 30, 'day'], [16, 29, 'day'], [16, 30, 'sunset'], [17, 59, 'sunset'], [18, 0, 'dusk'], [19, 29, 'dusk'],
    [19, 30, 'night'], [23, 59, 'night'],
  ];
  for (const [h, m, sky] of cases) assert.equal(C.skyAtHour(H(h, m)).sky, sky, `${h}:${m}`);
});

test('台灣時間：不受執行環境時區影響', () => {
  close(C.taipeiHour(new Date('2026-12-29T17:15:00+08:00')), 17.25, '17:15');
  close(C.taipeiHour(new Date('2026-12-29T16:30:00Z')), 0.5, '跨日');
  assert.equal(C.skyAt(new Date('2026-12-29T04:30:00+08:00')).sky, 'dawn');
});

test('太陽 06 時升起、18 時落下；回傳值帶 hour 與月亮進度', () => {
  assert.equal(C.skyAtHour(H(5, 59), 0.5).body, 'moon');
  assert.equal(C.skyAtHour(6, 0.5).body, 'sun');
  assert.equal(C.skyAtHour(H(17, 59), 0.5).body, 'sun');
  assert.notEqual(C.skyAtHour(18, 0.5).body, 'sun');
  const noon = C.skyAtHour(12, 0.5);
  close(noon.x, 50, '正午 x');
  close(noon.y, 4.2, '正午 y');
  close(noon.size, 4.4, '正午大小');
  assert.equal(noon.hour, 12);
  close(noon.moon, 1.5, '滿月正午在地平線下');
  const nine = C.skyAtHour(9, 0.5);
  close(nine.x, 30, '09:00 x');
  close(nine.y, 0.4 + 3.8 * Math.SQRT1_2, '09:00 y');
  close(C.skyAtHour(21, 0.5).moon, 0.25, '滿月 21:00');
});

test('sunRise、sunSet、dawnAt：0／0.5／1 與範圍外夾住', () => {
  for (const [fn, start, mid, end] of [['sunRise', H(6), H(6, 45), H(7, 30)], ['sunSet', H(16, 30), H(17, 15), H(18)], ['dawnAt', H(4, 30), H(5, 15), H(6)]]) {
    close(C[fn](start), 0, `${fn} 起點`);
    close(C[fn](mid), 0.5, `${fn} 中點`);
    close(C[fn](end), 1, `${fn} 終點`);
    assert.equal(C[fn](start - 1), 0, `${fn} 之前`);
    assert.equal(C[fn](end + 1), 1, `${fn} 之後`);
  }
});

test('四種月相的升落時刻：朔 06–18、上弦 12–00、望 18–06、下弦 00–12', () => {
  for (const [phase, rise, set] of [[0, 6, 18], [0.25, 12, 0], [0.5, 18, 6], [0.75, 0, 12]]) {
    close(C.moonAt(rise, phase), 0, `月相 ${phase} 升起`);
    close(C.moonAt(set, phase), 1, `月相 ${phase} 落下`);
    close(C.moonAt((rise + 6) % 24, phase), 0.5, `月相 ${phase} 中天`);
    assert.ok(C.moonAt((set + 1) % 24, phase) > 1, `月相 ${phase} 落下後超過 1`);
    assert.ok(C.moonAt((rise + 23) % 24, phase) > 1, `月相 ${phase} 升起前超過 1`);
  }
});

test('moonHidden：亮面不到 2%、剛升起（<0.01）或快移出畫面（>0.97）', () => {
  assert.equal(C.moonHidden(0.5, 0), true, '朔');
  assert.equal(C.moonHidden(0.5, 0.04), true, '亮面約 1.6%');
  assert.equal(C.moonHidden(0.5, 0.06), false, '亮面約 3.5%');
  assert.equal(C.moonHidden(0.009, 0.5), true);
  assert.equal(C.moonHidden(0.011, 0.5), false);
  assert.equal(C.moonHidden(0.969, 0.5), false);
  assert.equal(C.moonHidden(0.971, 0.5), true);
});

test('forcedHour：hour 參數、tone 代表時刻、sun 配合日出日落；看不懂回傳 null', () => {
  const at = (query) => C.forcedHour(new URLSearchParams(query));
  close(at('hour=17:15'), 17.25, 'hour=17:15');
  close(at('hour=17'), 17, 'hour=17');
  close(at('hour=17.25'), 17.25, 'hour=17.25');
  close(at('hour=4:30'), 4.5, 'hour=4:30');
  for (const [tone, hour] of [['dawn', H(5, 15)], ['sunrise', H(6, 45)], ['day', 12], ['sunset', H(17, 15)], ['dusk', H(18, 45)], ['night', 21]]) {
    close(at(`tone=${tone}`), hour, `tone=${tone}`);
    assert.equal(C.skyAtHour(at(`tone=${tone}`)).sky, tone);
  }
  for (const [tone, rise] of [['sunrise', 'sunRise'], ['sunset', 'sunSet']]) {
    for (const sun of [0, 0.25, 0.5, 1]) {
      const hour = at(`tone=${tone}&sun=${sun}`);
      assert.equal(C.skyAtHour(hour).sky, tone, `${tone} sun=${sun} 不可跳到下一段`);
      close(C[rise](hour), sun, `${tone} sun=${sun}`, 0.001);
    }
  }
  close(at('tone=night&sun=0.5'), 21, 'sun 只配合日出日落');
  for (const query of ['', 'hour=', 'hour=abc', 'tone=noon', 'tone=toString', 'sun=0.5']) assert.equal(at(query), null, query);
});

test('msToNext：距下一個分界', () => {
  const hours = (n) => n * 3600000;
  for (const [hour, left] of [[4, 0.5], [4.5, 1.5], [12, 4.5], [18, 1.5], [19.5, 9], [23, 5.5], [0, 4.5]]) {
    assert.equal(C.msToNext(hour), hours(left), `${hour} 時`);
  }
  assert.equal(C.msToNext(H(7, 29)), 60000);
});
