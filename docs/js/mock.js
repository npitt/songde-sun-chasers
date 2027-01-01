// Mock 後端：記憶體假資料，依 API 契約模擬權限與上傳流程。重新整理即還原。
import { ApiError } from './api.js';
import { mockRole } from './session.js';
import { racePhase } from './phase.js';
import {
  SLOTS, slotOf, legsOfSlot, effectiveLegs, normalizeConfig, CONFIG_RANGE, isMapUrl, num, toMs,
} from './relay-calc.js';
import { SEED_LEGS } from './relay-seed.js';
import { reduceTrack, outcomeOf } from './track-core.js';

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
  user('friend1@example.com', '舊資料一', 'guest', 'approved'), // 以前的非隊員身分，和沒登入看到的一樣
  user('newbie1@example.com', '', 'guest', 'pending', '示範帳號 新朋友一'),
  user('newbie2@example.com', '', 'guest', 'pending', '示範帳號 新朋友二'),
  user('former@example.com', '前隊員', 'guest', 'revoked'),
];
users[0].fixedAdmin = true;
let roster = ['隊長', ...NUMS.map((n) => `隊員${n}`), '隊員十'];
const PERSONA = {
  admin: 'captain@example.com', member: 'runner1@example.com', captainb: 'runner5@example.com',
  teammate: 'runner2@example.com', guest: 'friend1@example.com',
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
let startTime = '2027-04-10T08:00:00+08:00';
let cars = { A: '駕駛 隊長；乘客 隊員一、隊員二、隊員三、隊員四', B: '駕駛 隊員五；乘客 隊員六、隊員七、隊員八、隊員九' };
let slots = SLOTS.map((slot, i) => ({ slot, runner: i ? `隊員${NUMS[i - 1]}` : '隊長', car: i < 5 ? 'A' : 'B', paceMinPerKm: 6 }));
// 刻意留下和線上資料類似的狀況，用來示範匯入：第 13 棒與試算表不同，最後三棒缺坡度、座標與連結
let legs = SEED_LEGS.map((seed, i) => ({
  ...seed, section: `示範區段 ${i + 1}`, runner: slots[i % 10].runner, car: slots[i % 10].car, paceMinPerKm: 6,
  note: i === 0 ? '示範備註：起跑棒' : i === 5 ? '示範備註：腹地小，沒有大型停車場' : '',
  ...(i === 12 ? { distanceKm: 8, ascentM: null, descentM: null, note: '示範備註：難王棒，爬升約 440 m' } : {}),
  ...(i === 15 ? { runner: '隊員七' } : {}),
  ...(i >= 27 ? { ascentM: null, descentM: null, start: '', end: '', mapUrl: '' } : {}),
}));
let config = normalizeConfig({});
let captains = { A: ['runner1@example.com'], B: ['runner5@example.com'] };
let routeUnlockUntil = null;
let relayLog = [];

let trackRun = 'r0';
let racePlan = null;
const trackEvents = [];
const shareLinks = { 'runner2@example.com': 'https://maps.app.goo.gl/DemoLink12345' };
const SHARE_LINK = /^https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]{5,64}(\?[A-Za-z0-9_=&.%-]{0,100})?$/;

