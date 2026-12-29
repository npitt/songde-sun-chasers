// Mock 後端：記憶體假資料，依 API 契約模擬權限與上傳流程。重新整理即還原。
import { ApiError } from './api.js';
import { mockRole } from './session.js';

const CHUNK = 256 * 1024;
const RANK = { guest: 1, member: 2, admin: 3 };
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => JSON.parse(JSON.stringify(v));
const fail = (code, message) => { throw new ApiError(code, message); };

const user = (email, nickname, role, status, name = `示範帳號 ${nickname}`) => ({
  email, name, nickname, picture: '', role, status, fixedAdmin: false,
  requestedAt: '2026-12-01T12:00:00+08:00', approvedAt: status === 'approved' ? '2026-12-02T12:00:00+08:00' : null,
});
const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const users = [
  user('captain@example.com', '隊長', 'admin', 'approved'),
  ...NUMS.map((n, i) => user(`runner${i + 1}@example.com`, `隊員${n}`, 'member', 'approved')),
  user('friend1@example.com', '親友一', 'guest', 'approved'),
  user('newbie1@example.com', '', 'guest', 'pending', '示範帳號 新朋友一'),
  user('newbie2@example.com', '', 'guest', 'pending', '示範帳號 新朋友二'),
  user('former@example.com', '前隊員', 'guest', 'revoked'),
];
users[0].fixedAdmin = true;
let roster = ['隊長', ...NUMS.map((n) => `隊員${n}`), '隊員十'];
const PERSONA = {
  admin: 'captain@example.com', member: 'runner1@example.com', guest: 'friend1@example.com',
  pending: 'newbie1@example.com', revoked: 'former@example.com',
};
const runners = () => users.filter((u) => u.status === 'approved' && u.role !== 'guest' && u.nickname).map((u) => u.nickname);

const media = Array.from({ length: 45 }, (_, i) => {
  const video = i % 7 === 3;
  const owner = i % 4 === 0 ? 'runner1@example.com' : `runner${(i % 8) + 2}@example.com`;
  return {
    id: `m${i + 1}`, fileId: `mock_${i + 1}`, type: video ? 'video' : 'image',
    name: `demo-${i + 1}.${video ? 'mp4' : 'jpg'}`, caption: i % 3 === 0 ? '' : `示範${video ? '影片' : '照片'} ${i + 1}`,
    leg: i % 5 === 0 ? null : (i % 30) + 1, ownerEmail: owner,
    createdAt: new Date(Date.UTC(2026, 11, 20) - i * 3600e3).toISOString(),
    size: video ? 36_000_000 + i * 1000 : 2_400_000 + i * 1000, hidden: i === 5, deleted: false,
  };
});

let version = 1;
let startTime = '2027-04-10T06:00:00+08:00';
let cars = { A: '駕駛 隊長；乘客 隊員一、隊員二、隊員三、隊員四', B: '駕駛 隊員五；乘客 隊員六、隊員七、隊員八、隊員九' };
let legs = Array.from({ length: 30 }, (_, i) => ({
  leg: i + 1, section: `示範區段 ${i + 1}`, distanceKm: 6.5 + (i % 4) * 0.4,
  runner: i % 10 === 0 ? '隊長' : `隊員${NUMS[(i % 10) - 1]}`, car: Math.floor(i / 5) % 2 ? 'B' : 'A',
  paceMinPerKm: i < 24 ? 6 + (i % 3) * 0.5 : null, note: i === 0 ? '示範備註：起跑棒' : '',
}));

let trackLog = [];
const shareLinks = { 'runner2@example.com': 'https://maps.app.goo.gl/DemoLink12345' };
const SHARE_LINK = /^https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]{5,64}(\?[A-Za-z0-9_=&.%-]{0,100})?$/;

