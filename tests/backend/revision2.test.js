'use strict';
// 規格第 9 節（第二輪修訂）。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ADMIN, ORIGIN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function world(options) {
  const b = createBackend(options);
  const w = {
    b,
    m: b.user('m@example.com', 'member', { nickname: '隊員甲' }),
    m2: b.user('m2@example.com', 'member', { nickname: '隊員乙' }),
    g: b.user('g@example.com', 'guest', { nickname: '親友' }),
  };
  /** 撥時間後重新發 token。 */
  w.later = (ms) => {
    b.advance(ms);
    w.m = b.token('m@example.com'); w.m2 = b.token('m2@example.com'); w.g = b.token('g@example.com');
  };
  return w;
}
const init = (b, t, over = {}) => b.call('initUpload', t, { name: 'a.jpg', mimeType: 'image/jpeg', size: 1000, origin: ORIGIN, ...over });
const started = (b, t, over) => { const r = init(b, t, over); assert.equal(code(r), 'OK', JSON.stringify(r)); return r.data; };
const send = (b, t, up, bytes = Buffer.alloc(1000, 1), offset = 0) => b.call('uploadChunk', t, { uploadId: up.uploadId, offset, dataBase64: bytes.toString('base64') });
const cancel = (b, t, up) => b.call('cancelUpload', t, { uploadId: up.uploadId });
const reg = (b, up) => b.table('Uploads').find((r) => r.uploadId === up.uploadId);
const fileOf = (b, up) => [...b.state.files.values()].find((f) => f.appProperties?.uploadId === up.uploadId);
const total = (b) => b.call('adminStats', b.admin()).data.totalBytes;

describe('cancelUpload', () => {
  test('本人取消：{}、登記釋放、之後三個 action 皆 NOT_FOUND，重複取消仍成功', () => {
    const { b, m } = world();
    const up = started(b, m);
    assert.deepEqual(cancel(b, m, up), { ok: true, data: {} });
    assert.notEqual(reg(b, up).status, 'active');
    assert.equal(code(b.call('uploadStatus', m, { uploadId: up.uploadId })), 'NOT_FOUND');
    assert.equal(code(send(b, m, up)), 'NOT_FOUND');
    assert.equal(code(b.call('completeUpload', m, { uploadId: up.uploadId })), 'NOT_FOUND');
    assert.deepEqual(cancel(b, m, up), { ok: true, data: {} });
  });
  test('不存在、已過期的 uploadId 冪等成功', () => {
    const w = world();
    assert.equal(code(cancel(w.b, w.m, { uploadId: '00000000-0000-0000-0000-000000000000' })), 'OK');
    const up = started(w.b, w.m);
    w.later(7 * HOUR);
    assert.equal(code(cancel(w.b, w.m, up)), 'OK');
  });
  test('取消他人的 → FORBIDDEN 且不受影響；admin 可取消任何人', () => {
    const { b, m, m2 } = world();
    const up = started(b, m);
    assert.equal(code(cancel(b, m2, up)), 'FORBIDDEN');
    assert.equal(reg(b, up).status, 'active');
    assert.equal(code(send(b, m, up, Buffer.alloc(1000))), 'OK');
    assert.equal(code(cancel(b, b.admin(), up)), 'OK');
    assert.equal(fileOf(b, up), undefined);
    assert.equal(code(b.call('completeUpload', m, { uploadId: up.uploadId })), 'NOT_FOUND');
  });
  test('已完成 → CONFLICT（本人、admin、媒體刪除後皆同），檔案保留', () => {
    const { b, m } = world();
    const up = started(b, m);
    send(b, m, up);
    const done = b.call('completeUpload', m, { uploadId: up.uploadId }).data;
    assert.equal(code(cancel(b, m, up)), 'CONFLICT');
    assert.equal(code(cancel(b, b.admin(), up)), 'CONFLICT');
    assert.ok(b.state.files.has(done.fileId));
    b.call('deleteMedia', m, { id: done.id });
    assert.equal(code(cancel(b, m, up)), 'CONFLICT');
  });
  test('已收完整檔案但未完成：取消後永久刪除（不是丟垃圾桶）', () => {
    const { b, m } = world();
    const up = started(b, m);
    send(b, m, up);
    assert.ok(fileOf(b, up));
    cancel(b, m, up);
    assert.equal(fileOf(b, up), undefined);
  });
  test('取消後瀏覽器仍把檔案傳完：cleanupUploads() 永久刪除', () => {
    const { b, m } = world();
    const up = started(b, m);
    cancel(b, m, up);
    b.sessionPut(up.sessionUrl, undefined, Buffer.alloc(1000));
    assert.ok(fileOf(b, up));
    b.context.cleanupUploads();
    assert.equal(fileOf(b, up), undefined);
  });
});