const places = [
  { id: 'p1', category: 'food', name: '示範早餐店', mapUrl: 'https://maps.app.goo.gl/DemoFood12345', note: '示範：第 9 棒附近', ownerEmail: 'runner1@example.com', deleted: false },
  { id: 'p2', category: 'food', name: '示範麵店', mapUrl: '', note: '', ownerEmail: 'runner2@example.com', deleted: false },
];
const placeDto = (p, me) => ({
  id: p.id, category: p.category, name: p.name, mapUrl: isMapUrl(p.mapUrl) ? p.mapUrl : '', hasStoredUrl: p.mapUrl !== '' && !isMapUrl(p.mapUrl), note: p.note,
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

const LEG_FIELDS = ['section', 'distanceKm', 'runner', 'car', 'paceMinPerKm', 'note', 'ascentM', 'descentM', 'start', 'end', 'mapUrl'];
const ROUTE_FIELDS = ['distanceKm', 'ascentM', 'descentM', 'start', 'end', 'mapUrl'];
const isActive = (u) => !!u && u.status === 'approved' && u.role !== 'guest' && !!u.nickname;
const captainCar = (me) => (isActive(me) && ['A', 'B'].find((car) => captains[car].includes(me.email))) || '';
const ownSlots = (me) => (isActive(me) ? slots.filter((x) => x.runner === me.nickname).map((x) => x.slot) : []);
const routeUnlocked = () => !!routeUnlockUntil && Date.parse(routeUnlockUntil) > Date.now();
const trackNow = () => reduceTrack(trackEvents, trackRun);
const isStarted = (n) => trackNow().current >= n; // 漏報的中間棒次也算已開始
const same = (a, b) => (a ?? '') === (b ?? '') || (num(a) !== null && num(a) === num(b));

function checkLegField(where, field, value) {
  const bad = (text) => fail('BAD_REQUEST', `${where}${text}`);
  const inRange = (min, max) => value === null || (typeof value === 'number' && value >= min && value <= max);
  if (field === 'distanceKm' && !inRange(0, 300)) bad('「距離」需為 0–300 公里的數字');
  if (field === 'paceMinPerKm' && !inRange(1, 60)) bad('「配速」需為 1–60 分/公里');
  if (/^(ascent|descent)M$/.test(field) && !(value === null || (Number.isInteger(value) && inRange(0, 5000)))) bad('的坡度需為 0–5000 的整數');
  if (field === 'mapUrl' && value !== '' && !isMapUrl(value)) bad('的地圖連結只接受 Google 地圖網址');
  if (field === 'runner' && value !== '' && !runners().includes(value)) bad('的跑者不在隊員名單內');
  if (/^(section|note)$/.test(field) && String(value).length > 200) bad('的文字最多 200 字');
  if (/^(start|end)$/.test(field) && String(value).length > 60) bad('的座標最多 60 字');
}
/** 改棒位並帶出三棒：只寫未開始、且空白或等於舊棒位值的棒次；其餘視為單棒指定而保留。 */
function writeSlot(target, slot, field, value, overwrite, admin = true) {
  const changed = [];
  for (const n of legsOfSlot(slot.slot)) {
    const leg = target[n - 1];
    if (isStarted(n) || !(overwrite || (leg[field] ?? '') === '' || same(leg[field], slot[field]))) continue;
    if (!admin && leg.runner && leg.runner !== slot.runner) continue; // 已換人的棒次，隊員不能動
    leg[field] = value;
    changed.push(n);
  }
  slot[field] = value;
  return changed;
}
function writeLog(me, action, changes) {
  relayLog = [...changes.map((c) => ({ at: new Date().toISOString(), by: me.nickname, action, ...c })), ...relayLog];
}
/** 寫入事件；第 1 棒出發時凍結原計畫，復原後重新出發會重寫。 */
function addEvent(event) {
  trackEvents.push(event);
  const first = trackNow().handoffs.find((x) => x.count === 0);
  if (!first) racePlan = null;
  else if (!racePlan) {
    racePlan = {
      eventId: first.eventId, startTime, config,
      legs: effectiveLegs(legs, slots).map((l) => [l.distanceKm, l.ascentM, l.descentM, l.paceMinPerKm]),
    };
  }
}
function checkUndo(me, event) {
  const target = trackEvents.find((e) => e.id === event.refId && e.kind === 'handoff') || fail('BAD_REQUEST', '找不到要復原的紀錄');
  if (target.count !== event.count) fail('BAD_REQUEST', '找不到要復原的紀錄');
  if (me.role !== 'admin') {
    if (target.by !== me.nickname) fail('FORBIDDEN', '只能復原自己回報的打卡');
    if (Math.abs(Date.parse(event.deviceAt) - Date.parse(target.deviceAt)) > 35000) fail('BAD_REQUEST', '已超過可以復原的時間，請聯絡隊長更正');
  }
  // 沒有被採用的回報不影響後面的棒次，隨時可以復原
  const { handoffs } = trackNow();
  const used = handoffs.some((x) => x.eventId === target.id);
  if (used && handoffs.some((x) => x.count === event.count + 1)) fail('BAD_REQUEST', '下一棒已經交接，不能復原，請聯絡隊長更正');
}
/**
 * ?phase=race 或 after 加上 &demo=live：一開始就有打卡紀錄（第 12 棒進行中，或已完賽），用來預覽隊員畫面。
 * 時間都以現在往回推，畫面上的日期不是比賽日。平常與預演模式（practice=1）一開始都沒有打卡。
 */
const LIVE = (() => {
  const params = new URLSearchParams(location.search);
  const phase = params.get('phase');
  return params.get('demo') === 'live' && params.get('practice') !== '1' && ['race', 'after'].includes(phase) ? phase : '';
})();
if (LIVE) {
  const minute = 60000;
  const count = LIVE === 'race' ? 11 : 30; // 最後一次交接的編號
  const last = Math.floor(Date.now() / minute) * minute - (LIVE === 'race' ? 18 : 24 * 60) * minute;
  const times = [last];
  for (let n = count; n > 0; n -= 1) times.unshift(times[0] - Math.round(legs[n - 1].distanceKm * (6.05 + (n % 3) * 0.1)) * minute);
  startTime = new Date(times[0]).toISOString();
  config = normalizeConfig({ finishCutoffAt: new Date(times[0] + 28 * 3600e3).toISOString() });
  times.forEach((at, n) => {
    const iso = new Date(at).toISOString();
    addEvent({
      id: `demo-${n}`, run: trackRun, kind: 'handoff', count: n, deviceAt: iso, at: iso, by: n % 10 < 5 ? '隊員三' : '隊員六', car: n % 10 < 5 ? 'A' : 'B',
      delayMin: null, reason: '', refId: '', field: '', value: false, manual: false,
    });
  });
}
const handoffLabel = (count) => (count === 0 ? '第 1 棒出發' : count === 30 ? '抵達終點' : `第 ${count} 次交接`);
/** 隊長更正後順序不合時的說明；handoffs 是更正之前的有效交接，conflicts 是更正之後的衝突。 */
function fixWarning(handoffs, conflicts, event) {
  const at = Date.parse(event.at);
  const before = handoffs.filter((x) => x.count < event.count && Date.parse(x.at) > at).pop();
  if (before) return `這個時間早於${handoffLabel(before.count)}，因此沒有採用，這次交接已標示為待確認`;
  const broken = handoffs.filter((x) => x.count > event.count && Date.parse(x.at) < at);
  if (!broken.length) return '更正後的時間順序不合，相關的交接已標示為待確認';
  const marked = conflicts.some((c) => broken.some((x) => x.count === c.count));
  return `這個時間晚於${handoffLabel(broken[0].count)}${marked ? '，後面的交接已標示為待確認' : '，那次交接已改用另一筆回報的時間'}`;
}
/** 補登的時間必須在前後兩次有效交接之間，否則會讓別的交接失效。 */
function checkLate(event) {
  const { handoffs } = trackNow();
  const at = Date.parse(event.at);
  const before = handoffs.filter((x) => x.count < event.count).pop();
  const after = handoffs.find((x) => x.count > event.count);
  if ((before && at < Date.parse(before.at)) || (after && at > Date.parse(after.at))) fail('BAD_REQUEST', '補登的時間必須在前後兩次交接之間');
}
/** 某次交接目前未復原的回報；隊長裁決會取代它之前的全部。 */
function liveReports(count) {
  let live = [];
  for (const e of trackEvents.filter((x) => x.run === trackRun)) {
    if (e.kind === 'undo') live = live.filter((x) => x.kind !== 'handoff' || x.id !== e.refId);
    else if (e.count === count && e.kind === 'handoff') live.push(e);
    else if (e.count === count && e.kind === 'fix') live = e.at === null ? [] : [e];
  }
  return live;
}
/** 舊格式打卡（沒有 eventId）：筆數必須相同，復原是移除最後一筆。 */
function oldCheckIn(me, { count, undo, at }) {
  const { log } = trackNow();
  if (count !== log.length) fail('CONFLICT', '其他人剛剛已經更新打卡紀錄，畫面已不是最新，請重新整理');
  const base = { id: `old-${trackEvents.length}`, run: trackRun, by: me.nickname, car: captainCar(me) };
  if (undo) {
    if (!log.length) fail('BAD_REQUEST', '目前沒有可以復原的打卡');
    const reports = liveReports(count - 1);
    const single = reports.length === 1 && reports[0].kind === 'handoff';
    if (me.role !== 'admin' && !(single && reports[0].by === me.nickname)) fail('FORBIDDEN', '只能復原自己回報的打卡；兩車都有回報或隊長已更正時，請聯絡隊長處理');
    addEvent(single ? { ...base, kind: 'undo', count: count - 1, at: new Date().toISOString(), refId: reports[0].id } : { ...base, kind: 'fix', count: count - 1, at: null });
  } else {
    if (log.length >= 31) fail('BAD_REQUEST', '已經抵達終點，沒有下一棒可以打卡');
    const time = at ? Date.parse(at) : Date.now();
    if (Number.isNaN(time) || time > Date.now() + 60000) fail('BAD_REQUEST', '打卡時間不可以是未來的時間');
    if (log.length && time < Date.parse(log[log.length - 1])) fail('BAD_REQUEST', '打卡時間不可以早於上一棒的出發時間');
    addEvent({ ...base, kind: 'handoff', count, at: new Date(time).toISOString() });
  }
  return { log: trackNow().log };
}
function trackState(me) {
  const { current, conflicts, ...state } = trackNow();
  return {
    ...state, now: new Date().toISOString(), v: 2, run: trackRun, legsVersion: version,
    canHandoff: ['member', 'admin'].includes(me.role), plan: racePlan,
    conflicts,
  };
}

const actions = {
  me(me) {
    const { email, name, nickname, picture, status } = me;
    return { status, role: status === 'approved' ? me.role : null, email, name, nickname, picture };
  },
  listMedia(me, { cursor, limit = 30, type, leg, uploader }) {
    requireRole(me, 'member');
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
    requireRole(me, 'member');
    const names = (emails) => emails.map((e) => users.find((u) => u.email === e)).filter(isActive).map((u) => u.nickname);
    const car = captainCar(me);
    return {
      version, startTime, cars, runners: runners(), schema: 2,
      legs: effectiveLegs(legs, slots), slots, config,
      captains: { A: names(captains.A), B: names(captains.B) },
      routeUnlockUntil: routeUnlocked() ? routeUnlockUntil : null,
      perms: { admin: me.role === 'admin', captain: !!car, car, slots: ownSlots(me) },
      ...(me.role === 'admin' ? { roster } : {}),
    };
  },
  saveLegs(me, params) {
    requireRole(me, 'member');
    if (params.version !== version) fail('CONFLICT');
    const admin = me.role === 'admin';
    const changes = [];
    const draftSlots = clone(slots);
    const draftLegs = clone(legs);
    const deny = () => fail('FORBIDDEN', '只有隊長可以修改這些欄位');
    const log = (target, field, oldValue, newValue) => changes.push({ target, field, oldValue, newValue });
    const unlocked = params.unlockRoute ?? routeUnlocked(); // 同一次請求可以解鎖並修改
    const checkStarted = (n) => {
      if (isStarted(n) && !(admin && params.fixStarted === true)) fail('LOCKED', `第 ${n} 棒已經開始，只有隊長可以更正`);
    };
    for (const item of params.slots || []) {
      const slot = draftSlots.find((x) => x.slot === item.slot) || fail('BAD_REQUEST', '棒位有誤');
      const ownPace = slot.runner === me.nickname;
      for (const field of ['runner', 'car', 'paceMinPerKm']) {
        if (item[field] === undefined || (same(item[field], slot[field]) && !item.overwrite)) continue;
        checkLegField(`棒位 ${slot.slot}`, field, item[field]);
        if (!admin && !(field === 'paceMinPerKm' && ownPace)) deny();
        if (!admin && (item[field] ?? '') === '') fail('BAD_REQUEST', `棒位 ${slot.slot} 的配速不可清成空白`);
        log(`棒位 ${slot.slot}`, field, slot[field], item[field]);
        writeSlot(draftLegs, slot, field, item[field], admin && item.overwrite === true, admin);
      }
    }
    const shown = effectiveLegs(draftLegs, draftSlots);
    for (const item of params.legs || []) {
      const leg = draftLegs[item.leg - 1] || fail('BAD_REQUEST', '棒次有誤');
      for (const field of LEG_FIELDS) {
        const value = item[field];
        if (value === undefined || same(value, leg[field]) || same(value, shown[item.leg - 1][field])) continue;
        checkLegField(`第 ${leg.leg} 棒`, field, value);
        if (ROUTE_FIELDS.includes(field)) {
          if (!admin) deny();
          if (isStarted(1) && !unlocked) fail('LOCKED', '比賽已開始，路段資料已鎖定，請先解鎖');
        } else if (['runner', 'car', 'paceMinPerKm'].includes(field)) {
          if (!admin && field !== 'paceMinPerKm') deny();
          const runner = shown[item.leg - 1].runner;
          if (!admin && runner !== me.nickname) {
            fail('FORBIDDEN', ownSlots(me).includes(slotOf(leg.leg)) ? `第 ${leg.leg} 棒已改由「${runner}」跑，不能修改這一棒的配速`
              : `只能修改自己要跑的棒次的配速（第 ${leg.leg} 棒由隊長修改）`);
          }
          checkStarted(leg.leg);
          if (!admin && (value ?? '') === '') fail('BAD_REQUEST', `第 ${leg.leg} 棒的配速不可清成空白`);
        }
        log(`第 ${leg.leg} 棒`, field, leg[field], value);
        leg[field] = value;
      }
    }
    let nextStart = startTime;
    if (params.startTime !== undefined && toMs(params.startTime) !== toMs(startTime)) {
      if (!admin) deny();
      checkStarted(1);
      log('設定', 'startTime', startTime, params.startTime);
      nextStart = params.startTime;
    }
    let nextConfig = config;
    for (const [key, value] of Object.entries(params.config || {})) {
      if (JSON.stringify(value) === JSON.stringify(config[key])) continue;
      if (!admin) deny();
      const range = CONFIG_RANGE[key];
      if (range && !(value >= range[0] && value <= range[1])) fail('BAD_REQUEST', `「${key}」需為 ${range[0]}–${range[1]}`);
      log('設定', key, JSON.stringify(config[key]), JSON.stringify(value));
      nextConfig = { ...nextConfig, [key]: value };
    }
    let nextCaptains = captains;
    if (params.captains) {
      if (!admin) deny();
      nextCaptains = { ...captains };
      for (const car of ['A', 'B']) {
        const names = params.captains[car];
        if (!names) continue;
        if (names.length > 2) fail('BAD_REQUEST', '每車最多 2 位車長');
        const next = names.map((name) => users.find((u) => isActive(u) && u.nickname === name)?.email || fail('BAD_REQUEST', `找不到隊員「${name}」`));
        if (JSON.stringify(next) === JSON.stringify(captains[car])) continue;
        log(`${car} 車`, 'captains', captains[car].map((e) => users.find((u) => u.email === e).nickname).join('、'), names.join('、'));
        nextCaptains[car] = next;
      }
      if (nextCaptains.A.some((email) => nextCaptains.B.includes(email))) fail('BAD_REQUEST', '同一人不可同時擔任兩台車的車長');
    }
    for (const car of ['A', 'B']) {
      if (params.cars?.[car] !== undefined && params.cars[car] !== cars[car]) log(`${car} 車`, 'cars', cars[car], params.cars[car]);
    }
    if (params.unlockRoute !== undefined) {
      if (!admin) deny();
      routeUnlockUntil = params.unlockRoute ? new Date(Date.now() + 15 * 60000).toISOString() : null;
      log('設定', 'unlockRoute', '', params.unlockRoute ? '解鎖 15 分鐘' : '上鎖');
    }
    slots = draftSlots;
    legs = draftLegs;
    startTime = nextStart;
    config = normalizeConfig(nextConfig);
    captains = nextCaptains;
    cars = { ...cars, ...params.cars };
    // 舊格式（整表送回）一律升版，新格式沒有改變時不升版
    const oldFormat = !['slots', 'config', 'captains', 'unlockRoute', 'fixStarted'].some((k) => params[k] !== undefined);
    if (changes.length || oldFormat) version += 1;
    writeLog(me, 'saveLegs', changes);
    return { version };
  },
  setPace(me, { slot: key, paceMinPerKm, expected }) {
    requireRole(me, 'member');
    const slot = slots.find((x) => x.slot === key) || fail('BAD_REQUEST', '棒位有誤');
    checkLegField(`棒位 ${key}`, 'paceMinPerKm', paceMinPerKm);
    if (me.role !== 'admin' && slot.runner !== me.nickname) fail('FORBIDDEN', '只能修改自己棒位的配速');
    if (same(paceMinPerKm, slot.paceMinPerKm)) return { version, changed: [] }; // 重送
    if (!same(expected, slot.paceMinPerKm)) fail('CONFLICT', '這個棒位的配速剛被修改過，請再確認一次');
    writeLog(me, 'setPace', [{ target: `棒位 ${key}`, field: 'paceMinPerKm', oldValue: slot.paceMinPerKm, newValue: paceMinPerKm }]);
    const changed = writeSlot(legs, slot, 'paceMinPerKm', paceMinPerKm, false, me.role === 'admin');
    version += 1;
    return { version, changed };
  },
  applyCalibration(me, { runner, afterLeg, paceMinPerKm, expected }) {
    requireRole(me, 'member');
    checkLegField('建議配速', 'paceMinPerKm', paceMinPerKm);
    if (me.role !== 'admin' && !captainCar(me)) fail('FORBIDDEN', '只有隊長或車長可以套用建議配速');
    const targets = effectiveLegs(legs, slots).filter((l) => l.leg > afterLeg && !isStarted(l.leg) && l.runner === runner);
    const pending = targets.filter((l) => !same(l.paceMinPerKm, paceMinPerKm));
    if (!pending.length && targets.length) return { version, changed: [] };
    const seen = new Map((expected || []).map((e) => [e.leg, e.paceMinPerKm]));
    const matches = seen.size === targets.length && targets.every((l) => seen.has(l.leg) && (!pending.includes(l) || same(seen.get(l.leg), l.paceMinPerKm)));
    if (!matches) fail('CONFLICT', '後面的棒次或配速剛剛已有變動，請重新載入後再確認');
    if (!pending.length) return { version, changed: [] };
    writeLog(me, 'applyCalibration', pending.map((l) => ({ target: `第 ${l.leg} 棒`, field: 'paceMinPerKm', oldValue: l.paceMinPerKm, newValue: paceMinPerKm })));
    pending.forEach((l) => { legs[l.leg - 1].paceMinPerKm = paceMinPerKm; });
    version += 1;
    return { version, changed: pending.map((l) => l.leg) };
  },
  listRelayLog(me, { limit = 100 }) {
    requireRole(me, 'admin');
    return { entries: relayLog.slice(0, Math.min(limit, 200)) };
  },
  getTrack(me) {
    requireRole(me, 'member');
    const out = trackState(me);
    out.myLink = shareLinks[me.email] || '';
    out.meetUrl = 'https://meet.google.com/abc-defg-hij';
    out.links = users.filter((u) => u.status === 'approved' && u.role !== 'guest' && u.nickname && shareLinks[u.email])
      .map((u) => ({ nickname: u.nickname, url: shareLinks[u.email] }));
    return out;
  },
  checkIn(me, params) {
    requireRole(me, 'member');
    const { eventId, run, kind, count, deviceAt, sentAt } = params;
    if (eventId && !(deviceAt && sentAt && (kind !== 'fix' || params.at !== undefined))) fail('BAD_REQUEST', '打卡資料有誤，請重新整理後再試');
    if (!Number.isInteger(count) || count < 0 || count > 31) fail('BAD_REQUEST', '打卡資料有誤，請重新整理後再試');
    if (!['member', 'admin'].includes(me.role)) fail('FORBIDDEN', '只有隊員可以打卡');
    if (!eventId) return oldCheckIn(me, params);
    if (count > 30 || !['handoff', 'undo', 'delay', 'ready', 'fix'].includes(kind)) fail('BAD_REQUEST', '打卡資料有誤，請重新整理後再試');
    const skew = Date.now() - Date.parse(sentAt);
    let at = Date.parse(deviceAt) + (Math.abs(skew) > 120000 ? skew : 0);
    if (params.at !== undefined && params.at !== null) {
      at = Date.parse(params.at);
      if (Number.isNaN(at) || at > Date.now() + 60000) fail('BAD_REQUEST', '補登的時間不可以是未來的時間');
    }
    const event = {
      id: eventId, run, kind, count, deviceAt, by: me.nickname, car: params.field === 'arrived' && params.car ? params.car : captainCar(me),
      at: kind === 'fix' && params.at === null ? null : new Date(Math.min(at, Date.now())).toISOString(),
      delayMin: params.delayMin ?? null, reason: params.reason || '', refId: params.refId || '',
      field: params.field || '', value: params.value === true, manual: kind === 'handoff' && params.at !== undefined,
    };
    const existing = trackEvents.find((e) => e.id === eventId);
    if (existing && ['run', 'kind', 'count', 'deviceAt', 'by', 'delayMin', 'reason', 'refId', 'field', 'value', 'manual'].some((k) => existing[k] !== event[k])) {
      fail('BAD_REQUEST', '打卡資料有誤，請重新整理後再試');
    }
    const outcome = outcomeOf(trackEvents, event, trackRun);
    if (kind === 'handoff' && event.manual && !existing) checkLate(event);
    if (outcome !== 'replayed' && outcome !== 'stale') {
      if (kind === 'fix' && me.role !== 'admin') fail('FORBIDDEN', '只有隊長可以裁決或更正交接時間');
      if (kind === 'delay' && !(Number.isInteger(event.delayMin) && event.delayMin >= 0 && event.delayMin <= 600)) fail('BAD_REQUEST', '延誤需為 0–600 分鐘');
      if (kind === 'ready' && event.field === 'arrived' && !event.car) fail('BAD_REQUEST', '請指定是哪一台車');
      if (kind === 'undo') checkUndo(me, event);
    }
    const { handoffs } = trackNow();
    if (!existing) addEvent(event);
    const warning = outcome !== 'conflict' ? ''
      : kind === 'fix' ? fixWarning(handoffs, trackNow().conflicts, event)
        : kind === 'undo' ? `已復原，但${handoffLabel(count)}剩下的回報時間和前後的交接不合，因此沒有採用，已標示為待確認` : '';
    return { ...trackState(me), outcome, ...(warning ? { warning } : {}) };
  },
  resetTrack(me, { confirm: word }) {
    requireRole(me, 'admin');
    const since = Date.now() - toMs(startTime);
    const recorded = Array.from({ length: 31 }, (_, n) => liveReports(n)).some((x) => x.length);
    if ((recorded || (since > -2 * 3600e3 && since < 36 * 3600e3)) && word !== '清除') fail('BAD_REQUEST', '清除紀錄需要輸入「清除」');
    writeLog(me, 'resetTrack', [{ target: '交棒紀錄', field: 'run', oldValue: trackRun, newValue: '新場次' }]);
    trackRun = `r${Date.now().toString(36)}`;
    racePlan = null;
    return trackState(me);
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
    requireRole(me, 'member');
    const visible = places.filter((p) => !p.deleted);
    return { places: visible.map((p) => placeDto(p, me)) };
  },
  getPrep(me) {
    requireRole(me, 'member');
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
  savePlace(me, { id, category, name, mapUrl = '', note = '', clearUrl = false }) {
    requireRole(me, 'member');
    if (!['food', 'sight', 'stay', 'trip', 'other'].includes(category) || !String(name || '').trim()) fail('BAD_REQUEST', '請填寫名稱');
    let place = id ? places.find((p) => p.id === id && !p.deleted) || fail('NOT_FOUND') : null;
    if (place && me.role !== 'admin' && place.ownerEmail !== me.email) fail('FORBIDDEN', '只能修改自己新增的地點');
    if (!place) { place = { id: `p${places.length + 1}`, ownerEmail: me.email, deleted: false }; places.push(place); }
    // 和後端相同：保留著不合規則的原值時，空白表示沒有改動，要移除得明確指定
    const keep = mapUrl === '' && !clearUrl && place.mapUrl && !isMapUrl(place.mapUrl);
    Object.assign(place, { category, name: String(name).trim(), mapUrl: keep ? place.mapUrl : mapUrl, note });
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
    // 真的後端由模型判斷問的是第幾棒；示範模式用最簡單的比對代替
    const asked = [...last.text.matchAll(/第\s*(\d{1,2})\s*棒/g)].map((m) => Number(m[1]));
    if (asked.length && /幾點|何時|時間|待命|起跑|交棒/.test(last.text)) {
      const what = /待命/.test(last.text) ? 'standby' : /起跑/.test(last.text) && !/交棒/.test(last.text) ? 'start' : /交棒|跑完/.test(last.text) && !/起跑/.test(last.text) ? 'end' : 'all';
      const lookups = [...new Set(asked)].filter((leg) => leg >= 1 && leg <= 30).slice(0, 3).map((leg) => ({ leg, what }));
      return lookups.length
        ? { reply: `第 ${lookups.map((x) => x.leg).join('、')} 棒的時間在下面，是網站照棒次表算的。`, proposals: [], lookups, remaining }
        : { reply: '只有第 1 到第 30 棒，請告訴我是第幾棒。', proposals: [], lookups: [], remaining };
    }
    if (/我的?下一棒|我下一次/.test(last.text)) {
      return { reply: '你的下一棒的時間在下面，是網站照棒次表算的。', proposals: [], lookups: [{ leg: 'my_next', what: 'all' }], remaining };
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
    if (old && next && old !== next && [...legs, ...slots].some((x) => x.runner === old)) {
      [...legs, ...slots].forEach((x) => { if (x.runner === old) x.runner = next; });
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

/**
 * 免登入的公開查詢。依 ?phase= 給資料，?progress= 示範特殊情況：
 * noname 沒有暱稱、stale 很久沒更新、fail 連不上、before 已過起跑時間卻沒有出發紀錄、notime 完賽但沒有總時間。
 */
export async function mockPublic(action) {
  await wait();
  if (action !== 'publicProgress') fail('BAD_REQUEST');
  const wanted = new URLSearchParams(location.search).get('progress');
  if (wanted === 'fail') fail('NETWORK');
  const now = Date.now();
  const ago = (minutes) => new Date(now - minutes * 60000).toISOString();
  const base = { status: 'before', leg: null, runner: '', done: 0, total: 30, updatedAt: null, now: ago(0), startAt: startTime, totalMs: null };
  const phase = racePhase();
  if (LIVE && !wanted) {
    const { current, handoffs } = trackNow();
    const first = Date.parse(handoffs[0].at);
    const { at } = handoffs[handoffs.length - 1];
    const racing = current <= 30;
    return {
      ...base, status: racing ? 'race' : 'done', leg: racing ? current : null, runner: racing ? effectiveLegs(legs, slots)[current - 1].runner : '',
      done: current - 1, updatedAt: at, totalMs: racing ? null : Date.parse(at) - first,
    };
  }
  if (phase === 'before' || wanted === 'before') return base;
  if (phase === 'after') return { ...base, status: 'done', done: 30, updatedAt: '2027-04-11T02:42:00.000Z', totalMs: wanted === 'notime' ? null : 96120000 };
  return { ...base, status: 'race', leg: 12, done: 11, runner: wanted === 'noname' ? '' : '隊員二', updatedAt: ago(wanted === 'stale' ? 150 : 18) };
}

/** role 只供示範時模擬另一個人；平常用目前選的示範身分。 */
export async function mockCall(action, params, role = mockRole()) {
  await wait();
  const me = users.find((u) => u.email === PERSONA[role]) || fail('UNAUTHENTICATED');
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
