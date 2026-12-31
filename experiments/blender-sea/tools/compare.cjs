'use strict';
// 首頁橫幅的截圖、並排比較與檢查工具。
// 用法：node compare.cjs current|trial [--tone dusk] [--at 2,6,10] [--out 資料夾] | compare [--out 資料夾]
//       | check [--page 檔案] | measure
// compare --out：先找該資料夾裡的截圖，沒有才用 shots/，compare.png 也寫在那裡。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = path.join(__dirname, '..'); // experiments/blender-sea
const REPO = path.join(BASE, '..', '..');
const SHOTS = path.join(BASE, 'shots');
// 台灣時間 2027-01-02 12:00（賽前，倒數會顯示）
const NOON = new Date('2027-01-02T12:00:00+08:00');
// mock 模式不查天氣服務，雲量要用網址參數指定；car/ride 讓深藍休旅車在畫面中經過
const CURRENT = 'docs/index.html?mock=1&role=member&road=sea&stop=none&extra=none&cloud=45&car=1&ride=suv';
const TRIAL = 'experiments/blender-sea/index.html';
const VIEWS = { 390: { width: 390, height: 844 }, 1280: { width: 1280, height: 800 } };
const SHOT_AT = 5; // 單張截圖在載入後第幾秒
const LIMIT = 180 * 1024; // 每種寬度實際下載的圖層
const DESKTOP_FROM = 592; // 視窗寬度達到這個值用 desktop 套
const LAYOUT_WIDTHS = [320, 358, 360, 480, 559, 560, 700, 831, 832, 960]; // 橫幅寬度（視窗再加 32）
// 減少動態效果時仍允許：跑者慢慢跑（含換腳）、雲極慢移動
const CALM = '.runner, .runner .pose, .cloud';
const viewOf = (width) => VIEWS[width] || { width: Number(width), height: 900 };
const SEED = 7; // 固定 Math.random（stop=none 在現站其實是隨機抽）
const HERO = '.hero:not(.mini-hero)'; // 不含頁首的小橫幅

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.avif': 'image/avif', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2',
};
const IMAGE = /\.(webp|avif|png|jpe?g|gif|svg)$/i;

const argv = process.argv.slice(2);
const command = argv[0];
const option = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