describe('配額與名額', () => {
  test('進行中的上傳計入總量配額與 adminStats；取消、完成後不重複計', () => {
    const { b, m, m2 } = world();
    b.setSetting('maxTotalBytes', '2000');
    const first = started(b, m, { size: 1500 });
    assert.equal(total(b), 1500);
    assert.equal(b.call('adminStats', b.admin()).data.mediaCount, 0);
    assert.equal(code(init(b, m2, { size: 600 })), 'QUOTA_EXCEEDED');
    cancel(b, m, first);
    assert.equal(total(b), 0);
    const up = started(b, m2, { size: 1000 });
    send(b, m2, up);
    b.call('completeUpload', m2, { uploadId: up.uploadId });
    assert.equal(total(b), 1000);
  });
  test('maxActiveUploads 預設 5：第 6 個 QUOTA_EXCEEDED；不影響他人；完成或取消釋放；設定可調', () => {
    const { b, m, m2 } = world();
    const ups = Array.from({ length: 5 }, () => started(b, m));
    assert.equal(code(init(b, m)), 'QUOTA_EXCEEDED');
    assert.equal(code(init(b, m2)), 'OK');
    cancel(b, m, ups[0]);
    const again = started(b, m);
    send(b, m, again);
    assert.equal(code(b.call('completeUpload', m, { uploadId: again.uploadId })), 'OK');
    assert.equal(code(init(b, m)), 'OK');
    b.setSetting('maxActiveUploads', '6');
    assert.equal(code(init(b, m)), 'OK');
    assert.equal(code(init(b, m)), 'QUOTA_EXCEEDED');
  });
  test('6 小時逾時：釋放配額與名額', () => {
    const w = world();
    const { b } = w;
    for (let i = 0; i < 5; i++) started(b, w.m);
    w.later(6 * HOUR + MIN);
    assert.equal(total(b), 0);
    assert.equal(code(init(b, w.m)), 'OK');
  });
  test('名額已滿且本人有中繼活動的上傳閒置超過 30 分鐘：釋放並永久刪除殘留檔', () => {
    const w = world();
    const { b } = w;
    const ups = Array.from({ length: 5 }, () => started(b, w.m));
    send(b, w.m, ups[0]); // 中繼收完整檔但沒有 completeUpload
    w.later(31 * MIN);
    assert.equal(code(init(b, w.m)), 'OK');
    assert.notEqual(reg(b, ups[0]).status, 'active');
    assert.equal(fileOf(b, ups[0]), undefined);
    assert.ok(ups.slice(1).every((u) => reg(b, u).status === 'active'), '從未中繼且未滿 2 小時的要保留');
  });
  test('閒置不足 30 分鐘不釋放；他人的閒置上傳不受我影響', () => {
    const w = world();
    const { b } = w;
    const mine = Array.from({ length: 5 }, () => started(b, w.m));
    for (const u of mine) send(b, w.m, u);
    w.later(20 * MIN);
    assert.equal(code(init(b, w.m)), 'QUOTA_EXCEEDED');
    w.later(11 * MIN);
    started(b, w.m2);
    assert.ok(mine.every((u) => reg(b, u).status === 'active'));
  });
  test('名額未滿時不做閒置釋放（initUpload 與 cleanupUploads 皆不動）', () => {
    const w = world();
    const { b } = w;
    const old = started(b, w.m, { size: 5000 });
    send(b, w.m, old, Buffer.alloc(5000));
    w.later(3 * HOUR);
    started(b, w.m);
    b.context.cleanupUploads();
    assert.equal(reg(b, old).status, 'active');
    assert.ok(fileOf(b, old));
  });
});

