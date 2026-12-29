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
    assert.equal(files.length, 16, files.join()); // 新增 .gs 檔時要一併確認版本常數與此清單
    assert.deepEqual(Object.entries(seen).filter(([, where]) => where.length > 1), []);
  });
  test('每個檔案都有相同的版本常數；少貼任何一個，預檢都會指名並停下', () => {
    const versions = files.map((file) => source(file).match(/^var FILE_VERSION_\w+ = '([^']+)';\s*$/m)?.[1]);
    assert.deepEqual([...new Set(versions)].length, 1, JSON.stringify(versions));
    assert.ok(files.includes('Session.gs') && files.includes('Places.gs'));
    for (const file of ['Session.gs', 'Places.gs']) {
      const { b } = live();
      b.deploy('v2', { omit: [file] });
      assert.throws(() => b.context.previewRelayV2(), (e) => e.message.includes(file), file);
    }
  });
});

describe('線上資料升級到 v2', () => {
  test('地點清單、設定與已發出的憑證都保留；v2 的 action 用網站憑證也照樣檢查角色與車長', () => {
    const { b, admin, member, guest } = live();
    const place = member('savePlace', { category: 'stay', name: '示範旅館' }).data;
    const before = JSON.stringify(b.table('Places'));
    const secret = b.state.props.get('SESSION_SECRET');
    b.deploy('v2');
    b.context.upgradeRelayV2();
    assert.equal(JSON.stringify(b.table('Places')), before);
    assert.equal(b.state.props.get('SESSION_SECRET'), secret);
    assert.deepEqual(member('listPlaces').data.places.map((p) => [p.id, p.addedBy, p.mine]), [[place.id, '隊員甲', true]]);
    assert.deepEqual(guest('listPlaces').data.places, []);

    const now = new Date().toISOString();
    const handoff = (eventId) => ({ eventId, run: admin('getTrack').data.run, kind: 'handoff', count: 0, deviceAt: now, sentAt: now });
    assert.equal(code(guest('checkIn', handoff('event-guest-1'))), 'FORBIDDEN');
    assert.equal(code(member('checkIn', handoff('event-member-1'))), 'FORBIDDEN');
    for (const action of ['setPace', 'applyCalibration', 'listRelayLog']) assert.equal(code(guest(action)), 'FORBIDDEN', action);
    assert.equal(code(member('listRelayLog')), 'FORBIDDEN');
    assert.equal(code(member('saveLegs', { version: admin('getLegs').data.version, captains: { A: ['隊員甲'], B: [] } })), 'FORBIDDEN');
    assert.equal(code(admin('saveLegs', { version: admin('getLegs').data.version, captains: { A: ['隊員甲'], B: [] } })), 'OK');
    assert.equal(code(member('checkIn', handoff('event-member-2'))), 'OK');
    assert.deepEqual(b.table('TrackEvents').map((e) => e.byEmail), ['m@example.com']);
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