async function serve(root) {
  const server = http.createServer((req, res) => {
    let file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (file.endsWith(path.sep)) file += 'index.html';
    if (req.url === '/favicon.ico') { res.writeHead(204).end(); return; }
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { root, origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

// 瀏覽器層也擋外網：本機以外一律走不存在的代理
const launch = () => chromium.launch({ proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' } });

/** 試做頁或 --page 指定的頁面：回傳伺服器根目錄與相對網址。 */
function target(kind) {
  if (kind === 'current') return { root: REPO, url: CURRENT };
  const page = option('page');
  if (!page) return { root: REPO, url: TRIAL };
  const file = path.resolve(page);
  return file.startsWith(REPO + path.sep)
    ? { root: REPO, url: path.relative(REPO, file) }
    : { root: path.dirname(file), url: path.basename(file) };
}

/** 開一頁，回傳 page 與沿途收集到的問題。 */
async function open(browser, { origin, root }, url, width, { reducedMotion = 'no-preference', init } = {}) {
  const context = await browser.newContext({ viewport: viewOf(width), deviceScaleFactor: 2, reducedMotion, locale: 'zh-TW', timezoneId: 'Asia/Taipei', serviceWorkers: 'block' });
  const log = { errors: [], missing: [], external: [], images: new Map(), pending: [] };
  await context.route((u) => u.protocol.startsWith('http') && u.hostname !== '127.0.0.1', (route) => {
    log.external.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') log.errors.push(m.text()); });
  page.on('pageerror', (e) => log.errors.push(e.message));
  page.on('requestfailed', (r) => { if (r.url().startsWith(origin)) log.missing.push(`載入失敗 ${r.url().slice(origin.length)}`); });
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (r.status() >= 400) log.missing.push(`${r.status()} ${u.pathname}`);
    else if (r.request().resourceType() === 'image' || IMAGE.test(u.pathname)) {
      const name = u.protocol === 'data:' ? `data:（內嵌 ${r.url().length} 字元）` : u.pathname;
      // 本機檔案直接讀磁碟大小（解不開的圖，瀏覽器可能拿不到內容）
      const file = path.join(root, decodeURIComponent(u.pathname));
      if (fs.existsSync(file) && u.protocol !== 'data:') log.images.set(name, fs.statSync(file).size);
      else log.pending.push(r.body().then((body) => log.images.set(name, body.length)).catch(() => log.images.set(name, NaN)));
    }
  });
  await page.clock.install({ time: NOON }); // 從中午起正常往前走
  await page.addInitScript((seed) => {
    let s = seed;
    Math.random = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
  }, SEED);
  if (init) await page.addInitScript(init);
  const response = await page.goto(`${origin}/${url}`, { waitUntil: 'load' });
  if (!response?.ok()) throw new Error(`打不開 ${url}（HTTP ${response?.status()}）`);
  await page.locator(HERO).first().waitFor();
  return { context, page, log, start: Date.now() };
}

const until = (start, seconds) => sleep(Math.max(0, start + seconds * 1000 - Date.now()));

async function shoot(kind) {
  const tone = kind === 'trial' ? option('tone') : undefined;
  const prefix = tone === 'dusk' ? 'dusk' : kind;
  let { root, url } = target(kind);
  if (tone) url += `?tone=${tone}`;
  if (!fs.existsSync(path.join(root, url.split('?')[0]))) throw new Error(`頁面還不存在：${url}`);
  const times = option('at')?.split(',').map(Number).sort((a, b) => a - b);
  if (times && !option('out')) throw new Error('--at 要搭配 --out 指定暫存資料夾');
  const out = option('out') ? path.resolve(option('out')) : SHOTS;
  fs.mkdirSync(out, { recursive: true });
  const server = await serve(root);
  const browser = await launch();
  try {
    await Promise.all(Object.keys(VIEWS).map(async (width) => {
      const { context, page, log, start } = await open(browser, server, url, width);
      for (const t of times || [SHOT_AT]) {
        await until(start, t);
        const file = path.join(out, times ? `${prefix}-${width}-t${t}.png` : `${prefix}-${width}.png`);
        await page.locator(HERO).first().screenshot({ path: file });
        console.log(file);
      }
      const problems = [...log.errors, ...log.missing, ...log.external.map((u) => `外部請求 ${u}`)];
      if (problems.length) console.warn(`[${width}] 注意：\n  ${problems.join('\n  ')}`);
      await context.close();
    }));
  } finally {
    await browser.close();
    await server.close();
  }
}

async function compare() {
  const out = option('out') ? path.resolve(option('out')) : undefined;
  const src = (name) => {
    const file = [out && path.join(out, name), path.join(SHOTS, name)].find((f) => f && fs.existsSync(f));
    if (!file) throw new Error(`缺少 ${name}，先跑 current、trial、trial --tone dusk`);
    const buf = fs.readFileSync(file);
    return { uri: `data:image/png;base64,${buf.toString('base64')}`, width: buf.readUInt32BE(16) / 2 };
  };
  const figure = (label, name) => { const s = src(name); return `<figure style="width:${s.width}px"><figcaption>${label}</figcaption><img src="${s.uri}" style="width:${s.width}px"></figure>`; };
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#1b1d22;color:#fff;font:600 16px/1.4 "Noto Sans CJK TC","Noto Sans TC",sans-serif;width:max-content}
    main{padding:24px;display:flex;flex-direction:column;gap:20px;align-items:flex-start}
    h2{margin:8px 0 0;font-size:20px}.row{display:flex;gap:24px;align-items:flex-start}figure{margin:0}
    figcaption{margin:0 0 6px;padding:4px 10px;background:#3a3f4b;border-radius:6px;font-size:18px}img{display:block;border-radius:18px}
  </style><main>
    <h2>手機寬度 390px</h2><div class="row">${figure('現況', 'current-390.png')}${figure('試做', 'trial-390.png')}</div>
    <h2>電腦寬度 1280px</h2>${figure('現況', 'current-1280.png')}${figure('試做', 'trial-1280.png')}
    <h2>試做：同一套圖調成黃昏</h2><div class="row">${figure('手機 390px', 'dusk-390.png')}${figure('電腦 1280px', 'dusk-1280.png')}</div>
  </main>`;
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 }, deviceScaleFactor: 2 });
    await page.setContent(html);
    const size = await page.evaluate(() => ({ width: document.body.scrollWidth, height: document.body.scrollHeight }));
    await page.setViewportSize(size);
    if (out) fs.mkdirSync(out, { recursive: true });
    const file = path.join(out || BASE, 'compare.png');
    await page.screenshot({ path: file, fullPage: true });
    console.log(`${file}（${size.width * 2}x${size.height * 2}）`);
  } finally {
    await browser.close();
  }
}

// ---- 檢查 ----

/** 頁面內：找出動到 transform／opacity 以外屬性的動畫、@keyframes 與 SVG 動畫。 */
function findBadAnimations() {
  const skip = new Set(['offset', 'computedOffset', 'easing', 'composite', 'transform', 'opacity', 'animationTimingFunction', 'animation-timing-function']);
  const name = (el) => el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${[...el.classList].map((c) => `.${c}`).join('')}` : '?';
  const bad = [];
  for (const a of document.getAnimations()) {
    const props = new Set(a.effect.getKeyframes().flatMap((k) => Object.keys(k)).filter((p) => !skip.has(p)));
    if (props.size) bad.push(`${name(a.effect.target)} 的 ${a.animationName || a.transitionProperty || 'WAAPI'} 動到 ${[...props].join(', ')}`);
  }
  const walk = (rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSKeyframesRule) {
        const props = new Set([...rule.cssRules].flatMap((k) => [...k.style]).filter((p) => !skip.has(p)));
        if (props.size) bad.push(`@keyframes ${rule.name} 動到 ${[...props].join(', ')}`);
      } else if (rule.cssRules) walk(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { bad.push(`讀不到樣式表 ${sheet.href}`); } }
  for (const el of document.querySelectorAll('animate, animateTransform, animateMotion, set')) bad.push(`SVG 動畫 <${el.tagName}> ${name(el.parentElement)}`);
  return bad;
}

/** 頁面載入前：記錄 JavaScript 反覆改寫的行內樣式（抓用計時器移動 left 之類的做法）。 */
function watchStyles() {
  const seen = new WeakMap();
  const counts = window.__styleChanges = {};
  new MutationObserver((list) => {
    for (const { target: el } of list) {
      const now = Object.fromEntries([...el.style].map((p) => [p, el.style.getPropertyValue(p)]));
      const before = seen.get(el) || {};
      for (const [p, v] of Object.entries(now)) {
        if (before[p] === v || p.startsWith('--') || p === 'transform' || p === 'opacity') continue;
        const key = `${el.tagName.toLowerCase()}.${el.getAttribute('class') || ''} 的 ${p}`;
        counts[key] = (counts[key] || 0) + 1;
      }
      seen.set(el, now);
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
}

/** 用瀏覽器的 canvas 算兩張圖有多少像素明顯不同。 */
const diffRatio = (page, a, b) => page.evaluate(async ([x, y]) => {
  const load = async (s) => createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
  const [p, q] = await Promise.all([load(x), load(y)]);
  if (p.width !== q.width || p.height !== q.height) return 1;
  const data = (img) => { const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0); return c.getImageData(0, 0, img.width, img.height).data; };
  const m = data(p), n = data(q);
  let count = 0;
  for (let i = 0; i < m.length; i += 4) if (Math.max(Math.abs(m[i] - n[i]), Math.abs(m[i + 1] - n[i + 1]), Math.abs(m[i + 2] - n[i + 2])) > 24) count += 1;
  return count / (m.length / 4);
}, [a.toString('base64'), b.toString('base64')]);

/** 對每個無限循環且有 transform 的動畫，比較第一輪結束前與第二輪開始後的畫面。 */
async function seams(browser, page, width) {
  const list = await page.evaluate(() => {
    window.__loops = document.getAnimations().filter((a) => a.effect.getComputedTiming().iterations === Infinity
      && a.effect.getKeyframes().some((k) => 'transform' in k || 'translate' in k || 'left' in k || 'backgroundPosition' in k || 'backgroundPositionX' in k));
    document.getAnimations().forEach((a) => a.pause());
    // 文字會隨時間變動，比對時藏起來
    const style = document.createElement('style');
    style.textContent = '.hero-text, .countdown { visibility: hidden !important; }';
    document.head.append(style);
    return window.__loops.map((a) => `${a.effect.target.getAttribute('class') || a.effect.target.tagName}${a.effect.pseudoElement || ''} 的 ${a.animationName || 'WAAPI'}`);
  });
  const helper = await browser.newPage();
  const hero = page.locator(HERO).first();
  const bad = [];
  for (let i = 0; i < list.length; i += 1) {
    const frame = async (offset) => {
      await page.evaluate(([index, ms]) => {
        const a = window.__loops[index];
        const t = a.effect.getComputedTiming();
        let end = t.delay + t.duration;
        while (end <= 1) end += t.duration; // 負的延遲：取之後的第一個接縫
        a.currentTime = end + ms;
      }, [i, offset]);
      return hero.screenshot();
    };
    const before = await frame(-0.5);
    const after = await frame(0.5);
    const ratio = await diffRatio(helper, before, after);
    if (ratio > 0.0005) bad.push(`[${width}] 循環接縫跳動：${list[i]}（${(ratio * 100).toFixed(2)}% 像素改變）`);
  }
  await helper.close();
  return { bad, count: list.length };
}

/** 橫幅裡每個元素的位置（不含倒數文字），用來判斷是否還在動。 */
const positions = (calm) => [...document.querySelector('.hero:not(.mini-hero)').querySelectorAll('*')]
  .filter((el) => !el.closest('.countdown, [role="timer"]') && !el.closest('.cloud, .runner') && !el.matches(calm))
  .map((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return [r.x, r.y, r.width, r.height].map(Math.round).join(',') + `|${s.opacity}|${s.backgroundPosition}`; });

/** 分頁隱藏時所有動畫暫停，恢復後繼續。 */
async function visibility(page, width, fails) {
  const set = (hidden) => page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  const sample = () => page.evaluate(() => document.getAnimations().map((a) => ({
    name: `${a.effect.target.getAttribute('class') || a.effect.target.tagName} 的 ${a.animationName || 'WAAPI'}`,
    state: a.playState, time: a.currentTime,
  })));
  await set(true);
  await sleep(300);
  const a = await sample();
  await sleep(600);
  const b = await sample();
  b.filter((x, i) => x.state === 'running' || Math.abs(x.time - a[i]?.time) > 1)
    .forEach((x) => fails.add(`[${width}] 分頁隱藏時沒有暫停：${x.name}`));
  await set(false);
  await sleep(300);
  const c = await sample();
  await sleep(600);
  const d = await sample();
  d.filter((x, i) => x.state === 'paused' || (x.state === 'running' && !(x.time > c[i]?.time)))
    .forEach((x) => fails.add(`[${width}] 恢復顯示後沒有繼續：${x.name}`));
  console.log(`[${width}] 分頁隱藏／恢復：檢查 ${b.length} 個動畫`);
}

/** 用固定時間點走完車與跑者的整圈：停靠不重疊、畫面內速度沒有瞬間跳變。 */
async function motion(page, width, fails) {
  const result = await page.evaluate(() => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const car = hero.querySelector('.car');
    const runner = hero.querySelector('.runner');
    if (!car || !runner) return null;
    const animations = document.getAnimations();
    animations.forEach((a) => a.pause());
    const cycle = (el) => Math.max(...el.getAnimations().map((a) => a.effect.getComputedTiming().duration)) / 1000;
    const periods = { car: cycle(car), runner: cycle(runner) };
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const full = Math.min(600, (periods.car * periods.runner) / gcd(Math.round(periods.car), Math.round(periods.runner)) || 600);
    const dt = 1 / 60;
    const frames = [];
    const box = hero.getBoundingClientRect();
    const moving = [car, runner].flatMap((el) => el.getAnimations());
    for (let i = 0; i <= Math.ceil(full / dt); i += 1) {
      moving.forEach((a) => { a.currentTime = i * dt * 1000; });
      frames.push([car, runner].map((el) => { const r = el.getBoundingClientRect(); return { l: r.left - box.left, r: r.right - box.left, t: r.top, b: r.bottom }; }));
    }
    animations.forEach((a) => a.play());
    const names = ['車', '跑者'];
    const jumps = [];
    const stops = [null, null];
    const speed = (i, k) => (frames[i + 1][k].l - frames[i][k].l) / dt;
    const inside = (f) => f.r > 0 && f.l < box.width;
    for (let k = 0; k < 2; k += 1) {
      let peak = 0;
      for (let i = 0; i + 1 < frames.length; i += 1) if (inside(frames[i][k]) && inside(frames[i + 1][k])) peak = Math.max(peak, Math.abs(speed(i, k)));
      let worst = null;
      for (let i = 0; i + 2 < frames.length; i += 1) {
        if (![0, 1, 2].every((j) => inside(frames[i + j][k]))) continue;
        const change = Math.abs(speed(i + 1, k) - speed(i, k));
        if (change > Math.max(10, peak * 0.2) && (!worst || change > worst.change)) worst = { change, at: (i + 1) * dt };
        if (Math.abs(speed(i, k)) < 0.5 && Math.abs(speed(i + 1, k)) < 0.5) stops[k] ||= frames[i + 1][k];
      }
      if (worst) jumps.push(`${names[k]}在第 ${worst.at.toFixed(2)} 秒速度瞬間改變 ${worst.change.toFixed(0)}px/s（最高速 ${peak.toFixed(0)}px/s）`);
    }
    const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    const still = (i, k) => Math.abs(speed(i, k)) < 0.5 && inside(frames[i][k]);
    let both = 0, one = 0, overlapAt = null;
    for (let i = 0; i + 1 < frames.length; i += 1) {
      const [c, r] = frames[i];
      if (!hit(c, r)) continue;
      if (still(i, 0) && still(i, 1)) { both += 1; overlapAt ??= i * dt; }
      else if (still(i, 0) || still(i, 1)) one += 1;
    }
    const span = (s) => (s ? `${s.l.toFixed(0)}~${s.r.toFixed(0)}` : '沒有停靠');
    const spots = stops[0] && stops[1] && stops[0].l < stops[1].r && stops[1].l < stops[0].r;
    return { periods, full, jumps, both: both * dt, one: one * dt, overlapAt, spots, text: `車停在 x=${span(stops[0])}，跑者停在 x=${span(stops[1])}` };
  });
  if (!result) { fails.add(`[${width}] 找不到 .car 或 .runner，沒辦法檢查車與跑者`); return; }
  console.log(`[${width}] 車週期 ${result.periods.car}s、跑者 ${result.periods.runner}s，取樣 ${result.full.toFixed(0)}s；${result.text}；兩者都停著時重疊 ${result.both.toFixed(1)}s，一停一動時交錯 ${result.one.toFixed(1)}s`);
  if (result.spots) fails.add(`[${width}] 車與跑者的停靠位置水平重疊（${result.text}）`);
  if (result.both) fails.add(`[${width}] 車與跑者同時停著且重疊（第 ${result.overlapAt.toFixed(1)} 秒起，共 ${result.both.toFixed(1)}s）`);
  result.jumps.forEach((j) => fails.add(`[${width}] ${j}`));
}

/** 各種橫幅寬度：沒有水平捲動，風景圖層左右沒有露出切邊。 */
async function layout(browser, server, url, fails) {
  for (const heroWidth of LAYOUT_WIDTHS) {
    const { context, page } = await open(browser, server, url, heroWidth + 32);
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
    const result = await page.evaluate(() => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      const d = document.documentElement;
      const animations = document.getAnimations();
      animations.forEach((a) => a.pause());
      // 圖片某一側最外緣那一欄有沒有不透明像素
      const cache = new Map();
      const solid = (img, side) => {
        const key = `${img.currentSrc}|${side}`;
        if (!cache.has(key)) {
          const c = document.createElement('canvas');
          c.width = 1; c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, side === 'left' ? 0 : img.naturalWidth - 1, 0, 1, img.naturalHeight, 0, 0, 1, img.naturalHeight);
          cache.set(key, g.getImageData(0, 0, 1, c.height).data.some((v, i) => i % 4 === 3 && v > 24));
        }
        return cache.get(key);
      };
      const gaps = new Map();
      for (let t = 0; t <= 200; t += 1.7) {
        animations.forEach((a) => { a.currentTime = t * 1000; });
        const box = hero.getBoundingClientRect();
        for (const layer of hero.querySelectorAll('.layer')) {
          const list = [...layer.querySelectorAll('img')].map((img) => {
            const r = img.getBoundingClientRect();
            let flip = false;
            for (let el = img; el !== layer; el = el.parentElement) if (new DOMMatrix(getComputedStyle(el).transform).a < 0) flip = !flip;
            return { img, l: r.left, r: r.right, flip };
          }).sort((a, b) => a.l - b.l);
          const name = layer.className.replace('layer ', '');
          const note = (what, size) => { if (size > (gaps.get(`${name} ${what}`) || 0)) gaps.set(`${name} ${what}`, size); };
          const first = list[0];
          const last = list.reduce((a, b) => (b.r > a.r ? b : a));
          if (first.l - box.left > 0.75 && solid(first.img, first.flip ? 'right' : 'left')) note('左側', first.l - box.left);
          if (box.right - last.r > 0.75 && solid(last.img, last.flip ? 'left' : 'right')) note('右側', box.right - last.r);
          let reach = first.r;
          for (const item of list.slice(1)) {
            if (item.l - reach > 0.75 && item.l > box.left && reach < box.right) note('中間', item.l - reach);
            reach = Math.max(reach, item.r);
          }
        }
      }
      return { width: hero.getBoundingClientRect().width, scroll: Math.max(d.scrollWidth, document.body.scrollWidth) - d.clientWidth, gaps: [...gaps], layers: hero.querySelectorAll('.layer').length };
    });
    const clouds = await page.evaluate(findCutClouds);
    if (!clouds.total) fails.add('找不到 .cloud，沒辦法檢查雲有沒有被切');
    clouds.worst.forEach((c) => fails.add(`[橫幅 ${heroWidth}] ${c}`));
    console.log(`[橫幅 ${heroWidth}] 雲 ${clouds.total} 朵，被邊緣切到 ${clouds.worst.length} 處`);
    if (result.scroll > 0) fails.add(`[橫幅 ${heroWidth}] 出現水平捲動，多出 ${result.scroll}px`);
    if (!result.layers) fails.add('找不到 .layer 圖層，沒辦法檢查左右空隙');
    result.gaps.forEach(([what, size]) => fails.add(`[橫幅 ${heroWidth}] 圖層露出切邊：${what} ${size.toFixed(1)}px`));
    console.log(`[橫幅 ${result.width}] 版面：水平捲動 ${result.scroll}px、切邊 ${result.gaps.length} 處`);
    await context.close();
  }
}

/** 白字對比：藏起文字，取標題、副標、標籤、倒數各行範圍內背景最亮的像素。 */
async function contrast(browser, server, url, fails) {
  const helper = await browser.newPage();
  const join = url.includes('?') ? '&' : '?';
  for (const tone of ['day', 'dusk']) {
    for (const width of [390, 700, 1280]) {
      const { context, page } = await open(browser, server, tone === 'dusk' ? `${url}${join}tone=dusk` : url, width);
      await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
      const rects = await page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        const box = hero.getBoundingClientRect();
        const list = [['標題', 'h1'], ['副標', '.hero-text p:not(.count-label)'], ['標籤', '.count-label'], ['倒數數字', '.count-value'], ['天時分秒', '.count-unit span:not(.count-value)']].flatMap(([name, sel]) => [...hero.querySelectorAll(sel)].flatMap((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return [...range.getClientRects()].map((r) => ({ name, x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }));
        }));
        const style = document.createElement('style');
        style.textContent = 'h1, .hero-text p, .count-unit span { color: transparent !important; text-shadow: none !important; -webkit-text-stroke-color: transparent !important; }';
        document.head.append(style);
        window.__all = document.getAnimations();
        window.__all.forEach((a) => a.pause());
        return list;
      });
      if (!rects.length) { fails.add('找不到標題／副標／標籤／倒數，沒辦法檢查對比'); await context.close(); continue; }
      const hero = page.locator(HERO).first();
      const worst = new Map();
      for (let t = 0; t <= 570; t += 3) {
        await page.evaluate((ms) => window.__all.forEach((a) => { a.currentTime = ms; }), t * 1000);
        const shot = await hero.screenshot();
        const lums = await helper.evaluate(async ([data, list]) => {
          const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
          g.drawImage(img, 0, 0);
          const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
          return list.map((r) => {
            const d = g.getImageData(Math.floor(r.x * 2), Math.floor(r.y * 2), Math.ceil(r.w * 2), Math.ceil(r.h * 2)).data;
            let max = 0;
            for (let i = 0; i < d.length; i += 4) max = Math.max(max, 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]));
            return max;
          });
        }, [shot.toString('base64'), rects]);
        lums.forEach((l, i) => {
          const ratio = 1.05 / (l + 0.05);
          const name = rects[i].name;
          if (!worst.has(name) || ratio < worst.get(name).ratio) worst.set(name, { ratio, t });
        });
      }
      const label = `${tone === 'dusk' ? '黃昏' : '白天'} ${width}`;
      console.log(`[對比 ${label}] ${[...worst].map(([n, w]) => `${n} ${w.ratio.toFixed(2)}:1（t=${w.t}s）`).join('、')}`);
      for (const [name, w] of worst) if (w.ratio < 4.5) fails.add(`對比不足 [${label}] ${name} 最低 ${w.ratio.toFixed(2)}:1（t=${w.t}s）`);
      await context.close();
    }
  }
  await helper.close();
}

/** 樣式表裡宣告了 animation（不是刻意寫 none）的元素，computed animationName 不可以是 none。 */
function findDeadAnimations() {
  const declared = [];
  const off = [];
  const walk = (rules) => {
    for (const rule of rules) {
      if (rule.media && !matchMedia(rule.media.mediaText).matches) continue;
      if (rule.selectorText) {
        const value = (rule.style.getPropertyValue('animation') || rule.style.getPropertyValue('animation-name')).trim();
        if (value) (value === 'none' ? off : declared).push({ selector: rule.selectorText, value });
      }
      if (rule.cssRules?.length) walk(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) walk(sheet.cssRules);
  const each = (selector) => selector.split(/,(?![^(]*\))/).map((part) => {
    const pseudo = part.match(/::?(before|after)\s*$/)?.[0];
    return { css: (pseudo ? part.slice(0, -pseudo.length) : part).trim() || '*', pseudo: pseudo ? `::${pseudo.replace(/:/g, '').trim()}` : null };
  });
  const bad = [];
  for (const rule of declared) {
    for (const { css, pseudo } of each(rule.selector)) {
      let found = [];
      try { found = document.querySelectorAll(css); } catch { continue; }
      for (const el of found) {
        const none = getComputedStyle(el, pseudo).animationName.split(',').every((n) => n.trim() === 'none');
        const meant = off.some((r) => each(r.selector).some((o) => o.pseudo === pseudo && el.matches(o.css)));
        if (none && !meant) bad.push(`${rule.selector} 宣告了 animation: ${rule.value}，但 animationName 是 none`);
      }
    }
  }
  return [...new Set(bad)];
}

/** 取樣跑者一整圈（含 t=5 與停靠期間）：跑步與喝水兩組圖必須恰好一個可見。 */
async function runnerFrames(page, width, fails, mode = '') {
  const result = await page.evaluate(() => {
    const runner = document.querySelector('.hero:not(.mini-hero) .runner');
    const parts = ['.running', '.drinking'].map((s) => runner?.querySelector(s));
    if (parts.some((p) => !p)) return null;
    const animations = document.getAnimations();
    animations.forEach((a) => a.pause());
    const period = Math.max(...runner.getAnimations().map((a) => a.effect.getComputedTiming().duration / 1000));
    const visible = (el) => {
      let opacity = 1;
      for (let node = el; node && node !== runner; node = node.parentElement) {
        const s = getComputedStyle(node);
        if (s.display === 'none') return false;
        opacity *= Number(s.opacity);
      }
      return opacity > 0.5 && getComputedStyle(el).visibility === 'visible';
    };
    const times = [5];
    for (let t = 0; t < period; t += 0.1) times.push(t);
    const bad = times.filter((t) => {
      animations.forEach((a) => { a.currentTime = t * 1000; });
      return parts.filter(visible).length !== 1;
    });
    animations.forEach((a) => a.play());
    return { period, total: times.length, bad: bad.length, first: bad[0] };
  });
  if (!result) { fails.add(`[${width}] 找不到 .running 或 .drinking`); return; }
  console.log(`[${width}] 跑步／喝水${mode}：一圈 ${result.period}s 取樣 ${result.total} 格，異常 ${result.bad} 格`);
  if (result.bad) fails.add(`[${width}]${mode} .running 與 .drinking 不是恰好一個可見：${result.bad}／${result.total} 格（例如 t=${result.first.toFixed(1)}s）`);
}

/** 每朵雲在漂移全程，不透明的部分都要在橫幅左右邊緣以內。 */
function findCutClouds() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  // 圖檔裡不透明範圍的左右界（0～1）
  const bounds = (img) => {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let min = c.width, max = -1;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] <= 24) continue;
      const x = ((i - 3) / 4) % c.width;
      if (x < min) min = x;
      if (x > max) max = x;
    }
    return [min / c.width, (max + 1) / c.width];
  };
  const clouds = [...hero.querySelectorAll('.cloud')];
  const worst = [];
  for (const cloud of clouds) {
    const img = cloud.querySelector('img');
    if (!img?.naturalWidth || !img.getBoundingClientRect().width) continue;
    const [from, to] = bounds(img);
    const animations = cloud.getAnimations();
    animations.forEach((a) => a.pause());
    const span = Math.max(0, ...animations.map((a) => a.effect.getComputedTiming().duration / 1000)) * 2;
    let left = 0, right = 0;
    for (let t = 0; t <= span; t += 0.5) {
      animations.forEach((a) => { a.currentTime = t * 1000; });
      const box = hero.getBoundingClientRect();
      const r = img.getBoundingClientRect();
      left = Math.max(left, box.left - (r.left + r.width * from));
      right = Math.max(right, r.left + r.width * to - box.right);
    }
    animations.forEach((a) => a.play());
    if (left > 0.5) worst.push(`${cloud.className} 左側被切 ${left.toFixed(1)}px`);
    if (right > 0.5) worst.push(`${cloud.className} 右側被切 ${right.toFixed(1)}px`);
  }
  return { total: clouds.length, worst };
}

