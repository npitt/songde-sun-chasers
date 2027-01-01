'use strict';
// 免登入的公開進度 publicProgress，以及「guest 看不到任何隊內資料」。依規格撰寫。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const ok = (r) => { assert.equal(code(r), 'OK', JSON.stringify(r.error)); return r.data; };
const MIN = 60000;
const KEYS = ['done', 'leg', 'now', 'runner', 'startAt', 'status', 'totalMs', 'total', 'updatedAt'].sort();

const RUNNER = '示範跑者甲'; // 第 1、11、21 棒（棒位 A）
const RUNNER6 = '示範跑者己'; // 第 6、16、26 棒（棒位 F）

// 誘餌：任何一個出現在公開回應裡都算外流。
const BAIT = {
  email: 'bait-reporter@example.com',
  googleName: 'BAIT-GOOGLE-NAME',
  nickname: '誘餌回報人',
  otherRunner: '誘餌其他跑者',
  legNote: '誘餌棒次備註',
  section: '誘餌路段名',
  mapUrl: 'https://maps.app.goo.gl/BaitLegMap123',
  shareUrl: 'https://maps.app.goo.gl/BaitShare12345',
  meetUrl: 'https://meet.google.com/bai-tbai-tba',
  coordinates: '23.987654, 121.987654',
  carText: '誘餌車輛說明',
  reason: '誘餌延誤原因',
  eventPrefix: 'bait-event-',
  userPicture: 'https://example.com/bait-picture.png',
};
const BAIT_STRINGS = [...Object.values(BAIT), '23.987654', 'BaitLegMap', 'BaitShare', 'bai-tbai', '@example.com', 'goo.gl', 'meet.google'];

const assertNoBait = (value, label = '') => {
  const text = JSON.stringify(value);
  for (const bait of BAIT_STRINGS) assert.ok(!text.includes(bait), `${label} 外流了 ${bait}：${text}`);
};

/** 只送 action，不帶任何憑證。 */
const raw = (b, extra = {}) => b.post({ action: 'publicProgress', ...extra });
/** 檢查回應的固定形狀與欄位之間的關係，回傳 data。 */
function shape(r) {
  const d = ok(r);
  assert.deepEqual(Object.keys(r).sort(), ['data', 'ok']);
  assert.deepEqual(Object.keys(d).sort(), KEYS);
  assert.ok(['before', 'race', 'done'].includes(d.status), d.status);
  assert.equal(d.total, 30);
  if (d.status === 'race') {
    assert.ok(Number.isInteger(d.leg) && d.leg >= 1 && d.leg <= 30, String(d.leg));
    assert.equal(d.done, d.leg - 1);
  } else {
    assert.equal(d.leg, null);
    assert.equal(d.runner, '');
    assert.equal(d.done, d.status === 'before' ? 0 : 30);
  }
  assert.equal(typeof d.runner, 'string');
  for (const key of ['updatedAt', 'startAt']) assert.ok(d[key] === null || !Number.isNaN(Date.parse(d[key])), `${key}=${d[key]}`);
  assert.ok(!Number.isNaN(Date.parse(d.now)));
  assert.ok(d.totalMs === null || (d.status === 'done' && Number.isInteger(d.totalMs) && d.totalMs >= 0), String(d.totalMs));
  return d;
}
const progress = (b) => shape(raw(b));
const withoutNow = (r) => { const copy = structuredClone(r); delete copy.data.now; return copy; };

/** 30 棒、棒位 A 與 F 有跑者，其他地方放滿誘餌。 */
function world() {
  const b = createBackend();
  const w = { b };
  b.admin();
  const join = (email, role, nickname) => b.user(email, role, { nickname, name: BAIT.googleName });
  join(BAIT.email, 'member', BAIT.nickname);
  join('a@example.com', 'member', RUNNER);
  join('f@example.com', 'member', RUNNER6);
  join('guest@example.com', 'guest', '示範親友');
  /** 撥過時鐘後 ID token 會過期，每次重新發。 */
  w.tok = (email = BAIT.email) => b.token(email, { name: BAIT.googleName, picture: BAIT.userPicture });
  w.as = (email, action, params) => b.call(action, w.tok(email), params);
  w.admin = (action, params) => b.call(action, b.admin(), params);
  w.now = () => Date.now() + b.state.offset;
  w.iso = (offset = 0) => new Date(w.now() + offset).toISOString();
  w.save = (patch) => ok(w.admin('saveLegs', { version: ok(w.admin('getLegs')).version, slots: [], ...patch }));
  w.scheduled = w.iso(60 * MIN);
  w.save({
    startTime: w.scheduled,
    slots: [
      { slot: 'A', runner: RUNNER }, { slot: 'B', runner: BAIT.otherRunner }, { slot: 'F', runner: RUNNER6 },
    ],
    cars: { A: BAIT.carText, B: BAIT.carText },
    legs: Array.from({ length: 30 }, (_, i) => ({
      leg: i + 1, distanceKm: 7, section: BAIT.section, note: BAIT.legNote, mapUrl: BAIT.mapUrl, start: BAIT.coordinates, end: BAIT.coordinates,
    })),
  });
  ok(w.as(BAIT.email, 'setShareLink', { url: BAIT.shareUrl }));
  ok(w.as('a@example.com', 'setShareLink', { url: `${BAIT.shareUrl}?g_st=ic` }));
  b.sheet('Settings').rows.push(['meetUrl', BAIT.meetUrl]);
  let n = 0;
  w.run = () => ok(w.admin('getTrack')).run;
  /** 新格式打卡；回傳 { eventId, params, data }。 */
  w.ev = (kind, count, extra = {}, email = BAIT.email) => {
    n += 1;
    const eventId = `${BAIT.eventPrefix}${n}`;
    const params = { eventId, run: w.run(), kind, count, deviceAt: w.iso(), sentAt: w.iso(), ...extra };
    const token = email === 'admin' ? b.admin() : w.tok(email);
    return { eventId, params, data: ok(b.call('checkIn', token, params)) };
  };
  /** 直接改儲存格（模擬手改試算表，不經過任何 action）。 */
  w.cell = (sheet, row, column, value) => {
    const rows = b.sheet(sheet).rows;
    rows[row][rows[0].indexOf(column)] = value;
  };
  return w;
}

