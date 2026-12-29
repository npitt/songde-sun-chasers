'use strict';
// 鎖定正式種子（docs/js/relay-seed.js）。第 17 棒經 Google 地圖核對為 8.2 km（試算表誤植 8.5）。
const { test } = require('node:test');
const assert = require('node:assert');

test('正式種子：30 棒、第 17 棒 8.2 km、合計 212.3 km、上坡 1145、下坡 1275', async () => {
  const { SEED_LEGS } = await import('../../docs/js/relay-seed.js');
  assert.equal(SEED_LEGS.length, 30);
  assert.deepEqual(SEED_LEGS.map((l) => l.leg), Array.from({ length: 30 }, (_, i) => i + 1));
  const sum = (k) => Math.round(SEED_LEGS.reduce((n, l) => n + l[k], 0) * 10) / 10;
  assert.equal(SEED_LEGS[16].distanceKm, 8.2);
  assert.deepEqual([sum('distanceKm'), sum('ascentM'), sum('descentM')], [212.3, 1145, 1275]);
});

test('正式種子除第 17 棒距離外，與試算表原值逐欄相同；地圖連結都在白名單內', async () => {
  const { SEED_LEGS } = await import('../../docs/js/relay-seed.js');
  const { isMapUrl, parseCoord } = await import('../../docs/js/relay-calc.js');
  const original = require('../fixtures/relay-seed-original.json').legs;
  SEED_LEGS.forEach((l, i) => {
    const o = original[i];
    for (const k of ['ascentM', 'descentM', 'start', 'end', 'mapUrl']) assert.equal(l[k], o[k], `第 ${i + 1} 棒 ${k}`);
    if (i !== 16) assert.equal(l.distanceKm, o.distanceKm, `第 ${i + 1} 棒距離`);
    assert.ok(isMapUrl(l.mapUrl) && parseCoord(l.start) && parseCoord(l.end), `第 ${i + 1} 棒`);
  });
});
