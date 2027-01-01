'use strict';
// 棒次表 v2 與登入憑證、地點清單（main）合併後的交互。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createBackend, ADMIN, GS_DIR } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const files = fs.readdirSync(GS_DIR).filter((f) => f.endsWith('.gs'));
const source = (file) => fs.readFileSync(path.join(GS_DIR, file), 'utf8');

/** 線上（main）的後端：有隊員、地點與已發出的網站憑證。 */
function live() {
  const b = createBackend({ setup: false });
  b.deploy('v1');
  b.context.setup();
  b.user('m@example.com', 'member', { nickname: '隊員甲' });
  b.user('g@example.com', 'guest', { nickname: '親友' });
  const signIn = (email) => b.call('signIn', b.token(email)).data.sessionToken;
  const as = (token) => (action, params = {}) => b.post({ ...params, action, sessionToken: token });
  b.admin();
  return { b, admin: as(signIn(ADMIN)), member: as(signIn('m@example.com')), guest: as(signIn('g@example.com')) };
}

describe('.gs 檔案', () => {
  test('Apps Script 所有檔案共用同一個全域範圍：最上層的函式與變數不可重名', () => {
    const seen = {};
    for (const file of files) {
      for (const [, name] of source(file).matchAll(/^(?:async\s+function|function|var|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) (seen[name] ||= []).push(file);
    }
    assert.equal(files.length, 18, files.join()); // 新增 .gs 檔時要一併確認版本常數與此清單
    assert.deepEqual(Object.entries(seen).filter(([, where]) => where.length > 1), []);
  });
  test('每個檔案都有相同的版本常數；少貼任何一個，預檢都會指名並停下', () => {
    const versions = files.map((file) => source(file).match(/^var FILE_VERSION_\w+ = '([^']+)';\s*$/m)?.[1]);
    assert.deepEqual([...new Set(versions)].length, 1, JSON.stringify(versions));
    assert.ok(files.includes('Session.gs') && files.includes('Places.gs') && files.includes('Chat.gs'));
    for (const file of ['Session.gs', 'Places.gs', 'Chat.gs']) {
      const { b } = live();
      b.deploy('v2', { omit: [file] });
      assert.throws(() => b.context.previewRelayV2(), (e) => e.message.includes(file), file);
    }
  });
});

describe('線上資料升級到 v2', () => {
  test('地點清單、設定與已發出的憑證都保留；v2 的 action 用網站憑證也照樣檢查角色；隊員不必是車長就能打卡', () => {
    const { b, admin, member, guest } = live();
    const place = member('savePlace', { category: 'stay', name: '示範旅館' }).data;
    const before = JSON.stringify(b.table('Places'));
    const secret = b.state.props.get('SESSION_SECRET');
    b.deploy('v2');
    b.context.upgradeRelayV2();
    assert.equal(JSON.stringify(b.table('Places')), before);
    assert.equal(b.state.props.get('SESSION_SECRET'), secret);
    assert.deepEqual(member('listPlaces').data.places.map((p) => [p.id, p.addedBy, p.mine]), [[place.id, '隊員甲', true]]);
    assert.equal(code(guest('listPlaces')), 'FORBIDDEN');
    assert.equal(code(guest('getTrack')), 'FORBIDDEN');

    const now = new Date().toISOString();
    const handoff = (eventId) => ({ eventId, run: admin('getTrack').data.run, kind: 'handoff', count: 0, deviceAt: now, sentAt: now });
    assert.equal(code(guest('checkIn', handoff('event-guest-1'))), 'FORBIDDEN');
    assert.equal(code(member('checkIn', handoff('event-member-1'))), 'OK');
    assert.deepEqual(b.table('TrackEvents').map((e) => [e.byEmail, e.car || '']), [['m@example.com', '']]);
    for (const action of ['setPace', 'applyCalibration', 'listRelayLog']) assert.equal(code(guest(action)), 'FORBIDDEN', action);
    assert.equal(code(member('listRelayLog')), 'FORBIDDEN');
    assert.equal(code(member('saveLegs', { version: admin('getLegs').data.version, captains: { A: ['隊員甲'], B: [] } })), 'FORBIDDEN');
    assert.equal(code(admin('saveLegs', { version: admin('getLegs').data.version, captains: { A: ['隊員甲'], B: [] } })), 'OK');
    assert.equal(code(member('checkIn', handoff('event-member-2'))), 'OK');
    assert.ok(b.table('TrackEvents').every((e) => e.byEmail === 'm@example.com'));
    assert.equal(admin('listRelayLog').data.entries.find((e) => e.field === 'captains').newValue, '隊員甲');

    const forged = b.post({ ...handoff('event-forged'), action: 'checkIn', sessionToken: 's1.e30.AAAA' });
    assert.equal(code(forged), 'UNAUTHENTICATED');
  });
  test('只有地點清單會自動建立：Legs 被改名時預檢停下，不補一張空表', () => {
    const { b } = live();
    b.deploy('v2');
    b.sheet('Legs').name = 'Legs 舊';
    for (const fn of ['previewRelayV2', 'upgradeRelayV2']) assert.throws(() => b.context[fn](), /找不到工作表：Legs/, fn);
    assert.equal(b.sheet('Legs'), null);
  });
  test('退回線上舊版再升級：憑證與地點都還能用', () => {
    const { b, member } = live();
    b.deploy('v2');
    b.context.upgradeRelayV2();
    member('savePlace', { category: 'food', name: '示範麵店' });
    b.deploy('v1');
    assert.equal(member('listPlaces').data.places.length, 1);
    assert.equal(code(member('checkIn', { count: 0 })), 'OK');
    b.deploy('v2');
    b.context.upgradeRelayV2();
    assert.equal(member('getTrack').data.handoffs.length, 1);
    assert.equal(member('listPlaces').data.places.length, 1);
  });
});

describe('AI 小幫手讀到的隊伍資料（v2）', () => {
  const API = 'https://api.anthropic.com/v1/messages';
  function chatWorld() {
    const w = live();
    w.b.state.props.set('ANTHROPIC_API_KEY', 'test-key');
    w.sent = [];
    w.b.state.fault = (url, options) => {
      if (url !== API) return undefined;
      w.sent.push(options.payload);
      const body = JSON.stringify({ content: [{ type: 'text', text: '好' }], stop_reason: 'end_turn' });
      return { getResponseCode: () => 200, getContentText: () => body, getAllHeaders: () => ({}), getHeaders: () => ({}) };
    };
    w.system = () => {
      const r = w.member('chat', { messages: [{ role: 'user', text: '嗨' }] });
      assert.equal(code(r), 'OK', JSON.stringify(r));
      return JSON.parse(w.sent.at(-1)).system[0].text;
    };
    w.upgrade = () => { w.b.deploy('v2'); w.b.context.upgradeRelayV2(); };
    w.save = (params) => {
      const r = w.admin('saveLegs', { version: w.admin('getLegs').data.version, ...params });
      assert.equal(code(r), 'OK', JSON.stringify(r));
    };
    return w;
  }
  const line = (text, leg) => text.split('\n').find((l) => l.startsWith(`第${leg}棒｜`));

  test('跑者、車別、配速是棒位帶出的生效值，單棒換人優先；和 getLegs 一致', () => {
    const w = chatWorld();
    w.upgrade();
    w.b.user('m2@example.com', 'member', { nickname: '隊員乙' });
    w.save({ slots: [{ slot: 'C', runner: '隊員甲', car: 'A', paceMinPerKm: 5.833 }] });
    w.save({ legs: [{ leg: 13, runner: '隊員乙', distanceKm: 8, ascentM: 345, descentM: 20 }] });
    // 儲存格留白、只靠棒位顯示的棒次也要正確
    for (const row of w.b.sheet('Legs').rows.slice(1)) if (String(row[0]) === '23') { row[3] = ''; row[4] = ''; row[5] = ''; }
    const text = w.system();
    const shown = w.admin('getLegs').data.legs;
    assert.deepEqual([3, 13, 23].map((n) => shown[n - 1].runner), ['隊員甲', '隊員乙', '隊員甲']);
    for (const leg of shown) assert.ok(line(text, leg.leg).includes(`跑者：${leg.runner || '未定'}`), `第 ${leg.leg} 棒`);
    assert.match(line(text, 23), /A 車.*每公里 5 分 50 秒/);
    assert.match(line(text, 13), /8 km.*上坡 345 m.*下坡 20 m/);
    assert.ok(text.includes('隊員甲：第 3、23 棒'));
    assert.ok(text.includes('上坡最多的前三名：第13棒（345 m）'));
    assert.match(text, /不要自己推算或說出任何一棒的起跑/);
  });
  test('進度和狀態卡一致：起跑不算完成一棒；有漏報時看目前棒次', () => {
    const w = chatWorld();
    w.upgrade();
    assert.ok(w.system().includes('目前進度：尚未起跑'));
    const report = (count, minutesAgo) => {
      const now = new Date().toISOString();
      const r = w.admin('checkIn', { eventId: `chat-${count}`, run: w.admin('getTrack').data.run, kind: 'handoff', count, at: new Date(Date.now() - minutesAgo * 60000).toISOString(), deviceAt: now, sentAt: now });
      assert.equal(code(r), 'OK', JSON.stringify(r));
    };
    report(0, 90);
    assert.ok(w.system().includes('目前進度：第 1 棒正在跑，已完成 0 棒'));
    report(2, 10); // 第 1 棒交接漏報
    assert.ok(w.system().includes('目前進度：第 3 棒正在跑，已完成 2 棒'));
  });
  test('備註或車輛說明裡寫了信箱也不送出；沒有 Google 姓名與地圖連結', () => {
    const w = chatWorld();
    w.upgrade();
    w.save({ cars: { A: '駕駛 隊員甲 driver.one@mail.example.com', B: '' }, legs: [{ leg: 1, note: '聯絡 someone@example.com', mapUrl: 'https://maps.app.goo.gl/RouteLink123' }] });
    w.system();
    assert.doesNotMatch(w.sent.at(-1), /@[A-Za-z0-9-]+\.|RouteLink123/);
    assert.match(w.sent.at(-1), /信箱已略過/);
  });
  test('換版後、升級前也能用，不會建立 v2 的工作表；升級保留當天用量', () => {
    const w = chatWorld();
    w.system(); // 線上舊版已用掉一則
    w.b.deploy('v2');
    assert.ok(w.system().includes('目前進度：尚未起跑'));
    assert.equal(w.b.sheet('Slots'), null);
    w.b.context.upgradeRelayV2();
    const r = w.member('chat', { messages: [{ role: 'user', text: '嗨' }] });
    assert.equal(r.data.remaining, 27);
    assert.equal(code(w.guest('chat', { messages: [{ role: 'user', text: '嗨' }] })), 'FORBIDDEN');
  });
});
