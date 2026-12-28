'use strict';
// 規格第 10 節（第三輪修訂）。
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend, ORIGIN } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const CHUNK = 256 * 1024;

function world() {
  const b = createBackend();
  const w = {
    b,
    m: b.user('m@example.com', 'member', { nickname: '隊員甲' }),
    later(ms) { b.advance(ms); w.m = b.token('m@example.com'); },
    init(size = 1000) {
      const r = b.call('initUpload', w.m, { name: 'a.jpg', mimeType: 'image/jpeg', size, origin: ORIGIN });
      assert.equal(code(r), 'OK', JSON.stringify(r));
      return r.data;
    },
    tryInit: () => b.call('initUpload', w.m, { name: 'a.jpg', mimeType: 'image/jpeg', size: 1000, origin: ORIGIN }),
    send: (up, bytes = Buffer.alloc(1000, 1)) => b.call('uploadChunk', w.m, { uploadId: up.uploadId, offset: 0, dataBase64: bytes.toString('base64') }),
    complete: (up) => b.call('completeUpload', w.m, { uploadId: up.uploadId }),
    cancel: (up) => b.call('cancelUpload', w.m, { uploadId: up.uploadId }),
    reg: (up) => b.table('Uploads').find((r) => r.uploadId === up.uploadId),
    file: (up) => [...b.state.files.values()].find((f) => f.appProperties?.uploadId === up.uploadId),
    /** 模擬瀏覽器直傳（後端看不到任何請求）。 */
    direct: (up, size = 1000) => b.sessionPut(up.sessionUrl, undefined, Buffer.alloc(size, 1)),
    /** 補到名額滿（不含已存在的 n 筆）。 */
    fill: (n = 1) => Array.from({ length: 5 - n }, () => w.init()),
  };
  return w;
}

describe('閒置釋放的條件與保護', () => {
  const full = () => { const w = world(); const up = w.init(2 * CHUNK); return { w, up, others: w.fill() }; };
  const released = (w, up) => w.reg(up).status !== 'active';

  test('從未中繼、建立未滿 2 小時、進度沒增加 → 保留；滿 2 小時後可釋放', () => {
    const { w, up } = full();
    w.later(31 * MIN);
    assert.equal(code(w.tryInit()), 'QUOTA_EXCEEDED');
    w.later(80 * MIN); // 共 1 小時 51 分
    assert.equal(code(w.tryInit()), 'QUOTA_EXCEEDED');
    assert.equal(w.reg(up).status, 'active');
    w.later(10 * MIN);
    assert.equal(code(w.tryInit()), 'OK');
    assert.ok(released(w, up));
  });
  test('有過中繼活動、閒置 30 分鐘且無進度 → 釋放（未滿 2 小時也一樣）', () => {
    const { w, up } = full();
    assert.equal(code(w.send(up, Buffer.alloc(CHUNK))), 'OK');
    w.later(31 * MIN);
    assert.equal(code(w.tryInit()), 'OK');
    assert.ok(released(w, up));
  });
  test('中繼中斷後又有直傳進度 → 保留', () => {
    const { w, up } = full();
    w.send(up, Buffer.alloc(CHUNK));
    w.later(31 * MIN);
    w.b.state.sessions.get(up.sessionUrl).data = Buffer.alloc(CHUNK + 100);
    assert.equal(code(w.tryInit()), 'QUOTA_EXCEEDED');
    assert.equal(w.reg(up).status, 'active');
  });
  for (const status of [500, 403]) {
    test(`向 session 查詢失敗（${status}）→ 一律保留`, () => {
      const { w, up } = full();
      w.send(up, Buffer.alloc(CHUNK));
      w.later(3 * HOUR);
      w.b.state.fault = (url) => (url === up.sessionUrl ? { getResponseCode: () => status, getContentText: () => '', getAllHeaders: () => ({}) } : undefined);
      w.tryInit();
      assert.equal(w.reg(up).status, 'active');
    });
  }
  for (const status of [404, 410]) {
    test(`session 已失效（${status}）→ 不受 2 小時保護`, () => {
      const { w, up } = full();
      w.later(31 * MIN);
      w.b.state.fault = (url) => (url === up.sessionUrl ? { getResponseCode: () => status, getContentText: () => '', getAllHeaders: () => ({}) } : undefined);
      assert.equal(code(w.tryInit()), 'OK');
      assert.ok(released(w, up));
    });
  }
  test('後端已遺失 session 網址 → 不受 2 小時保護', () => {
    const { w, up } = full();
    w.later(31 * MIN);
    w.b.state.cache.delete(`upload:${up.uploadId}`);
    assert.equal(code(w.tryInit()), 'OK');
    assert.ok(released(w, up));
  });
});

