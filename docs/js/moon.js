// 月相：用朔望月的平均長度推算，誤差約半天，畫首頁的月亮夠用。
const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14); // 已知的一次朔（新月）
const SYNODIC_DAYS = 29.530588853;

/** 0 = 朔（初一），0.25 = 上弦，0.5 = 望（十五前後），0.75 = 下弦。 */
export function moonPhase(date) {
  const days = (date.getTime() - NEW_MOON) / 86400000;
  return (((days / SYNODIC_DAYS) % 1) + 1) % 1;
}

/** 農曆大約是初幾（1–30）。 */
export const lunarDay = (phase) => Math.floor(phase * SYNODIC_DAYS) + 1;

/**
 * 月亮亮面的 SVG 路徑，畫在 100×100 的方框裡。
 * 台灣看到的月亮：上半月（phase < 0.5）亮在右邊，下半月亮在左邊。
 */
export function moonPath(phase) {
  const waxing = phase < 0.5;
  const half = waxing ? phase : 1 - phase; // 0 = 全暗，0.5 = 全亮
  const rx = Math.abs(Math.cos(2 * Math.PI * half)) * 50; // 明暗交界線是半個橢圓
  const outer = waxing ? 1 : 0; // 亮的那一側的半圓
  const inner = half < 0.25 ? 1 - outer : outer; // 眉月往亮面凹，盈凸月往暗面凸
  return `M50 0 A50 50 0 0 ${outer} 50 100 A${rx.toFixed(2)} 50 0 0 ${inner} 50 0 Z`;
}
