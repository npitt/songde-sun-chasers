'use strict';
// 假的 Google 服務層：把 apps-script/*.gs 載入同一個 vm context，供後端測試與整合 shim 共用。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const GS_DIR = path.join(__dirname, '..', '..', 'apps-script');
// 線上舊版（main）的後端程式快照，供版本切換、退版與相容測試用。
const V1_DIR = path.join(__dirname, '..', 'fixtures', 'v1-backend');
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const ADMIN = 'admin@example.com';
const ACCESS_TOKEN = 'ya29.FAKE-OWNER-ACCESS-TOKEN-do-not-leak';
const ORIGIN = 'https://npitt.github.io';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const UPLOAD_PREFIX = 'https://www.googleapis.com/upload/drive/v3/files';

class FakeSheet {
  constructor(name) { this.name = name; this.rows = []; this.maxRows = 1000; this.maxCols = 26; }
  setName(n) {
    if (this.parent?.sheets.some((s) => s !== this && s.name === n)) throw new Error(`sheet name exists: ${n}`);
    this.mutate('setName');
    this.name = n;
    return this;
  }
  /** 每次變更前呼叫；測試可用 state.onWrite 注入寫入失敗。 */
  mutate(op) { this.hook?.onWrite?.(op, this.name); }
  getMaxColumns() { return this.maxCols; }
  insertColumnsAfter(_after, n) { this.mutate('insertColumns'); this.maxCols += n; return this; }
  copyTo(spreadsheet) {
    this.mutate('copyTo');
    const copy = spreadsheet.make(`${this.name} 的副本`);
    copy.rows = this.rows.map((r) => (r ? r.slice() : r));
    copy.maxRows = this.maxRows;
    copy.maxCols = this.maxCols;
    spreadsheet.sheets.push(copy);
    return copy;
  }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  getLastRow() {
    for (let r = this.rows.length; r > 0; r--) {
      if ((this.rows[r - 1] || []).some((v) => v !== '' && v !== undefined)) return r;
    }
    return 0;
  }
  getLastColumn() {
    return this.rows.reduce((m, row) => {
      let c = (row || []).length;
      while (c > 0 && (row[c - 1] === '' || row[c - 1] === undefined)) c--;
      return Math.max(m, c);
    }, 0);
  }
  insertRowsAfter(_after, n) { this.mutate('insertRows'); this.maxRows += n; return this; }
  setFrozenRows() { return this; }
  cell(r, c) { const v = (this.rows[r] || [])[c]; return v === undefined ? '' : v; }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  getRange(row, col, numRows = 1, numCols = 1) {
    if (row < 1 || col < 1 || numRows < 1 || numCols < 1 || row + numRows - 1 > this.maxRows || col + numCols - 1 > this.maxCols) {
      throw new Error(`Range out of bounds: ${this.name} ${row},${col},${numRows},${numCols}`);
    }
    const sheet = this;
    const range = {
      getValues: () => Array.from({ length: numRows }, (_, r) =>
        Array.from({ length: numCols }, (_, c) => sheet.cell(row - 1 + r, col - 1 + c))),
      setNumberFormat: () => range,
      setValues(values) {
        if (values.length !== numRows || values.some((v) => v.length !== numCols)) throw new Error('setValues dimension mismatch');
        sheet.hook?.onSetValues?.(sheet.name);
        sheet.mutate('setValues');
        values.forEach((line, r) => line.forEach((value, c) => {
          const target = (sheet.rows[row - 1 + r] ||= []);
          sheet.written.push(value);
          // 比照 Sheets：開頭單引號是「強制文字」記號，不會成為儲存格內容
          target[col - 1 + c] = typeof value === 'string' && value.startsWith("'") ? value.slice(1) : value;
        }));
        return range;
      },
    };
    return range;
  }
}

