'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN, ACCESS_TOKEN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);

describe('ID token 驗證', () => {
  const b = createBackend();
  const bad = {
    'aud 不符': { aud: 'other-client' },
    'iss 不符': { iss: 'https://evil.example.com' },
    'email 未驗證': { email_verified: 'false' },
    '已過期': { exp: String(Math.floor(Date.now() / 1000) - 10) },
  };
  for (const [label, claims] of Object.entries(bad)) {
    test(`${label} → UNAUTHENTICATED`, () => assert.equal(code(b.call('me', b.token('x@example.com', claims))), 'UNAUTHENTICATED'));
  }
  test('未知 token、缺 token、非字串、超長 → UNAUTHENTICATED', () => {
    for (const t of ['a.b.c', undefined, '', 123, { a: 1 }, 'a'.repeat(10000), 'a b']) {
      assert.equal(code(b.call('me', t)), 'UNAUTHENTICATED');
    }
  });
  test('兩種 iss、布林 email_verified 皆接受', () => {
    assert.equal(code(b.call('me', b.token('i1@example.com', { iss: 'accounts.google.com' }))), 'OK');
    assert.equal(code(b.call('me', b.token('i2@example.com', { email_verified: true }))), 'OK');
  });
  test('email 一律轉小寫比較（含 ADMIN_EMAILS）', () => {
    const r = b.call('me', b.token('Admin@Example.COM'));
    assert.equal(r.data.role, 'admin');
    assert.equal(r.data.email, ADMIN);
  });
  test('以 token 雜湊快取：第二次不打 tokeninfo，TTL ≤ 300 秒且 key 不含原 token', () => {
    const t = b.token('c1@example.com');
    const count = () => b.state.fetchLog.filter((f) => f.url.includes('tokeninfo')).length;
    b.call('me', t);
    const n = count();
    b.call('me', t);
    assert.equal(count(), n);
    const entries = [...b.state.cache].filter(([k]) => k.startsWith('token:'));
    assert.ok(entries.every(([k, v]) => v.ttl <= 300 && !k.includes(t)));
  });
  test('TTL 不超過 token 剩餘有效期，過期後拒絕', () => {
    const c = createBackend();
    const t = c.token('c2@example.com', { exp: String(Math.floor(Date.now() / 1000) + 60) });
    assert.equal(code(c.call('me', t)), 'OK');
    assert.ok([...c.state.cache].filter(([k]) => k.startsWith('token:')).every(([, v]) => v.ttl <= 60));
    c.state.offset = 61000;
    assert.equal(code(c.call('me', t)), 'UNAUTHENTICATED');
  });
  test('tokeninfo 500 → INTERNAL 而非當作登入失效', () => {
    const c = createBackend();
    c.state.fault = (url) => (url.includes('tokeninfo') ? { getResponseCode: () => 500, getContentText: () => 'x', getAllHeaders: () => ({}) } : undefined);
    assert.equal(code(c.call('me', c.token('z@example.com'))), 'INTERNAL');
  });
});

// 契約第 4 節的最低角色。guest 看不到任何隊內資料；免登入的 publicProgress 另見 public-progress.test.js。
const MIN = {
  me: null, signIn: null, listMedia: 'member', initUpload: 'member', uploadChunk: 'member', uploadStatus: 'member',
  completeUpload: 'member', cancelUpload: 'member', updateMedia: 'member', deleteMedia: 'member', setMediaHidden: 'admin',
  getLegs: 'member', saveLegs: 'member', listUsers: 'admin', setUser: 'admin', setRoster: 'admin', adminStats: 'admin',
  listPlaces: 'member', savePlace: 'member', deletePlace: 'member', chat: 'member', lookupPlace: 'member', getPrep: 'member', setPrepCheck: 'member',
  getTrack: 'member', checkIn: 'member', setShareLink: 'member', resetTrack: 'admin',
  // 棒次表 v2 新增（設計 3.4、3.5、3.9）
  setPace: 'member', applyCalibration: 'member', listRelayLog: 'admin',
};
const RANK = { guest: 1, member: 2, admin: 3 };