/** 依序打卡 0..last，每次間隔 gap。 */
function runTo(w, last, gap = 30 * MIN) {
  for (let count = 0; count <= last; count += 1) {
    if (count) w.b.advance(gap);
    w.ev('handoff', count);
  }
}

describe('publicProgress：免登入', () => {
  const w = world();
  const { b } = w;
  w.ev('handoff', 0);
  const idToken = w.tok('a@example.com');
  const sessionToken = ok(b.call('signIn', w.tok('a@example.com'))).sessionToken;
  const credentials = {
    '不帶': {},
    '正確的 idToken': { idToken },
    '正確的 sessionToken': { sessionToken },
    '兩種都帶': { idToken, sessionToken },
    '亂寫的 idToken': { idToken: 'a.b.c' },
    '亂寫的 sessionToken': { sessionToken: 's1.e30.AAAA' },
    '過期的 idToken': { idToken: b.token('a@example.com', { exp: '1' }) },
    '別的應用程式的 idToken': { idToken: b.token('a@example.com', { aud: 'other' }) },
    '非字串': { idToken: 123, sessionToken: { a: 1 } },
    '空值': { idToken: null, sessionToken: '' },
    'guest': { idToken: w.tok('guest@example.com') },
    '從沒登入過的人': { idToken: w.tok('stranger@example.com') },
    '多餘參數': { leg: 30, status: 'done', runner: 'x', now: '2000-01-01T00:00:00Z' },
  };

  test('不帶、帶錯、帶對憑證，回應除 now 外都相同', () => {
    const base = withoutNow(raw(b));
    for (const [label, extra] of Object.entries(credentials)) {
      const r = raw(b, extra);
      shape(r);
      assert.deepEqual(withoutNow(r), base, label);
    }
  });
  test('完全不驗憑證：不打 tokeninfo、不產生簽章金鑰、不建立使用者', () => {
    const c = createBackend();
    const token = c.token('nobody@example.com');
    const fetched = c.state.fetchLog.length;
    const users = c.table('Users').length;
    const props = JSON.stringify([...c.state.props]);
    shape(raw(c, { idToken: token, sessionToken: 's1.e30.AAAA' }));
    shape(raw(c, { idToken: token }));
    assert.equal(c.state.fetchLog.length, fetched);
    assert.equal(c.table('Users').length, users);
    assert.equal(JSON.stringify([...c.state.props]), props);
  });
});

describe('除了 publicProgress，沒登入一律被拒', () => {
  const b = createBackend();
  const actions = b.context.getActions_();

  test('整張 action 表：只有 publicProgress 免登入', () => {
    assert.ok(Object.keys(actions).length > 30, '沒有列舉到 action 表');
    assert.deepEqual(Object.keys(actions).filter((name) => actions[name].isPublic), ['publicProgress']);
  });
  test('逐一呼叫每個 action：不帶或帶錯憑證 → UNAUTHENTICATED', () => {
    for (const name of Object.keys(actions).filter((a) => a !== 'publicProgress')) {
      for (const extra of [{}, { idToken: 'a.b.c' }, { sessionToken: 's1.e30.AAAA' }, { idToken: '', isPublic: true }]) {
        const r = b.post({ ...extra, action: name });
        assert.equal(code(r), 'UNAUTHENTICATED', `${name} ${JSON.stringify(extra)}`);
        assert.equal(r.data, undefined, name);
      }
    }
  });
  test('逐一呼叫：未核准、撤銷、guest 除了 me 與 signIn 一律被拒', () => {
    const guest = b.user('g@example.com', 'guest');
    const pending = b.user('p@example.com');
    const revoked = b.user('r@example.com', 'member');
    ok(b.call('setUser', b.admin(), { email: 'r@example.com', status: 'revoked', role: 'member' }));
    for (const name of Object.keys(actions).filter((a) => !['publicProgress', 'me', 'signIn'].includes(a))) {
      for (const [token, expected] of [[guest, 'FORBIDDEN'], [pending, 'PENDING'], [revoked, 'REVOKED']]) {
        const r = b.call(name, token);
        assert.equal(code(r), expected, name);
        assert.equal(r.data, undefined, name);
      }
    }
  });
});

