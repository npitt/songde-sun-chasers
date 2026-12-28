'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ORIGIN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const MB = 2 ** 20;
function world() {
  const b = createBackend();
  return { b, m: b.user('m@example.com', 'member'), m2: b.user('m2@example.com', 'member') };
}
const init = (b, t, over = {}) => b.call('initUpload', t, { name: 'a.jpg', mimeType: 'image/jpeg', size: 100, origin: ORIGIN, ...over });
const chunk = (b, t, uploadId, offset, bytes) => b.call('uploadChunk', t, { uploadId, offset, dataBase64: bytes.toString('base64') });

describe('initUpload', () => {
  test('成功：回 uploadId / sessionUrl / chunkSize(256KB 倍數)，session metadata 正確', () => {
    const { b, m } = world();
    const r = init(b, m);
    assert.deepEqual(Object.keys(r.data).sort(), ['chunkSize', 'sessionUrl', 'uploadId']);
    assert.equal(r.data.chunkSize % (256 * 1024), 0);
    const s = b.state.sessions.get(r.data.sessionUrl);
    assert.deepEqual(s.meta.parents, [b.state.props.get('MEDIA_FOLDER_ID')]);
    assert.equal(s.origin, ORIGIN);
    assert.equal(s.mimeType, 'image/jpeg');
    assert.equal(s.size, 100);
    assert.ok([...b.state.cache].some(([k, v]) => k.includes(r.data.uploadId) && v.ttl === 21600));
  });
  test('origin 不在允許清單或缺漏 → BAD_REQUEST', () => {
    const { b, m } = world();
    for (const origin of ['https://evil.example.com', 'http://npitt.github.io', 'https://npitt.github.io.example.com', '', null, undefined]) {
      assert.equal(code(init(b, m, { origin })), 'BAD_REQUEST', String(origin));
    }
  });
  test('MIME 非 image/* video/* → UNSUPPORTED_TYPE', () => {
    const { b, m } = world();
    for (const mimeType of ['text/html', 'application/pdf', 'image', 'ximage/png', '', undefined]) {
      assert.equal(code(init(b, m, { mimeType })), 'UNSUPPORTED_TYPE', String(mimeType));
    }
  });
  test('單檔上限：照片 20MB、影片 200MB（含邊界）', () => {
    const { b, m } = world();
    assert.equal(code(init(b, m, { size: 20 * MB })), 'OK');
    assert.equal(code(init(b, m, { size: 20 * MB + 1 })), 'TOO_LARGE');
    assert.equal(code(init(b, m, { mimeType: 'video/mp4', size: 200 * MB })), 'OK');
    assert.equal(code(init(b, m, { mimeType: 'video/mp4', size: 200 * MB + 1 })), 'TOO_LARGE');
  });
  test('size 非正整數 → BAD_REQUEST', () => {
    const { b, m } = world();
    for (const size of [0, -1, 1.5, '100', null]) assert.equal(code(init(b, m, { size })), 'BAD_REQUEST', String(size));
  });
  test('總量上限讀 Settings：已用 + 本檔超過 → QUOTA_EXCEEDED', () => {
    const { b, m } = world();
    b.upload(m, { bytes: Buffer.alloc(100) });
    b.setSetting('maxTotalBytes', '200');
    const ok = init(b, m, { size: 100 });
    assert.equal(code(ok), 'OK');
    b.call('cancelUpload', m, { uploadId: ok.data.uploadId });
    assert.equal(code(init(b, m, { size: 101 })), 'QUOTA_EXCEEDED');
  });
  test('檔名安全化並限 200 字', () => {
    const { b, m } = world();
    const r = init(b, m, { name: `../..\\evil\u0000\u202e${'x'.repeat(300)}.jpg` });
    const name = b.state.sessions.get(r.data.sessionUrl).meta.name;
    assert.ok(name.length <= 200, String(name.length));
    assert.doesNotMatch(name, /[\\/\u0000\u202e]/);
    assert.match(name, /\.jpg$/);
  });
});

describe('uploadChunk / uploadStatus', () => {
  test('分段中繼：nextOffset、done、Content-Range 正確', () => {
    const { b, m } = world();
    const bytes = Buffer.alloc(256 * 1024 + 10, 0xfe);
    const { uploadId, sessionUrl } = init(b, m, { size: bytes.length }).data;
    assert.deepEqual(b.call('uploadStatus', m, { uploadId }).data, { done: false, nextOffset: 0 });
    assert.deepEqual(chunk(b, m, uploadId, 0, bytes.subarray(0, 256 * 1024)).data, { done: false, nextOffset: 256 * 1024 });
    assert.deepEqual(chunk(b, m, uploadId, 256 * 1024, bytes.subarray(256 * 1024)).data, { done: true, nextOffset: bytes.length });
    assert.deepEqual(b.call('uploadStatus', m, { uploadId }).data, { done: true, nextOffset: bytes.length });
    assert.ok(b.state.sessions.get(sessionUrl).data.equals(bytes), '位元組內容應一致');
  });
  test('非 256KB 倍數的中段、超出大小、壞 base64、壞 offset 皆拒絕', () => {
    const { b, m } = world();
    const { uploadId } = init(b, m, { size: 600 * 1024 }).data;
    assert.equal(code(chunk(b, m, uploadId, 0, Buffer.alloc(100))), 'BAD_REQUEST');
    assert.equal(code(chunk(b, m, uploadId, 0, Buffer.alloc(700 * 1024))), 'BAD_REQUEST');
    assert.equal(code(b.call('uploadChunk', m, { uploadId, offset: 0, dataBase64: '!!!!' })), 'BAD_REQUEST');
    assert.equal(code(chunk(b, m, uploadId, -1, Buffer.alloc(1))), 'BAD_REQUEST');
  });
  test('他人或不存在的 uploadId → NOT_FOUND（三個 action）', () => {
    const { b, m, m2 } = world();
    const { uploadId } = init(b, m).data;
    for (const [t, id] of [[m2, uploadId], [m, '00000000-0000-0000-0000-000000000000']]) {
      assert.equal(code(b.call('uploadStatus', t, { uploadId: id })), 'NOT_FOUND');
      assert.equal(code(chunk(b, t, id, 0, Buffer.alloc(100))), 'NOT_FOUND');
      assert.equal(code(b.call('completeUpload', t, { uploadId: id })), 'NOT_FOUND');
    }
  });
});

