// 隊長試算表的路線資料：30 棒的距離、坡度、座標、導航連結，以及 10 個棒位的難度星等與分級。
// 第 17 棒的距離經 Google 地圖核對為 8.2 km（試算表寫 8.5）。
// 只放路線資料，不含任何個資。後端不存這份資料，由隊長在棒次頁的「設定」匯入。
import { SLOTS, isMapUrl, num } from './relay-calc.js';

// [距離 km, 上坡 m, 下坡 m, 起點座標, 終點座標, Google 地圖連結]
const ROWS = [
  [7, 1, 108, '22°45\'49.2"N 121°02\'22.1"E', '22°43\'15.2"N 121°05\'05.9"E', 'https://maps.app.goo.gl/naZUQLsutuwUiesw6'],
  [6.7, 0, 18, '22°43\'15.2"N 121°05\'05.9"E', '22°44\'23.4"N 121°08\'35.0"E', 'https://maps.app.goo.gl/dewUpV2mqrake3rf9'],
  [7.4, 1, 2, '22°44\'23.4"N 121°08\'35.0"E', '22°47\'24.8"N 121°11\'04.0"E', 'https://maps.app.goo.gl/DQBVvGrZVkwcsb7u9'],
  [6.2, 21, 13, '22°47\'24.8"N 121°11\'04.0"E', '22°49\'50.3"N 121°11\'06.5"E', 'https://maps.app.goo.gl/serhRbd2aRR7J7TS7'],
  [7.1, 33, 0, '22°49\'50.3"N 121°11\'06.5"E', '22°52\'18.2"N 121°13\'34.4"E', 'https://maps.app.goo.gl/UxszEzTmTLzHE7tN6'],
  [6.5, 0, 23, '22°52\'18.2"N 121°13\'34.4"E', '22°54\'54.9"N 121°15\'50.1"E', 'https://maps.app.goo.gl/zZhGf26MTUHyfdzs5'],
  [6.5, 43, 22, '22°54\'54.9"N 121°15\'50.1"E', '22°57\'42.7"N 121°17\'43.0"E', 'https://maps.app.goo.gl/QGnCDUzffbWjefh7A'],
  [6.7, 12, 34, '22°57\'42.7"N 121°17\'43.0"E', '23°00\'45.9"N 121°19\'26.3"E', 'https://maps.app.goo.gl/ZpRQcnR9h2HMzMCz7'],
  [8, 32, 13, '23°00\'45.9"N 121°19\'26.3"E', '23°04\'33.8"N 121°21\'08.6"E', 'https://maps.app.goo.gl/fVucJ3R2xabF2k9h6'],
  [8.9, 67, 96, '23°04\'33.8"N 121°21\'08.6"E', '23°07\'31.1"N 121°24\'17.2"E', 'https://maps.app.goo.gl/wmXqHJaoGtWdRrs16'],
  [7.6, 18, 20, '23°07\'31.1"N 121°24\'17.2"E', '23°11\'07.6"N 121°23\'48.8"E', 'https://maps.app.goo.gl/dfVxCUcMbbhWrtzp9'],
  [6.2, 21, 19, '23°11\'07.6"N 121°23\'48.8"E', '23°13\'57.6"N 121°24\'48.7"E', 'https://maps.app.goo.gl/T2x8iC73Z93oD5o48'],
  [7.9, 345, 0, '23°13\'57.6"N 121°24\'48.7"E', '23°15\'43.0"N 121°23\'14.0"E', 'https://maps.app.goo.gl/4AU41nDLCX2R8CUk7'],
  [7.7, 46, 220, '23°15\'43.0"N 121°23\'14.0"E', '23°16\'50.9"N 121°20\'29.6"E', 'https://maps.app.goo.gl/GYV8KEjs9VjmVnq59'],
  [6.6, 2, 57, '23°16\'50.9"N 121°20\'29.6"E', '23°19\'32.0"N 121°19\'23.7"E', 'https://maps.app.goo.gl/g6pgxuFg9ZYeivAw7'],
  [7.1, 0, 25, '23°19\'32.0"N 121°19\'23.7"E', '23°23\'13.2"N 121°19\'51.5"E', 'https://maps.app.goo.gl/E6Y5fvkk5vEM8r6Z8'],
  [8.2, 95, 12, '23°23\'13.2"N 121°19\'51.5"E', '23°26\'40.9"N 121°21\'08.9"E', 'https://maps.app.goo.gl/Jp24za5Z1Mfs9HZ8A'],
  [7.2, 42, 108, '23°26\'40.9"N 121°21\'08.9"E', '23°29\'43.9"N 121°22\'02.9"E', 'https://maps.app.goo.gl/u4pqdUbVFyUMg1feA'],
  [7.4, 44, 25, '23°29\'43.9"N 121°22\'02.9"E', '23°33\'34.0"N 121°22\'52.4"E', 'https://maps.app.goo.gl/qQufSBf3xVeW9YtN7'],
  [7.5, 35, 21, '23°33\'34.0"N 121°22\'52.4"E', '23°37\'20.3"N 121°24\'04.6"E', 'https://maps.app.goo.gl/kFFCYSMgKigZhPYB7'],
  [6.2, 4, 31, '23°37\'20.3"N 121°24\'04.6"E', '23°40\'23.6"N 121°25\'22.5"E', 'https://maps.app.goo.gl/yNuUczuNdLdAFuun8'],
  [8.1, 42, 46, '23°40\'23.6"N 121°25\'22.5"E', '23°43\'39.9"N 121°26\'21.4"E', 'https://maps.app.goo.gl/pTLzUWhP9TpYbHRR9'],
  [6.5, 17, 31, '23°43\'39.9"N 121°26\'21.4"E', '23°46\'46.7"N 121°27\'31.9"E', 'https://maps.app.goo.gl/7UmqZQBkTU7KkeXk6'],
  [6.9, 33, 64, '23°46\'46.7"N 121°27\'31.9"E', '23°49\'59.5"N 121°29\'05.0"E', 'https://maps.app.goo.gl/s7Uk8R8YbeotR5nA8'],
  [7.3, 29, 36, '23°49\'59.5"N 121°29\'05.0"E', '23°53\'23.2"N 121°30\'38.9"E', 'https://maps.app.goo.gl/2fU9t3JN59okoEVT6'],
  [7, 88, 26, '23°53\'23.2"N 121°30\'38.9"E', '23°56\'43.8"N 121°30\'21.4"E', 'https://maps.app.goo.gl/Jd9jtnjuJ94WR4dj7'],
  [7.9, 3, 85, '23°56\'43.8"N 121°30\'21.4"E', '23°57\'03.2"N 121°33\'42.5"E', 'https://maps.app.goo.gl/BhC9T6nyLVvyEiKj6'],
  [7, 0, 47, '23°57\'03.2"N 121°33\'42.5"E', '23°58\'00.4"N 121°36\'33.0"E', 'https://maps.app.goo.gl/gmVTTnXMcaXCNhDQ6'],
  [7.4, 52, 37, '23°58\'00.4"N 121°36\'33.0"E', '24°00\'47.0"N 121°38\'09.1"E', 'https://maps.app.goo.gl/udr6g357Ddxn9r4m8'],
  [3.6, 19, 36, '24°00\'47.0"N 121°38\'09.1"E', '24°01\'56.9"N 121°37\'38.8"E', 'https://maps.app.goo.gl/ooGLAZRH5KFz6Tu38'],
];
export const SEED_LEGS = ROWS.map(([distanceKm, ascentM, descentM, start, end, mapUrl], i) => ({
  leg: i + 1, distanceKm, ascentM, descentM, start, end, mapUrl,
}));