describe('guest 看不到隊內資料', () => {
  const READS = ['listMedia', 'getLegs', 'listPlaces', 'getPrep', 'getTrack'];
  test('listMedia、getLegs、listPlaces、getPrep、getTrack：guest、pending、revoked 都被拒', () => {
    const w = world();
    const pending = w.b.user('p@example.com');
    ok(w.admin('setUser', { email: 'a@example.com', status: 'revoked', role: 'member' }));
    const guestSession = ok(w.b.call('signIn', w.tok('guest@example.com'))).sessionToken;
    for (const action of READS) {
      for (const [r, expected] of [
        [w.as('guest@example.com', action), 'FORBIDDEN'],
        [w.b.post({ action, sessionToken: guestSession }), 'FORBIDDEN'],
        [w.b.call(action, pending), 'PENDING'],
        [w.as('a@example.com', action), 'REVOKED'],
      ]) {
        assert.equal(code(r), expected, action);
        assert.equal(r.data, undefined);
        assertNoBait(r, action);
      }
    }
  });
  test('管理員把 guest 改成 member 後，同一張憑證立即可用；改回 guest 立即失效', () => {
    const w = world();
    const token = w.tok('guest@example.com');
    const session = ok(w.b.call('signIn', token)).sessionToken;
    for (const action of READS) assert.equal(code(w.b.call(action, token)), 'FORBIDDEN', action);
    assert.equal(ok(w.b.call('me', token)).role, 'guest');
    const set = (role) => ok(w.admin('setUser', { email: 'guest@example.com', status: 'approved', role, nickname: '示範親友' }));
    set('member');
    for (const action of READS) {
      assert.equal(code(w.b.call(action, token)), 'OK', action);
      assert.equal(code(w.b.post({ action, sessionToken: session })), 'OK', action);
    }
    set('guest');
    for (const action of READS) assert.equal(code(w.b.call(action, token)), 'FORBIDDEN', action);
  });
});

describe('publicProgress：進度內容', () => {
  test('還沒起跑', () => {
    const w = world();
    const d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.runner, d.done, d.updatedAt, d.totalMs], ['before', null, '', 0, null, null]);
    assert.ok(d.startAt === null || Date.parse(d.startAt) === Date.parse(w.scheduled), d.startAt);
    assertNoBait(d);
  });
  test('起跑、交接：第幾棒、跑者、完成數與時間', () => {
    const w = world();
    const start = w.ev('handoff', 0).data.handoffs[0].at;
    let d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.runner, d.done], ['race', 1, RUNNER, 0]);
    assert.equal(Date.parse(d.startAt), Date.parse(start));
    assert.equal(Date.parse(d.updatedAt), Date.parse(start));
    for (let count = 1; count <= 5; count += 1) { w.b.advance(30 * MIN); w.ev('handoff', count); }
    d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.runner, d.done, d.totalMs], ['race', 6, RUNNER6, 5, null]);
    assert.equal(Date.parse(d.startAt), Date.parse(start));
    assertNoBait(d);
  });
  test('缺漏（只有第 3、5 次交接）→ 第 6 棒、完成 5', () => {
    const w = world();
    w.ev('handoff', 3);
    w.b.advance(60 * MIN);
    w.ev('handoff', 5);
    const d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.runner, d.done], ['race', 6, RUNNER6, 5]);
  });
  test('已復原的不算', () => {
    const w = world();
    runTo(w, 4);
    w.b.advance(30 * MIN);
    const last = w.ev('handoff', 5);
    assert.equal(progress(w.b).leg, 6);
    w.ev('undo', 5, { refId: last.eventId });
    let d = progress(w.b);
    assert.deepEqual([d.leg, d.done], [5, 4]);
    const first = world();
    const only = first.ev('handoff', 0);
    first.ev('undo', 0, { refId: only.eventId });
    d = progress(first.b);
    assert.deepEqual([d.status, d.done, d.updatedAt], ['before', 0, null]);
  });
  test('舊場次的紀錄不算', () => {
    const w = world();
    runTo(w, 5);
    assert.equal(progress(w.b).leg, 6);
    ok(w.admin('resetTrack', { confirm: '清除' }));
    const d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.done, d.updatedAt, d.totalMs], ['before', null, 0, null, null]);
    w.ev('handoff', 0);
    assert.equal(progress(w.b).leg, 1);
  });
  test('未確認的衝突不算：順序不合的回報不推進棒次', () => {
    const w = world();
    runTo(w, 2);
    const before = progress(w.b);
    // 第 4 次交接的時間早於第 2 次 → 不採用，列為待確認
    const r = w.ev('handoff', 4, { deviceAt: w.iso(-45 * MIN) });
    assert.equal(r.data.outcome, 'conflict');
    w.b.advance(30000);
    const d = progress(w.b);
    assert.deepEqual([d.leg, d.done, d.updatedAt], [3, 2, before.updatedAt]);
  });
  test('未確認的衝突不算：同一次交接的另一筆時間不改變公開時間', () => {
    const w = world();
    runTo(w, 1);
    const before = progress(w.b);
    w.b.advance(10 * MIN);
    assert.equal(w.ev('handoff', 1, {}, 'a@example.com').data.outcome, 'conflict');
    const d = progress(w.b);
    assert.deepEqual([d.leg, d.done, d.updatedAt], [2, 1, before.updatedAt]);
  });

  test('完賽：totalMs 是第 1 棒出發到最後交接', () => {
    const w = world();
    const start = w.ev('handoff', 0).data.handoffs[0].at;
    w.b.advance(20 * 60 * MIN);
    const end = w.ev('handoff', 30).data.handoffs[1].at;
    const d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.runner, d.done], ['done', null, '', 30]);
    assert.equal(d.totalMs, Date.parse(end) - Date.parse(start));
    assert.equal(Date.parse(d.startAt), Date.parse(start));
    assert.equal(Date.parse(d.updatedAt), Date.parse(end));
    assertNoBait(d);
  });
  test('完賽但沒有第 1 棒出發的紀錄 → totalMs null（不可拿預定時間湊）', () => {
    const w = world();
    w.ev('handoff', 30);
    const d = progress(w.b);
    assert.equal(d.status, 'done');
    assert.equal(d.totalMs, null);
  });
  test('有出發但沒有最後交接 → 第 30 棒、totalMs null；完賽後復原也回到這樣', () => {
    const w = world();
    w.ev('handoff', 0);
    w.b.advance(60 * MIN);
    w.ev('handoff', 29);
    let d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.totalMs], ['race', 30, null]);
    w.b.advance(30 * MIN);
    const last = w.ev('handoff', 30);
    assert.ok(progress(w.b).totalMs > 0);
    w.ev('undo', 30, { refId: last.eventId });
    d = progress(w.b);
    assert.deepEqual([d.status, d.leg, d.done, d.totalMs], ['race', 30, 29, null]);
  });
});