describe('角色限制：每個 action × 每個身分', () => {
  const b = createBackend();
  const who = {
    anon: undefined,
    pending: b.user('p@example.com'),
    revoked: b.user('r@example.com', 'member'),
    guest: b.user('g@example.com', 'guest'),
    member: b.user('m@example.com', 'member'),
    admin: b.admin(),
  };
  b.call('setUser', b.admin(), { email: 'r@example.com', status: 'revoked', role: 'member' });

  for (const [action, min] of Object.entries(MIN)) {
    for (const [persona, token] of Object.entries(who)) {
      test(`${action} / ${persona}`, () => {
        const r = b.call(action, token, {});
        let expected = null;
        if (persona === 'anon') expected = 'UNAUTHENTICATED';
        else if (min && persona === 'pending') expected = 'PENDING';
        else if (min && persona === 'revoked') expected = 'REVOKED';
        else if (min && RANK[persona] < RANK[min]) expected = 'FORBIDDEN';
        if (expected) assert.equal(code(r), expected);
        else assert.ok(!['UNAUTHENTICATED', 'PENDING', 'REVOKED', 'FORBIDDEN', 'INTERNAL'].includes(code(r)), JSON.stringify(r));
      });
    }
  }
});

describe('me', () => {
  const b = createBackend();
  test('首次呼叫建立 pending 列，重複呼叫不重複建立', () => {
    const t = b.token('new@example.com', { name: 'New Person' });
    const r = b.call('me', t);
    assert.deepEqual(r.data, { status: 'pending', role: null, email: 'new@example.com', name: 'New Person', nickname: '', picture: 'https://example.com/a.png' });
    b.call('me', t);
    const rows = b.table('Users').filter((u) => u.email === 'new@example.com');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'pending');
    assert.ok(!Number.isNaN(Date.parse(rows[0].requestedAt)));
  });
  test('ADMIN_EMAILS 首次登入即 approved admin', () => {
    const r = b.call('me', b.admin());
    assert.equal(r.data.status, 'approved');
    assert.equal(r.data.role, 'admin');
  });
});

describe('錯誤格式與機密', () => {
  test('未知 action / 非 JSON / 空內容 → BAD_REQUEST', () => {
    const b = createBackend();
    for (const raw of ['', 'not json', '[1]', 'null', '{"action":"nope"}', '{"action":"__proto__"}', '{"action":"toString"}']) {
      assert.equal(JSON.parse(b.raw(raw)).error.code, 'BAD_REQUEST', raw);
    }
  });
  test('超大請求 → TOO_LARGE', () => {
    const b = createBackend();
    assert.equal(JSON.parse(b.raw('x'.repeat(9 * 1024 * 1024))).error.code, 'TOO_LARGE');
  });
  test('未預期例外 → INTERNAL，不含堆疊或內部訊息', () => {
    const b = createBackend();
    const t = b.admin();
    b.call('me', t);
    b.context.SpreadsheetApp.openById = () => { throw new Error(`SECRET-DETAIL ${ACCESS_TOKEN.slice(0, 4)}`); };
    const raw = b.raw(JSON.stringify({ action: 'getLegs', idToken: t }));
    assert.equal(JSON.parse(raw).error.code, 'INTERNAL');
    assert.doesNotMatch(raw, /SECRET-DETAIL|\.gs|\bat /);
  });
  test('Drive 錯誤與上傳全流程的回應都不含 access token', () => {
    const b = createBackend();
    const m = b.user('m@example.com', 'member');
    const seen = [];
    const original = b.raw;
    b.raw = (c) => { const out = original(c); seen.push(out); return out; };
    const done = b.upload(m);
    b.call('deleteMedia', m, { id: done.data.id });
    b.state.fault = (url) => (url.includes('/upload/drive') ? { getResponseCode: () => 500, getContentText: () => `boom Bearer ${ACCESS_TOKEN}`, getAllHeaders: () => ({}) } : undefined);
    const fail = b.upload(m);
    assert.equal(code(fail), 'INTERNAL');
    assert.ok(seen.length >= 5);
    for (const out of seen) assert.ok(!out.includes(ACCESS_TOKEN) && !out.includes('ya29.'), out);
    assert.ok(![...b.state.cache.values()].some((v) => v.value.includes(ACCESS_TOKEN)));
  });
});

