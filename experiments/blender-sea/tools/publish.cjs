'use strict';
// 把首頁橫幅的圖檔發布到 docs/：檔名加內容雜湊、刪舊檔、產生 docs/js/hero-images.js、填橫幅各檔的版本標記、重算 docs/sw.js 的 VERSION，
// 最後檢查各時段的下載量。可重複執行，來源沒變結果就不變。
//   node experiments/blender-sea/tools/publish.cjs          發布
//   node experiments/blender-sea/tools/publish.cjs --check  只核對，不寫入任何檔案
// 有不一致、缺檔或超過容量上限時以非零結束。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SOURCE = path.join(__dirname, '..');
const DOCS = path.join(SOURCE, '..', '..', 'docs');
const DIRS = ['layers', 'layers-west', 'layers-surf', 'extras'];
const OUT = 'img/hero';
const LIMIT = 180 * 1024;

// ── 以下常數與 setFor 會原樣寫進 hero-images.js，場景與測試共用這一份 ──
const TONES = ['dawn', 'sunrise', 'day', 'sunset', 'dusk', 'night'];
const CARS = ['white', 'suv']; // 與 sky.js 的 ?ride= 相同；suv 是藍車
const BREAKS = { west: 430, wide: 592 }; // 橫幅換桌機圖的寬度：山景 430，海邊與路面 592

/** 某時段、某視窗寬度、某台車需要的全部圖名（含狗、雨傘）。 */
function setFor(tone, width, car) {
  const dawn = tone === 'dawn' || tone === 'sunrise'; // 破曉沿用日出的圖組
  const size = (from) => (width >= from ? 'desktop' : 'mobile');
  const sized = (names, from) => names.map((name) => `${name}-${size(from)}`);
  const scene = tone === 'sunset' || tone === 'dusk'
    ? ['west-cloud-a', 'west-cloud-b', ...sized(['ridge-far', 'ridge-mid', 'ridge-near', 'fields', 'rim', 'rail'], BREAKS.west),
      ...sized(['road'], BREAKS.wide), 'train', 'train-glow']
    : [...['cloud-a', 'cloud-b', 'cloud-c', 'blocks'].map((name) => (dawn ? `${name}-sunrise` : name)),
      ...sized(['headland', 'sea', 'ripple', 'shore'], BREAKS.wide), ...(tone === 'dawn' || tone === 'night' ? [] : ['sunglint']), // 破曉、夜晚不顯示日光倒影
      'surf-burst', 'surf-slap', 'surf-wave-a', 'surf-wave-b', 'surf-wash-a', 'surf-wash-b', 'surf-wash-c'];
  const body = car === 'white' ? ['white-body', 'white-gloss'] : ['car-body', dawn ? 'car-gloss-sunrise' : 'car-gloss'];
  return [...scene, ...body, 'car-wheel', 'dog', 'umbrella'];
}