describe('publicProgress：不外流', () => {
  test('各表放滿誘餌（含事件原因、準備狀態、衝突）：比賽各階段回應都不含', () => {
    const w = world();
    const check = (label) => { w.b.advance(30000); const r = raw(w.b); shape(r); assertNoBait(r, label); };
    check('賽前');
    runTo(w, 2);
    w.ev('delay', 2, { delayMin: 12, reason: BAIT.reason });
    w.ev('ready', 3, { field: 'ready', value: true });
    w.ev('handoff', 2, { deviceAt: w.iso(-5 * MIN), reason: BAIT.reason, delayMin: 3 });
    check('比賽中');
    w.b.advance(30 * MIN);
    w.ev('handoff', 30);
    check('完賽');
  });

  const showsRunner = (value) => {
    const w = world();
    w.ev('handoff', 0);
    w.cell('Legs', 1, 'runner', value);
    const d = progress(w.b);
    assert.deepEqual([d.status, d.leg], ['race', 1]);
    return d.runner;
  };
  const hidden = {
    '信箱': ['someone@example.com', '阿明 <someone@example.com>', 'someone＠example.com', 'x@qq.com', '阿明@gmail', 'some\u200bone@exa\u200bmple.com'],
    '(at) 寫法的信箱': ['someone(at)example.com', 'someone (at) example.com', 'someone(AT)example.com', 'someone[at]example.com', 'someone［at］example.com'],
    // 規格：網址只在有 ://、www. 或「網域/路徑」時擋
    '有通訊協定的網址': ['https://example.com/x', 'http://example.com', 'HTTPS://EXAMPLE.COM', '看這裡 https://maps.app.goo.gl/AbCdE'],
    '沒有通訊協定、有路徑的網址': ['maps.app.goo.gl/AbCdEf', 'example.com/path', 'meet.google.com/abc-defg-hij', 'facebook.com/阿明', 't.me/x', 'exa\u200bmple.com/a'],
    'www. 開頭的網址': ['www.example.com', 'WWW.EXAMPLE.COM', '看 www.example.com'],
    '電話（忽略空白與連字號後連續 8 位以上數字）': ['12345678', '0900-000-000', '09 0000 0000', '+886 900 000 000', '阿傑 0000-0000', '1 2-3 4-5 6-7 8',
      '0900.000.000', '0900_000_000', '(09)00/000/000', '0900\u2013000\u2014000', '09\u200b00000000', '０９００００００００'],
    'xxx-xxxx-xxx 代碼': ['abc-defg-hij', '通話 abc-defg-hij', 'abc\u2013defg\u2011hij', 'abc-\u200bdefg-hij'],
    '過長': ['長'.repeat(31), 'x'.repeat(500)],
  };
  for (const [label, values] of Object.entries(hidden)) {
    test(`跑者欄像${label} → runner 為空字串`, () => {
      const shown = values.map((value) => [value.slice(0, 60), showsRunner(value)]).filter(([, runner]) => runner !== '');
      assert.deepEqual(shown, []);
    });
  }
  test('一般暱稱照常顯示', () => {
    const values = ['長'.repeat(30), 'J.R.', 'Amy Lee', '小明 2.0', 'J.Lin', '阿@傑', 'J.Lin/阿傑', 'J.Lin/Ann', 'Hi@Jo', '阿傑1234567', 'Mary-Jane',
      'example.com']; // 單純網域不擋：和 J.Lin 這類暱稱分不出來
    const changed = values.map((value) => [value, showsRunner(value)]).filter(([value, runner]) => runner !== value);
    assert.deepEqual(changed, []);
  });
  test('棒位（Slots）的跑者欄填成信箱也一樣不外流', () => {
    const w = world();
    w.ev('handoff', 0);
    w.cell('Legs', 1, 'runner', ''); // 單棒空白才會用棒位的跑者
    w.cell('Slots', 1, 'runner', BAIT.email);
    const d = progress(w.b);
    assert.deepEqual([d.leg, d.runner], [1, '']);
  });
});

/** 記下所有會改變試算表、屬性、鎖的動作；回傳檢查函式（呼叫後解除監看）。 */
function watchWrites(b) {
  const writes = [];
  b.state.onWrite = (op, sheet) => writes.push(`${op} ${sheet}`);
  b.state.onSetValues = (sheet) => writes.push(`setValues ${sheet}`);
  const snapshot = () => JSON.stringify({
    props: [...b.state.props],
    sheets: [...b.state.spreadsheets.values()].map((s) => s.sheets.map((t) => [t.name, t.rows])),
    files: b.state.files.size,
    written: b.state.written.length,
    locks: b.state.lock.acquired,
  });
  const before = snapshot();
  return () => {
    b.state.onWrite = null;
    b.state.onSetValues = null;
    assert.deepEqual(writes, []);
    assert.equal(snapshot(), before, '不可寫工作表、屬性，也不可拿鎖');
    assert.equal(b.state.lock.held, false);
  };
}

