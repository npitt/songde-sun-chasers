// 賽事階段，以臺灣時間的整天為單位：
// 賽前（4/8 以前）、比賽期間（比賽前一天加比賽兩天，4/9–4/11）、賽後（4/12 起）。
import { isMock } from './session.js';

const RACE_FROM = Date.parse('2027-04-09T00:00:00+08:00');
const RACE_UNTIL = Date.parse('2027-04-12T00:00:00+08:00');
const PHASES = ['before', 'race', 'after'];

/** 回傳 'before'、'race' 或 'after'。示範模式可用 ?phase=race 指定。 */
export function racePhase(now = Date.now()) {
  if (isMock) {
    const forced = new URLSearchParams(location.search).get('phase');
    if (PHASES.includes(forced)) return forced;
  }
  return now < RACE_FROM ? 'before' : now < RACE_UNTIL ? 'race' : 'after';
}