async function check() {
  const { root, url } = target('trial');
  if (!fs.existsSync(path.join(root, url.split('?')[0]))) throw new Error(`頁面還不存在：${url}`);
  const fails = new Set();
  const all = new Map();
  const server = await serve(root);
  const browser = await launch();
  try {
    for (const width of Object.keys(VIEWS)) {
      const { context, page, log, start } = await open(browser, server, url, width, { init: watchStyles });
      // 分幾個時間點取樣，抓到晚一點才開始的動畫（車子進出場等）
      for (const t of [0.3, 2, 5, 9, 13, 18]) {
        await until(start, t);
        for (const item of await page.evaluate(findBadAnimations)) fails.add(`動畫只能動 transform／opacity：${item}`);
      }
      for (const [key, n] of Object.entries(await page.evaluate(() => window.__styleChanges))) {
        if (n >= 3) fails.add(`JavaScript 反覆改寫樣式：${key}（${n} 次）`);
      }
      if (width === '390') {
        const over = await page.evaluate(() => { const d = document.documentElement; return Math.max(d.scrollWidth, document.body.scrollWidth) - d.clientWidth; });
        if (over > 0) fails.add(`[390] 出現水平捲動，多出 ${over}px`);
      }
      await Promise.all(log.pending);
      log.errors.forEach((e) => fails.add(`主控台錯誤：${e}`));
      log.missing.forEach((e) => fails.add(`資源錯誤：${e}`));
      log.external.forEach((e) => fails.add(`外部請求：${e}`));
      const total = [...log.images.values()].reduce((a, b) => a + b, 0);
      console.log(`[${width}] 載入圖檔 ${log.images.size} 個，合計 ${kb(total)}`);
      for (const [name, size] of [...log.images].sort()) { console.log(`    ${kb(size).padStart(10)}  ${name}`); all.set(name, size); }
      if (!log.images.size) fails.add(`[${width}] 沒有載入任何圖層圖檔`);
      if (!(total <= LIMIT)) fails.add(`[${width}] 圖檔合計 ${kb(total)} 超過 180 KB`);
      const wrong = Number(width) >= DESKTOP_FROM ? /-mobile\.\w+$/ : /-desktop\.\w+$/;
      [...log.images.keys()].filter((name) => wrong.test(name)).forEach((name) => fails.add(`[${width}] 下載了另一套圖層：${name}`));
      const seam = await seams(browser, page, width);
      console.log(`[${width}] 檢查了 ${seam.count} 個循環動畫的接縫`);
      seam.bad.forEach((e) => fails.add(e));
      await context.close();

      // 重新開一頁做分頁隱藏與車／跑者檢查，不受上面暫停動畫影響
      const live = await open(browser, server, url, width);
      await until(live.start, 1);
      await visibility(live.page, width, fails);
      await motion(live.page, width, fails);
      await runnerFrames(live.page, width, fails);
      (await live.page.evaluate(findDeadAnimations)).forEach((e) => fails.add(`[${width}] 動畫沒生效：${e}`));
      await live.context.close();

      const still = await open(browser, server, url, width, { reducedMotion: 'reduce' });
      await until(still.start, 3);
      const first = await still.page.evaluate(positions, CALM);
      const running = await still.page.evaluate((calm) => document.getAnimations()
        .filter((a) => a.playState === 'running' && a.effect.getComputedTiming().activeDuration > 1 && !(a.effect.target.matches(calm) && !a.effect.pseudoElement))
        .map((a) => `${a.effect.target.getAttribute('class') || a.effect.target.tagName} 的 ${a.animationName || a.transitionProperty || 'WAAPI'}`), CALM);
      running.forEach((r) => fails.add(`[${width}] 減少動態效果時仍在播放：${r}`));
      // 跑者要繼續動；雲的速度要極慢
      const xs = () => still.page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        return { runner: hero.querySelector('.runner')?.getBoundingClientRect().x, clouds: [...hero.querySelectorAll('.cloud')].map((c) => c.getBoundingClientRect().x) };
      });
      const from = await xs();
      let moved = 0;
      for (const t of [6, 10]) {
        await until(still.start, t);
        const next = await still.page.evaluate(positions, CALM);
        moved = Math.max(moved, next.filter((v, i) => v !== first[i]).length);
      }
      if (moved) fails.add(`[${width}] 減少動態效果時畫面仍有 ${moved} 個元素在動`);
      const to = await xs();
      const runnerSpeed = Math.abs(to.runner - from.runner) / 7;
      const cloudSpeed = Math.max(0, ...to.clouds.map((x, i) => Math.abs(x - from.clouds[i]) / 7));
      console.log(`[${width}] 減少動態效果：跑者約 ${runnerSpeed.toFixed(1)}px/s、雲最快約 ${cloudSpeed.toFixed(2)}px/s`);
      if (!(runnerSpeed > 1)) fails.add(`[${width}] 減少動態效果時跑者沒有在動`);
      if (cloudSpeed > 5) fails.add(`[${width}] 減少動態效果時雲移動太快（${cloudSpeed.toFixed(1)}px/s）`);
      await runnerFrames(still.page, width, fails, '（減少動態效果）');
      await still.context.close();
    }
    await layout(browser, server, url, fails);
    await contrast(browser, server, url, fails);
  } finally {
    await browser.close();
    await server.close();
  }
  console.log(`兩種寬度載入過的圖檔聯集：${all.size} 個，${kb([...all.values()].reduce((a, b) => a + b, 0))}`);
  if (fails.size) {
    console.error(`\n檢查失敗（${fails.size} 項）：\n- ${[...fails].join('\n- ')}`);
    process.exitCode = 1;
  } else console.log('\n檢查通過');
}