const places = [
  { id: 'p1', category: 'food', name: '示範早餐店', mapUrl: 'https://maps.app.goo.gl/DemoFood12345', note: '示範：第 9 棒附近', ownerEmail: 'runner1@example.com', deleted: false },
  { id: 'p2', category: 'food', name: '示範麵店', mapUrl: '', note: '', ownerEmail: 'runner2@example.com', deleted: false },
];
const placeDto = (p, me) => ({
  id: p.id, category: p.category, name: p.name, mapUrl: p.mapUrl, note: p.note,
  addedBy: users.find((u) => u.email === p.ownerEmail)?.nickname || '未設定暱稱', mine: p.ownerEmail === me.email,
});

let chatCount = 0;
const prepChecks = { 'a-nav': '隊員二' }; // 示範：別人已經勾了一項
const sessions = new Map();
const localUrls = new Map();
let uploadCount = 0;
let putCount = 0;
let failedOnce = false;

function toMedia(item, me) {
  const { ownerEmail, deleted, ...rest } = item;
  return {
    ...rest,
    hidden: me.role === 'admin' ? item.hidden : false,
    uploaderNickname: users.find((u) => u.email === ownerEmail)?.nickname || '未設定暱稱',
    mine: ownerEmail === me.email,
  };
}

function requireRole(me, role) {
  if (me.status === 'pending') fail('PENDING');
  if (me.status === 'revoked') fail('REVOKED');
  if (RANK[me.role] < RANK[role]) fail('FORBIDDEN');
}
const findMedia = (id) => media.find((m) => m.id === id && !m.deleted) || fail('NOT_FOUND');
function ownMedia(me, id) {
  requireRole(me, 'guest');
  const item = findMedia(id);
  if (me.role !== 'admin' && (item.ownerEmail !== me.email || me.role === 'guest')) fail('FORBIDDEN');
  return item;
}
const session = (me, id) => {
  requireRole(me, 'member');
  const s = sessions.get(id);
  return s && s.email === me.email ? s : fail('NOT_FOUND');
};