describe('publicProgress：只讀', () => {
  test('各階段都不寫工作表與屬性、不拿鎖', () => {
    const w = world();
    const check = () => {
      w.b.advance(30000);
      const unchanged = watchWrites(w.b);
      progress(w.b);
      progress(w.b);
      unchanged();
    };
    check();
    runTo(w, 2);
    check();
    w.b.advance(30 * MIN);
    w.ev('handoff', 30);
    check();
  });
  test('別人持鎖時照樣可讀', () => {
    const w = world();
    w.ev('handoff', 0);
    w.b.state.lock.held = true;
    assert.equal(progress(w.b).leg, 1);
    w.b.state.lock.held = false;
  });
  test('舊版後端留下、尚未匯入的打卡：讀得到但不寫入', () => {
    const w = world();
    const rows = w.b.sheet('Settings').rows;
    if (!rows.some((r) => r && r[0] === 'trackLog')) rows.push(['trackLog', '']);
    w.b.setSetting('trackLog', JSON.stringify([w.iso(-MIN)]));
    const unchanged = watchWrites(w.b);
    const d = progress(w.b);
    assert.deepEqual([d.status, d.leg], ['race', 1]);
    unchanged();
  });
});

describe('publicProgress：資料不完整或壞掉', () => {
  /** 不出錯、形狀正確、不寫入。 */
  const survives = (b, label) => {
    b.state.cache.clear();
    const unchanged = watchWrites(b);
    const r = raw(b);
    assert.equal(code(r), 'OK', `${label} ${JSON.stringify(r)}`);
    const d = shape(r);
    assertNoBait(r, label);
    unchanged();
    return d;
  };

  test('完全還沒 setup()', () => {
    const b = createBackend({ setup: false });
    assert.equal(survives(b, '未 setup').status, 'before');
    assert.equal(b.state.spreadsheets.size, 0);
  });
  test('尚未升級（v1 資料）：看舊版打卡紀錄', () => {
    const b = createBackend({ setup: false });
    b.deploy('v1');
    b.context.setup();
    const m = b.user('m@example.com', 'member', { nickname: RUNNER });
    b.deploy('v2');
    assert.equal(survives(b, '未升級、未起跑').status, 'before');
    b.deploy('v1');
    ok(b.call('saveLegs', b.admin(), { version: ok(b.call('getLegs', m)).version, startTime: null, legs: [{ leg: 2, runner: RUNNER }] }));
    ok(b.call('checkIn', m, { count: 0 }));
    b.advance(1000);
    ok(b.call('checkIn', b.token('m@example.com'), { count: 1 }));
    b.deploy('v2');
    const d = survives(b, '未升級、比賽中');
    assert.deepEqual([d.status, d.leg, d.runner, d.done], ['race', 2, RUNNER, 1]);
  });
  for (const names of [['Settings'], ['TrackEvents'], ['Legs'], ['Slots'], ['Users'], ['Settings', 'TrackEvents', 'Legs', 'Slots', 'Users']]) {
    test(`缺工作表：${names.join('、')}`, () => {
      const w = world();
      w.ev('handoff', 0);
      const ss = w.b.state.spreadsheets.get(w.b.state.props.get('SPREADSHEET_ID'));
      ss.sheets = ss.sheets.filter((s) => !names.includes(s.name));
      survives(w.b, names.join());
    });
  }
  test('設定值被手改壞', () => {
    const bad = ['{broken', 'null', '[1,2]', 'someone@example.com', '-1', '9'.repeat(50)];
    for (const key of ['startTime', 'trackLog', 'trackSynced', 'trackRun', 'racePlan', 'relayConfig', 'relaySchema', 'legsVersion', 'shareLinks']) {
      const w = world();
      w.ev('handoff', 0);
      const rows = w.b.sheet('Settings').rows;
      if (!rows.some((r) => r && r[0] === key)) rows.push([key, '']);
      for (const value of bad) {
        w.b.setSetting(key, value);
        survives(w.b, `${key}=${value}`);
      }
    }
  });
  test('預定起跑時間寫壞 → startAt null', () => {
    const w = world();
    for (const value of ['someone@example.com', '明天早上', '{']) {
      w.b.setSetting('startTime', value);
      assert.equal(survives(w.b, value).startAt, null, value);
    }
  });
  test('事件、棒次、棒位的儲存格被手改壞', () => {
    const w = world();
    runTo(w, 2);
    for (const name of ['TrackEvents', 'Legs', 'Slots']) {
      const rows = w.b.sheet(name).rows;
      for (let r = 1; r < rows.length; r += 1) if (rows[r]) rows[r] = rows[r].map((v, c) => (c === 0 ? v : BAIT.email));
      survives(w.b, name);
    }
  });
  test('試算表整個打不開（沒有舊值可用）→ INTERNAL，訊息不含內部資訊', () => {
    const w = world();
    const id = w.b.state.props.get('SPREADSHEET_ID');
    w.b.state.cache.clear();
    w.b.context.SpreadsheetApp.openById = () => { throw new Error(`SECRET-DETAIL ${id} ${BAIT.email}`); };
    const text = w.b.raw(JSON.stringify({ action: 'publicProgress' }));
    const r = JSON.parse(text);
    assert.equal(code(r), 'INTERNAL');
    assert.deepEqual(Object.keys(r).sort(), ['error', 'ok']);
    assert.deepEqual(Object.keys(r.error).sort(), ['code', 'message']);
    assert.doesNotMatch(text, /SECRET-DETAIL|\.gs|\bat |@|Error|ss_/);
    assert.ok(!text.includes(id));
  });
});

