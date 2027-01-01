'use strict';
// 首頁橫幅設計第 1、5、8 節：圖檔清單、檔名雜湊、下載量上限、Service Worker 的取名規則。
// 圖檔內容會隨重新算圖改變，這裡不寫死任何檔名或大小。
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DOCS = path.join(__dirname, '..', '..', 'docs');
const sw = fs.readFileSync(path.join(DOCS, 'sw.js'), 'utf8');
// 換版時舊版分頁還會要的圖：新版不下載，但檔案多留一版（publish.cjs 的明確例外清單）
const KEPT = ['img/hero/crew.ef3f9353.svg', 'img/hero/photo.b7bd5e3a.svg'];
const files = fs.readdirSync(path.join(DOCS, 'img/hero')).map((f) => `img/hero/${f}`).sort();
const TONES = ['dawn', 'sunrise', 'day', 'sunset', 'dusk', 'night'];
const WIDTHS = [320, 390, 429, 430, 500, 591, 592, 1280];
const CARS = ['white', 'suv'];

let M;
before(async () => { M = await import('../../docs/js/hero-images.js'); });

test('清單與 docs/img/hero/ 完全一致，大小與檔名雜湊符合內容', () => {
  const entries = Object.entries(M.IMAGES);
  assert.deepEqual([...entries.map(([, e]) => e.file), ...KEPT].sort(), files);
  for (const [name, { file, bytes }] of entries) {
    const body = fs.readFileSync(path.join(DOCS, file));
    const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 8);
    assert.match(file, new RegExp(`^img/hero/${name}\\.${hash}\\.(webp|svg)$`), name);
    assert.equal(bytes, body.length, name);
  }
});

test('每個時段 × 各寬度 × 兩台車：圖都存在、只含一台車、合計不超過 180 KB；沒有多餘的圖', () => {
  assert.deepEqual(M.TONES, TONES);
  assert.deepEqual(M.CARS, CARS);
  const used = new Set();
  for (const tone of TONES) {
    for (const width of WIDTHS) {
      for (const car of CARS) {
        const names = M.setFor(tone, width, car);
        const label = `${tone} ${width} ${car}`;
        assert.equal(new Set(names).size, names.length, `${label} 重複`);
        for (const name of names) { assert.ok(M.IMAGES[name], `${label} 缺 ${name}`); used.add(name); }
        assert.equal(names.filter((n) => /^(white|car)-body$/.test(n)).length, 1, `${label} 只載一台車身`);
        assert.ok(names.includes(car === 'white' ? 'white-body' : 'car-body'), label);
        for (const extra of ['car-wheel', 'dog', 'umbrella']) assert.ok(names.includes(extra), `${label} 缺 ${extra}`);
        // 隊友與拍照改成骨架畫，舊圖不再下載
        for (const gone of ['crew', 'photo']) assert.ok(!names.includes(gone) && !M.IMAGES[gone], `${label} 還有 ${gone}`);
        const total = names.reduce((sum, n) => sum + fs.statSync(path.join(DOCS, M.IMAGES[n].file)).size, 0);
        assert.ok(total <= 180 * 1024, `${label}：${total} bytes`);
        // 海邊在 592 換桌機版；山景在 430 換，路面在 592 換（設計第 3 節圖組與寬度）
        for (const name of names) {
          const match = name.match(/^(.+)-(desktop|mobile)$/);
          if (!match) continue;
          const west = tone === 'sunset' || tone === 'dusk';
          const from = west && match[1] !== 'road' ? 430 : 592;
          assert.equal(match[2], width >= from ? 'desktop' : 'mobile', `${label} ${name}`);
        }
      }
    }
  }
  assert.deepEqual(Object.keys(M.IMAGES).filter((n) => !used.has(n)), []);
});