describe('cleanupUploads()', () => {
  test('只刪逾期登記且不在 Media 的檔案；進行中、已完成、來源不明的一律不動', () => {
    const w = world();
    const { b } = w;
    const folder = b.state.props.get('MEDIA_FOLDER_ID');
    const abandoned = started(b, w.m);
    send(b, w.m, abandoned);
    const finished = started(b, w.m);
    send(b, w.m, finished);
    const media = b.call('completeUpload', w.m, { uploadId: finished.uploadId }).data;
    const put = (id, extra) => b.state.files.set(id, { id, mimeType: 'image/jpeg', size: 1, parents: [folder], trashed: false, permissions: [], ...extra });
    put('manual', {});
    put('unknownTag', { appProperties: { uploadId: 'not-registered' } });
    w.later(5 * HOUR);
    const running = started(b, w.m2);
    send(b, w.m2, running);
    w.later(2 * HOUR); // abandoned 逾期；running 只過 2 小時
    b.context.cleanupUploads();
    assert.equal(fileOf(b, abandoned), undefined);
    assert.ok(fileOf(b, running), '進行中的不可刪');
    assert.ok(b.state.files.has(media.fileId), '已登記的不可刪');
    assert.ok(b.state.files.has('manual') && b.state.files.has('unknownTag'), '來源不明的不可刪');
    assert.equal(reg(b, abandoned).status, 'cleaned');
    b.context.cleanupUploads(); // 冪等
    assert.ok(fileOf(b, running));
  });
});