/** 來源圖檔，依圖名（不含副檔名）排序。 */
function sources() {
  const found = new Map();
  for (const dir of DIRS) {
    for (const file of fs.readdirSync(path.join(SOURCE, dir))) {
      const match = file.match(/^(.+)\.(webp|svg)$/);
      if (!match) continue;
      const [, name, ext] = match;
      if (!/^[\w-]+$/.test(name)) throw new Error(`檔名只能用英數、底線、連字號：${dir}/${file}`);
      if (found.has(name)) throw new Error(`圖名重複：${name}`);
      const body = fs.readFileSync(path.join(SOURCE, dir, file));
      const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 8);
      found.set(name, { file: `${OUT}/${name}.${hash}.${ext}`, body });
    }
  }
  return new Map([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
}

function moduleSource(images) {
  const list = (items) => `[${items.map((item) => `'${item}'`).join(', ')}]`;
  return [
    '// 由 experiments/blender-sea/tools/publish.cjs 產生，不要手改；圖檔或對照表有變動就重跑該指令。',
    '// file 是相對於網站根目錄的路徑；sw.js 清除舊圖時也以本檔出現的檔名為準。',
    'export const BUILD_00000000 = true; // 版本標記，見 publish.cjs',
    'export const IMAGES = {',
    ...[...images].map(([name, { file, body }]) => `  '${name}': { file: '${file}', bytes: ${body.length} },`),
    '};',
    `export const TONES = ${list(TONES)};`,
    `export const CARS = ${list(CARS)};`,
    `export const BREAKS = { west: ${BREAKS.west}, wide: ${BREAKS.wide} };`,
    '',
    '/** 某時段、某視窗寬度、某台車需要的全部圖名（含狗、雨傘）。 */',
    `export ${setFor}`,
    '',
  ].join('\n');
}

// 橫幅互相搭配的檔案。內容雜湊寫成 BUILD_xxxxxxxx：模組用它當匯出／匯入名稱（版本不同就匯入失敗），
// 樣式用它當 --sb-build（hero-scene.js 載入後核對）。快取混到新舊檔時因此一律留在舊橫幅，不必人工改版號
const BUILD_FILES = ['css/hero-banner.css', 'js/hero-art.js', 'js/hero-images.js', 'js/hero-plan.js', 'js/hero-scene.js'];
const TOKEN = /BUILD_[0-9a-f]{8}/g;

/** 回傳各檔填好版本後的內容；imagesSource 是剛產生的 hero-images.js。 */
function stamp(imagesSource, problems) {
  const blank = new Map(BUILD_FILES.map((file) => {
    const text = file === 'js/hero-images.js' ? imagesSource : fs.readFileSync(path.join(DOCS, file), 'utf8');
    if (!text.match(TOKEN)) problems.push(`${file} 沒有版本標記 BUILD_`);
    // 橫幅模組之間的每一句匯入都要帶版本名稱
    for (const [line] of text.matchAll(/^import [^;]*?from '\.\/hero-[\w-]+\.js';/gm)) if (!line.match(TOKEN)) problems.push(`${file} 的匯入沒帶版本名稱：${line}`);
    return [file, text.replace(TOKEN, 'BUILD_00000000')];
  }));
  const hash = crypto.createHash('sha256');
  for (const [file, text] of blank) hash.update(`${file}\n${text}\n`);
  const build = `BUILD_${hash.digest('hex').slice(0, 8)}`;
  return new Map([...blank].map(([file, text]) => [file, text.replace(TOKEN, build)]));
}

/** 與 sw.js 檔頭同一個算法。files 裡有檔案不存在時回傳缺檔清單。 */
function swVersion(sw, override) {
  const files = sw.match(/const FILES = \[([^\]]*)\]/)[1].match(/[\w./-]+(?=')/g);
  const missing = files.filter((file) => !override.has(file) && !fs.existsSync(path.join(DOCS, file)));
  if (missing.length) return { missing };
  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(`${file}\n`).update(override.get(file) ?? fs.readFileSync(path.join(DOCS, file))).update('\n');
  return { missing, version: hash.digest('hex').slice(0, 12) };
}

/** 印出各時段容量，回傳超過上限的項目。 */
function report(images) {
  const widths = [['手機 <430', 390], ['手機 430–591', 500], ['桌機 ≥592', 1280]];
  const labels = { dawn: '破曉', sunrise: '日出', day: '白天', sunset: '日落', dusk: '黃昏', night: '夜晚' };
  const over = [];
  console.log(`\n各時段下載量（KB，上限 ${LIMIT / 1024}）：白車／藍車`);
  console.log(['時段', ...widths.map(([label]) => label)].join('\t'));
  for (const tone of TONES) {
    const cells = widths.map(([label, width]) => CARS.map((car) => {
      const bytes = setFor(tone, width, car).reduce((sum, name) => sum + (images.get(name)?.body.length ?? 0), 0);
      if (bytes > LIMIT) over.push(`${labels[tone]} ${label} ${car}：${bytes} bytes`);
      return (bytes / 1024).toFixed(1);
    }).join('／'));
    console.log([labels[tone], ...cells].join('\t'));
  }
  return over;
}

function main() {
  const check = process.argv.includes('--check');
  const images = sources();
  const problems = [];

  // 新版不再下載、但發布目錄多留一版的圖：舊 Service Worker 裡的舊版程式還會要它們，少了會退回舊橫幅。下一版可刪（連同這個清單）
  const RETIRED = ['crew', 'photo'];
  const retired = RETIRED.map((name) => images.get(name)).filter(Boolean);
  const used = new Set(TONES.flatMap((tone) => CARS.flatMap((car) => [0, BREAKS.west, BREAKS.wide].flatMap((w) => setFor(tone, w, car)))));
  const absent = [...used].filter((name) => !images.has(name));
  if (absent.length) throw new Error(`對照表用到但找不到的圖：${absent.join('、')}`);
  // 沒有時段用到的圖（例如試做頁才用的 foam-*）不發布
  for (const name of [...images.keys()]) if (!used.has(name)) { console.warn(`略過：沒有任何時段用到 ${name}`); images.delete(name); }

  const out = path.join(DOCS, OUT);
  const wanted = new Map([...images.values(), ...retired].map(({ file, body }) => [path.basename(file), body]));
  const existing = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const stale = existing.filter((file) => !wanted.has(file));
  const changed = [...wanted].filter(([file, body]) => !existing.includes(file) || !body.equals(fs.readFileSync(path.join(out, file))));

  const stamped = stamp(moduleSource(images), problems);
  const outdated = [...stamped].filter(([file, text]) => !fs.existsSync(path.join(DOCS, file)) || fs.readFileSync(path.join(DOCS, file), 'utf8') !== text);

  if (check) {
    if (stale.length) problems.push(`${OUT}/ 有多餘的檔案：${stale.join('、')}`);
    if (changed.length) problems.push(`${OUT}/ 缺少或內容不符：${changed.map(([file]) => file).join('、')}`);
    if (outdated.length) problems.push(`版本標記或圖檔清單過期，請重跑 publish.cjs：${outdated.map(([file]) => file).join('、')}`);
  } else {
    fs.mkdirSync(out, { recursive: true });
    for (const file of stale) fs.rmSync(path.join(out, file), { recursive: true });
    for (const [file, body] of changed) fs.writeFileSync(path.join(out, file), body);
    for (const [file, text] of outdated) fs.writeFileSync(path.join(DOCS, file), text);
    console.log(`圖檔 ${wanted.size} 個：寫入 ${changed.length}、刪除 ${stale.length}`);
  }

  const swPath = path.join(DOCS, 'sw.js');
  const sw = fs.readFileSync(swPath, 'utf8');
  const { missing, version } = swVersion(sw, new Map([...stamped].map(([file, text]) => [file, Buffer.from(text)])));
  const current = sw.match(/const VERSION = '([^']+)'/)[1];
  if (missing.length) problems.push(`sw.js 的 FILES 有檔案不存在，VERSION 未更新：${missing.join('、')}`);
  else if (version !== current && check) problems.push(`sw.js 的 VERSION 應為 ${version}，目前是 ${current}`);
  else if (version !== current) {
    fs.writeFileSync(swPath, sw.replace(`const VERSION = '${current}'`, `const VERSION = '${version}'`));
    console.log(`sw.js VERSION：${current} → ${version}`);
  }

  problems.push(...report(images).map((item) => `超過容量上限：${item}`));
  if (problems.length) {
    console.error(`\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else if (check) console.log('\n核對通過');
}

main();