describe('completeUpload', () => {
  test('回 Media 契約欄位、設定知道連結可檢視、寫入列', () => {
    const { b, m } = world();
    const r = b.upload(m, { caption: '終點', leg: 3 });
    assert.deepEqual(Object.keys(r.data).sort(), ['caption', 'createdAt', 'fileId', 'hidden', 'id', 'leg', 'mine', 'name', 'size', 'type', 'uploaderNickname']);
    assert.equal(r.data.type, 'image');
    assert.equal(r.data.leg, 3);
    assert.equal(r.data.size, 100);
    assert.equal(r.data.mine, true);
    assert.equal(r.data.hidden, false);
    assert.equal(r.data.uploaderNickname, 'm');
    assert.deepEqual(b.state.files.get(r.data.fileId).permissions.map((p) => [p.type, p.role]), [['anyone', 'reader']]);
    assert.equal(b.table('Media').length, 1);
  });
  test('未完成上傳 → BAD_REQUEST；前端給的 fileId 被忽略', () => {
    const { b, m } = world();
    const { uploadId } = init(b, m).data;
    b.state.files.set('forged', { id: 'forged', mimeType: 'image/jpeg', size: 100, parents: [b.state.props.get('MEDIA_FOLDER_ID')], trashed: false, permissions: [] });
    assert.equal(code(b.call('completeUpload', m, { uploadId, fileId: 'forged' })), 'BAD_REQUEST');
    chunk(b, m, uploadId, 0, Buffer.alloc(100));
    const r = b.call('completeUpload', m, { uploadId, fileId: 'forged' });
    assert.notEqual(r.data.fileId, 'forged');
    assert.equal(b.state.files.get('forged').permissions.length, 0);
  });
  test('冪等：重複呼叫（含快取清除後）只寫一列並回同一筆', () => {
    const { b, m, m2 } = world();
    const first = b.upload(m);
    const uploadId = first.data.id;
    assert.deepEqual(b.call('completeUpload', m, { uploadId }).data, first.data);
    for (const k of [...b.state.cache.keys()]) if (k.startsWith('upload:')) b.state.cache.delete(k);
    assert.deepEqual(b.call('completeUpload', m, { uploadId }).data, first.data);
    assert.equal(b.table('Media').length, 1);
    assert.equal(code(b.call('completeUpload', m2, { uploadId })), 'NOT_FOUND');
  });
  function tampered(mutate) {
    const { b, m } = world();
    const { uploadId, sessionUrl } = init(b, m).data;
    chunk(b, m, uploadId, 0, Buffer.alloc(100));
    const file = b.state.files.get(b.state.sessions.get(sessionUrl).fileId);
    mutate(file);
    return { b, file, r: b.call('completeUpload', m, { uploadId }) };
  }
  test('實際大小不符 → 拒絕、不寫列', () => {
    const { b, r } = tampered((f) => { f.size = 999; });
    assert.equal(code(r), 'BAD_REQUEST');
    assert.equal(b.table('Media').length, 0);
  });
  test('實際類型 video 但宣告 image → UNSUPPORTED_TYPE、移至垃圾桶', () => {
    const { b, r, file } = tampered((f) => { f.mimeType = 'video/mp4'; });
    assert.equal(code(r), 'UNSUPPORTED_TYPE');
    assert.equal(file.trashed, true);
    assert.equal(b.table('Media').length, 0);
  });
  test('MIME 只比對大類：image/jpeg→image/heic 接受（第 9 節刻意如此）', () => {
    const { r } = tampered((f) => { f.mimeType = 'image/heic'; });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.type, 'image');
  });
  test('不在媒體資料夾 → 拒絕、不寫列、不共用', () => {
    const { b, r, file } = tampered((f) => { f.parents = ['elsewhere']; });
    assert.equal(r.ok, false);
    assert.equal(file.permissions.length, 0);
    assert.equal(b.table('Media').length, 0);
  });
  test('caption 超過 500、leg 超界 → BAD_REQUEST', () => {
    const { b, m } = world();
    const { uploadId } = init(b, m).data;
    chunk(b, m, uploadId, 0, Buffer.alloc(100));
    for (const p of [{ caption: 'x'.repeat(501) }, { leg: 0 }, { leg: 31 }, { leg: '3' }]) {
      assert.equal(code(b.call('completeUpload', m, { uploadId, ...p })), 'BAD_REQUEST', JSON.stringify(p));
    }
    assert.equal(code(b.call('completeUpload', m, { uploadId, caption: 'x'.repeat(500), leg: null })), 'OK');
  });
});