describe('暱稱規則', () => {
  const setup = () => {
    const w = world();
    w.set = (email, status, role, nickname) => w.b.call('setUser', w.b.admin(), { email, status, role, nickname });
    w.row = (email) => w.b.table('Users').find((u) => u.email === email);
    w.b.call('me', w.b.token('p@example.com', { name: 'GNAME Pending' }));
    return w;
  };
  test('approved 時必填 1–30 字（缺漏、空白、31 字 → BAD_REQUEST）', () => {
    const { set } = setup();
    for (const n of [undefined, null, '', '   ', 'x'.repeat(31)]) assert.equal(code(set('p@example.com', 'approved', 'member', n)), 'BAD_REQUEST', String(n));
    assert.equal(code(set('p@example.com', 'approved', 'member', 'x'.repeat(30))), 'OK');
  });
  test('approved 間不可重複（不分大小寫與前後空白）→ CONFLICT；自己沿用可；撤銷者的名稱可再用', () => {
    const { set } = setup();
    assert.equal(code(set('m@example.com', 'approved', 'member', 'Amy')), 'OK');
    for (const n of ['Amy', 'amy', '  AMY  ']) assert.equal(code(set('p@example.com', 'approved', 'member', n)), 'CONFLICT', n);
    assert.equal(code(set('m@example.com', 'approved', 'member', 'AMY')), 'OK');
    set('m@example.com', 'revoked', 'member');
    assert.equal(code(set('p@example.com', 'approved', 'member', 'amy')), 'OK');
    assert.equal(code(set('m@example.com', 'approved', 'member', 'Amy')), 'CONFLICT');
  });
  test('revoked / pending 可省略或空字串，保留原值', () => {
    const { set, row } = setup();
    for (const [status, n] of [['revoked', undefined], ['revoked', ''], ['pending', undefined], ['pending', '']]) {
      assert.equal(code(set('m@example.com', status, 'member', n)), 'OK', `${status}/${n}`);
      assert.equal(row('m@example.com').nickname, '隊員甲');
    }
  });
  test('改暱稱同步 Legs runner 並遞增版本；舊版本存檔 → CONFLICT', () => {
    const { b, m, m2, set } = setup();
    const v = b.call('getLegs', m).data.version;
    b.call('saveLegs', b.admin(), { version: v, startTime: null, legs: [{ leg: 1, runner: '隊員甲' }, { leg: 2, runner: '隊員乙' }, { leg: 3, runner: '隊員甲' }] });
    const before = b.call('getLegs', m).data;
    assert.equal(code(set('m@example.com', 'approved', 'member', '阿甲')), 'OK');
    const after = b.call('getLegs', m).data;
    assert.deepEqual(after.legs.slice(0, 3).map((l) => l.runner), ['阿甲', '隊員乙', '阿甲']);
    assert.ok(after.version > before.version);
    assert.equal(code(b.call('saveLegs', m2, { version: before.version, startTime: null, legs: [] })), 'CONFLICT');
  });
  test('runners 只含 approved 的 member/admin 且有暱稱者；無暱稱的上傳者顯示「未設定暱稱」', () => {
    const { b, g, m, m2, set } = setup();
    const admin = b.token(ADMIN, { name: 'GNAME Admin' });
    b.call('me', admin);
    set('m2@example.com', 'revoked', 'member');
    assert.deepEqual(b.call('getLegs', m).data.runners, ['隊員甲']);
    assert.equal(code(b.call('getLegs', g)), 'FORBIDDEN');
    b.upload(admin);
    assert.equal(b.call('listMedia', m).data.items[0].uploaderNickname, '未設定暱稱');
  });
  test('非 admin 的任何回應（含錯誤）都不含他人的 Google 帳號名稱與 email', () => {
    const b = createBackend();
    const make = (key, role, nickname) => b.user(`${key}@example.com`, role, { name: `GNAME ${key}`, nickname });
    const m = make('member', 'member', '甲');
    const g = make('guest', 'guest', '乙');
    const other = make('other', 'member', '丙');
    make('gone', 'member', '丁');
    b.call('setUser', b.admin(), { email: 'gone@example.com', status: 'revoked' });
    make('pend', null);
    const boss = b.token(ADMIN, { name: 'GNAME boss' }); // 沒有暱稱的固定管理員
    b.call('me', boss);
    const theirs = b.upload(boss).data;
    const otherUp = started(b, other);
    b.upload(other, { leg: 2 });
    const mine = b.upload(m).data;
    const params = {
      listMedia: {}, getLegs: {}, initUpload: { name: 'a.jpg', mimeType: 'image/jpeg', size: 1, origin: ORIGIN },
      uploadStatus: { uploadId: otherUp.uploadId }, uploadChunk: { uploadId: otherUp.uploadId, offset: 0, dataBase64: 'AA==' },
      completeUpload: { uploadId: theirs.id }, cancelUpload: { uploadId: otherUp.uploadId },
      updateMedia: { id: theirs.id, caption: 'x' }, deleteMedia: { id: theirs.id }, setMediaHidden: { id: theirs.id, hidden: true },
      saveLegs: { version: 0, startTime: null, legs: [] }, listUsers: {}, adminStats: {},
      setUser: { email: 'other@example.com', status: 'approved', role: 'member', nickname: '甲' },
    };
    for (const [persona, token] of [['member', m], ['guest', g]]) {
      const calls = [...Object.entries(params), ['updateMedia', { id: mine.id, caption: 'y' }], ['me', {}]];
      for (const [action, p] of calls) {
        const out = JSON.stringify(b.call(action, token, p));
        const leaked = (out.match(/GNAME \w+|[\w.]+@example\.com/g) || []).filter((s) => s !== `GNAME ${persona}` && s !== `${persona}@example.com`);
        assert.deepEqual(leaked, [], `${persona} ${action}: ${out.slice(0, 300)}`);
      }
    }
  });
});

