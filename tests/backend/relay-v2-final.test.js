'use strict';
// 最終審查第 1、4、5 條與版本檢查的後端回歸測試。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createBackend, ADMIN, GS_DIR } = require('../helpers/fake-google');

const MIN = 60000;
const code = (r) => (r.ok ? 'OK' : r.error.code);
const ok = (r) => { assert.equal(code(r), 'OK', JSON.stringify(r.error)); return r.data; };

/** 舊版網站升級上來、指定好車長的隊伍。 */
function world() {
  const b = createBackend({ setup: false });
  b.deploy('v1');
  b.context.setup();
  b.admin();
  b.user('m1@example.com', 'member', { nickname: '隊員甲' });
  b.user('cap@example.com', 'member', { nickname: '隊員乙' });
  b.deploy('v2');
  b.context.upgradeRelayV2();
  const email = { a: ADMIN, m1: 'm1@example.com', cap: 'cap@example.com' };
  const w = { b };
  w.call = (who, action, params) => b.call(action, who === 'a' ? b.admin() : b.token(email[who]), params);
  w.track = () => ok(w.call('a', 'getTrack'));
  w.iso = () => new Date(Date.now() + b.state.offset).toISOString();
  let n = 0;
  w.input = (kind, count, extra = {}) => ({ eventId: `ev-${n += 1}`, run: w.track().run, kind, count, deviceAt: w.iso(), sentAt: w.iso(), ...extra });
  w.hand = (...counts) => counts.forEach((count) => { ok(w.call('cap', 'checkIn', w.input('handoff', count))); b.advance(40 * MIN); });
  w.dump = () => JSON.stringify(b.state.spreadsheets.get(b.state.props.get('SPREADSHEET_ID')).sheets.map((s) => [s.name, s.rows]));
  w.setting = (key) => String(b.table('Settings').find((r) => r.key === key)?.value ?? '');
  ok(w.call('a', 'saveLegs', { version: ok(w.call('a', 'getLegs')).version, slots: [], captains: { A: ['隊員乙'], B: [] } }));
  return w;
}

describe('舊場次的事件重送', () => {
  test('第一次已寫入，清除後重送 → stale；不重複寫入，也不計入目前進度', () => {
    const w = world();
    const params = w.input('handoff', 0);
    assert.equal(ok(w.call('cap', 'checkIn', params)).outcome, 'accepted');
    assert.equal(ok(w.call('cap', 'checkIn', params)).outcome, 'replayed', '同場次仍是 replayed');
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    const before = w.dump();
    const r = ok(w.call('cap', 'checkIn', { ...params, sentAt: w.iso() }));
    assert.equal(r.outcome, 'stale');
    assert.notEqual(r.run, params.run);
    assert.deepEqual(r.handoffs, []);
    assert.equal(w.dump(), before);
  });
  test('清除後才第一次送達、回應遺失再重送 → 兩次都是 stale，只存一筆', () => {
    const w = world();
    const params = w.input('handoff', 0);
    ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    for (let i = 0; i < 2; i += 1) assert.equal(ok(w.call('cap', 'checkIn', params)).outcome, 'stale');
    assert.equal(w.b.table('TrackEvents').filter((e) => e.id === params.eventId).length, 1);
  });
});

describe('退版後舊網站的紀錄變成空的', () => {
  /** 第 1 次交接漏報，後面有 2、3；舊網站只看得到第 1 棒出發，被按了一次復原。 */
  function undoneOnce() {
    const w = world();
    w.hand(0, 2, 3);
    w.b.deploy('v1');
    ok(w.call('m1', 'checkIn', { count: 1, undo: true }));
    assert.equal(w.setting('trackLog'), '[]');
    w.b.deploy('v2');
    return w;
  }
  test('缺口後還有交接 → 進度保留，打卡 NOT_READY 且零寫入，升級也停下', () => {
    const w = undoneOnce();
    const run = w.track().run;
    const input = w.input('handoff', 4);
    const before = w.dump();
    let writes = 0;
    w.b.state.onWrite = () => { writes += 1; };
    const read = w.track();
    assert.deepEqual([read.run, read.handoffs.map((h) => h.count)], [run, [0, 2, 3]]);
    const r = w.call('cap', 'checkIn', input);
    assert.equal(code(r), 'NOT_READY');
    assert.match(r.error.message, /2 次舊網站看不到的交接（第一筆是第 2 次交接）.*trackLog 改成與 trackSynced 相同.*清除全部紀錄/s);
    for (const fn of ['previewRelayV2', 'upgradeRelayV2']) assert.throws(() => w.b.context[fn](), /沒有做任何變更。舊網站上的打卡已被清空/);
    assert.equal(code(w.call('a', 'resetTrack')), 'BAD_REQUEST', '沒有確認字串不可清除');
    assert.equal(writes, 0);
    assert.equal(w.dump(), before);
  });
  test('解除方法一：trackLog 改回與 trackSynced 相同 → 可補登漏報並繼續打卡', () => {
    const w = undoneOnce();
    w.b.setSetting('trackLog', w.setting('trackSynced'));
    const [start] = w.track().handoffs;
    const at = new Date(Date.parse(start.at) + 10 * MIN).toISOString();
    ok(w.call('cap', 'checkIn', w.input('handoff', 1, { at })));
    assert.deepEqual(ok(w.call('cap', 'checkIn', w.input('handoff', 4))).handoffs.map((h) => h.count), [0, 1, 2, 3, 4]);
  });
  test('解除方法二：admin 帶「清除」→ 換新場次，舊事件保留', () => {
    const w = undoneOnce();
    const old = w.track().run;
    const r = ok(w.call('a', 'resetTrack', { confirm: '清除' }));
    assert.notEqual(r.run, old);
    assert.deepEqual(r.handoffs, []);
    assert.equal(w.b.table('TrackEvents').filter((e) => e.run === old).length, 3);
    assert.equal(ok(w.call('cap', 'checkIn', w.input('handoff', 0))).outcome, 'accepted');
  });
  test('沒有缺口時舊網站清除全部 → 照舊自動換場次', () => {
    const w = world();
    w.hand(0, 1, 2);
    const old = w.track().run;
    w.b.deploy('v1');
    ok(w.call('a', 'resetTrack'));
    w.b.deploy('v2');
    const r = ok(w.call('cap', 'checkIn', w.input('handoff', 0)));
    assert.equal(r.outcome, 'accepted');
    assert.notEqual(r.run, old);
    assert.deepEqual(r.handoffs.map((h) => h.count), [0]);
  });
});

