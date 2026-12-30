'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const HOUR = 3600000;
const DAY = 24 * HOUR;
const withSession = (b, sessionToken, action, params = {}) => b.post({ ...params, action, sessionToken });
function signedIn(b, email, role, nickname) {
  if (role) b.user(email, role, { nickname });
  const r = b.call('signIn', b.token(email));
  assert.equal(code(r), 'OK');
  return r.data;
}

describe('網站登入憑證 signIn', () => {
  test('用 Google ID token 換到憑證，效期 3 天，並附上身分資料', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    assert.match(s.sessionToken, /^s1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const left = Date.parse(s.expiresAt) - (Date.now() + b.state.offset);
    assert.ok(Math.abs(left - 3 * DAY) < 5000, `效期 ${left}`);
    assert.equal(s.me.nickname, '隊員甲');
    assert.equal(s.me.role, 'member');
  });
  test('Google token 過期一小時後，憑證仍可使用；權限與用 ID token 時相同', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    const g = signedIn(b, 'g@example.com', 'guest', '親友');
    b.advance(5 * HOUR);
    assert.equal(withSession(b, s.sessionToken, 'me').data.email, 'm@example.com');
    // 棒次表 v2：隊員被指定為車長後才能打卡
    assert.equal(code(withSession(b, s.sessionToken, 'checkIn', { count: 0 })), 'FORBIDDEN');
    const { version } = b.call('getLegs', b.admin()).data;
    assert.equal(code(b.call('saveLegs', b.admin(), { version, captains: { A: ['隊員甲'], B: [] } })), 'OK');
    assert.equal(code(withSession(b, s.sessionToken, 'checkIn', { count: 0 })), 'OK');
    assert.equal(code(withSession(b, s.sessionToken, 'listUsers')), 'FORBIDDEN');
    assert.equal(code(withSession(b, g.sessionToken, 'checkIn', { count: 1 })), 'FORBIDDEN');
  });
  test('尚未核准的人也拿得到憑證，但仍然只能呼叫 me', () => {
    const b = createBackend();
    const s = signedIn(b, 'new@example.com');
    assert.equal(withSession(b, s.sessionToken, 'me').data.status, 'pending');
    assert.equal(code(withSession(b, s.sessionToken, 'getLegs')), 'PENDING');
  });
  test('撤銷立刻生效：憑證還沒過期也不能用', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    b.call('setUser', b.admin(), { email: 'm@example.com', status: 'revoked', role: 'member' });
    assert.equal(code(withSession(b, s.sessionToken, 'getLegs')), 'REVOKED');
    assert.equal(withSession(b, s.sessionToken, 'me').data.session, undefined);
  });
  test('固定管理員用憑證仍是管理員', () => {
    const b = createBackend();
    const s = signedIn(b, ADMIN);
    assert.equal(code(withSession(b, s.sessionToken, 'listUsers')), 'OK');
  });
  test('超過 3 天沒開站 → 過期', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    b.advance(3 * DAY + 60000);
    assert.equal(code(withSession(b, s.sessionToken, 'me')), 'UNAUTHENTICATED');
  });
  test('竄改、偽造、格式錯誤的憑證一律 UNAUTHENTICATED', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    const [prefix, payload, sig] = s.sessionToken.split('.');
    const forged = Buffer.from(JSON.stringify({ e: ADMIN, n: 'x', p: '', i: 1, t: 1, x: 9999999999 })).toString('base64url');
    const bad = [
      `${prefix}.${forged}.${sig}`, `${prefix}.${payload}.${sig.slice(0, -2)}AA`, `${prefix}.${payload}.`, `${prefix}.${payload}`,
      `s2.${payload}.${sig}`, '', 'abc', 123, null, { a: 1 }, `${s.sessionToken} `, 'x'.repeat(5000),
    ];
    for (const t of bad) assert.equal(code(withSession(b, t, 'me')), 'UNAUTHENTICATED', String(t).slice(0, 40));
    assert.equal(code(withSession(b, s.sessionToken, 'me')), 'OK');
  });
  test('別的金鑰簽的憑證無效；刪除金鑰後所有憑證失效', () => {
    const b = createBackend();
    const other = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    signedIn(other, 'm@example.com', 'member', '隊員甲');
    assert.equal(code(withSession(other, s.sessionToken, 'me')), 'UNAUTHENTICATED');
    b.state.props.delete('SESSION_SECRET');
    assert.equal(code(withSession(b, s.sessionToken, 'me')), 'UNAUTHENTICATED');
  });
  test('金鑰與憑證不會出現在回應以外的地方，也不寫進記錄', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    const secret = b.state.props.get('SESSION_SECRET');
    assert.ok(secret.length >= 100);
    for (const action of ['me', 'getLegs', 'getTrack']) assert.ok(!JSON.stringify(withSession(b, s.sessionToken, action)).includes(secret));
    assert.ok(!b.state.logs.join('\n').includes(secret));
    assert.ok(!b.state.logs.join('\n').includes(s.sessionToken));
  });
  test('不能拿憑證呼叫 signIn 換新憑證', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    assert.equal(code(withSession(b, s.sessionToken, 'signIn')), 'UNAUTHENTICATED');
    assert.equal(code(b.post({ action: 'signIn', idToken: b.token('m@example.com'), sessionToken: 'x' })), 'UNAUTHENTICATED');
  });
});