describe('固定管理員', () => {
  test('每次請求動態推導、不寫回 Users；移出 ADMIN_EMAILS 立即失去權限', () => {
    const { b } = world();
    const boss = b.admin();
    b.call('me', boss);
    const stored = () => b.table('Users').find((u) => u.email === ADMIN);
    assert.notEqual(stored().role, 'admin');
    assert.notEqual(stored().status, 'approved');
    assert.equal(code(b.call('listUsers', boss)), 'OK');
    b.state.props.set('ADMIN_EMAILS', '');
    assert.equal(code(b.call('listUsers', boss)), 'PENDING');
    assert.equal(b.call('me', boss).data.role, null);
    b.state.props.set('ADMIN_EMAILS', ADMIN);
    assert.equal(b.call('me', boss).data.role, 'admin');
  });
  test('原本是隊員、曾列入固定管理員再移除 → 回到隊員', () => {
    const { b, m } = world();
    b.state.props.set('ADMIN_EMAILS', `${ADMIN},m@example.com`);
    assert.equal(b.call('me', m).data.role, 'admin');
    b.state.props.set('ADMIN_EMAILS', ADMIN);
    assert.equal(b.call('me', m).data.role, 'member');
    assert.equal(code(b.call('listUsers', m)), 'FORBIDDEN');
  });
  test('admin 可設定固定管理員暱稱；回傳 fixedAdmin', () => {
    const { b, m } = world();
    b.call('me', b.admin());
    const r = b.call('setUser', b.admin(), { email: ADMIN, status: 'approved', role: 'admin', nickname: '隊長' });
    assert.equal(r.data.fixedAdmin, true);
    assert.equal(r.data.nickname, '隊長');
    assert.ok(b.call('getLegs', m).data.runners.includes('隊長'));
    const other = b.call('setUser', b.admin(), { email: 'm@example.com', status: 'approved', role: 'member', nickname: 'z' });
    assert.equal(other.data.fixedAdmin, false);
  });
});

describe('錯誤訊息', () => {
  test('各種錯誤的 message 皆為繁體中文且不含內部細節', () => {
    const { b, m, g } = world();
    const samples = [
      b.post({ action: 'nope' }), b.call('me', 'bad'), b.call('listUsers', g), b.call('listMedia', m, { cursor: '!' }),
      b.call('listMedia', m, { type: 'x' }), b.call('uploadStatus', m, { uploadId: '!' }), b.call('deleteMedia', m, { id: 'abc' }),
      init(b, m, { mimeType: 'text/plain' }), init(b, m, { size: 0 }), init(b, m, { origin: 'https://x.example.com' }),
      b.call('saveLegs', m, { version: 'x', legs: [] }), b.call('setUser', b.admin(), { email: 'x', status: 'approved' }),
      JSON.parse(b.raw('{')),
    ];
    for (const r of samples) {
      assert.equal(r.ok, false);
      assert.match(r.error.message, /[\u4e00-\u9fff]{3,}/, JSON.stringify(r));
      assert.doesNotMatch(r.error.message, /Error|undefined|null|\bat /);
    }
  });
  test('Legs 驗證錯誤指出第幾棒', () => {
    const { b, m } = world();
    for (const bad of [{ distanceKm: 301 }, { paceMinPerKm: 0.5 }, { paceMinPerKm: 61 }, { note: 'x'.repeat(201) }, { section: 'x'.repeat(201) }, { car: 'C' }]) {
      const r = b.call('saveLegs', m, { version: 1, startTime: null, legs: [{ leg: 17, ...bad }] });
      assert.equal(code(r), 'BAD_REQUEST');
      assert.match(r.error.message, /第 ?17 ?棒/, JSON.stringify(bad));
    }
  });
});

