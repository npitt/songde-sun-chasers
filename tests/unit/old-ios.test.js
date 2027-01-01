'use strict';
// 靜態檢查：正式網站的程式不可呼叫 iOS 15.0–15.3 沒有的 API（這些手機要能用棒次功能）。
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DOCS = path.join(__dirname, '..', '..', 'docs');

const BANNED = [
  ['.at()（15.4）', /\.at\s*(\?\.)?\(/],
  ['Object.hasOwn（15.4）', /\bObject\.hasOwn\b/],
  ['structuredClone（15.4）', /\bstructuredClone\s*(\?\.)?\(/],
  ['findLast / findLastIndex（15.4）', /\.findLast(Index)?\b/],
  ['toSorted / toReversed / toSpliced（16）', /\.to(Sorted|Reversed|Spliced)\s*\(/],
  ['requestSubmit（16）', /\.requestSubmit\s*(\?\.)?\(/],
  ['Array.fromAsync（16.4）', /\bArray\.fromAsync\b/],
  ['groupBy（17.4）', /\b(Object|Map)\.groupBy\b/],
  ['Promise.withResolvers（17.4）', /\bPromise\.withResolvers\b/],
  ['AbortSignal.timeout / any（16、17.4）', /\bAbortSignal\.(timeout|any)\b/],
  ['正規表示式後行斷言（16.4，整個檔案會語法錯誤）', /\(\?<[=!]/],
];

/**
 * 首頁新版橫幅（hero-*.js）：home.js 以 import() 載入並接住錯誤，載不起來就留在原本的橫幅；
 * 場景本身另要求 CSS 容器單位（iOS 16）才會裝上。它們彼此的匯入帶版本名稱（每版都變），線上匯出清單不適用。
 */
const HERO = /(^|\/)hero-[\w-]+\.js$/;

const files = fs.readdirSync(DOCS, { recursive: true }).map((f) => f.split(path.sep).join('/'))
  .filter((f) => /\.(js|html)$/.test(f));
/** 去掉整行註解、區塊註解與行尾註解，說明文字裡提到 API 名稱不算呼叫。 */
const code = (f) => fs.readFileSync(path.join(DOCS, f), 'utf8')
  .replace(/^\s*\/\*[\s\S]*?\*\//gm, (m) => m.replace(/[^\n]/g, ''))
  .replace(/(^|[;{})\],]\s*|\s)\/\/(\s.*|[^\x00-\x7f].*)$/gm, '$1');

test('docs 的程式沒有 iOS 15.0–15.3 缺少的呼叫（含新橫幅檔）', () => {
  assert.ok(files.includes('js/track.js') && files.includes('sw.js'), '掃描範圍');
  const found = [];
  for (const file of files) {
    code(file).split('\n').forEach((line, i) => {
      for (const [name, pattern] of BANNED) if (pattern.test(line)) found.push(`${file}:${i + 1} ${name}`);
    });
  }
  assert.deepEqual(found, []);
});

test('crypto.randomUUID（15.4）只能在先確認存在後使用', () => {
  const bare = files.filter((f) => {
    const text = code(f);
    return /\brandomUUID\s*\(/.test(text) && !/if\s*\(\s*crypto\.randomUUID\s*\)|randomUUID\?\.\(/.test(text);
  });
  assert.deepEqual(bare, []);
});

test('新橫幅檔只能由 import() 載入並接住錯誤，其他檔案不可靜態匯入', () => {
  const others = files.filter((f) => !HERO.test(f));
  const statically = others.filter((f) => /(from\s*|^\s*import\s*)['"][^'"]*hero-[\w-]+\.js['"]/m.test(code(f)));
  assert.deepEqual(statically, []);
  let loads = 0;
  for (const file of others) {
    for (const line of code(file).split('\n').filter((l) => /import\(\s*['"][^'"]*hero-[\w-]+\.js/.test(l))) {
      loads += 1;
      assert.match(line, /\.catch\(/, `${file} 載入新橫幅要接住錯誤`);
    }
  }
  assert.ok(loads > 0, '找不到載入新橫幅的地方，檢查可能失效');
});

/**
 * 發布後的一段時間，手機可能拿到新的 A.js 配舊的 B.js。靜態匯入舊 B.js 沒有的名稱是連結錯誤，整頁停擺。
 * online-exports.json 是「目前線上版」各檔的匯出名稱（測試不讀 git）。新版發布、確定上線後才重新產生：
 * 對每個 docs/js 檔列出它匯出的名稱。只新增匯出、由新檔案匯入，或改用 import() 並接住錯誤，都不受限。
 */
test('線上已有的檔案不靜態匯入另一個線上檔案還沒有匯出的名稱（新舊檔混用）', () => {
  const online = require('../fixtures/online-exports.json');
  const missing = [];
  let checked = 0;
  // hero-*.js 不比對（見 HERO）；其他檔不得靜態匯入它們，由上一項檢查
  for (const file of Object.keys(online).filter((f) => !HERO.test(f) && files.includes(`js/${f}`))) {
    const statements = code(`js/${file}`).matchAll(/^\s*(?:import|export)\s+([^'";]*?)\s*from\s*['"]\.\/([^'"]+)['"]/gm);
    for (const [, clause, from] of statements) {
      if (!online[from]) continue; // 新檔案沒有舊快取
      const braces = clause.match(/\{([^}]*)\}/);
      const names = braces ? braces[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean) : [];
      if (clause.trim() && !braces?.[0].length) missing.push(`${file}: 請用具名匯入（${clause.trim()}）`);
      for (const name of names) {
        checked += 1;
        if (!online[from].includes(name)) missing.push(`${file} 匯入 ${from} 的 ${name}，線上版沒有`);
      }
    }
  }
  assert.ok(checked > 50, `只檢查到 ${checked} 個匯入，解析可能失效`);
  assert.deepEqual(missing, []);
});
