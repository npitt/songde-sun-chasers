'use strict';
// 首頁給外人看的進度（docs/js/public-progress.js）的純函式：整理回應、卡片文字、橫幅文字、多久再查一次。
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.TZ = 'America/New_York'; // 畫面上的時間一律是台灣時間，與裝置時區無關

let readProgress; let progressView; let heroText; let nextDelay;
before(async () => {
  // 模組匯入時會碰到瀏覽器的全域物件（身分判斷、示範模式），給最小的假物件
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.assign(globalThis, {
    location: { search: '', pathname: '/index.html', hash: '' }, sessionStorage: storage, localStorage: storage,
    document: { documentElement: { dataset: {} }, querySelectorAll: () => [] },
  });
  ({ readProgress, progressView, heroText, nextDelay } = await import('../../docs/js/public-progress.js'));
});

const at = (text) => Date.parse(`${text}+08:00`);
const NOW = at('2027-04-10T14:00:00');
const START = at('2027-04-10T06:00:00');
const raw = (extra) => ({
  status: 'race', leg: 12, runner: '隊員二', done: 11, total: 30,
  updatedAt: '2027-04-10T13:42:00+08:00', now: '2027-04-10T14:00:00+08:00', startAt: '2027-04-10T06:00:00+08:00', totalMs: null, ...extra,
});
const view = (extra, stage = 'race', now = NOW, failed = false) => progressView({ data: readProgress(raw(extra)), at: now, failed }, stage, now);
const text = (v) => [v.title, v.big, ...v.lines].join('\n');

test('readProgress：看不懂的回應一律當作沒有拿到', () => {
  for (const bad of [null, undefined, '', 'race', 42, {}, { status: 'unknown' }, { status: 'race' }, raw({ leg: 0 }), raw({ leg: 31 }), raw({ leg: '12' }), raw({ leg: 1.5 })]) {
    assert.equal(readProgress(bad), null, JSON.stringify(bad));
  }
});

test('readProgress：暱稱去頭尾空白、不是字串當成沒有；時間轉成毫秒；totalMs 只收正的數字', () => {
  const data = readProgress(raw({ runner: '  阿明 ' }));
  assert.equal(data.runner, '阿明');
  assert.equal(data.leg, 12);
  assert.equal(data.done, 11);
  assert.equal(data.updatedAt, at('2027-04-10T13:42:00'));
  assert.equal(data.startAt, START);
  for (const runner of [null, undefined, 5, {}]) assert.equal(readProgress(raw({ runner })).runner, '', String(runner));
  assert.equal(readProgress(raw({ updatedAt: null })).updatedAt, null);
  assert.equal(readProgress(raw({ updatedAt: 'x' })).updatedAt, null);
  for (const totalMs of [null, 0, -5, '100', NaN]) assert.equal(readProgress(raw({ status: 'done', totalMs })).totalMs, null, String(totalMs));
  assert.equal(readProgress(raw({ status: 'done', totalMs: 5000 })).totalMs, 5000);
  assert.equal(readProgress(raw({ status: 'before', leg: null, done: 0 })).status, 'before');
});

test('比賽中：第 N／30 棒進行中、暱稱、已完成棒數、最後更新（台灣時間）', () => {
  const v = view();
  assert.equal(v.title, '第 12／30 棒進行中');
  assert.equal(v.big, '隊員二');
  assert.equal(v.done, 11);
  assert.match(text(v), /已完成 11 棒/);
  assert.match(text(v), /最後更新 13:42/);
  assert.doesNotMatch(text(v), /截至/);
});

test('比賽中沒有暱稱：第 N 棒跑者', () => {
  assert.equal(view({ runner: '' }).big, '第 12 棒跑者');
});

test('很久沒更新或連不上：改寫「截至 HH:mm」，保留原本的棒次', () => {
  const old = view({ updatedAt: '2027-04-10T11:00:00+08:00' });
  assert.match(text(old), /截至 11:00/);
  assert.doesNotMatch(text(old), /最後更新/);
  assert.equal(old.title, '第 12／30 棒進行中');
  const offline = view({}, 'race', NOW, true);
  assert.match(text(offline), /截至 13:42/);
  assert.equal(offline.big, '隊員二');
});

test('拿到回應後過很久沒再查到：用經過的時間判斷新舊', () => {
  const data = readProgress(raw());
  const later = NOW + 3 * 3600e3;
  assert.match(text(progressView({ data, at: NOW, failed: false }, 'race', later)), /截至 13:42/);
});