/** 完成到一半：Media 已寫入，但把登記標為 completed 時失敗。 */
function halfCompleted({ retry }) {
  const w = world();
  const up = w.init();
  w.send(up);
  w.b.state.onSetValues = (name) => {
    if (name !== 'Uploads') return;
    w.b.state.onSetValues = null;
    throw new Error('injected failure');
  };
  assert.equal(code(w.complete(up)), 'INTERNAL');
  assert.equal(w.b.table('Media').length, 1, '前提：Media 已寫入');
  assert.equal(w.reg(up).status, 'active', '前提：登記尚未標為完成');
  if (retry) assert.equal(code(w.complete(up)), 'OK');
  return { w, up };
}
function assertKept(w, up) {
  const file = w.file(up);
  assert.ok(file, 'Drive 檔案被永久刪除');
  assert.equal(file.trashed, false, 'Drive 檔案被丟進垃圾桶');
  assert.equal(file.permissions.length, 1, '連結共用被移除');
  const items = w.b.call('listMedia', w.m).data.items;
  assert.ok(items.some((x) => x.id === up.uploadId), 'listMedia 沒有列出');
}

const PATHS = {
  '名額滿再 initUpload': (w) => {
    // 先補滿其他名額；若 up 仍是 active 就只需 4 筆
    while (code(w.b.call('initUpload', w.m, { name: 'f.jpg', mimeType: 'image/jpeg', size: 1, origin: ORIGIN })) === 'OK') {
      if (w.b.table('Uploads').filter((r) => r.status === 'active').length >= 5) break;
    }
    w.later(3 * HOUR);
    w.tryInit();
  },
  'cleanupUploads()（逾期後）': (w) => { w.later(7 * HOUR); w.b.context.cleanupUploads(); },
  'cancelUpload': (w, up) => assert.equal(code(w.cancel(up)), 'CONFLICT'),
};

describe('回歸：completeUpload 寫入 Media 後、標記 completed 前失敗', () => {
  for (const [label, run] of Object.entries(PATHS)) {
    for (const retry of [true, false]) {
      test(`${retry ? '重試成功後' : '沒有重試時'}，${label} 不刪檔且仍列出`, () => {
        const { w, up } = halfCompleted({ retry });
        run(w, up);
        assertKept(w, up);
        assert.equal(w.reg(up).status, 'completed', '殘留的登記應補標為 completed');
      });
    }
  }
  test('重試成功、三條路徑依序執行，檔案仍在', () => {
    const { w, up } = halfCompleted({ retry: true });
    for (const run of Object.values(PATHS)) run(w, up);
    assertKept(w, up);
  });
  test('媒體已標記刪除：清理不得永久刪除垃圾桶內的檔案', () => {
    const { w, up } = halfCompleted({ retry: false });
    assert.equal(code(w.b.call('deleteMedia', w.m, { id: up.uploadId })), 'OK');
    w.later(7 * HOUR);
    w.b.context.cleanupUploads();
    assert.equal(code(w.cancel(up)), 'CONFLICT');
    assert.ok(w.file(up));
  });
  test('媒體已標記刪除：逾期路徑仍應把殘留 active 登記補標 completed', () => {
    const { w, up } = halfCompleted({ retry: false });
    w.b.call('deleteMedia', w.m, { id: up.uploadId });
    w.later(7 * HOUR);
    w.b.context.cleanupUploads();
    assert.equal(w.reg(up).status, 'completed');
  });
  test('fileId 已在 Media（不同 uploadId）：取消與清理都不可刪', () => {
    const w = world();
    const [a, c] = [w.init(), w.init()];
    w.send(a);
    w.send(c);
    const done = w.complete(a).data;
    // 讓另一筆登記的殘留檔與相簿中的 fileId 相同
    const file = w.b.state.files.get(done.fileId);
    w.b.state.files.delete(w.file(c).id);
    file.appProperties = { uploadId: c.uploadId };
    w.b.state.sessions.get(c.sessionUrl).fileId = done.fileId;
    assert.equal(code(w.cancel(c)), 'OK');
    w.b.context.cleanupUploads();
    assert.ok(w.b.state.files.has(done.fileId));
    assert.equal(file.trashed, false);
  });
});

