'use strict';
// 首頁橫幅新場景的命名與動畫規則（設計第 8 節）：類別、id、keyframes 一律 sb- 前綴，不和舊橫幅、小橫幅相撞；
// keyframes 只動 transform、opacity，才不會每格重新排版或重畫。
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', 'docs', file), 'utf8');
// 去掉註解、引號字串與 url()：裡面的 . 和 # 不是選擇器
const css = read('css/hero-scene.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()').replace(/"[^"]*"|'[^']*'/g, '""');

/** 把樣式表拆成 [前言, 內容] 的巢狀區塊。 */
function blocks(text) {
  const list = [];
  let depth = 0; let head = ''; let body = '';
  for (const c of text) {
    if (c === '{') { depth += 1; if (depth === 1) continue; }
    if (c === '}') { depth -= 1; if (depth === 0) { list.push([head.split(';').pop().trim(), body]); head = ''; body = ''; continue; } }
    if (depth) body += c; else head += c;
  }
  return list;
}
const rules = [];
const keyframes = [];
(function walk(text) {
  for (const [head, body] of blocks(text)) {
    if (head.startsWith('@keyframes')) keyframes.push([head.split(/\s+/)[1], body]);
    else if (head.startsWith('@')) walk(body);
    else rules.push([head, body]);
  }
}(css));
const unprefixed = (names) => [...new Set(names)].filter((name) => !name.startsWith('sb-') && name !== 'sb');

test('hero-scene.css：選擇器裡的類別與 id 只有 sb-（橫幅本身的 data-* 屬性除外）', () => {
  assert.ok(rules.length > 100, `解析到的規則太少：${rules.length}`);
  const names = rules.flatMap(([selector]) => [...selector.replace(/\[[^\]]*\]/g, '').matchAll(/[.#](-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]));
  assert.deepEqual(unprefixed(names), []);
});

test('hero-scene.css：keyframes 名稱有 sb- 前綴，只動 transform、opacity；animation 引用的名稱都存在', () => {
  assert.ok(keyframes.length >= 10);
  assert.deepEqual(unprefixed(keyframes.map(([name]) => name)), []);
  for (const [name, body] of keyframes) {
    const props = blocks(body).flatMap(([, frame]) => frame.split(';').map((d) => d.split(':')[0].trim()).filter(Boolean));
    assert.deepEqual(props.filter((p) => !['transform', 'opacity'].includes(p)), [], name);
  }
  const known = new Set(keyframes.map(([name]) => name));
  const used = [...css.matchAll(/animation(?:-name)?\s*:([^;}]*)/g)].flatMap((m) => [...m[1].replace(/var\([^)]*\)/g, '').matchAll(/(?<![\w-])sb-[\w-]+/g)].map((n) => n[0]));
  assert.deepEqual(used.filter((name) => !known.has(name)), []);
});

test('hero-art.js：標記裡寫死的類別與 id 都有 sb- 前綴', () => {
  const art = read('js/hero-art.js');
  const names = [...art.matchAll(/\b(?:class|id)="([^"]*)"/g)]
    .flatMap((m) => m[1].replace(/\$\{[^}]*\}/g, '§').split(/\s+/))
    .filter((name) => name && !name.startsWith('§')); // 整個由變數帶入的部分，由畫面測試檢查
  assert.ok(names.length > 60);
  assert.deepEqual(unprefixed(names), []);
});

// 不認得 cqw／cqh 的舊瀏覽器（iOS 15 以下）會整條丟掉宣告；style.css 是新舊橫幅共用的，要先給一個退路值
test('style.css：含 cqw／cqh 的宣告，同一區塊前面有同屬性、不含容器單位的退路值', () => {
  const text = read('css/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const missing = [];
  let found = 0;
  for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const plain = new Set();
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      const property = declaration.slice(0, colon).trim();
      if (!/\dcq(w|h|i|b|min|max)\b/.test(declaration.slice(colon + 1))) { plain.add(property); continue; }
      found += 1;
      if (!plain.has(property)) missing.push(`${selector.trim()} { ${declaration.trim()} }`);
    }
  }
  assert.ok(found > 0, '沒有找到任何容器單位，檢查本身可能失效');
  assert.deepEqual(missing, []);
});
