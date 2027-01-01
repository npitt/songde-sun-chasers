'use strict';
// 首頁橫幅新場景的命名與動畫規則（設計第 8 節）：類別、id、keyframes 一律 sb- 前綴，不和舊橫幅、小橫幅相撞；
// keyframes 只動 transform、opacity，才不會每格重新排版或重畫。
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', 'docs', file), 'utf8');
// 去掉註解、引號字串與 url()：裡面的 . 和 # 不是選擇器
const css = read('css/hero-banner.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()').replace(/"[^"]*"|'[^']*'/g, '""');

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

test('hero-banner.css：選擇器裡的類別與 id 只有 sb-（橫幅本身的 data-* 屬性除外）', () => {
  assert.ok(rules.length > 100, `解析到的規則太少：${rules.length}`);
  const names = rules.flatMap(([selector]) => [...selector.replace(/\[[^\]]*\]/g, '').matchAll(/[.#](-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]));
  assert.deepEqual(unprefixed(names), []);
});

test('hero-banner.css：keyframes 名稱有 sb- 前綴，只動 transform、opacity；animation 引用的名稱都存在', () => {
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

// 橫幅五個檔互相核對版本（BUILD_xxxxxxxx）。發布指令的 --check：版本、圖檔清單、sw.js VERSION、容量都要一致
test('publish.cjs --check 通過且不寫任何檔案；橫幅檔改了沒重新發布會被擋下', () => {
  const { execFileSync, spawnSync } = require('node:child_process');
  const os = require('node:os');
  const ROOT = path.join(__dirname, '..', '..');
  const script = path.join('experiments', 'blender-sea', 'tools', 'publish.cjs');
  const files = ['sw.js', 'css/hero-banner.css', 'js/hero-art.js', 'js/hero-images.js', 'js/hero-plan.js', 'js/hero-scene.js'];
  const stamps = () => files.map((f) => fs.statSync(path.join(ROOT, 'docs', f)).mtimeMs);
  const before = stamps();
  assert.match(execFileSync(process.execPath, [path.join(ROOT, script), '--check'], { encoding: 'utf8' }), /核對通過/);
  assert.deepEqual(stamps(), before, '--check 不可寫入');
  // 五個檔帶同一個版本名稱
  const builds = files.slice(1).map((f) => [...new Set(read(f).match(/BUILD_[0-9a-f]{8}/g))]);
  assert.ok(builds.every((list) => list.length === 1 && list[0] === builds[0][0]), JSON.stringify(builds));

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-publish-'));
  try {
    for (const dir of ['docs', path.join('experiments', 'blender-sea')]) fs.cpSync(path.join(ROOT, dir), path.join(temp, dir), { recursive: true });
    const run = () => spawnSync(process.execPath, [path.join(temp, script), '--check'], { encoding: 'utf8' });
    assert.equal(run().status, 0, '副本原樣要通過');
    for (const file of files.slice(1)) {
      const full = path.join(temp, 'docs', file);
      const original = fs.readFileSync(full, 'utf8');
      fs.writeFileSync(full, `${original}\n/* 改了沒發布 */\n`);
      const result = run();
      assert.notEqual(result.status, 0, `${file} 改了卻通過`);
      assert.match(result.stderr, /版本標記|VERSION/, file);
      assert.equal(fs.readFileSync(full, 'utf8'), `${original}\n/* 改了沒發布 */\n`);
      fs.writeFileSync(full, original);
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