class FakeSpreadsheet {
  constructor(id, written, hook) { this.id = id; this.written = written; this.hook = hook; this.sheets = []; this.sheets.push(this.make('工作表1')); this.timeZone = ''; }
  make(name) { const s = new FakeSheet(name); s.written = this.written; s.hook = this.hook; s.parent = this; return s; }
  getId() { return this.id; }
  getUrl() { return `https://docs.google.com/spreadsheets/d/${this.id}`; }
  setSpreadsheetTimeZone(tz) { this.timeZone = tz; }
  getSheets() { return this.sheets; }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  insertSheet(name) { this.hook?.onWrite?.('insertSheet', name); const s = this.make(name); this.sheets.push(s); return s; }
}

function response(status, body, headers = {}) {
  const text = typeof body === 'string' ? body : body === null ? '' : JSON.stringify(body);
  return { getResponseCode: () => status, getContentText: () => text, getAllHeaders: () => headers, getHeaders: () => headers };
}

/** 建立一個獨立的後端實例。setup: false 時不呼叫 setup()。 */
function createBackend({ adminEmails = ADMIN, clientId = CLIENT_ID, setup = true, gsDir = GS_DIR, omit = [] } = {}) {
  const state = {
    offset: 0, // 假時鐘位移（毫秒）
    props: new Map(),
    cache: new Map(),
    spreadsheets: new Map(),
    written: [], // 所有寫入試算表的原始值
    files: new Map(),
    sessions: new Map(),
    tokens: new Map(),
    fetchLog: [],
    logs: [],
    lock: { held: false, acquired: 0 },
    fault: null, // (url, options) => response | undefined，可注入故障
    beforeLock: null, // 一次性：在下一次取得鎖之前插入另一個請求，模擬交錯
    onSetValues: null, // (sheetName) => void，寫入前呼叫
    onWrite: null, // (操作, sheetName) => void，任何試算表變更前呼叫；丟錯即模擬寫入失敗
    nextId: 1,
  };
  if (clientId !== null) state.props.set('GOOGLE_CLIENT_ID', clientId);
  if (adminEmails !== null) state.props.set('ADMIN_EMAILS', adminEmails);
  const now = () => Date.now() + state.offset;
  const newId = (p) => `${p}_${String(state.nextId++).padStart(4, '0')}-${crypto.randomBytes(6).toString('hex')}`;

  /** GET /files?q=…：支援 in parents、trashed、appProperties has，以 and 連接。 */
  function listFiles(params) {
    const tests = [];
    let q = params.get('q') || '';
    q = q.replace(/appProperties has \{ key='([^']*)' and value='([^']*)' \}/g, (_, k, v) => {
      tests.push((f) => (f.appProperties || {})[k] === v);
      return 'true';
    });
    for (const clause of q.split(/\s+and\s+/)) {
      let m;
      if (clause === 'true' || clause === '') continue;
      if ((m = /^'([^']+)' in parents$/.exec(clause))) { const parent = m[1]; tests.push((f) => f.parents.includes(parent)); }
      else if ((m = /^trashed\s*=\s*(true|false)$/.exec(clause))) { const t = m[1] === 'true'; tests.push((f) => !!f.trashed === t); }
      else return response(400, { error: `unsupported query: ${clause}` });
    }
    const all = [...state.files.values()].filter((f) => tests.every((t) => t(f))).reverse();
    const size = Number(params.get('pageSize')) || 100;
    const from = Number(params.get('pageToken')) || 0;
    const body = { files: all.slice(from, from + size).map((f) => ({ id: f.id, appProperties: f.appProperties })) };
    if (from + size < all.length) body.nextPageToken = String(from + size);
    return response(200, body);
  }

  function driveFetch(url, options) {
    const method = (options.method || 'get').toLowerCase();
    const headers = options.headers || {};
    if (headers.Authorization !== `Bearer ${ACCESS_TOKEN}`) return response(401, { error: 'no auth' });
    const u = new URL(url);
    if (url.startsWith(UPLOAD_PREFIX)) {
      const meta = JSON.parse(options.payload);
      const id = newId('sess');
      const sessionUrl = `${UPLOAD_PREFIX}?uploadType=resumable&upload_id=${id}`;
      state.sessions.set(sessionUrl, {
        id, url: sessionUrl, meta, origin: headers.Origin || null,
        mimeType: headers['X-Upload-Content-Type'], size: Number(headers['X-Upload-Content-Length']),
        data: Buffer.alloc(0), fileId: null,
      });
      return response(200, '', { Location: sessionUrl });
    }
    const rest = u.pathname.replace('/drive/v3/files', '');
    if (method === 'get' && rest === '') return listFiles(u.searchParams);
    if (method === 'post' && rest === '') {
      const meta = JSON.parse(options.payload);
      const id = newId('folder');
      state.files.set(id, { id, name: meta.name, mimeType: meta.mimeType, size: 0, parents: [], trashed: false, permissions: [] });
      return response(200, { id });
    }
    const [, fileId, sub, permId] = rest.split('/');
    const file = state.files.get(decodeURIComponent(fileId || ''));
    if (!file) return response(404, { error: 'not found' });
    if (method === 'get' && !sub) {
      const body = { id: file.id, mimeType: file.mimeType, parents: file.parents, trashed: file.trashed };
      if (file.mimeType !== FOLDER_MIME) body.size = String(file.size);
      return response(200, body);
    }
    if (method === 'post' && sub === 'permissions') {
      const p = JSON.parse(options.payload);
      const id = p.type === 'anyone' ? 'anyoneWithLink' : 'x';
      // 比照 Drive：同一對象重複授權只會更新，不會多一筆
      file.permissions = [...file.permissions.filter((x) => x.id !== id), { ...p, id }];
      return response(200, { id: 'anyoneWithLink' });
    }
    if (method === 'delete' && sub === 'permissions') {
      const at = file.permissions.findIndex((p) => p.id === permId);
      if (at < 0) return response(404, {});
      file.permissions.splice(at, 1);
      return response(204, '');
    }
    if (method === 'delete' && !sub) {
      state.files.delete(file.id);
      return response(204, '');
    }
    if (method === 'patch' && !sub) {
      Object.assign(file, JSON.parse(options.payload));
      return response(200, { id: file.id });
    }
    return response(400, { error: 'unsupported' });
  }

  /** 對續傳 session 的 PUT（後端中繼與瀏覽器直傳共用）。 */
  function sessionPut(sessionUrl, contentRange, payload) {
    const s = state.sessions.get(sessionUrl);
    if (!s) return { status: 404, headers: {}, body: '' };
    const complete = () => {
      if (!s.fileId) {
        s.fileId = newId('file');
        state.files.set(s.fileId, {
          id: s.fileId, name: s.meta.name, mimeType: s.meta.mimeType, size: s.data.length,
          parents: s.meta.parents, appProperties: s.meta.appProperties, trashed: false, permissions: [], data: s.data,
        });
      }
      return { status: 200, headers: {}, body: JSON.stringify({ id: s.fileId, name: s.meta.name, mimeType: s.meta.mimeType }) };
    };
    const progress = () => ({ status: 308, headers: s.data.length ? { Range: `bytes=0-${s.data.length - 1}` } : {}, body: '' });
    if (contentRange) {
      const query = /^bytes \*\/(\d+)$/.exec(contentRange);
      if (query) return s.fileId || s.data.length >= s.size ? complete() : progress();
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
      if (!m) return { status: 400, headers: {}, body: 'bad range' };
      const [start, end, total] = m.slice(1).map(Number);
      if (total !== s.size || end - start + 1 !== payload.length || start > s.data.length) {
        return { status: 400, headers: {}, body: 'range mismatch' };
      }
      if (end + 1 < total && payload.length % (256 * 1024) !== 0) return { status: 400, headers: {}, body: 'chunk size' };
      if (s.fileId) return complete();
      s.data = Buffer.concat([s.data.subarray(0, start), payload]);
    } else {
      s.data = Buffer.from(payload);
    }
    return s.data.length >= s.size ? complete() : progress();
  }

  function fetch(url, options = {}) {
    state.fetchLog.push({ url, options });
    if (state.fault) {
      const injected = state.fault(url, options);
      if (injected) return injected;
    }
    let result;
    if (url.startsWith('https://oauth2.googleapis.com/tokeninfo?')) {
      const info = state.tokens.get(new URL(url).searchParams.get('id_token'));
      result = info ? response(200, info) : response(400, { error: 'invalid_token' });
    } else if (state.sessions.has(url) && String(options.method).toLowerCase() === 'put') {
      const payload = options.payload ? Buffer.from(Uint8Array.from(Array.from(options.payload), (b) => b & 0xff)) : Buffer.alloc(0);
      const r = sessionPut(url, options.headers && options.headers['Content-Range'], payload);
      result = response(r.status, r.body, r.headers);
    } else if (url.includes('upload_id=')) {
      result = response(404, '');
    } else if (url.startsWith('https://www.googleapis.com/')) {
      result = driveFetch(url, options);
    } else {
      throw new Error(`unexpected fetch ${url}`);
    }
    const code = result.getResponseCode();
    if (!options.muteHttpExceptions && code >= 400) throw new Error(`Request failed ${code}`);
    return result;
  }

  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(now()); }
    static now() { return now(); }
  }

  const properties = {
    getProperty: (k) => (state.props.has(k) ? state.props.get(k) : null),
    setProperty: (k, v) => { state.props.set(k, String(v)); return properties; },
    deleteProperty: (k) => { state.props.delete(k); return properties; },
  };
  const cache = {
    get(key) {
      const hit = state.cache.get(key);
      if (!hit || hit.expires <= now()) return null;
      return hit.value;
    },
    put(key, value, ttl = 600) {
      if (key.length > 250) throw new Error('cache key too long');
      if (Buffer.byteLength(value) > 100 * 1024) throw new Error('cache value too large');
      if (ttl > 21600) throw new Error('cache ttl too long');
      state.cache.set(key, { value, ttl, expires: now() + ttl * 1000 });
    },
    remove: (key) => state.cache.delete(key),
  };
  const signed = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
  const capture = (...args) => state.logs.push(args.map(String).join(' '));

  /** 同一份試算表與指令碼屬性，換一套程式（模擬重新部署、退版、漏貼檔案）。 */
  function load(dir, skip = [], replace = {}) {
  const context = vm.createContext({
    Date: FakeDate,
    console: { log: capture, error: capture, warn: capture, info: capture },
    Logger: { log: capture },
    SpreadsheetApp: {
      create() {
        const ss = new FakeSpreadsheet(newId('ss'), state.written, state);
        state.spreadsheets.set(ss.id, ss);
        return ss;
      },
      openById(id) {
        const ss = state.spreadsheets.get(id);
        if (!ss) throw new Error('spreadsheet not found');
        return ss;
      },
      flush() {},
    },
    PropertiesService: { getScriptProperties: () => properties },
    CacheService: { getScriptCache: () => cache },
    LockService: {
      getScriptLock: () => ({
        tryLock() {
          const interleaved = state.beforeLock;
          if (interleaved && !state.lock.held) { state.beforeLock = null; interleaved(); }
          if (state.lock.held) return false; state.lock.held = true; state.lock.acquired++; return true; },
        releaseLock() { state.lock.held = false; },
      }),
    },
    ScriptApp: { getOAuthToken: () => ACCESS_TOKEN },
    UrlFetchApp: { fetch },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (alg, text) => signed(crypto.createHash(alg).update(text, 'utf8').digest()),
      base64Decode(text) {
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4) throw new Error('invalid base64');
        return signed(Buffer.from(text, 'base64'));
      },
      getUuid: () => crypto.randomUUID(),
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (value, key) => signed(crypto.createHmac('sha256', key).update(value, 'utf8').digest()),
      base64EncodeWebSafe: (data) => (typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data.map((b) => b & 0xff)))
        .toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe(text) {
        if (!/^[A-Za-z0-9_-]*={0,2}$/.test(text) || text.length % 4) throw new Error('invalid base64');
        return signed(Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
      },
      newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes.map((b) => b & 0xff)).toString('utf8') }),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; }, getContent() { return this.text; } }),
    },
  });
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.gs') && !skip.includes(f)).sort()) {
    vm.runInContext(replace[file] ?? fs.readFileSync(path.join(dir, file), 'utf8'), context, { filename: path.join(dir, file) });
  }
  return context;
  }

  const backend = {
    state,
    context: load(gsDir, omit),
    deploy(version, { omit: skip = [], replace = {} } = {}) { backend.context = load(version === 'v1' ? V1_DIR : GS_DIR, skip, replace); },
    sessionPut,
    /** 把假時鐘往後撥；舊 token 可能過期，admin() 會重新發。 */
    advance(ms) { state.offset += ms; backend.adminToken = null; },
    /** 原始請求字串 → 原始回應字串。 */
    raw(contents) { return backend.context.doPost({ postData: { contents } }).getContent(); },
    post(body) { return JSON.parse(backend.raw(JSON.stringify(body))); },
    /** 發一個假 ID token；claims 可覆寫任何欄位。 */
    token(email, claims = {}) {
      const info = {
        aud: CLIENT_ID, iss: 'https://accounts.google.com', email, email_verified: 'true',
        exp: String(Math.floor(now() / 1000) + 3600), name: email.split('@')[0], picture: 'https://example.com/a.png',
        ...claims,
      };
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const token = `${b64({ alg: 'none' })}.${b64({ ...info, exp: Number(info.exp), nonce: state.nextId++ })}.sig`;
      state.tokens.set(token, info);
      return token;
    },
    call(action, token, params = {}) { return backend.post({ ...params, action, idToken: token }); },
    sheet(name) { return state.spreadsheets.get(state.props.get('SPREADSHEET_ID')).getSheetByName(name); },
    /** 以標題列讀出整張表。 */
    table(name) {
      const [head, ...rows] = backend.sheet(name).getDataRange().getValues();
      return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    },
    setSetting(key, value) {
      const s = backend.sheet('Settings');
      const i = s.rows.findIndex((r) => r && r[0] === key);
      s.rows[i][1] = value;
    },
    /** 登入一次並由固定 admin 核准，回傳 token。 */
    user(email, role, { nickname, name } = {}) {
      const token = backend.token(email, name ? { name } : {});
      const me = backend.call('me', token);
      if (!me.ok) throw new Error(JSON.stringify(me));
      if (role) {
        const r = backend.call('setUser', backend.admin(), {
          email, status: 'approved', role, nickname: nickname ?? email.split('@')[0],
        });
        if (!r.ok) throw new Error(JSON.stringify(r));
      }
      return token;
    },
    admin() {
      backend.adminToken ||= backend.token(ADMIN, { name: 'Admin Person' });
      return backend.adminToken;
    },
    /** 走完 initUpload → 中繼 → completeUpload，回傳 completeUpload 回應。 */
    upload(token, { name = 'a.jpg', mimeType = 'image/jpeg', bytes = Buffer.alloc(100, 1), caption, leg, origin = ORIGIN } = {}) {
      const init = backend.call('initUpload', token, { name, mimeType, size: bytes.length, origin });
      if (!init.ok) return init;
      const { uploadId } = init.data;
      const chunk = backend.call('uploadChunk', token, { uploadId, offset: 0, dataBase64: bytes.toString('base64') });
      if (!chunk.ok) return chunk;
      return backend.call('completeUpload', token, { uploadId, caption, leg });
    },
  };
  if (setup) backend.context.setup();
  return backend;
}

module.exports = { createBackend, CLIENT_ID, ADMIN, ACCESS_TOKEN, ORIGIN, GS_DIR, V1_DIR };