describe('completeUpload 被拒時的移除條件', () => {
  /** 在第 n 次上鎖之前插入 other()。 */
  function beforeNthLock(b, n, other) {
    let seen = 0;
    const arm = () => { b.state.beforeLock = () => { seen += 1; if (seen === n) other(); else arm(); }; };
    arm();
  }
  test('超額被拒且本請求釋放了登記 → 移除檔案', () => {
    const w = world();
    const up = w.init();
    w.send(up);
    w.b.setSetting('maxTotalBytes', '10');
    assert.equal(code(w.complete(up)), 'QUOTA_EXCEEDED');
    assert.equal(w.file(up).trashed, true);
    assert.notEqual(w.reg(up).status, 'active');
  });
  test('超額被拒時，登記已被另一個並行請求完成 → 不可移除檔案', () => {
    const w = world();
    const up = w.init();
    w.send(up);
    w.b.setSetting('maxTotalBytes', '10');
    let other;
    // 第 1 次上鎖：寫入時發現超額；第 2 次上鎖：釋放登記。另一個請求插在兩者之間
    beforeNthLock(w.b, 2, () => { w.b.setSetting('maxTotalBytes', '100000'); other = w.complete(up); });
    assert.equal(code(w.complete(up)), 'QUOTA_EXCEEDED');
    assert.equal(code(other), 'OK');
    assertKept(w, up);
    assert.equal(w.reg(up).status, 'completed');
  });
  test('超額被拒時，登記已被其他請求釋放（非本請求）→ 本請求不移除檔案', () => {
    const w = world();
    const up = w.init();
    w.send(up);
    w.b.setSetting('maxTotalBytes', '10');
    beforeNthLock(w.b, 2, () => {
      const sheet = w.b.sheet('Uploads');
      const head = sheet.rows[0];
      sheet.rows.find((r) => r[0] === up.uploadId)[head.indexOf('status')] = 'expired';
    });
    assert.equal(code(w.complete(up)), 'QUOTA_EXCEEDED');
    assert.equal(w.file(up).trashed, false);
  });
  test('檔案不符被拒時，登記已被另一個並行請求完成 → 不可移除檔案', () => {
    const w = world();
    const up = w.init();
    w.send(up);
    let lied = false;
    w.b.state.fault = (url, options) => {
      if (lied || options.method !== 'get' || !url.includes('/drive/v3/files/')) return undefined;
      lied = true;
      const f = w.file(up);
      const body = JSON.stringify({ id: f.id, mimeType: f.mimeType, size: '999', parents: f.parents, trashed: false });
      return { getResponseCode: () => 200, getContentText: () => body, getAllHeaders: () => ({}) };
    };
    let other;
    beforeNthLock(w.b, 1, () => { other = w.complete(up); });
    assert.equal(code(w.complete(up)), 'BAD_REQUEST');
    assert.equal(code(other), 'OK');
    assertKept(w, up);
  });
});

describe('cleaned 終態與清理', () => {
  const clean = (w) => w.b.context.cleanupUploads();
  const abandoned = (w) => { const up = w.init(); w.send(up); return up; };

  test('取消或清理刪掉檔案後標為 cleaned', () => {
    const w = world();
    const [a, c] = [abandoned(w), abandoned(w)];
    w.cancel(a);
    clean(w);
    assert.equal(w.reg(a).status, 'cleaned');
    w.later(7 * HOUR);
    clean(w);
    assert.equal(w.file(c), undefined);
    assert.equal(w.reg(c).status, 'cleaned');
  });
  test('沒有檔案：8 天內維持 expired，超過 8 天且列完資料夾後標為 cleaned', () => {
    const w = world();
    const up = w.init();
    w.later(7 * DAY);
    clean(w);
    assert.equal(w.reg(up).status, 'expired');
    w.later(2 * DAY);
    clean(w);
    assert.equal(w.reg(up).status, 'cleaned');
  });
  test('資料夾沒列完（超過一頁）時不可因找不到檔案標為 cleaned', () => {
    const w = world();
    const up = w.init();
    w.later(9 * DAY);
    const folder = w.b.state.props.get('MEDIA_FOLDER_ID');
    for (let i = 0; i < 1001; i++) w.b.state.files.set(`x${i}`, { id: `x${i}`, parents: [folder], trashed: false, permissions: [] });
    w.b.call('adminStats', w.b.admin()); // 順帶清理只列一頁
    assert.equal(w.reg(up).status, 'expired');
  });
  test('清理沒有時間窗：30 天後才出現的檔案仍會刪除', () => {
    const w = world();
    const up = w.init();
    w.later(7 * HOUR);
    clean(w);
    assert.equal(w.reg(up).status, 'expired');
    w.later(5 * DAY);
    w.direct(up);
    w.later(30 * DAY);
    clean(w);
    assert.equal(w.file(up), undefined);
    assert.equal(w.reg(up).status, 'cleaned');
  });
  test('單一檔案刪除失敗不阻擋其他檔案；下次重試', () => {
    const w = world();
    const ups = [abandoned(w), abandoned(w), abandoned(w)];
    const stuck = w.file(ups[0]).id;
    w.b.state.fault = (url, options) => (options.method === 'delete' && url.endsWith(`/${stuck}`)
      ? { getResponseCode: () => 500, getContentText: () => '', getAllHeaders: () => ({}) } : undefined);
    w.later(7 * HOUR);
    clean(w);
    assert.ok(w.file(ups[0]));
    assert.equal(w.reg(ups[0]).status, 'expired');
    for (const up of ups.slice(1)) assert.deepEqual([w.file(up), w.reg(up).status], [undefined, 'cleaned']);
    w.b.state.fault = null;
    clean(w);
    assert.deepEqual([w.file(ups[0]), w.reg(ups[0]).status], [undefined, 'cleaned']);
  });
});