describe('setup()', () => {
  test('建立八張表、30 棒、設定值與 Script Properties', () => {
    const b = createBackend();
    const header = (n) => b.sheet(n).getDataRange().getValues()[0];
    assert.deepEqual(header('Users'), ['email', 'name', 'nickname', 'picture', 'role', 'status', 'requestedAt', 'approvedAt', 'approvedBy']);
    assert.deepEqual(header('Media'), ['id', 'fileId', 'type', 'mimeType', 'name', 'caption', 'leg', 'uploaderEmail', 'createdAt', 'size', 'hidden', 'deleted']);
    assert.deepEqual(header('Legs'), ['leg', 'section', 'distanceKm', 'runner', 'car', 'paceMinPerKm', 'note', 'ascentM', 'descentM', 'start', 'end', 'mapUrl']);
    assert.deepEqual(header('Slots'), ['slot', 'runner', 'car', 'paceMinPerKm']);
    assert.deepEqual(header('TrackEvents'), ['id', 'run', 'kind', 'count', 'at', 'deviceAt', 'receivedAt', 'byEmail', 'byCar', 'delayMin', 'reason', 'refId', 'field', 'value']);
    assert.deepEqual(header('RelayLog'), ['at', 'byEmail', 'action', 'target', 'field', 'oldValue', 'newValue']);
    assert.equal(b.table('Slots').length, 10);
    assert.deepEqual(header('Uploads'), ['uploadId', 'email', 'size', 'mimeType', 'name', 'createdAt', 'expiresAt', 'status', 'lastActivityAt', 'progressBytes']);
    assert.equal(b.table('Legs').length, 30);
    const s = Object.fromEntries(b.table('Settings').map((r) => [r.key, r.value]));
    assert.deepEqual(Object.keys(s).sort(), ['allowedOrigins', 'chatPerUserDaily', 'chatTotalDaily', 'legsVersion', 'maxActiveUploads', 'maxImageBytes', 'maxTotalBytes', 'maxVideoBytes', 'relaySchema', 'startTime']);
    assert.equal(Number(s.relaySchema), 2);
    assert.equal(b.sheet('備份_Legs_v1'), null, '全新安裝沒有東西需要備份');
    assert.equal(Number(s.maxImageBytes), 20 * 2 ** 20);
    assert.equal(Number(s.maxVideoBytes), 200 * 2 ** 20);
    assert.equal(Number(s.maxTotalBytes), 5 * 2 ** 30);
    assert.equal(Number(s.maxActiveUploads), 5);
    assert.ok(b.state.props.get('SPREADSHEET_ID') && b.state.props.get('MEDIA_FOLDER_ID'));
  });
  test('重複執行冪等且不覆蓋資料', () => {
    const b = createBackend();
    b.user('m@example.com', 'member');
    b.setSetting('maxTotalBytes', '123');
    const snapshot = () => JSON.stringify([
      ['Users', 'Media', 'Legs', 'Slots', 'TrackEvents', 'RelayLog', 'Settings', 'Uploads'].map((n) => b.sheet(n).getDataRange().getValues()),
      [...b.state.props], b.state.spreadsheets.size, b.state.files.size,
    ]);
    const before = snapshot();
    b.context.setup();
    b.context.setup();
    assert.equal(snapshot(), before);
  });
});
