// 天氣預報：直接向 Open-Meteo（免費、不需金鑰）查詢，只送出路線上的座標，不含任何個人資料。
// 天氣只是輔助資訊，查不到時一律回傳 null，不影響其他功能。
import { isMock } from './session.js';

const ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
const CACHE_MS = 30 * 60 * 1000;
const RAIN_MM = 0.1; // 最近 15 分鐘的雨量達到這個值才算正在下雨
const cache = new Map();

async function fetchForecasts(points) {
  const key = points.map(([lat, lng]) => `${lat.toFixed(2)},${lng.toFixed(2)}`).join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const query = new URLSearchParams({
    latitude: points.map(([lat]) => lat.toFixed(3)).join(','),
    longitude: points.map(([, lng]) => lng.toFixed(3)).join(','),
    hourly: 'temperature_2m,relative_humidity_2m,precipitation_probability',
    current: 'precipitation,cloud_cover',
    timeformat: 'unixtime',
    forecast_days: '16',
  });
  const promise = fetch(`${ENDPOINT}?${query}`).then(async (response) => {
    if (!response.ok) throw new Error(`weather ${response.status}`);
    const body = await response.json();
    return Array.isArray(body) ? body : [body]; // 只查一個地點時回傳的是單一物件
  });
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

/**
 * requests：[{ point: [緯度, 經度], time: 毫秒 }]。
 * 回傳同樣長度的陣列，每項是 { temperature, humidity, rainChance, rainingNow, cloudCover }；
 * cloudCover 是現在的雲量（0–100）。
 * 該時間超出預報範圍（未來 16 天）時 temperature 等為 null；整個查詢失敗時回傳 null。
 */
export async function weatherFor(requests) {
  if (!requests.length) return [];
  if (isMock) {
    const params = new URLSearchParams(location.search);
    const rain = params.get('rain') === '1';
    const cloud = Number.parseFloat(params.get('cloud')); // 示範模式可用 ?cloud=80 指定雲量
    const cloudCover = cloud >= 0 && cloud <= 100 ? cloud : rain ? 90 : 10;
    return requests.map((_, i) => ({ temperature: 24 - i, humidity: 78 + i, rainChance: rain ? 80 : 20, rainingNow: rain, cloudCover }));
  }
  try {
    const forecasts = await fetchForecasts(requests.map((r) => r.point));
    return requests.map((request, i) => {
      const forecast = forecasts[i];
      const hours = forecast?.hourly?.time || [];
      const target = request.time / 1000;
      // 找最接近的整點；差距超過一小時表示不在預報範圍內
      let best = -1;
      for (let h = 0; h < hours.length; h += 1) {
        if (best === -1 || Math.abs(hours[h] - target) < Math.abs(hours[best] - target)) best = h;
      }
      const inRange = best !== -1 && Math.abs(hours[best] - target) <= 3600;
      const value = (name) => (inRange && typeof forecast.hourly[name]?.[best] === 'number' ? forecast.hourly[name][best] : null);
      return {
        temperature: value('temperature_2m'),
        humidity: value('relative_humidity_2m'),
        rainChance: value('precipitation_probability'),
        rainingNow: typeof forecast?.current?.precipitation === 'number' ? forecast.current.precipitation >= RAIN_MM : null,
        cloudCover: typeof forecast?.current?.cloud_cover === 'number' ? forecast.current.cloud_cover : null,
      };
    });
  } catch {
    return null;
  }
}