describe('開站時延長時效（me 換發）', () => {
  test('用不到 6 小時不換發；超過後換發，時效重新起算 3 天', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    b.advance(2 * HOUR);
    assert.equal(withSession(b, s.sessionToken, 'me').data.session, undefined);
    b.advance(2 * DAY);
    const renewed = withSession(b, s.sessionToken, 'me').data.session;
    const left = Date.parse(renewed.expiresAt) - (Date.now() + b.state.offset);
    assert.ok(Math.abs(left - 3 * DAY) < 5000);
    b.advance(2 * DAY); // 舊憑證此時已過期，新憑證還能用
    assert.equal(code(withSession(b, s.sessionToken, 'me')), 'UNAUTHENTICATED');
    assert.equal(code(withSession(b, renewed.sessionToken, 'getLegs')), 'OK');
  });
  test('只有 me 會換發，其他操作的回應不含憑證', () => {
    const b = createBackend();
    const s = signedIn(b, 'm@example.com', 'member', '隊員甲');
    b.advance(DAY);
    for (const action of ['getLegs', 'getTrack', 'listMedia']) {
      assert.doesNotMatch(JSON.stringify(withSession(b, s.sessionToken, action)), /sessionToken/);
    }
  });
  test('用 Google ID token 呼叫 me 不換發（回應格式不變）', () => {
    const b = createBackend();
    const t = b.user('m@example.com', 'member', { nickname: '隊員甲' });
    assert.deepEqual(Object.keys(b.call('me', t).data).sort(), ['email', 'name', 'nickname', 'picture', 'role', 'status']);
  });
  test('一直有開站也只能延長到登入後 30 天，之後必須重新用 Google 登入', () => {
    const b = createBackend();
    let token = signedIn(b, 'm@example.com', 'member', '隊員甲').sessionToken;
    let days = 0;
    for (; days < 28; days += 2) {
      b.advance(2 * DAY);
      const r = withSession(b, token, 'me');
      assert.equal(code(r), 'OK', `第 ${days + 2} 天`);
      token = r.data.session.sessionToken;
    }
    b.advance(DAY); // 第 29 天：仍可換發，但效期被上限截短
    const last = withSession(b, token, 'me').data.session;
    const left = Date.parse(last.expiresAt) - (Date.now() + b.state.offset);
    assert.ok(left <= DAY + 5000 && left > 0, `剩餘 ${left}`);
    b.advance(DAY + 60000); // 滿 30 天
    assert.equal(code(withSession(b, last.sessionToken, 'me')), 'UNAUTHENTICATED');
    assert.equal(code(b.call('signIn', b.token('m@example.com'))), 'OK');
  });
});
