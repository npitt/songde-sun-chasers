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
  test('後面的回報全部未採用（順序衝突）也算看不到的交接 → NOT_READY 且零寫入', () => {
    const w = world();
    w.hand(0);
    const early = new Date(Date.parse(w.track().log[0]) - 10 * MIN).toISOString();
    assert.equal(ok(w.call('cap', 'checkIn', w.input('handoff', 1, { deviceAt: early }))).outcome, 'conflict');
    w.b.deploy('v1');
    ok(w.call('m1', 'checkIn', { count: 1, undo: true }));
    w.b.deploy('v2');
    const { run } = w.track();
    const input = w.input('handoff', 1);
    const before = w.dump();
    const r = w.call('cap', 'checkIn', input);
    assert.equal(code(r), 'NOT_READY');
    assert.match(r.error.message, /還有 1 次舊網站看不到的交接（第一筆是第 1 次交接）.*處理待確認的交接/);
    assert.equal(w.dump(), before);
    assert.equal(w.track().run, run);
    assert.notEqual(ok(w.call('a', 'resetTrack', { confirm: '清除' })).run, run);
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

describe('地圖連結：棒次表與地點清單共用、前後端相同', () => {
  const PLACE = 'https://www.google.com/maps/place/%E5%8F%B0%E6%9D%B1%E8%BB%8A%E7%AB%99/@22.79,121.12,17z/data=!3m1!4b1!4m6!3m5!1s0x346fb:0x1!8m2!3d22.79!4d121.12!16s%2Fg%2F11abc?entry=ttu&g_ep=EgoyMDI1%3D%3D';
  const GOOD = [
    'https://maps.app.goo.gl/AbC_1-2', 'https://maps.app.goo.gl/AbC?g_st=ic', 'https://maps.app.goo.gl/AbC?g_st=com.google.maps.preview.copy',
    'https://goo.gl/maps/AbC_1-2', 'https://goo.gl/maps/AbC/', 'https://goo.gl/maps/AbC?g_st=ic', PLACE, PLACE.replaceAll('%2F', '%2f'),
    'https://www.google.com/maps', 'https://www.google.com/maps?q=23.1,121.3', 'https://www.google.com/maps/place/x/@23.1,121.3,17z',
    'https://www.google.com/maps/dir/', 'https://www.google.com/maps/dir/22.7,121.1/23.1,121.3/', 'https://www.google.com/maps/dir/?api=1&destination=22.7%2C121.1',
    'https://www.google.com/maps/search/?api=1&query=%E5%BA%97', 'https://www.google.com/maps/place/curl/@1,2,17z',
    'https://maps.google.com/?q=23.1,121.3', 'https://maps.google.com/maps?q=x',
    'https://www.google.com/maps/place/100%25/@1,2,17z', 'https://www.google.com/maps/place/100%25%20Juice/@1,2,17z', 'https://www.google.com/maps/place/100%2525/@1,2,17z',
    'https://www.google.com/maps/place/McDonald%27s/@1,2,17z', 'https://www.google.com/maps/place/A%26B/@1,2,17z', 'https://www.google.com/maps/place/A%2FB%3B/@1,2,17z',
  ];
  const BAD = [
    'https://www.google.com/maps/../url?q=https://evil.example', 'https://www.google.com/maps/%2e%2e/url?q=x', 'https://www.google.com/maps/%2E%2E/url?q=x',
    'https://www.google.com/maps/%252e%252e/x', 'https://www.google.com/maps/%5curl', 'https://www.google.com/maps/url?q=https://evil.example',
    'https://www.google.com/maps/%75rl?q=https://evil.example', 'https://www.google.com/maps/ur%6C?q=https://evil.example', 'https://www.google.com/maps/%55RL/x',
    'https://www.google.com/maps%2Furl', 'https://www.google.com/maps/%2Furl?q=x', 'https://www.google.com/maps/x%2furl%2Fy', 'https://www.google.com/maps/x%252Furl',
    'https://www.google.com/maps/..%2Furl', 'https://www.google.com/maps/%zz', 'https://www.google.com/maps/%E5%8F', 'https://maps.google.com/url?q=https://evil.example',
    'https://www.google.com/url?q=x', 'http://www.google.com/maps', 'https://user@www.google.com/maps', 'https://maps.app.goo.gl.evil.com/AbC', 'https://www.google.com/mapsevil',
    'https://www.google.com/maps/url;x?q=https://evil.example', 'https://www.google.com/maps/url%3Bx', 'https://www.google.com/maps/url%00?q=x', 'https://www.google.com/maps/url%3Fq=x',
    'https://www.google.com/maps/%2575rl?q=x', 'https://www.google.com/maps/%252575rl', 'https://www.google.com/maps/%25252e%25252e/x', 'https://www.google.com/maps/x%25255Cy',
    'https://www.google.com/maps/a%00b', 'https://www.google.com/maps/a%0Ab', 'https://www.google.com/maps/a%2500b', 'https://www.google.com/maps/a%7Fb', `https://www.google.com/maps/%${'25'.repeat(6)}41`,
    'https://goo.gl/maps', 'https://goo.gl/maps/', 'https://goo.gl/maps/../abc', 'https://goo.gl/maps/a/b', 'https://goo.gl/abc', 'https://goo.gl/maps/%75rl',
    'https://maps.app.goo.gl/', 'http://goo.gl/maps/abc', 'https://goo.gl.evil.example/maps/abc', 'https://goo.gl/maps/abc\n', 'https://www.google.com/maps/a b',
    'https://www.google.com/maps/"a', "https://www.google.com/maps/'a", 'https://www.google.com/maps/\nurl', `https://goo.gl/maps/${'a'.repeat(500)}`, 'javascript:alert(1)', '', null, 1,
  ];
  test('合法與必拒清單、大量隨機字串：前後端判定一致，接受的網址正規化並解碼後仍是 Google 地圖', async () => {
    const { isMapUrl } = await import('../../docs/js/relay-calc.js');
    const { isMapUrl_: server } = createBackend().context;
    for (const [urls, expected] of [[GOOD, true], [BAD, false]]) {
      for (const url of urls) assert.deepEqual([isMapUrl(url), server(url)], [expected, expected], String(url));
    }
    let seed = 20270103; // 固定種子
    const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
    const starts = ['https://www.google.com/maps', 'https://www.google.com/maps/', 'https://maps.google.com', 'https://maps.google.com/maps/', 'https://maps.app.goo.gl/', 'https://goo.gl/maps/', 'https://goo.gl', 'https://www.google.com', 'http://www.google.com/maps', 'https://u@goo.gl/maps/', 'https://goo.gl.evil.example/maps/'];
    const parts = ['/', 'maps', 'url', 'URL', '%75rl', 'ur%6c', '.', '..', '%2e', '%2F', '%2f', '%5C', '%25', '25', '75rl', '%00', '%0a', '2e', '2F', '%E5%8F%B0', '%E5', '%', '?', '?q=', '=', '&', '#', '@1,2', 'AbC_1-2', '!16s', ' ', '"', "'", '\\', '\n', ';', ':', '台'];
    let accepted = 0;
    for (let i = 0; i < 200000; i += 1) {
      let url = pick(starts);
      for (let n = pick([0, 1, 2, 3, 4, 5]); n > 0; n -= 1) url += pick(parts);
      const front = isMapUrl(url);
      if (front !== server(url)) assert.fail(`前後端不同：${JSON.stringify(url)}`);
      if (!front) continue;
      accepted += 1;
      const u = new URL(url);
      let path = u.pathname;
      for (let k = 0; k < 9; k += 1) path = path.replace(/%[0-7][0-9a-f]/gi, (x) => String.fromCharCode(parseInt(x.slice(1), 16)));
      const isMap = (['www.google.com', 'maps.google.com'].includes(u.host) && /^\/maps(\/|$)/.test(u.pathname))
        || (u.host === 'maps.google.com' && u.pathname === '/') || (u.host === 'maps.app.goo.gl' && u.pathname.length > 1) || (u.host === 'goo.gl' && /^\/maps\/./.test(u.pathname));
      if (!isMap || u.protocol !== 'https:' || u.username || /\/url([/;]|$)|\.\.|[\\\u0000-\u001f\u007f]/i.test(path)) assert.fail(`不該接受：${JSON.stringify(url)}`);
    }
    assert.ok(accepted > 1000, String(accepted));
  });
  const place = (extra) => ({ category: 'food', name: '店', mapUrl: '', note: '', ...extra });
  const cell = (w, value) => {
    const sheet = w.b.state.spreadsheets.get(w.b.state.props.get('SPREADSHEET_ID')).sheets.find((s) => s.name === 'Places');
    const column = sheet.rows[0].indexOf('mapUrl');
    if (value !== undefined) sheet.rows[1][column] = value;
    return sheet.rows[1][column];
  };
  test('地點與棒次表的儲存都套用', () => {
    const w = world();
    const leg = (mapUrl) => w.call('a', 'saveLegs', { version: ok(w.call('a', 'getLegs')).version, slots: [], legs: [{ leg: 1, mapUrl }] });
    for (const url of GOOD) {
      assert.equal(ok(w.call('m1', 'savePlace', place({ mapUrl: url }))).mapUrl, url);
      ok(leg(url));
      assert.equal(ok(w.call('a', 'getLegs')).legs[0].mapUrl, url);
    }
    for (const url of BAD.filter((u) => u && typeof u === 'string' && u === u.trim())) {
      const r = w.call('m1', 'savePlace', place({ mapUrl: url }));
      assert.equal(code(r), 'BAD_REQUEST', url);
      if (url.length <= 500) assert.match(r.error.message, /分享連結.*複製連結/);
      assert.equal(code(leg(url)), 'BAD_REQUEST', url);
    }
  });
  test('既有連結不合規則：讀出來是空的；只改備註或刪除都不動原儲存格；改成合格連結才覆寫', () => {
    const w = world();
    const { id } = ok(w.call('m1', 'savePlace', place({ mapUrl: PLACE })));
    const raw = 'https://www.google.com/maps/place/台東車站/@22.7,121.1,17z';
    cell(w, raw);
    const [read] = ok(w.call('m1', 'listPlaces')).places;
    assert.equal(read.mapUrl, '');
    assert.equal(read.hasStoredUrl, true);
    assert.equal(JSON.stringify(read).includes('台東車站'), false, '原值不可送到前端');
    const saved = ok(w.call('m1', 'savePlace', place({ id, mapUrl: read.mapUrl, note: '改備註' })));
    assert.deepEqual([saved.mapUrl, saved.note, 'storedUrl' in saved], ['', '改備註', false]);
    assert.equal(cell(w), raw);
    assert.equal(code(w.call('m1', 'savePlace', place({ id, mapUrl: 'https://maps.google.com/url?q=x' }))), 'BAD_REQUEST');
    assert.equal(cell(w), raw);
    assert.equal(ok(w.call('m1', 'savePlace', place({ id, mapUrl: PLACE }))).mapUrl, PLACE);
    assert.equal(cell(w), PLACE);
    assert.equal(ok(w.call('m1', 'savePlace', place({ id }))).mapUrl, '');
    assert.equal(cell(w), '', '合格的連結仍可清空');
    cell(w, raw);
    ok(w.call('m1', 'deletePlace', { id }));
    assert.equal(cell(w), raw);
  });
  test('明確移除不合規則的原連結：只有新增者與 admin 可以；旗標必須是布林', () => {
    const w = world();
    const raw = 'https://evil.example/secret';
    const { id, hasStoredUrl } = ok(w.call('m1', 'savePlace', place({ mapUrl: PLACE })));
    assert.equal(hasStoredUrl, false);
    for (const who of ['m1', 'a']) {
      cell(w, raw);
      assert.equal(code(w.call('cap', 'savePlace', place({ id, clearUrl: true }))), 'FORBIDDEN');
      assert.equal(code(w.call(who, 'savePlace', place({ id, clearUrl: 'true' }))), 'BAD_REQUEST');
      assert.equal(ok(w.call(who, 'savePlace', place({ id, clearUrl: false }))).hasStoredUrl, true);
      assert.equal(cell(w), raw);
      const r = ok(w.call(who, 'savePlace', place({ id, clearUrl: true })));
      assert.deepEqual([r.mapUrl, r.hasStoredUrl, cell(w)], ['', false, '']);
    }
    for (const who of ['cap', 'm1', 'a']) { cell(w, raw); assert.equal(JSON.stringify(w.call(who, 'listPlaces')).includes('secret'), false); }
  });
  test('棒次表既有連結不合規則：改別的欄位不動原儲存格', () => {
    const w = world();
    const sheet = w.b.state.spreadsheets.get(w.b.state.props.get('SPREADSHEET_ID')).sheets.find((s) => s.name === 'Legs');
    const column = sheet.rows[0].indexOf('mapUrl');
    sheet.rows[1][column] = 'https://evil.example/a';
    ok(w.call('a', 'saveLegs', { version: ok(w.call('a', 'getLegs')).version, slots: [], legs: [{ leg: 1, note: '改備註' }] }));
    assert.equal(sheet.rows[1][column], 'https://evil.example/a');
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