// 棒位 → [難度星等 1–5, 分級]
const GRADES = {
  A: [1, 'C 級（標準巡航組）'],
  B: [2, 'C 級（標準巡航組）'],
  C: [5, 'S 級（爬升魔王）'],
  D: [3, 'B 級（下坡破壞型）'],
  E: [2, 'C 級（標準巡航組）'],
  F: [1, 'C 級（標準巡航組）'],
  G: [4, 'A 級（耐力高負載）'],
  H: [2, 'C 級（標準巡航組）'],
  I: [4, 'A 級（耐力高負載）'],
  J: [1, 'C 級（標準巡航組）'],
};
export const SEED_SLOTS = SLOTS.map((slot) => ({ slot, stars: GRADES[slot][0], grade: GRADES[slot][1] }));
export const starsText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

export const SEED_FIELDS = [
  ['distanceKm', '距離'], ['ascentM', '上坡'], ['descentM', '下坡'], ['start', '起點座標'], ['end', '終點座標'], ['mapUrl', '地圖連結'],
];
const isBlank = (v) => v === null || v === undefined || v === '';

/** 從「爬升約 440 m」這類文字抓出數字；抓不到回傳 null。 */
export function climbFromText(text) {
  const match = String(text || '').match(/(?:爬升|上坡|爬坡)[^\d]{0,8}(\d{2,4})(?!\s*(?:km|公里))/i);
  return match ? Number(match[1]) : null;
}

/** 與目前資料逐欄比對。missing：目前空白，可以補上；different：兩邊都有值但不同。 */
export function diffSeed(legs) {
  const missing = [];
  const different = [];
  SEED_LEGS.forEach((seed, i) => {
    const leg = legs[i] || {};
    for (const [field, label] of SEED_FIELDS) {
      const item = { leg: i + 1, field, label, current: leg[field] ?? null, seed: seed[field] };
      if (isBlank(leg[field])) missing.push(item);
      else if (typeof seed[field] === 'number' ? num(leg[field]) !== seed[field] : leg[field] !== seed[field]) different.push(item);
    }
    // 舊資料沒有坡度欄，爬升常寫在區段或備註；和試算表不同時提醒隊長
    const noted = climbFromText(leg.section) ?? climbFromText(leg.note);
    if (noted !== null && noted !== num(leg.ascentM) && noted !== seed.ascentM) {
      different.push({ leg: i + 1, field: 'ascentM', label: '上坡（文字記載）', current: noted, seed: seed.ascentM, noted: true });
    }
  });
  return { missing, different };
}

/** 把 [{leg, field, value}] 合成 saveLegs 用的部分欄位。 */
export function toPatch(items) {
  const byLeg = new Map();
  for (const { leg, field, value } of items) {
    if (field === 'mapUrl' && !isMapUrl(value)) continue;
    byLeg.set(leg, { ...(byLeg.get(leg) || { leg }), [field]: value });
  }
  return [...byLeg.values()];
}