const actions = {
  me(me) {
    const { email, name, nickname, picture, status } = me;
    return { status, role: status === 'approved' ? me.role : null, email, name, nickname, picture };
  },
  listMedia(me, { cursor, limit = 30, type, leg, uploader }) {
    requireRole(me, 'guest');
    const all = media
      .filter((m) => !m.deleted && (me.role === 'admin' || !m.hidden))
      .filter((m) => (!type || m.type === type) && (!leg || m.leg === leg))
      .map((m) => toMedia(m, me))
      .filter((m) => !uploader || m.uploaderNickname === uploader)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const from = Number(cursor) || 0;
    const size = Math.min(limit, 60);
    return { items: all.slice(from, from + size), nextCursor: from + size < all.length ? String(from + size) : null };
  },
  initUpload(me, { name, mimeType, size }) {
    requireRole(me, 'member');
    if (!/^(image|video)\//.test(mimeType)) fail('UNSUPPORTED_TYPE');
    if (size > (mimeType.startsWith('image/') ? 20 : 200) * 1024 * 1024) fail('TOO_LARGE');
    uploadCount += 1;
    const uploadId = `up${uploadCount}`;
    sessions.set(uploadId, { email: me.email, name, mimeType, size, received: 0, mediaId: null });
    return { uploadId, sessionUrl: `mock:${uploadId}`, chunkSize: CHUNK };
  },
  uploadStatus(me, { uploadId }) {
    const s = session(me, uploadId);
    return { done: s.received >= s.size, nextOffset: s.received };
  },
  uploadChunk(me, { uploadId, offset, dataBase64 }) {
    const s = session(me, uploadId);
    // 檔名含 fail 的檔案第一次傳送時中斷，用來示範重試
    if (s.name.includes('fail') && !failedOnce) { failedOnce = true; fail('INTERNAL'); }
    if (offset !== s.received) fail('BAD_REQUEST');
    s.received = Math.min(s.size, offset + atob(dataBase64).length);
    return { done: s.received >= s.size, nextOffset: s.received };
  },
  cancelUpload(me, { uploadId }) {
    requireRole(me, 'member');
    const s = sessions.get(uploadId);
    if (!s) return {};
    if (s.email !== me.email && me.role !== 'admin') fail('FORBIDDEN', '只能取消自己的上傳');
    if (s.mediaId) fail('CONFLICT', '這個檔案已上傳完成，如要移除請到相簿刪除');
    sessions.delete(uploadId);
    return {};
  },
  completeUpload(me, { uploadId, caption = '', leg = null }) {
    const s = session(me, uploadId);
    if (s.mediaId) return toMedia(findMedia(s.mediaId), me);
    if (s.received < s.size) fail('BAD_REQUEST');
    const item = {
      id: `n${uploadId}`, fileId: `mock_${uploadId}`, type: s.mimeType.startsWith('video/') ? 'video' : 'image',
      name: s.name, caption: caption.slice(0, 500), leg, ownerEmail: me.email,
      createdAt: new Date().toISOString(), size: s.size, hidden: false, deleted: false,
    };
    media.unshift(item);
    s.mediaId = item.id;
    if (s.url) localUrls.set(item.fileId, s.url);
    return toMedia(item, me);
  },
  updateMedia(me, { id, caption, leg }) {
    const item = ownMedia(me, id);
    if (caption !== undefined) item.caption = caption.slice(0, 500);
    if (leg !== undefined) item.leg = leg;
    return toMedia(item, me);
  },
  deleteMedia(me, { id }) {
    ownMedia(me, id).deleted = true;
    return {};
  },
  setMediaHidden(me, { id, hidden }) {
    requireRole(me, 'admin');
    const item = findMedia(id);
    item.hidden = !!hidden;
    return toMedia(item, me);
  },
  getLegs(me) {
    requireRole(me, 'guest');
    return { version, startTime, cars, legs, runners: runners() };
  },
  saveLegs(me, params) {
    requireRole(me, 'member');
    if (params.version !== version) fail('CONFLICT');
    legs = clone(params.legs);
    startTime = params.startTime;
    if (params.cars) cars = { ...cars, ...params.cars };
    version += 1;
    return { version };
  },
  getTrack(me) {
    requireRole(me, 'guest');
    const out = { log: trackLog, now: new Date().toISOString() };
    if (RANK[me.role] >= RANK.member) {
      out.myLink = shareLinks[me.email] || '';
      out.links = users.filter((u) => u.status === 'approved' && u.role !== 'guest' && u.nickname && shareLinks[u.email])
        .map((u) => ({ nickname: u.nickname, url: shareLinks[u.email] }));
    }
    return out;
  },
  checkIn(me, { count, undo, at }) {
    requireRole(me, 'member');
    if (count !== trackLog.length) fail('CONFLICT', '其他人剛剛已經更新打卡紀錄，畫面已不是最新，請重新整理');
    if (undo) {
      if (!trackLog.length) fail('BAD_REQUEST', '目前沒有可以復原的打卡');
      trackLog = trackLog.slice(0, -1);
    } else {
      if (trackLog.length >= 31) fail('BAD_REQUEST', '已經抵達終點，沒有下一棒可以打卡');
      const time = at ? Date.parse(at) : Date.now();
      if (Number.isNaN(time) || time > Date.now() + 60000) fail('BAD_REQUEST', '打卡時間不可以是未來的時間');
      if (trackLog.length && time < Date.parse(trackLog.at(-1))) fail('BAD_REQUEST', '打卡時間不可以早於上一棒的出發時間');
      trackLog = [...trackLog, new Date(time).toISOString()];
    }
    return { log: trackLog };
  },
  resetTrack(me) {
    requireRole(me, 'admin');
    trackLog = [];
    return { log: trackLog };
  },
  setShareLink(me, { url }) {
    requireRole(me, 'member');
    const link = String(url ?? '').trim();
    if (link && !SHARE_LINK.test(link)) fail('BAD_REQUEST', '請貼上 Google 地圖 App「分享位置」產生的連結（開頭是 https://maps.app.goo.gl/）');
    if (link) shareLinks[me.email] = link;
    else delete shareLinks[me.email];
    return { myLink: link };
  },
  listPlaces(me) {
    requireRole(me, 'guest');
    const visible = places.filter((p) => !p.deleted && (me.role !== 'guest' || !['stay', 'trip'].includes(p.category)));
    return { places: visible.map((p) => placeDto(p, me)) };
  },
  getPrep(me) {
    requireRole(me, 'guest');
    return { checks: { ...prepChecks } };
  },
  setPrepCheck(me, { key, checked }) {
    requireRole(me, 'member');
    if (!/^[abtd]-[a-z0-9]{1,20}$/.test(String(key)) || typeof checked !== 'boolean') fail('BAD_REQUEST', '清單項目有誤，請重新整理頁面');
    if (checked) prepChecks[key] ||= me.nickname;
    else delete prepChecks[key];
    return { checks: { ...prepChecks } };
  },
  // 示範模式不連線：完整網址取出店名，短連結一律回「示範店家」
  lookupPlace(me, { mapUrl }) {
    requireRole(me, 'member');
    const url = String(mapUrl || '').trim();
    if (!url) fail('BAD_REQUEST', '請貼上 Google 地圖的分享連結');
    const match = /\/maps\/place\/([^/@?#]+)/.exec(url);
    let name = '示範店家';
    if (match) { try { name = decodeURIComponent(match[1].replace(/\+/g, ' ')); } catch { name = ''; } }
    if (url.includes('NoName')) name = '';
    return { mapUrl: url, name, category: /飯店|民宿|旅館|hotel/i.test(name) ? 'stay' : 'food' };
  },
  savePlace(me, { id, category, name, mapUrl = '', note = '' }) {
    requireRole(me, 'member');
    if (!['food', 'stay', 'trip', 'other'].includes(category) || !String(name || '').trim()) fail('BAD_REQUEST', '請填寫名稱');
    let place = id ? places.find((p) => p.id === id && !p.deleted) || fail('NOT_FOUND') : null;
    if (place && me.role !== 'admin' && place.ownerEmail !== me.email) fail('FORBIDDEN', '只能修改自己新增的地點');
    if (!place) { place = { id: `p${places.length + 1}`, ownerEmail: me.email, deleted: false }; places.push(place); }
    Object.assign(place, { category, name: String(name).trim(), mapUrl, note });
    return placeDto(place, me);
  },
  deletePlace(me, { id }) {
    requireRole(me, 'member');
    const place = places.find((p) => p.id === id);
    if (place && me.role !== 'admin' && place.ownerEmail !== me.email) fail('FORBIDDEN', '只能刪除自己新增的地點');
    if (place) place.deleted = true;
    return {};
  },
  // 示範模式不連 Claude：訊息裡有「加」就回一筆提議，其餘回固定的話
  chat(me, { messages }) {
    requireRole(me, 'member');
    const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
    if (!last || last.role !== 'user' || !String(last.text || '').trim()) fail('BAD_REQUEST', '請輸入想問的內容');
    chatCount += 1;
    if (chatCount > 30) fail('QUOTA_EXCEEDED', '你今天問小幫手的次數已達上限（30 則），明天再來');
    const remaining = 30 - chatCount;
    const wanted = /加(?:入|上)?\s*(.+)/.exec(last.text);
    if (wanted) {
      const name = wanted[1].replace(/[。.!！?？]+$/, '').trim().slice(0, 60);
      return { reply: `要把「${name}」加進美食清單嗎？`, proposals: [{ category: 'food', name, note: '' }], remaining };
    }
    const declined = messages.filter((m) => m.role === 'user' && /^（我按了「不用」/.test(m.text)).length;
    return { reply: `（示範回答）你問的是：${last.text}${declined ? `｜已知不加入 ${declined} 筆` : ''}`, proposals: [], remaining };
  },
  listUsers(me) {
    requireRole(me, 'admin');
    return { users, roster };
  },
  setRoster(me, { names }) {
    requireRole(me, 'admin');
    if (!Array.isArray(names) || names.length > 50) fail('BAD_REQUEST', '名單最多 50 人');
    const seen = new Set();
    roster = names.map((n) => String(n).replace(/\s+/g, ' ').trim()).filter((n) => {
      if (!n || n.length > 30 || seen.has(n.toLowerCase())) return false;
      seen.add(n.toLowerCase());
      return true;
    });
    return { roster };
  },
  setUser(me, { email, status, role, nickname }) {
    requireRole(me, 'admin');
    const target = users.find((u) => u.email === email) || fail('NOT_FOUND');
    if (target.fixedAdmin && (status !== 'approved' || role !== 'admin')) fail('FORBIDDEN', '主要管理員不可被降級或撤銷');
    const next = nickname === undefined ? target.nickname : String(nickname).replace(/\s+/g, ' ').trim();
    if (next.length > 30) fail('BAD_REQUEST', '暱稱不可超過 30 字');
    if (status === 'approved') {
      if (!next) fail('BAD_REQUEST', '核准時必須填寫暱稱');
      if (users.some((u) => u !== target && u.status === 'approved' && u.nickname === next)) {
        fail('CONFLICT', '這個暱稱已經有人使用，請換一個');
      }
    }
    const old = target.nickname;
    Object.assign(target, { status, role: role || target.role, nickname: next });
    target.approvedAt = status === 'approved' ? new Date().toISOString() : null;
    if (old && next && old !== next && legs.some((l) => l.runner === old)) {
      legs.forEach((l) => { if (l.runner === old) l.runner = next; });
      version += 1;
    }
    return target;
  },
  adminStats(me) {
    requireRole(me, 'admin');
    const live = media.filter((m) => !m.deleted);
    return {
      totalBytes: live.reduce((sum, m) => sum + m.size, 0), limitBytes: 5 * 1024 ** 3,
      mediaCount: live.length, userCount: users.length, pendingCount: users.filter((u) => u.status === 'pending').length,
    };
  },
};

export async function mockCall(action, params) {
  await wait();
  const me = users.find((u) => u.email === PERSONA[mockRole()]) || fail('UNAUTHENTICATED');
  const handler = actions[action] || fail('BAD_REQUEST');
  return clone(handler(me, clone(params)));
}

/** 模擬直傳：奇數次中途失敗（走中繼備援），偶數次成功。 */
export async function mockPut(sessionUrl, file, onProgress, signal) {
  const s = sessions.get(sessionUrl.slice('mock:'.length));
  if (!s) throw new Error('no session');
  s.url = URL.createObjectURL(file);
  putCount += 1;
  const broken = putCount % 2 === 1;
  const steps = broken ? [0.1, 0.25] : [0.25, 0.5, 0.75, 1];
  for (const p of steps) {
    await wait(120);
    if (signal?.aborted) throw new Error('aborted');
    onProgress(p);
  }
  if (broken) {
    s.received = Math.floor((s.size * 0.25) / CHUNK) * CHUNK;
    throw new Error('mock CORS failure');
  }
  s.received = s.size;
}

function art(label, hue, size) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">`
    + `<rect width="100" height="100" fill="hsl(${hue},55%,28%)"/><circle cx="50" cy="66" r="22" fill="hsl(28,95%,60%)"/>`
    + `<path d="M0 66H100V100H0Z" fill="hsl(${hue},50%,18%)"/>`
    + `<text x="50" y="30" font-size="11" text-anchor="middle" fill="#fff">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function mockMediaUrls(item) {
  const n = Number(String(item.fileId).replace(/\D/g, '')) || 0;
  const video = item.type === 'video';
  const local = localUrls.get(item.fileId);
  const label = `${video ? '示範影片' : '示範照片'} ${n}`;
  const picture = local && !video ? local : art(label, (210 + n * 23) % 360, 600);
  return {
    thumb: picture,
    large: picture,
    preview: local && video ? local : picture,
    download: local || picture,
  };
}