/** 量現站橫幅各元素的尺寸。 */
async function measure() {
  const server = await serve(REPO);
  const browser = await launch();
  try {
    for (const width of Object.keys(VIEWS)) {
      const { context, page, start } = await open(browser, server, CURRENT, width);
      await until(start, SHOT_AT);
      const out = await page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        const box = hero.getBoundingClientRect();
        hero.querySelector('.hero-aid').setAttribute('data-on', '');
        const rows = {};
        for (const sel of ['h1', '.hero-text', '.hero-text p:not(.count-label)', '.count-label', '.countdown', '.count-unit', '.hero-runner', '.hero-sun', '.hero-art', '.hero-road', '.road-sea svg:nth-child(1)', '.road-sea svg:nth-child(2)', '.hero-car', '.hero-aid', '.aid-car', '.aid-crew', '.hero-birds', '.hero-train', '.cloud:nth-child(2)', '.cloud:nth-child(3)', '.cloud-cover']) {
          const el = hero.querySelector(sel);
          if (!el) continue;
          const s = getComputedStyle(el);
          // 雲、太陽等用 offset 尺寸以外的實際外框
          const r = el.getBoundingClientRect();
          const n = (v) => Math.round(v * 10) / 10;
          rows[sel] = { top: n(r.top - box.top), left: n(r.left - box.left), width: n(r.width), height: n(r.height), bottom: s.position === 'absolute' ? s.bottom : undefined, font: /h1|p|count/.test(sel) ? s.fontSize : undefined };
        }
        const clone = hero.cloneNode(true);
        clone.querySelectorAll('svg').forEach((svg) => { svg.replaceChildren('…'); });
        return { hero: { width: box.width, height: box.height, x: box.x, y: box.y }, vars: hero.getAttribute('style'), data: { ...hero.dataset }, rows, html: clone.outerHTML };
      });
      console.log(`===== ${width} =====\n${JSON.stringify(out.hero)}\n${out.vars}\n${JSON.stringify(out.data)}`);
      for (const [sel, v] of Object.entries(out.rows)) console.log(sel, JSON.stringify(v));
      if (width === '390') console.log(out.html);
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

const COMMANDS = { current: () => shoot('current'), trial: () => shoot('trial'), compare, check, measure };
if (!COMMANDS[command]) {
  console.error('用法：node compare.cjs current|trial|compare|check|measure');
  process.exit(2);
}
COMMANDS[command]().catch((error) => { console.error(error.message); process.exit(1); });