test('完賽：總時間只在 totalMs 有值時寫', () => {
  const done = view({ status: 'done', done: 30, totalMs: 96120000, updatedAt: '2027-04-11T10:42:00+08:00' }, 'after', at('2027-04-11T12:00:00'));
  assert.equal(done.title, '完賽！');
  assert.equal(done.done, 30);
  assert.match(text(done), /總時間 26 小時 42 分/);
  assert.match(text(done), /10:42/);
  const noTime = view({ status: 'done', totalMs: null }, 'after');
  assert.equal(noTime.title, '完賽！');
  assert.doesNotMatch(text(noTime), /總時間/);
});

test('賽前不放進度卡；任何失敗或沒拿到資料都不寫「還沒起跑／沒有出發紀錄」', () => {
  assert.equal(view({ status: 'before', leg: null }, 'before'), null);
  assert.equal(progressView({ data: null, failed: true }, 'before', NOW), null);
  for (const stage of ['race', 'after']) {
    for (const failed of [false, true]) {
      const v = progressView({ data: null, at: 0, failed }, stage, NOW);
      assert.ok(v.title, `${stage} ${failed}`);
      assert.doesNotMatch([v.title, ...v.lines].join('\n'), /還沒|尚未|出發紀錄|總時間/, `${stage} ${failed}`);
    }
  }
});

test('橫幅的字：賽前空白；比賽中、完賽、賽後各自的句子', () => {
  const race = readProgress(raw());
  const done = readProgress(raw({ status: 'done' }));
  assert.equal(heroText(null, 'before'), '');
  assert.match(heroText(race, 'race'), /進行中/);
  assert.equal(heroText(done, 'after'), '完賽！');
  assert.match(heroText(null, 'after'), /結束/);
  assert.doesNotMatch(heroText(null, 'race'), /還沒|尚未/);
});

const data = (status, extra) => readProgress(raw({ status, leg: status === 'race' ? 12 : null, ...extra }));

test('比賽中每 60–75 秒查一次（含連不上、還沒拿到資料時）', () => {
  for (const d of [data('race'), data('before'), null]) {
    for (const random of [0, 0.25, 0.999999, 1]) {
      const ms = nextDelay(d, 'race', START, NOW, random);
      assert.ok(ms >= 60000 && ms <= 75000, `${d?.status} ${random}: ${ms}`);
    }
  }
  assert.notEqual(nextDelay(data('race'), 'race', START, NOW, 0), nextDelay(data('race'), 'race', START, NOW, 1), '有隨機錯開');
});

test('完賽後停止；賽後沒有紀錄也停止', () => {
  for (const stage of ['before', 'race', 'after']) assert.equal(nextDelay(data('done'), stage, START, NOW), null, stage);
  for (const d of [data('race'), data('before'), null]) assert.equal(nextDelay(d, 'after', START, NOW), null, d?.status);
});

test('離起跑超過 1 小時不定時查；1 小時內開始每 60–75 秒查', () => {
  for (const hours of [2, 25, 24 * 9]) {
    const now = START - hours * 3600e3;
    const ms = nextDelay(data('before'), 'before', START, now, 0);
    // 不會在起跑前一小時以前再發出查詢
    assert.ok(ms === null || ms >= START - 3600e3 - now, `${hours} 小時前：${ms}`);
  }
  for (const minutes of [59, 30, 1]) {
    const ms = nextDelay(data('before'), 'before', START, START - minutes * 60000, 0.5);
    assert.ok(ms >= 60000 && ms <= 75000, `${minutes} 分前：${ms}`);
  }
  // 很久以後也不可超過計時器上限（超過會立刻觸發）
  assert.ok(nextDelay(data('before'), 'before', START, START - 400 * 86400e3) < 2 ** 31);
});

test('新增的前端檔案都在 Service Worker 的預快取清單', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', '..', 'docs/sw.js'), 'utf8');
  const files = sw.match(/const FILES = \[([^\]]*)\]/)[1];
  for (const name of ['audience', 'public-progress', 'info', 'anchors']) assert.ok(files.includes(`'js/${name}.js'`), name);
});

test('網站上沒有「親友」字樣', () => {
  const docs = path.join(__dirname, '..', '..', 'docs');
  const found = fs.readdirSync(docs, { recursive: true }).filter((f) => /\.(html|js|css)$/.test(f))
    .filter((f) => fs.readFileSync(path.join(docs, f), 'utf8').includes('親友'));
  assert.deepEqual(found, []);
});