/** 查一次公開進度，回傳 { d, opens }；opens 是這次查詢開啟試算表的次數。 */
function counted(b) {
  const open = b.context.SpreadsheetApp.openById;
  let opens = 0;
  b.context.SpreadsheetApp.openById = (id) => { opens += 1; return open(id); };
  try {
    return { d: progress(b), opens };
  } finally {
    b.context.SpreadsheetApp.openById = open;
  }
}
/** 下一次開啟試算表時（只一次）先執行 during。 */
function onNextOpen(b, during) {
  const open = b.context.SpreadsheetApp.openById;
  b.context.SpreadsheetApp.openById = (id) => {
    b.context.SpreadsheetApp.openById = open;
    during();
    return open(id);
  };
}
/** 下一次讀完 TrackEvents 之後（只一次）執行 during，讀到的仍是舊內容。 */
function afterNextEventRead(b, during) {
  const sheet = b.sheet('TrackEvents');
  const getRange = sheet.getRange;
  sheet.getRange = (...args) => {
    const range = getRange.apply(sheet, args);
    const getValues = range.getValues;
    range.getValues = () => {
      const values = getValues();
      sheet.getRange = getRange;
      during();
      return values;
    };
    return range;
  };
}

describe('publicProgress：快取', () => {
  test('25 秒內不重讀試算表，now 仍是當下；滿 25 秒重算', () => {
    const w = world();
    w.ev('handoff', 0);
    const first = progress(w.b);
    w.cell('Legs', 1, 'runner', RUNNER6); // 手改不經過任何 action
    for (const seconds of [5, 15]) { // 累計 5、20 秒
      w.b.advance(seconds * 1000);
      const { d, opens } = counted(w.b);
      assert.equal(opens, 0);
      assert.deepEqual({ ...d, now: 0 }, { ...first, now: 0 });
      assert.ok(Math.abs(Date.parse(d.now) - w.now()) < 2000, `now=${d.now}`);
    }
    w.b.advance(6000); // 累計 26 秒
    const { d, opens } = counted(w.b);
    assert.ok(opens > 0);
    assert.equal(d.runner, RUNNER6);
    assert.equal(counted(w.b).opens, 0, '重算後又可沿用');
  });
  test('更新中：其他請求拿舊值、不讀試算表；更新完拿新值', () => {
    const w = world();
    w.ev('handoff', 0);
    progress(w.b);
    w.cell('Legs', 1, 'runner', RUNNER6);
    w.b.advance(26000);
    let other;
    onNextOpen(w.b, () => { other = counted(w.b); });
    assert.equal(progress(w.b).runner, RUNNER6);
    assert.ok(other, '第一個請求應該重算');
    assert.deepEqual([other.d.runner, other.opens], [RUNNER, 0]);
    assert.ok(Math.abs(Date.parse(other.d.now) - w.now()) < 2000);
    assert.equal(progress(w.b).runner, RUNNER6);
  });
  test('舊值滿 35 秒就不再給：有人正在更新時，其他請求也自己算', () => {
    const w = world();
    w.ev('handoff', 0);
    progress(w.b);
    w.cell('Legs', 1, 'runner', RUNNER6);
    w.b.advance(36000);
    let other;
    onNextOpen(w.b, () => { other = counted(w.b); });
    progress(w.b);
    assert.ok(other.opens > 0);
    assert.equal(other.d.runner, RUNNER6);
  });
  test('算得慢的請求不蓋掉別人之後存入的較新結果', () => {
    const w = world();
    w.ev('handoff', 0);
    w.b.state.cache.clear();
    const stored = () => w.b.state.cache.get('publicProgress:2').value;
    let newer;
    onNextOpen(w.b, () => { w.b.advance(2000); progress(w.b); newer = stored(); });
    progress(w.b);
    assert.ok(newer);
    assert.equal(stored(), newer);
  });
  /** 建立快取、手改跑者、讓快取過期，再讓負責更新的請求失敗。 */
  const failedUpdate = () => {
    const w = world();
    w.ev('handoff', 0);
    progress(w.b);
    w.cell('Legs', 1, 'runner', RUNNER6);
    w.b.advance(26000);
    onNextOpen(w.b, () => { throw new Error('暫時打不開'); });
    assert.equal(code(raw(w.b)), 'INTERNAL');
    return w;
  };
  test('負責更新的請求失敗回 INTERNAL；10 秒內其他人仍拿舊值', () => {
    const w = failedUpdate();
    w.b.advance(8000);
    const { d, opens } = counted(w.b);
    assert.deepEqual([d.runner, opens], [RUNNER, 0]);
  });
  test('更新失敗超過 10 秒後，每個請求自己算，不再給舊值', () => {
    const w = failedUpdate();
    w.b.advance(11000);
    let other;
    onNextOpen(w.b, () => { other = counted(w.b); }); // 有人正在算時，另一個請求也自己算
    assert.equal(progress(w.b).runner, RUNNER6);
    assert.ok(other.opens > 0);
    assert.equal(other.d.runner, RUNNER6);
  });
  test('更新失敗超過 10 秒、試算表仍打不開 → INTERNAL，不回舊值', () => {
    const w = failedUpdate();
    w.b.advance(11000);
    w.b.context.SpreadsheetApp.openById = () => { throw new Error('一直打不開'); };
    for (let i = 0; i < 3; i += 1) { assert.equal(code(raw(w.b)), 'INTERNAL'); w.b.advance(1000); }
  });
  test('持續有人查而更新一直失敗：最舊的回應約 35 秒', () => {
    const w = world();
    w.ev('handoff', 0);
    progress(w.b);
    w.b.context.SpreadsheetApp.openById = () => { throw new Error('一直打不開'); };
    const served = [];
    for (let age = 1; age <= 100; age += 1) {
      w.b.advance(1000);
      if (raw(w.b).ok) served.push(age);
    }
    const oldest = Math.max(...served);
    assert.ok(oldest >= 30 && oldest <= 36, `最舊 ${oldest} 秒`);
  });
  test('沒有舊值時，同時進來的請求自己算', () => {
    const w = world();
    w.ev('handoff', 0);
    w.b.state.cache.clear();
    let other;
    onNextOpen(w.b, () => { other = counted(w.b); });
    assert.equal(progress(w.b).leg, 1);
    assert.ok(other.opens > 0);
    assert.equal(other.d.leg, 1);
  });

  /** 先查一次（建立快取），做一件事，下一次查詢必須是新內容。 */
  test('打卡、復原、更正、重置後的下一次查詢就是新內容', () => {
    const w = world();
    assert.equal(progress(w.b).status, 'before');
    w.ev('handoff', 0);
    assert.equal(progress(w.b).leg, 1);
    const second = w.ev('handoff', 1);
    assert.equal(progress(w.b).leg, 2);
    w.ev('undo', 1, { refId: second.eventId });
    assert.equal(progress(w.b).leg, 1);
    w.ev('fix', 4, { at: w.iso() }, 'admin');
    assert.equal(progress(w.b).leg, 5);
    ok(w.admin('resetTrack', { confirm: '清除' }));
    assert.equal(progress(w.b).status, 'before');
    ok(w.as(BAIT.email, 'checkIn', { count: 0 })); // 舊格式
    assert.equal(progress(w.b).leg, 1);
  });
  test('saveLegs（換人、改預定起跑時間）與改暱稱後的下一次查詢就是新內容', () => {
    const w = world();
    const later = w.iso(120 * MIN);
    progress(w.b);
    w.save({ startTime: later });
    assert.equal(Date.parse(progress(w.b).startAt), Date.parse(later));
    w.ev('handoff', 0);
    assert.equal(progress(w.b).runner, RUNNER);
    // 第 1 棒已開始，隊長要帶 fixStarted 才能更正
    w.save({ fixStarted: true, legs: [{ leg: 1, runner: RUNNER6 }] });
    assert.equal(progress(w.b).runner, RUNNER6);
    ok(w.admin('setUser', { email: 'f@example.com', status: 'approved', role: 'member', nickname: '改名後' }));
    assert.equal(progress(w.b).runner, '改名後');
  });
  test('ready、delay、重送、舊場次事件不觸發重讀', () => {
    const w = world();
    const old = w.ev('handoff', 0);
    ok(w.admin('resetTrack', { confirm: '清除' }));
    const first = w.ev('handoff', 0);
    progress(w.b);
    const quiet = (label) => assert.equal(counted(w.b).opens, 0, label);
    w.ev('ready', 1, { field: 'ready', value: true });
    quiet('ready');
    w.ev('delay', 0, { delayMin: 5 });
    quiet('delay');
    assert.equal(ok(w.as(BAIT.email, 'checkIn', first.params)).outcome, 'replayed');
    quiet('重送');
    assert.equal(ok(w.as(BAIT.email, 'checkIn', old.params)).outcome, 'stale');
    quiet('重送舊場次的事件');
    assert.equal(w.ev('handoff', 1, { run: old.params.run }).data.outcome, 'stale');
    quiet('舊場次的新事件');
  });
  test('handoff、undo、fix、resetTrack、saveLegs、setUser 觸發重讀', () => {
    const w = world();
    let second;
    const actions = {
      handoff: () => { w.ev('handoff', 0); second = w.ev('handoff', 1); },
      undo: () => w.ev('undo', 1, { refId: second.eventId }),
      fix: () => w.ev('fix', 0, { at: w.iso() }, 'admin'),
      saveLegs: () => w.save({ legs: [{ leg: 30, note: '改備註' }] }),
      setUser: () => ok(w.admin('setUser', { email: 'guest@example.com', status: 'approved', role: 'member', nickname: '示範親友' })),
      resetTrack: () => ok(w.admin('resetTrack', { confirm: '清除' })),
    };
    for (const [name, act] of Object.entries(actions)) {
      progress(w.b);
      assert.equal(counted(w.b).opens, 0, `${name} 之前應該用快取`);
      act();
      assert.ok(counted(w.b).opens > 0, name);
    }
  });
  for (const withOld of [false, true]) {
    test(`讀取期間有人打卡，舊結果寫回後下一次仍重算（${withOld ? '有' : '沒有'}舊值）`, () => {
      const w = world();
      w.ev('handoff', 0);
      if (withOld) { progress(w.b); w.b.advance(40000); } else w.b.state.cache.clear();
      let checked = false;
      afterNextEventRead(w.b, () => { w.ev('handoff', 1); checked = true; });
      raw(w.b);
      assert.ok(checked, '沒有在讀取期間插入打卡');
      assert.equal(progress(w.b).leg, 2);
    });
  }
  test('事件已存但後續寫入失敗：下一次查詢就是新內容', () => {
    const w = world();
    w.ev('handoff', 0);
    assert.equal(progress(w.b).leg, 1);
    const run = w.run();
    const token = w.tok();
    w.b.state.onWrite = (op, sheet) => { if (sheet === 'Settings') throw new Error('injected'); };
    const r = w.b.call('checkIn', token, { eventId: 'half-written-1', run, kind: 'handoff', count: 1, deviceAt: w.iso(), sentAt: w.iso() });
    w.b.state.onWrite = null;
    assert.equal(code(r), 'INTERNAL');
    assert.equal(w.b.table('TrackEvents').length, 2, '事件應已存下');
    assert.equal(progress(w.b).leg, 2);
  });

  /**
   * 讓快取裡出現公開進度會用到的所有項目（不依賴鍵名）：建立、打卡後失效、過期後更新。
   * expired 時停在「有舊值且已過期」的狀態。
   */
  const filled = (expired) => {
    const w = world();
    progress(w.b);
    w.b.state.cache.clear(); // 清掉登入快取，剩下的都是公開進度的
    progress(w.b);
    w.ev('handoff', 0);
    for (const key of [...w.b.state.cache.keys()]) if (key.startsWith('token:')) w.b.state.cache.delete(key);
    progress(w.b);
    w.b.advance(40000);
    progress(w.b);
    if (expired) w.b.advance(40000);
    const keys = [...w.b.state.cache.keys()].filter((key) => !key.startsWith('token:'));
    assert.ok(keys.length > 0, '沒有寫入快取');
    const saved = new Map([...w.b.state.cache].map(([key, entry]) => [key, { ...entry }]));
    const restore = () => { w.b.state.cache = new Map([...saved].map(([key, entry]) => [key, { ...entry }])); };
    return { ...w, keys, restore };
  };
  /** 逐一污染每個鍵，再全部一起污染；每次查詢都要正確且不外漏。 */
  const pollute = (change) => {
    for (const expired of [false, true]) {
      const w = filled(expired);
      w.restore();
      const base = withoutNow(raw(w.b));
      for (const targets of [...w.keys.map((key) => [key]), w.keys]) {
        w.restore();
        for (const key of targets) {
          const entry = w.b.state.cache.get(key);
          if (entry) entry.value = change(entry.value);
        }
        const r = raw(w.b);
        const label = `${expired ? '過期' : '未過期'} ${targets.join()}`;
        assert.equal(code(r), 'OK', label);
        shape(r);
        assertNoBait(r, label);
        assert.deepEqual(withoutNow(r), base, label);
      }
    }
  };
  /** 改寫快取裡的 JSON：mutate 套用在每一層物件上；不是 JSON 的項目整個換成誘餌。 */
  const tamper = (mutate) => (value) => {
    const walk = (node) => {
      if (!node || typeof node !== 'object') return node;
      for (const child of Object.values(node)) walk(child);
      if (!Array.isArray(node)) mutate(node);
      return node;
    };
    let parsed;
    try { parsed = JSON.parse(value); } catch { return BAIT.email; }
    return typeof parsed === 'object' && parsed ? JSON.stringify(walk(parsed)) : JSON.stringify(BAIT.email);
  };
  const garble = {
    '不是 JSON': () => 'not json {',
    '空字串': () => '',
    'null': () => 'null',
    '數字': () => '123',
    '陣列': () => '[]',
    '空物件': () => '{}',
    '誘餌字串': () => JSON.stringify(BAIT.email),
    '截斷': (v) => v.slice(0, Math.floor(v.length / 2)),
  };
  for (const [label, change] of Object.entries(garble)) {
    test(`快取內容壞掉（${label}）：照常回應`, () => pollute(change));
  }
  test('快取含多餘欄位（含誘餌）：不外漏', () => {
    pollute(tamper((node) => Object.assign(node, {
      email: BAIT.email, name: BAIT.googleName, by: BAIT.nickname, eventId: `${BAIT.eventPrefix}9`, links: [BAIT.shareUrl],
      meetUrl: BAIT.meetUrl, cars: BAIT.carText, note: BAIT.legNote, conflicts: [{ reason: BAIT.reason }],
    })));
  });
  test('快取的欄位值被換成誘餌：不外漏', () => {
    for (const field of ['runner', 'status', 'updatedAt', 'startAt', 'leg', 'done', 'totalMs']) {
      for (const bait of [BAIT.email, BAIT.shareUrl]) {
        pollute(tamper((node) => { if (field in node) node[field] = bait; }));
      }
    }
  });
  test('快取裡就算有 now 也不沿用', () => {
    const w = filled(false);
    const change = tamper((node) => { node.now = '2000-01-01T00:00:00.000Z'; });
    for (const key of w.keys) { const entry = w.b.state.cache.get(key); entry.value = change(entry.value); }
    const d = progress(w.b);
    assert.ok(Math.abs(Date.parse(d.now) - w.now()) < 2000, d.now);
  });

  /** 讓指定的快取操作丟錯；match 決定哪些 key 受影響。 */
  const breakCache = (b, ops, match = () => true) => {
    const real = b.context.CacheService.getScriptCache();
    const broken = {};
    for (const op of ['get', 'put', 'remove']) {
      broken[op] = (key, ...rest) => {
        if (ops.includes(op) && match(key)) throw new Error(`cache ${op} 故障`);
        return real[op](key, ...rest);
      };
    }
    b.context.CacheService = { getScriptCache: () => broken };
  };
  const notLogin = (key) => !key.startsWith('token:'); // 登入驗證的快取不在本規格範圍
  for (const ops of [['get'], ['put'], ['remove'], ['get', 'put', 'remove']]) {
    test(`公開進度的快取 ${ops.join('、')} 丟錯：讀取照常，打卡、重置成功`, () => {
      const w = world();
      progress(w.b);
      breakCache(w.b, ops, notLogin);
      assert.equal(progress(w.b).status, 'before');
      w.ev('handoff', 0); // 用 Google ID token
      w.b.advance(200000);
      assert.equal(progress(w.b).leg, 1);
      ok(w.admin('resetTrack', { confirm: '清除' }));
      w.b.advance(200000);
      assert.equal(progress(w.b).status, 'before');
    });
    test(`整個 CacheService 的 ${ops.join('、')} 丟錯：公開進度照常，網站憑證打卡成功`, () => {
      const w = world();
      const sessionToken = ok(w.b.call('signIn', w.tok())).sessionToken;
      const run = w.run();
      breakCache(w.b, ops);
      assert.equal(progress(w.b).status, 'before');
      const params = { eventId: 'broken-cache-1', run, kind: 'handoff', count: 0, deviceAt: w.iso(), sentAt: w.iso() };
      ok(w.b.post({ ...params, action: 'checkIn', sessionToken }));
      assert.equal(w.b.table('TrackEvents').length, 1);
      w.b.advance(200000);
      assert.equal(progress(w.b).leg, 1);
    });
  }
});