describe('地點連結', () => {
  const GOOD = [
    'https://maps.app.goo.gl/AbC_1-2', 'https://maps.app.goo.gl/AbC?g_st=ic', 'https://goo.gl/maps/AbC_1-2',
    'https://www.google.com/maps', 'https://www.google.com/maps?q=23.1,121.3', 'https://www.google.com/maps/place/x/@23.1,121.3,17z',
    'https://maps.google.com/?q=23.1,121.3', 'https://maps.google.com/maps?q=x',
  ];
  const BAD = [
    'https://www.google.com/maps/../url?q=https://evil.example', 'https://maps.google.com/url?q=https://evil.example',
    'https://www.google.com/maps/%2e%2e/url?q=x', 'https://www.google.com/maps/url?q=https://evil.example', 'https://www.google.com/url?q=x',
    'https://goo.gl/maps', 'https://goo.gl/maps/', 'https://goo.gl/maps/../abc', 'https://goo.gl/maps/a/b', 'https://goo.gl/maps/a?x=1', 'https://goo.gl/abc',
    'https://maps.app.goo.gl/', 'http://goo.gl/maps/abc', 'https://goo.gl.evil.example/maps/abc', 'https://goo.gl/maps/abc\n',
    `https://goo.gl/maps/${'a'.repeat(500)}`, 'javascript:alert(1)', '', null, 1,
  ];
  test('前後端判定一致', async () => {
    const { isPlaceUrl } = await import('../../docs/js/relay-calc.js');
    const { isPlaceUrl_: server } = createBackend().context;
    for (const [urls, expected] of [[GOOD, true], [BAD, false]]) {
      for (const url of urls) assert.deepEqual([isPlaceUrl(url), server(url)], [expected, expected], String(url));
    }
    // 固定種子的隨機組合
    let seed = 20270102;
    const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
    const hosts = ['maps.app.goo.gl', 'goo.gl', 'www.google.com', 'maps.google.com', 'goo.gl.evil.example', 'u@goo.gl'];
    const parts = ['/maps', '/url', '/..', '/%2e', '/AbC_1-2', '/', '?q=x', '#a', ' ', '"', '\\', '/@1,2'];
    let accepted = 0;
    for (let i = 0; i < 20000; i += 1) {
      const url = `https://${pick(hosts)}${pick(parts)}${pick(['', ...parts])}${pick(['', ...parts])}`;
      assert.equal(isPlaceUrl(url), server(url), url);
      if (server(url)) accepted += 1;
    }
    assert.ok(accepted > 100);
  });
  test('儲存與讀取都套用；試算表裡不合格的舊連結讀出來是空的', () => {
    const w = world();
    const save = (mapUrl) => w.call('m1', 'savePlace', { category: 'food', name: '店', mapUrl, note: '' });
    for (const url of GOOD) assert.equal(ok(save(url)).mapUrl, url);
    for (const url of BAD.filter((u) => u && typeof u === 'string' && u === u.trim())) assert.equal(code(save(url)), 'BAD_REQUEST', url);
    const sheet = w.b.state.spreadsheets.get(w.b.state.props.get('SPREADSHEET_ID')).sheets.find((s) => s.name === 'Places');
    const column = sheet.rows[0].indexOf('mapUrl');
    sheet.rows[1][column] = 'https://maps.google.com/url?q=https://evil.example';
    assert.equal(ok(w.call('m1', 'listPlaces')).places[0].mapUrl, '');
  });
});

describe('Upgrade.gs 自己缺版本常數', () => {
  const strip = (file) => fs.readFileSync(path.join(GS_DIR, file), 'utf8').replace(/^var FILE_VERSION_\w+ = .*$/m, '');
  const failure = (replace) => {
    const b = createBackend();
    b.deploy('v2', { replace });
    try { b.context.previewRelayV2(); } catch (err) { return err.message; }
    return assert.fail('應該停下');
  };
  test('只列出 Upgrade.gs，不是 ReferenceError', () => {
    assert.match(failure({ 'Upgrade.gs': strip('Upgrade.gs') }), /缺少或不是最新版：Upgrade\.gs$/);
  });
  test('同時缺其他檔案的版本時一併列出', () => {
    assert.match(failure({ 'Upgrade.gs': strip('Upgrade.gs'), 'Drive.gs': strip('Drive.gs') }), /：Drive\.gs、Upgrade\.gs$/);
  });
});
