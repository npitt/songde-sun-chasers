'use strict';
// 設計 5.7：預快取 8 個 HTML、style.css、全部 JS；VERSION 是這些檔案的內容雜湊。改了檔案忘記更新就失敗。
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DOCS = path.join(__dirname, '..', '..', 'docs');
const sw = fs.readFileSync(path.join(DOCS, 'sw.js'), 'utf8');
const FILES = [...sw.match(/const FILES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
const VERSION = sw.match(/const VERSION = '([^']+)'/)[1];

test('預快取清單等於 docs/ 裡全部的 HTML、CSS、JS（sw.js 除外），且都是相對路徑', () => {
  const walk = (dir) => fs.readdirSync(path.join(DOCS, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.posix.join(dir, e.name)) : [path.posix.join(dir, e.name)]));
  const expected = walk('').filter((f) => /\.(html|css|js)$/.test(f) && f !== 'sw.js').sort();
  assert.deepEqual([...FILES].sort(), expected);
  assert.equal(FILES.filter((f) => f.endsWith('.html')).length, 8);
});

test('VERSION 與檔案內容雜湊一致（算法見 docs/sw.js 檔頭）', () => {
  const hash = crypto.createHash('sha256');
  for (const file of FILES) hash.update(`${file}\n`).update(fs.readFileSync(path.join(DOCS, file))).update('\n');
  assert.equal(VERSION, hash.digest('hex').slice(0, 12));
});
