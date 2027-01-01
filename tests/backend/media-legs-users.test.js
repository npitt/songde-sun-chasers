'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
function world() {
  const b = createBackend();
  return {
    b, a: b.admin(),
    g: b.user('g@example.com', 'guest'),
    m: b.user('m@example.com', 'member', { nickname: '隊員甲' }),
    m2: b.user('m2@example.com', 'member', { nickname: '隊員乙' }),
  };
}
const list = (b, t, p) => b.call('listMedia', t, p).data;
const EMAIL = /[\w.+-]+@example\.com/;

describe('listMedia', () => {
  const w = world();
  const { b, a, g, m, m2 } = w;
  const made = [];
  for (let i = 0; i < 65; i++) {
    const video = i % 5 === 0;
    b.state.offset += 1000;
    made.push(b.upload(i % 2 ? m2 : m, { mimeType: video ? 'video/mp4' : 'image/jpeg', leg: (i % 3) + 1 }).data);
  }
  const newest = [...made].reverse().map((x) => x.id);

  test('預設 30、上限 60、新到舊、cursor 走完不重不漏', () => {
    assert.equal(list(b, m).items.length, 30);
    assert.equal(list(b, m, { limit: 1000 }).items.length, 60);
    const ids = [];
    let cursor;
    do {
      const page = list(b, m, { limit: 20, cursor });
      ids.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(ids, newest);
    assert.equal(list(b, m, { limit: 60, cursor: list(b, m, { limit: 60 }).nextCursor }).nextCursor, null);
  });
  test('type / leg / uploader 篩選', () => {
    assert.ok(list(b, m, { type: 'video', limit: 60 }).items.every((x) => x.type === 'video'));
    assert.equal(list(b, m, { type: 'video', limit: 60 }).items.length, 13);
    assert.ok(list(b, m, { leg: 2, limit: 60 }).items.every((x) => x.leg === 2));
    const u = list(b, m, { uploader: '隊員乙', limit: 60 }).items;
    assert.equal(u.length, 32);
    assert.ok(u.every((x) => x.uploaderNickname === '隊員乙'));
  });
  test('非法參數 → BAD_REQUEST', () => {
    for (const p of [{ limit: 0 }, { limit: -1 }, { limit: 'a' }, { cursor: 'zzz' }, { type: 'doc' }, { leg: 99 }]) {
      assert.equal(code(b.call('listMedia', m, p)), 'BAD_REQUEST', JSON.stringify(p));
    }
  });
  test('非 admin 拿不到任何 email；mine 正確', () => {
    for (const t of [m2, m]) assert.doesNotMatch(JSON.stringify(list(b, t, { limit: 60 })), EMAIL);
    assert.ok(list(b, m, { limit: 60 }).items.every((x) => x.mine === (x.uploaderNickname === '隊員甲')));
  });
  test('guest 拿不到媒體清單', () => {
    const r = b.call('listMedia', g);
    assert.equal(code(r), 'FORBIDDEN');
    assert.equal(r.data, undefined);
  });
  test('hidden 僅 admin 可見且帶 true；取消隱藏可復原', () => {
    const id = made[64].id;
    const r = b.call('setMediaHidden', a, { id, hidden: true });
    assert.equal(r.data.hidden, true);
    assert.ok(!list(b, m2).items.some((x) => x.id === id));
    assert.ok(!list(b, m).items.some((x) => x.id === id));
    assert.equal(list(b, a).items[0].hidden, true);
    b.call('setMediaHidden', a, { id, hidden: false });
    assert.equal(list(b, m).items[0].id, id);
    assert.equal(code(b.call('setMediaHidden', a, { id, hidden: 'true' })), 'BAD_REQUEST');
  });
});

describe('updateMedia / deleteMedia', () => {
  const { b, a, g, m, m2 } = world();
  test('本人可改、leg 可設回 null、caption 可清空', () => {
    const { id } = b.upload(m, { caption: 'x', leg: 1 }).data;
    const r = b.call('updateMedia', m, { id, caption: '', leg: null });
    assert.equal(r.data.caption, '');
    assert.equal(r.data.leg, null);
  });
  test('他人（非 admin）→ FORBIDDEN；admin 可改可刪', () => {
    const { id } = b.upload(m).data;
    assert.equal(code(b.call('updateMedia', m2, { id, caption: 'z' })), 'FORBIDDEN');
    assert.equal(code(b.call('deleteMedia', m2, { id })), 'FORBIDDEN');
    assert.equal(b.call('updateMedia', a, { id, caption: 'z' }).data.mine, false);
    assert.equal(code(b.call('deleteMedia', a, { id })), 'OK');
  });
  test('刪除：檔案進垃圾桶、取消共用、列標記 deleted、清單過濾、再操作 NOT_FOUND', () => {
    const { id, fileId } = b.upload(m).data;
    assert.deepEqual(b.call('deleteMedia', m, { id }).data, {});
    const file = b.state.files.get(fileId);
    assert.equal(file.trashed, true);
    assert.equal(file.permissions.length, 0);
    const row = b.table('Media').find((r) => r.id === id);
    assert.match(String(row.deleted), /true/i);
    assert.ok(!list(b, a).items.some((x) => x.id === id));
    assert.equal(code(b.call('deleteMedia', m, { id })), 'NOT_FOUND');
    assert.equal(code(b.call('updateMedia', a, { id, caption: 'q' })), 'NOT_FOUND');
    assert.equal(code(b.call('completeUpload', m, { uploadId: id })), 'NOT_FOUND');
  });
  test('公式注入：caption 寫入時加 \'，讀回原文', () => {
    for (const bad of ['=1+1', '+1', '-1', '@x', '\tx', '\rx']) {
      const before = b.state.written.length;
      const r = b.upload(m, { caption: bad });
      assert.ok(b.state.written.slice(before).includes(`'${bad}`), JSON.stringify(bad));
      assert.equal(r.data.caption, bad);
    }
    assert.ok(!b.state.written.some((v) => typeof v === 'string' && /^[=+\-@\t\r]/.test(v)));
  });
  test('公式注入：檔名、暱稱、區段、備註、Google 名稱', () => {
    b.upload(m, { name: '=cmd.jpg' });
    b.call('setUser', a, { email: 'm2@example.com', status: 'approved', role: 'member', nickname: '=N' });
    b.call('me', b.token('evil@example.com', { name: '=HYPERLINK("x")' }));
    const v = b.call('getLegs', a).data.version;
    b.call('saveLegs', a, { version: v, startTime: null, legs: [{ leg: 1, section: '=S', note: '+N', runner: '-R' }] });
    assert.ok(!b.state.written.some((x) => typeof x === 'string' && /^[=+\-@\t\r]/.test(x)));
    const leg = b.call('getLegs', a).data.legs[0];
    assert.deepEqual([leg.section, leg.note, leg.runner], ['=S', '+N', '-R']);
  });
});

describe('getLegs / saveLegs', () => {
  const { b, a, g, m } = world();
  const full = () => b.call('getLegs', m).data;
  test('初始：30 棒、startTime null、數值 null、字串空；runners 僅隊員以上', () => {
    assert.equal(code(b.call('getLegs', g)), 'FORBIDDEN');
    const d = full();
    assert.equal(d.legs.length, 30);
    assert.equal(d.startTime, null);
    assert.equal(typeof d.version, 'number');
    // v2 新增路段欄位；車別與配速的生效值來自新安裝的棒位預設（A 車、6:00）
    assert.deepEqual(d.legs[0], { leg: 1, section: '', distanceKm: null, runner: '', car: 'A', paceMinPerKm: 6, note: '', ascentM: null, descentM: null, start: '', end: '', mapUrl: '' });
    assert.ok(d.runners.includes('隊員甲') && d.runners.includes('隊員乙'));
    assert.ok(!d.runners.includes('g'));
  });
  test('runners 只含 nickname：沒有暱稱的人不應以 Google 帳號名稱列出', () => {
    b.call('me', a);
    assert.ok(!full().runners.includes('Admin Person'), JSON.stringify(full().runners));
  });
  test('儲存往返型別一致，version 遞增', () => {
    const d = full();
    const legs = d.legs.map((l) => ({ ...l, distanceKm: 6.5, runner: '隊員甲', car: 'A', paceMinPerKm: 6.25, note: 'n', section: 's' }));
    const r = b.call('saveLegs', a, { version: d.version, startTime: '2027-04-10T06:00:00+08:00', legs });
    assert.deepEqual(r.data, { version: d.version + 1 });
    const after = full();
    assert.equal(after.startTime, '2027-04-10T06:00:00+08:00');
    assert.deepEqual(after.legs, legs);
  });
  test('舊 version → CONFLICT 且不改資料', () => {
    const d = full();
    const r = b.call('saveLegs', m, { version: d.version - 1, startTime: null, legs: [] });
    assert.equal(code(r), 'CONFLICT');
    assert.deepEqual(full(), d);
  });
  test('清空 startTime 與數值回 null', () => {
    const d = full();
    b.call('saveLegs', a, { version: d.version, startTime: null, legs: [{ leg: 1, distanceKm: null, paceMinPerKm: null, runner: '' }] });
    const after = full();
    assert.equal(after.startTime, null);
    assert.equal(after.legs[0].distanceKm, null);
    assert.equal(after.legs[0].paceMinPerKm, 6); // 清掉單棒配速後回到棒位的原定配速（設計 2.1）
    assert.equal(after.legs[0].runner, '');
  });
  test('非法輸入 → BAD_REQUEST；長度上限 note 200、runner 30', () => {
    const v = full().version;
    const bad = [{ leg: 0 }, { leg: 31 }, { leg: 1, car: 'C' }, { leg: 1, distanceKm: '5' }, { leg: 1, note: 'x'.repeat(201) }, { leg: 1, runner: 'x'.repeat(31) }];
    for (const l of bad) assert.equal(code(b.call('saveLegs', m, { version: v, startTime: null, legs: [l] })), 'BAD_REQUEST', JSON.stringify(l));
    assert.equal(code(b.call('saveLegs', m, { version: v, startTime: 'tomorrow', legs: [] })), 'BAD_REQUEST');
    assert.equal(code(b.call('saveLegs', m, { version: v, startTime: null, legs: [{ leg: 1 }, { leg: 1 }] })), 'BAD_REQUEST');
    assert.equal(full().version, v);
  });
  test('寫入使用 LockService 且釋放', () => {
    const n = b.state.lock.acquired;
    b.call('saveLegs', m, { version: full().version, startTime: null, legs: [] });
    assert.ok(b.state.lock.acquired > n);
    assert.equal(b.state.lock.held, false);
  });
});

describe('listUsers / setUser / adminStats', () => {
  test('listUsers 欄位', () => {
    const { b, a } = world();
    b.call('me', b.token('p@example.com'));
    const { users } = b.call('listUsers', a).data;
    for (const u of users) assert.deepEqual(Object.keys(u).sort(), ['approvedAt', 'email', 'fixedAdmin', 'name', 'nickname', 'requestedAt', 'role', 'status']);
    const p = users.find((u) => u.email === 'p@example.com');
    assert.equal(p.status, 'pending');
    assert.equal(p.role, null);
    for (const u of users) assert.equal(u.fixedAdmin, u.email === ADMIN);
  });
  test('非 admin 任何回應都拿不到他人 email', () => {
    const { b, g, m } = world();
    b.upload(m);
    for (const t of [g, m]) {
      for (const action of ['listMedia', 'getLegs']) assert.doesNotMatch(JSON.stringify(b.call(action, t)), EMAIL);
    }
  });
  test('ADMIN_EMAILS 不可被降級或撤銷', () => {
    const { b, a } = world();
    b.call('me', a);
    assert.equal(code(b.call('setUser', a, { email: 'm@example.com', status: 'approved', role: 'admin', nickname: '隊員甲' })), 'OK');
    const other = b.token('m@example.com');
    for (const p of [{ status: 'approved', role: 'member', nickname: 'x' }, { status: 'revoked', role: 'admin' }, { status: 'pending', role: 'guest' }]) {
      assert.equal(b.call('setUser', other, { email: ADMIN, ...p }).ok, false, JSON.stringify(p));
    }
    assert.equal(b.call('me', a).data.role, 'admin');
  });
  test('沒有 ADMIN_EMAILS 時最後一位 admin 不可降級', () => {
    const { b, a } = world();
    assert.equal(code(b.call('setUser', a, { email: 'm@example.com', status: 'approved', role: 'admin', nickname: '隊員甲' })), 'OK');
    b.state.props.set('ADMIN_EMAILS', '');
    const t = b.token('m@example.com');
    assert.equal(code(b.call('setUser', t, { email: 'm@example.com', status: 'approved', role: 'member', nickname: '隊員甲' })), 'FORBIDDEN');
    assert.equal(code(b.call('setUser', t, { email: 'm@example.com', status: 'revoked', role: 'admin' })), 'FORBIDDEN');
  });
  test('找不到 → NOT_FOUND；非法值 / nickname 31 字 → BAD_REQUEST', () => {
    const { b, a } = world();
    assert.equal(code(b.call('setUser', a, { email: 'no@example.com', status: 'approved', role: 'guest' })), 'NOT_FOUND');
    for (const p of [{ status: 'x', role: 'guest' }, { status: 'approved', role: 'root' }, { status: 'approved' }, { status: 'approved', role: 'guest', nickname: 'x'.repeat(31) }]) {
      assert.equal(code(b.call('setUser', a, { email: 'm@example.com', ...p })), 'BAD_REQUEST', JSON.stringify(p));
    }
  });
  test('撤銷後同一 token 立即失效', () => {
    const { b, a, m } = world();
    assert.equal(code(b.call('listMedia', m)), 'OK');
    b.call('setUser', a, { email: 'm@example.com', status: 'revoked', role: 'member' });
    assert.equal(code(b.call('listMedia', m)), 'REVOKED');
    assert.equal(b.call('me', m).data.status, 'revoked');
    assert.equal(b.call('me', m).data.role, null);
  });
  test('adminStats 欄位與數值', () => {
    const { b, a, m } = world();
    b.upload(m, { bytes: Buffer.alloc(100) });
    const del = b.upload(m, { bytes: Buffer.alloc(50) });
    b.call('deleteMedia', m, { id: del.data.id });
    b.call('me', b.token('p@example.com'));
    const d = b.call('adminStats', a).data;
    assert.equal(d.totalBytes, 100);
    assert.equal(d.limitBytes, 5 * 2 ** 30);
    assert.equal(d.mediaCount, 1);
    assert.equal(d.pendingCount, 1);
    assert.equal(d.userCount, b.table('Users').length);
  });
});

describe('隊員名單 setRoster / listUsers.roster', () => {
  test('預設為空；儲存後 listUsers 回傳整理過的名單', () => {
    const { b, a } = world();
    assert.deepEqual(b.call('listUsers', a).data.roster, []);
    const r = b.call('setRoster', a, { names: ['  王  小明 ', '李大華', '', '李大華', 'ALEX', 'alex'] });
    assert.deepEqual(r.data, { roster: ['王 小明', '李大華', 'ALEX'] });
    assert.deepEqual(b.call('listUsers', a).data.roster, ['王 小明', '李大華', 'ALEX']);
  });
  test('整份取代，可清空', () => {
    const { b, a } = world();
    b.call('setRoster', a, { names: ['甲', '乙'] });
    b.call('setRoster', a, { names: ['丙'] });
    assert.deepEqual(b.call('listUsers', a).data.roster, ['丙']);
    b.call('setRoster', a, { names: [] });
    assert.deepEqual(b.call('listUsers', a).data.roster, []);
  });
  test('格式錯誤 → BAD_REQUEST，名單不變', () => {
    const { b, a } = world();
    b.call('setRoster', a, { names: ['甲'] });
    const bad = [{}, { names: '甲' }, { names: [1] }, { names: ['x'.repeat(31)] }, { names: Array(51).fill('a') }];
    for (const p of bad) assert.equal(code(b.call('setRoster', a, p)), 'BAD_REQUEST', JSON.stringify(p).slice(0, 60));
    assert.deepEqual(b.call('listUsers', a).data.roster, ['甲']);
  });
  test('公式開頭的名字原樣讀回', () => {
    const { b, a } = world();
    b.call('setRoster', a, { names: ['=SUM(A1)', '+1', '正常'] });
    assert.deepEqual(b.call('listUsers', a).data.roster, ['=SUM(A1)', '+1', '正常']);
  });
  test('非管理員不可讀寫名單，其他回應也不含名單', () => {
    const { b, a, g, m } = world();
    b.call('setRoster', a, { names: ['名單上的人'] });
    for (const t of [g, m]) {
      assert.equal(code(b.call('setRoster', t, { names: ['x'] })), 'FORBIDDEN');
      for (const action of ['me', 'listMedia', 'getLegs']) assert.doesNotMatch(JSON.stringify(b.call(action, t)), /名單上的人/);
    }
    assert.deepEqual(b.call('listUsers', a).data.roster, ['名單上的人']);
  });
  test('名單不影響權限：名單上的名字仍需核准，核准時暱稱規則不變', () => {
    const { b, a } = world();
    b.call('setRoster', a, { names: ['隊員甲', '新隊員'] });
    const p = b.token('p@example.com');
    assert.equal(b.call('me', p).data.status, 'pending');
    assert.equal(code(b.call('listMedia', p)), 'PENDING');
    assert.equal(code(b.call('setUser', a, { email: 'p@example.com', status: 'approved', role: 'member', nickname: '隊員甲' })), 'CONFLICT');
    assert.equal(code(b.call('setUser', a, { email: 'p@example.com', status: 'approved', role: 'member', nickname: '新隊員' })), 'OK');
    assert.equal(b.call('me', p).data.nickname, '新隊員');
  });
});

describe('車輛分配 getLegs.cars / saveLegs.cars', () => {
  const version = (b, t) => b.call('getLegs', t).data.version;
  test('預設兩台車都是空字串；guest 讀不到', () => {
    const { b, g, m } = world();
    assert.deepEqual(b.call('getLegs', m).data.cars, { A: '', B: '' });
    assert.equal(code(b.call('getLegs', g)), 'FORBIDDEN');
  });
  test('隊員可儲存；只帶一台車時另一台維持原值；版本遞增', () => {
    const { b, m, m2 } = world();
    const v = version(b, m);
    assert.equal(code(b.call('saveLegs', m, { version: v, legs: [], cars: { A: '  駕駛  甲；乘客 乙 ', B: '駕駛 丙' } })), 'OK');
    assert.deepEqual(b.call('getLegs', m2).data.cars, { A: '駕駛 甲；乘客 乙', B: '駕駛 丙' });
    assert.equal(code(b.call('saveLegs', m, { version: v + 1, legs: [], cars: { B: '' } })), 'OK');
    assert.deepEqual(b.call('getLegs', m2).data.cars, { A: '駕駛 甲；乘客 乙', B: '' });
    assert.equal(version(b, m), v + 2);
  });
  test('不帶 cars 時不變更', () => {
    const { b, m } = world();
    b.call('saveLegs', m, { version: version(b, m), legs: [], cars: { A: '甲', B: '乙' } });
    b.call('saveLegs', m, { version: version(b, m), legs: [{ leg: 1, note: 'x' }] });
    assert.deepEqual(b.call('getLegs', m).data.cars, { A: '甲', B: '乙' });
  });
  test('格式錯誤 → BAD_REQUEST，且不寫入任何東西', () => {
    const { b, m } = world();
    const v = version(b, m);
    for (const cars of ['x', [], { A: 1 }, { B: 'x'.repeat(201) }]) {
      assert.equal(code(b.call('saveLegs', m, { version: v, legs: [{ leg: 1, note: '不該寫入' }], cars })), 'BAD_REQUEST', JSON.stringify(cars).slice(0, 40));
    }
    assert.equal(version(b, m), v);
    assert.equal(b.call('getLegs', m).data.legs[0].note, '');
  });
  test('版本衝突時不寫入車輛分配；親友不可儲存', () => {
    const { b, g, m } = world();
    const v = version(b, m);
    assert.equal(code(b.call('saveLegs', m, { version: v + 5, legs: [], cars: { A: '甲' } })), 'CONFLICT');
    assert.equal(code(b.call('saveLegs', g, { version: v, legs: [], cars: { A: '甲' } })), 'FORBIDDEN');
    assert.deepEqual(b.call('getLegs', m).data.cars, { A: '', B: '' });
  });
  test('公式開頭的文字原樣讀回', () => {
    const { b, m } = world();
    b.call('saveLegs', m, { version: version(b, m), legs: [], cars: { A: '=1+1', B: '@x' } });
    assert.deepEqual(b.call('getLegs', m).data.cars, { A: '=1+1', B: '@x' });
  });
});
