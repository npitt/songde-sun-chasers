'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
// 已核准的隊員都能打卡；這裡另外把兩位隊員指定為 A、B 車車長，回報才會標上車別。
// 這些案例都走舊格式請求（沒有 eventId），同時驗證舊前端相容（設計 3.7、3.10）。
function world() {
  const b = createBackend();
  const w = {
    b, a: b.admin(),
    g: b.user('g@example.com', 'guest'),
    m: b.user('m@example.com', 'member', { nickname: '隊員甲' }),
    m2: b.user('m2@example.com', 'member', { nickname: '隊員乙' }),
  };
  const r = b.call('saveLegs', w.a, { version: b.call('getLegs', w.a).data.version, slots: [], captains: { A: ['隊員甲'], B: ['隊員乙'] } });
  assert.equal(code(r), 'OK');
  return w;
}
const log = (b, t) => b.call('getTrack', t).data.log;
const LINK = 'https://maps.app.goo.gl/AbCdEf12345';

describe('交棒打卡 getTrack / checkIn / resetTrack', () => {
  test('一開始沒有紀錄；隊員讀得到進度，guest 讀不到', () => {
    const { b, g, m } = world();
    assert.equal(code(b.call('getTrack', g)), 'FORBIDDEN');
    const r = b.call('getTrack', m).data;
    assert.deepEqual(r.log, []);
    assert.ok(!Number.isNaN(Date.parse(r.now)));
  });
  test('隊員依序打卡，時間遞增；親友不可打卡，不是車長的隊員也可以', () => {
    const { b, g, m, m2 } = world();
    assert.equal(code(b.call('checkIn', g, { count: 0 })), 'FORBIDDEN');
    const first = b.call('checkIn', m, { count: 0 }).data.log;
    assert.equal(first.length, 1);
    b.advance(40 * 60000);
    const second = b.call('checkIn', m2, { count: 1 }).data.log;
    assert.equal(second.length, 2);
    assert.ok(Date.parse(second[1]) - Date.parse(second[0]) >= 40 * 60000);
    assert.deepEqual(log(b, m), second);
    b.advance(40 * 60000);
    const third = b.call('checkIn', b.user('m3@example.com', 'member'), { count: 2 }).data.log;
    assert.equal(third.length, 3);
  });
  test('兩人同時按：第二個人收到 CONFLICT，不會跳過一棒', () => {
    const { b, m, m2 } = world();
    assert.equal(code(b.call('checkIn', m, { count: 0 })), 'OK');
    assert.equal(code(b.call('checkIn', m2, { count: 0 })), 'CONFLICT');
    assert.equal(log(b, m).length, 1);
  });
  test('復原上一次打卡；沒有紀錄時不可復原；復原也檢查筆數', () => {
    const { b, m } = world();
    assert.equal(code(b.call('checkIn', m, { count: 0, undo: true })), 'BAD_REQUEST');
    b.call('checkIn', m, { count: 0 });
    b.call('checkIn', m, { count: 1 });
    assert.equal(code(b.call('checkIn', m, { count: 1, undo: true })), 'CONFLICT');
    assert.equal(b.call('checkIn', m, { count: 2, undo: true }).data.log.length, 1);
  });
  test('補登時間：可填較早的時間，但不可早於上一棒，也不可是未來', () => {
    const { b } = world();
    b.advance(3 * 3600000);
    const m = b.token('m@example.com'); // 時鐘往後撥，原本的 token 已過期
    const base = Date.now() + b.state.offset;
    const iso = (ms) => new Date(ms).toISOString();
    assert.equal(b.call('checkIn', m, { count: 0, at: iso(base - 3600000) }).data.log[0], iso(base - 3600000));
    assert.equal(code(b.call('checkIn', m, { count: 1, at: iso(base - 2 * 3600000) })), 'BAD_REQUEST');
    assert.equal(code(b.call('checkIn', m, { count: 1, at: iso(base + 10 * 60000) })), 'BAD_REQUEST');
    assert.equal(code(b.call('checkIn', m, { count: 1, at: iso(base - 1800000) })), 'OK');
    assert.equal(log(b, m).length, 2);
  });
  test('格式錯誤 → BAD_REQUEST，紀錄不變', () => {
    const { b, m } = world();
    for (const p of [{}, { count: '0' }, { count: -1 }, { count: 0.5 }, { count: 0, undo: 'yes' }, { count: 0, at: 'now' }, { count: 0, at: 123 }]) {
      assert.equal(code(b.call('checkIn', m, p)), 'BAD_REQUEST', JSON.stringify(p));
    }
    assert.deepEqual(log(b, m), []);
  });
  test('最多 31 筆（30 棒出發加抵達終點）', () => {
    const { b, m } = world();
    for (let i = 0; i < 31; i++) assert.equal(code(b.call('checkIn', m, { count: i })), 'OK', `第 ${i + 1} 筆`);
    assert.equal(code(b.call('checkIn', m, { count: 31 })), 'BAD_REQUEST');
    assert.equal(log(b, m).length, 31);
  });
  test('只有管理員可清除紀錄', () => {
    const { b, a, g, m } = world();
    b.call('checkIn', m, { count: 0 });
    for (const t of [g, m]) assert.equal(code(b.call('resetTrack', t)), 'FORBIDDEN');
    assert.equal(log(b, m).length, 1);
    // 已有交棒紀錄：管理員也要帶確認字串（設計第一輪審查 12）
    assert.equal(code(b.call('resetTrack', a)), 'BAD_REQUEST');
    assert.equal(log(b, m).length, 1);
    assert.deepEqual(b.call('resetTrack', a, { confirm: '清除' }).data.log, []);
    assert.deepEqual(log(b, m), []);
  });
  test('試算表裡的紀錄被改壞時視為沒有紀錄，不會出錯', () => {
    const { b, m } = world();
    b.call('checkIn', m, { count: 0 });
    for (const bad of ['not json', '{"a":1}', '[1,2]', '["2027-04-10T06:00:00Z","x"]']) {
      b.setSetting('trackLog', bad);
      const r = b.call('getTrack', m);
      assert.equal(code(r), 'OK', bad);
      assert.ok(r.data.log.length <= 1, bad);
    }
  });
});

