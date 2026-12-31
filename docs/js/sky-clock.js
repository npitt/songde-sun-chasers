// 時間 → 天色、太陽、月亮。全部是純函式，不依賴瀏覽器，Node 也能直接匯入測試。
// 時間一律用台灣時間的「小時」（0 到 24 的小數，17.25 = 17:15）；月相 phase 同 moon.js（0 = 朔、0.5 = 望）。

// 六段天色的分界：[到幾點之前, 名稱]；19:30 之後回到夜晚
const SKY = [[4.5, 'night'], [6, 'dawn'], [7.5, 'sunrise'], [16.5, 'day'], [18, 'sunset'], [19.5, 'dusk']];
// 示範模式 ?tone= 代表的時刻
const TONE_HOURS = { dawn: 5.25, sunrise: 6.75, day: 12, sunset: 17.25, dusk: 18.75, night: 21 };
const clamp = (value) => Math.min(1, Math.max(0, value));

export function taipeiHour(date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get('hour') + get('minute') / 60;
}

/** 月亮的升落進度：0 = 東方升起，1 = 西方落下；超過 1 表示在地平線下。 */
export const moonAt = (hour, phase) => ((hour - ((6 + phase * 24) % 24) + 24) % 24) / 12;

/** 晚上要不要當作沒有月亮：新月附近、剛要升起，或快移出畫面。progress 是 moonAt 的結果。 */
export const moonHidden = (progress, phase) => (1 - Math.cos(2 * Math.PI * phase)) / 2 < 0.02 || progress < 0.01 || progress > 0.97;

/** 日出：0 = 日盤剛露出（06:00），1 = 最高（07:30）。 */
export const sunRise = (hour) => clamp((hour - 6) / 1.5);
/** 日落：0 = 高掛（16:30），0.5 = 碰到稜線，1 = 沒入（18:00）。 */
export const sunSet = (hour) => clamp((hour - 16.5) / 1.5);
/** 破曉：0 = 剛開始（04:30），1 = 接上日出（06:00）。 */
export const dawnAt = (hour) => clamp((hour - 4.5) / 1.5);

/**
 * 現在天上是太陽、月亮，還是都沒有，以及它在哪裡。
 * 太陽 06 時升起、18 時落下。月亮升起的時間跟著月相走，每天晚約 49 分鐘：
 * 初一和太陽一起升落（整晚看不到），上弦中午升起、半夜落下，滿月傍晚升起、清晨落下，下弦半夜才升起。
 * 白天只畫太陽；晚上月亮還沒升起或已經落下時，天上就只有星星。
 */
export function skyAtHour(hour, phase = 0.5) {
  const isDay = hour >= 6 && hour < 18;
  const moon = moonAt(hour, phase);
  const progress = isDay ? moonAt(hour, 0) : moon; // 太陽等於朔月：06 升、18 落
  const up = progress <= 1;
  const height = up ? Math.sin(Math.PI * progress) : 0; // 0 = 地平線，1 = 最高點
  const sky = (SKY.find(([until]) => hour < until) || [0, 'night'])[1];
  return {
    body: isDay ? 'sun' : up ? 'moon' : 'none',
    sky,
    x: 10 + 80 * (up ? progress : 0.5),
    y: 0.4 + 3.8 * height,
    size: (isDay ? 7 : 4.2) - (isDay ? 2.6 : 1) * height,
    hour,
    moon,
  };
}

export const skyAt = (date, phase = 0.5) => skyAtHour(taipeiHour(date), phase);

/**
 * 示範參數換成小時：?hour=17:15（或 17、17.25），否則 ?tone=；
 * tone=sunrise、sunset 可再加 ?sun=0–1 指定太陽高度或下沉程度。都沒有或看不懂時回傳 null。
 * params 是 URLSearchParams。
 */
export function forcedHour(params) {
  const text = params.get('hour') || '';
  const clock = text.match(/^(\d{1,2}):([0-5]\d)$/);
  const hour = clock ? Number(clock[1]) + Number(clock[2]) / 60 : text.trim() ? Number(text) : NaN;
  if (hour >= 0 && hour <= 30) return hour % 24; // 24 到 30 是隔天清晨
  const tone = params.get('tone');
  if (!Object.prototype.hasOwnProperty.call(TONE_HOURS, tone)) return null; // Object.hasOwn 要 iOS 15.4
  const sun = params.get('sun') ? Number(params.get('sun')) : NaN;
  if ((tone === 'sunrise' || tone === 'sunset') && sun >= 0 && sun <= 1) {
    // sun=1 剛好是下一段的起點，往回一點，天色才不會跳到下一段
    return (tone === 'sunrise' ? 6 : 16.5) + 1.5 * Math.min(sun, 0.9999);
  }
  return TONE_HOURS[tone];
}

/** 距下一個天色分界還有幾毫秒。 */
export function msToNext(hour) {
  const next = SKY.find(([until]) => hour < until)?.[0] ?? SKY[0][0] + 24;
  return Math.round((next - hour) * 3600000);
}
