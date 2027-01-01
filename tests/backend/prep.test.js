'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
function world() {
  const b = createBackend();
  return {
    b, g: b.user('g@example.com', 'guest'),
    m: b.user('m@example.com', 'member', { nickname: '隊員甲' }),
    m2: b.user('m2@example.com', 'member', { nickname: '隊員乙' }),
  };
}
const checks = (b, t) => b.call('getPrep', t).data.checks;

describe('行前準備共用清單 getPrep / setPrepCheck', () => {
  test('全隊共用一份：一個人勾了，其他隊員都看得到是誰勾的，回應不含信箱；guest 看不到', () => {
    const { b, g, m, m2 } = world();
    assert.deepEqual(checks(b, m), {});
    assert.deepEqual(b.call('setPrepCheck', m, { key: 'a-lamp', checked: true }).data.checks, { 'a-lamp': '隊員甲' });
    b.call('setPrepCheck', m2, { key: 't-hotel', checked: true });
    for (const t of [m, m2]) {
      assert.deepEqual(checks(b, t), { 'a-lamp': '隊員甲', 't-hotel': '隊員乙' });
      assert.doesNotMatch(JSON.stringify(b.call('getPrep', t)), /@example\.com/);
    }
    const r = b.call('getPrep', g);
    assert.equal(code(r), 'FORBIDDEN');
    assert.doesNotMatch(JSON.stringify(r), /隊員甲|隊員乙|a-lamp|t-hotel/);
  });
  test('別人可以取消；重複勾選保留第一個人；重複取消不報錯', () => {
    const { b, m, m2 } = world();
    b.call('setPrepCheck', m, { key: 'b-vest', checked: true });
    assert.deepEqual(b.call('setPrepCheck', m2, { key: 'b-vest', checked: true }).data.checks, { 'b-vest': '隊員甲' });
    assert.deepEqual(b.call('setPrepCheck', m2, { key: 'b-vest', checked: false }).data.checks, {});
    assert.equal(code(b.call('setPrepCheck', m2, { key: 'b-vest', checked: false })), 'OK');
  });
  test('guest 不能勾；個人裝備（p-）與奇怪的代號一律拒絕', () => {
    const { b, g, m } = world();
    assert.equal(code(b.call('setPrepCheck', g, { key: 'a-lamp', checked: true })), 'FORBIDDEN');
    for (const key of ['p-id', 'x-1', 'a-', 'a-LAMP', 'a-lamp;drop', '__proto__', 'a-' + 'x'.repeat(21), 5, undefined]) {
      assert.equal(code(b.call('setPrepCheck', m, { key, checked: true })), 'BAD_REQUEST', String(key));
    }
    for (const checked of ['true', 1, null, undefined]) assert.equal(code(b.call('setPrepCheck', m, { key: 'a-lamp', checked })), 'BAD_REQUEST');
    assert.deepEqual(checks(b, m), {});
  });
  test('資料被改壞時當作都沒勾，之後仍可正常勾選', () => {
    const { b, m } = world();
    b.call('setPrepCheck', m, { key: 'd-pay', checked: true });
    b.setSetting('prepChecks', '{broken');
    assert.deepEqual(checks(b, m), {});
    b.setSetting('prepChecks', JSON.stringify({ 'd-pay': 'm@example.com', 'p-id': 'm@example.com', evil: 'x', 'a-nav': 7 }));
    assert.deepEqual(checks(b, m), { 'd-pay': '隊員甲' });
    assert.deepEqual(b.call('setPrepCheck', m, { key: 'a-nav', checked: true }).data.checks, { 'd-pay': '隊員甲', 'a-nav': '隊員甲' });
  });
});