describe('位置分享連結 setShareLink', () => {
  test('隊員可儲存自己的連結，其他隊員看得到暱稱與連結', () => {
    const { b, m, m2 } = world();
    assert.deepEqual(b.call('setShareLink', m, { url: `  ${LINK}  ` }).data, { myLink: LINK });
    const mine = b.call('getTrack', m).data;
    assert.equal(mine.myLink, LINK);
    const other = b.call('getTrack', m2).data;
    assert.equal(other.myLink, '');
    assert.deepEqual(other.links, [{ nickname: '隊員甲', url: LINK }]);
  });
  test('親友拿不到任何連結，也不可儲存', () => {
    const { b, g, m } = world();
    b.call('setShareLink', m, { url: LINK });
    const r = b.call('getTrack', g);
    assert.equal(code(r), 'FORBIDDEN');
    assert.equal(r.data, undefined);
    assert.doesNotMatch(JSON.stringify(r), /maps\.app\.goo\.gl/);
    assert.equal(code(b.call('setShareLink', g, { url: LINK })), 'FORBIDDEN');
  });
  test('隊伍通話連結只給隊員（guest 整個被拒）；格式不對或沒填就是空的', () => {
    const { b, g, m } = world();
    assert.equal(b.call('getTrack', m).data.meetUrl, '');
    b.sheet('Settings').rows.push(['meetUrl', 'https://meet.google.com/abc-defg-hij']);
    assert.equal(b.call('getTrack', m).data.meetUrl, 'https://meet.google.com/abc-defg-hij');
    const denied = b.call('getTrack', g);
    assert.equal(code(denied), 'FORBIDDEN');
    assert.doesNotMatch(JSON.stringify(denied), /meet/);
    for (const bad of ['https://evil.example.com/abc-defg-hij', 'javascript:alert(1)', 'http://meet.google.com/abc-defg-hij', 'https://meet.google.com/abc-defg-hij?x=1']) {
      b.setSetting('meetUrl', bad);
      assert.equal(b.call('getTrack', m).data.meetUrl, '', bad);
    }
  });
  test('回應不含任何人的 email', () => {
    const { b, a, m, m2 } = world();
    b.call('setShareLink', m, { url: LINK });
    b.call('setShareLink', m2, { url: `${LINK}?g_st=ic` });
    for (const t of [a, m]) assert.doesNotMatch(JSON.stringify(b.call('getTrack', t).data), /@example\.com/);
  });
  test('只接受 Google 地圖分享連結', () => {
    const { b, m } = world();
    const bad = [
      undefined, 1, 'http://maps.app.goo.gl/AbCdEf12345', 'https://evil.example.com/maps.app.goo.gl/AbCdEf',
      'https://maps.app.goo.gl.evil.example.com/AbCdEf', 'javascript:alert(1)', 'https://maps.app.goo.gl/',
      'https://maps.app.goo.gl/AbCdEf12345"><script>', 'https://maps.app.goo.gl/AbCdEf12345#x', `${LINK}/${'a'.repeat(600)}`,
    ];
    for (const url of bad) assert.equal(code(b.call('setShareLink', m, { url })), 'BAD_REQUEST', String(url).slice(0, 60));
    assert.equal(b.call('getTrack', m).data.myLink, '');
  });
  test('空字串清除自己的連結，不影響別人', () => {
    const { b, m, m2 } = world();
    b.call('setShareLink', m, { url: LINK });
    b.call('setShareLink', m2, { url: `${LINK}?g_st=ic` });
    assert.deepEqual(b.call('setShareLink', m, { url: '' }).data, { myLink: '' });
    assert.deepEqual(b.call('getTrack', m).data.links, [{ nickname: '隊員乙', url: `${LINK}?g_st=ic` }]);
  });
  test('被撤銷的隊員，連結不再出現', () => {
    const { b, a, m, m2 } = world();
    b.call('setShareLink', m, { url: LINK });
    b.call('setUser', a, { email: 'm@example.com', status: 'revoked', role: 'member' });
    assert.deepEqual(b.call('getTrack', m2).data.links, []);
  });
  test('試算表裡被改成其他網址的連結不會回給前端', () => {
    const { b, m, m2 } = world();
    b.call('setShareLink', m, { url: LINK });
    b.setSetting('shareLinks', JSON.stringify({ 'm@example.com': 'https://evil.example.com/x' }));
    assert.deepEqual(b.call('getTrack', m2).data.links, []);
  });
});