describe('交錯請求（在取得鎖之前插入另一個請求）', () => {
  const ready = (b, t) => { const up = started(b, t); send(b, t, up); return up; };
  const complete = (b, t, up) => b.call('completeUpload', t, { uploadId: up.uploadId });
  /** 讓 other() 插在 main() 第一次上鎖之前（main 已完成鎖外的檢查）。 */
  function interleave(b, main, other) {
    let result;
    b.state.beforeLock = () => { result = other(); };
    const first = main();
    assert.ok(result, '交錯的請求沒有執行');
    return [first, result];
  }
  test('兩人同時 completeUpload 不互相覆蓋列', () => {
    const { b, m, m2 } = world();
    const [a, c] = [ready(b, m), ready(b, m2)];
    const [r1, r2] = interleave(b, () => complete(b, m, a), () => complete(b, m2, c));
    assert.deepEqual([code(r1), code(r2)], ['OK', 'OK']);
    assert.deepEqual(b.table('Media').map((r) => r.id).sort(), [a.uploadId, c.uploadId].sort());
  });
  test('同一 uploadId 同時 completeUpload 只寫一列', () => {
    const { b, m } = world();
    const up = ready(b, m);
    const [r1, r2] = interleave(b, () => complete(b, m, up), () => complete(b, m, up));
    assert.deepEqual([code(r1), code(r2)], ['OK', 'OK']);
    assert.equal(r1.data.id, r2.data.id);
    assert.equal(b.table('Media').length, 1);
  });
  test('同一新使用者同時呼叫 me 只建立一列', () => {
    const { b } = world();
    const t = b.token('twice@example.com');
    const [r1, r2] = interleave(b, () => b.call('me', t), () => b.call('me', t));
    assert.deepEqual([code(r1), code(r2)], ['OK', 'OK']);
    assert.equal(b.table('Users').filter((u) => u.email === 'twice@example.com').length, 1);
  });
  test('completeUpload 途中被取消 → NOT_FOUND，不寫列', () => {
    const { b, m } = world();
    const up = ready(b, m);
    const [r, c] = interleave(b, () => complete(b, m, up), () => cancel(b, m, up));
    assert.equal(code(c), 'OK');
    assert.equal(code(r), 'NOT_FOUND');
    assert.equal(b.table('Media').length, 0);
    assert.equal(fileOf(b, up), undefined);
  });
  test('同時 initUpload 不可超過總量配額', () => {
    const { b, m, m2 } = world();
    b.setSetting('maxTotalBytes', '1500');
    const [r1, r2] = interleave(b, () => init(b, m), () => init(b, m2));
    assert.deepEqual([code(r1), code(r2)].sort(), ['OK', 'QUOTA_EXCEEDED']);
  });
  test('同時把同一暱稱核准給兩人 → 一個 CONFLICT', () => {
    const { b } = world();
    b.call('me', b.token('p1@example.com'));
    b.call('me', b.token('p2@example.com'));
    const set = (email) => b.call('setUser', b.admin(), { email, status: 'approved', role: 'member', nickname: '同名' });
    const [r1, r2] = interleave(b, () => set('p1@example.com'), () => set('p2@example.com'));
    assert.deepEqual([code(r1), code(r2)].sort(), ['CONFLICT', 'OK']);
  });
  test('saveLegs 寫入途中的 getLegs 不會拿到新版本號配舊內容', () => {
    const { b, m, m2 } = world();
    const v = b.call('getLegs', m2).data.version;
    let during;
    b.state.onSetValues = (name) => {
      if (name !== 'Legs') return;
      b.state.onSetValues = null;
      during = b.call('getLegs', m2);
    };
    b.call('saveLegs', m, { version: v, startTime: null, legs: [{ leg: 1, section: '新' }] });
    assert.ok(during);
    // 假服務層的鎖不會等待：持鎖中取不到鎖即失敗（真實環境會等到寫完）
    if (during.ok) assert.ok(during.data.version === v || during.data.legs[0].section === '新', JSON.stringify(during.data.legs[0]));
    else assert.equal(during.error.code, 'INTERNAL');
    assert.equal(b.call('getLegs', m2).data.legs[0].section, '新');
  });
});