test('同組時段共用圖：破曉＝日出減 sunglint、夜晚＝白天減 sunglint、黃昏＝日落完全相同', () => {
  for (const width of WIDTHS) {
    for (const car of CARS) {
      // 破曉、夜晚沒有日光倒影，不下載 sunglint；日出與白天要有
      for (const [dim, lit] of [['dawn', 'sunrise'], ['night', 'day']]) {
        const full = M.setFor(lit, width, car);
        assert.equal(full.filter((n) => n === 'sunglint').length, 1, `${lit} ${width} ${car} 要有 sunglint`);
        assert.deepEqual(M.setFor(dim, width, car), full.filter((n) => n !== 'sunglint'), `${dim} ${width} ${car}`);
      }
      assert.deepEqual(M.setFor('dusk', width, car), M.setFor('sunset', width, car));
    }
  }
});

test('sw.js：預快取清單不含圖片；圖片取名規則抓得到全部檔名', () => {
  const list = [...sw.match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(list.filter((f) => /^img\/|\.(webp|svg|png|jpe?g)$/.test(f)), []);
  const rule = new RegExp(sw.match(/const IMAGE = \/(.+)\/;/)[1]);
  for (const file of files) assert.match(file, rule);
  for (const bad of ['img/hero/a.webp', 'img/hero/a.0123456.webp', 'img/hero/a.01234567.png', 'img/a.01234567.webp', 'img/hero/x/a.01234567.webp']) {
    assert.doesNotMatch(bad, rule);
  }
});

test('雨傘 SVG 的動畫都包在 prefers-reduced-motion: no-preference 裡（外層停不住圖片裡的動畫）', () => {
  const svg = fs.readFileSync(path.join(DOCS, M.IMAGES.umbrella.file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let outside = svg;
  const query = /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)\s*\{/;
  for (let found = query.exec(outside); found; found = query.exec(outside)) {
    let depth = 1; let end = found.index + found[0].length;
    for (; end < outside.length && depth; end += 1) depth += outside[end] === '{' ? 1 : outside[end] === '}' ? -1 : 0;
    outside = outside.slice(0, found.index) + outside.slice(end);
  }
  assert.doesNotMatch(outside, /animation(-[a-z]+)?\s*:|@keyframes|<animate|<set[\s>]/i);
});

test('浪花圖只在四個海邊時段；舊的 foam 圖不再發布', () => {
  const surf = ['surf-burst', 'surf-slap', 'surf-wash-a', 'surf-wash-b', 'surf-wash-c', 'surf-wave-a', 'surf-wave-b'];
  for (const tone of TONES) {
    for (const width of WIDTHS) {
      const names = M.setFor(tone, width, 'suv');
      const got = names.filter((n) => n.startsWith('surf-')).sort();
      assert.deepEqual(got, tone === 'sunset' || tone === 'dusk' ? [] : surf, `${tone} ${width}`);
      assert.deepEqual(names.filter((n) => n.startsWith('foam')), [], `${tone} ${width}`);
    }
  }
});

test('多留一版的舊圖：不在下載清單、在 publish.cjs 的明確例外清單內、檔案存在且內容相符', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', '..', 'experiments', 'blender-sea', 'tools', 'publish.cjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  // 例外清單：某個常數陣列（或 Set、物件）裡同時寫著兩張舊圖
  const lists = [...script.matchAll(/const\s+\w+\s*=\s*(?:new\s+(?:Set|Map)\()?[[{]([^;]*?)[\]}]\)?;/g)].map((m) => m[1]);
  assert.ok(lists.some((body) => /\bcrew\b/.test(body) && /\bphoto\b/.test(body) && !/car-wheel/.test(body)), 'publish.cjs 沒有列出保留的舊圖');
  for (const file of KEPT) {
    assert.ok(fs.existsSync(path.join(DOCS, file)), `${file} 不見了`);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(DOCS, file))).digest('hex').slice(0, 8);
    assert.ok(file.endsWith(`.${hash}.svg`), `${file} 內容被改過`);
    assert.ok(!Object.values(M.IMAGES).some((e) => e.file === file), `${file} 還在下載清單`);
  }
  for (const tone of TONES) for (const width of WIDTHS) for (const car of CARS) assert.deepEqual(M.setFor(tone, width, car).filter((n) => n === 'crew' || n === 'photo'), []);
});
