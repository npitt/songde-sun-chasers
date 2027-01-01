'use strict';
// 首頁橫幅的截圖、並排比較與檢查工具。
// 用法（node compare.cjs …）：
//   current|trial [--tone sunrise|sunset|dusk|night] [--sun 0~1|auto] [--at 2,6,10] [--out 資料夾]
//   compare | sunrise-steps | compare-tones | compare-sunset | sunset-steps [--out 資料夾] [--page 試做頁]
//   transition-steps [--out 資料夾] [--page 試做頁]   展示模式五次換場的前、中、後
//   video [--demo] [--seconds 一輪秒數] [--out 資料夾] [--page 試做頁]
//   check [--tone day|sunrise|sunset|dusk|night|demo] [--page 試做頁]
//   measure
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const BASE = path.join(__dirname, '..'); // experiments/blender-sea
const REPO = path.join(BASE, '..', '..');
const SHOTS = path.join(BASE, 'shots');
// 台灣時間 2027-01-02 12:00（賽前，倒數會顯示）
const NOON = new Date('2027-01-02T12:00:00+08:00');
// 各時段的台灣時間（現站靠時鐘決定天色；試做頁用同一時刻，倒數數字才一致）
const TIMES = { sunrise: new Date('2027-01-02T06:45:00+08:00'),
  sunset: new Date('2027-01-02T17:15:00+08:00'), dusk: new Date('2027-01-02T18:45:00+08:00'), night: new Date('2027-01-02T21:00:00+08:00') };
const MOON = 0.4;
const TONE_NAMES = { day: '白天', sunrise: '日出', sunset: '日落', dusk: '黃昏', night: '夜晚' };
const TIME_NAMES = { sunrise: '06:45', sunset: '17:15', dusk: '18:45', night: '21:00' };
const WEST = ['sunset', 'dusk']; // 朝西的山景
const DEMO_ORDER = ['sunrise', 'day', 'sunset', 'dusk', 'night'];
const ROUND1 = 'd5d98b1'; // 第一輪的提交
const FRAME = 5; // 並排比較用的 ?frame 秒數
const toneQuery = (tone, { moon = MOON, sun } = {}) => [
  tone === 'day' ? '' : `tone=${tone}`, tone === 'night' ? `moon=${moon}` : '', (tone === 'sunrise' || tone === 'sunset') && sun !== undefined ? `sun=${sun}` : '',
].filter(Boolean).join('&');
const withQuery = (url, query) => (query ? `${url}${url.includes('?') ? '&' : '?'}${query}` : url);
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
async function open(browser, { origin, root }, url, width, { reducedMotion = 'no-preference', init, time = NOON, fixed, paused, real, scale = 2 } = {}) {
  const context = await browser.newContext({ viewport: viewOf(width), deviceScaleFactor: scale, reducedMotion, locale: 'zh-TW', timezoneId: 'Asia/Taipei', serviceWorkers: 'block' });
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
  // fixed：時刻固定（倒數數字一致）；paused：由呼叫端逐格推進；否則從指定時刻起正常往前走
  // real：完全不裝假時鐘，performance.now() 和文件時間軸同一個原點（和訪客的瀏覽器一樣）
  if (real) { /* 不裝時鐘 */ }
  else if (fixed) await page.clock.setFixedTime(time);
  else await page.clock.install({ time: paused ? new Date(time.getTime() - 1000) : time });
  await page.addInitScript((seed) => {
    let s = seed;
    Math.random = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
  }, SEED);
  if (init) await page.addInitScript(init);
  // 逐格推進（paused）時動畫時間由 stepper 控制。假時鐘下 performance.now() 和文件時間軸的原點不同，
  // 頁面若拿前者改 animation.startTime，淡入會被當成早已播完；這種頁面裡讓改寫無效
  if (paused) {
    await page.addInitScript(() => {
      const own = Object.getOwnPropertyDescriptor(Animation.prototype, 'startTime');
      Object.defineProperty(Animation.prototype, 'startTime', { configurable: true, get: own.get, set() {} });
    });
  }
  const response = await page.goto(`${origin}/${url}`, { waitUntil: 'load' });
  if (paused) await page.clock.pauseAt(time);
  if (!response?.ok()) throw new Error(`打不開 ${url}（HTTP ${response?.status()}）`);
  await page.locator(HERO).first().waitFor();
  return { context, page, log, start: Date.now() };
}

const until = (start, seconds) => sleep(Math.max(0, start + seconds * 1000 - Date.now()));

async function shoot(kind) {
  const tone = option('tone') || 'day';
  if (!TONE_NAMES[tone]) throw new Error(`--tone 只能是 ${Object.keys(TONE_NAMES).join('、')}`);
  const sun = option('sun');
  const prefix = tone === 'day' ? kind : `${kind}-${tone}${sun === undefined ? '' : `-sun${sun}`}`;
  let { root, url } = target(kind);
  if (kind === 'trial') url = withQuery(url, toneQuery(tone, { sun }));
  else if (tone !== 'day') {
    // 現站的車喊完話就會提早消失，晚一秒出發，第 5 秒才截得到車
    url = url.replace('car=1&', 'car=2&');
    if (tone === 'night') url = withQuery(url, `moon=${MOON}`);
  }
  if (!fs.existsSync(path.join(root, url.split('?')[0]))) throw new Error(`頁面還不存在：${url}`);
  const times = option('at')?.split(',').map(Number).sort((a, b) => a - b);
  if (times && !option('out')) throw new Error('--at 要搭配 --out 指定暫存資料夾');
  const out = option('out') ? path.resolve(option('out')) : SHOTS;
  fs.mkdirSync(out, { recursive: true });
  const server = await serve(root);
  const browser = await launch();
  try {
    await Promise.all(Object.keys(VIEWS).map(async (width) => {
      const { context, page, log, start } = await open(browser, server, url, width, { time: TIMES[tone] });
      if (kind === 'trial') await toneApplied(page, tone);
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

const outDir = () => {
  const dir = option('out') ? path.resolve(option('out')) : BASE;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const LIMIT_PNG = 4 * 1024 * 1024;
const figure = (label, png, note = '', shrink = 1) => {
  const width = (png.readUInt32BE(16) / 2) * shrink;
  return `<figure style="width:${width}px"><figcaption>${label}</figcaption><img src="data:image/png;base64,${png.toString('base64')}" style="width:${width}px">${note ? `<small>${note}</small>` : ''}</figure>`;
};
const ALIGN_NOTE = '跑者與車的位置為比較而對齊';

/** 把版面排成一張 PNG；超過 4 MB 就減色（裝了 PIL 時）。 */
async function sheet(name, html) {
  const browser = await launch();
  const file = path.join(outDir(), name);
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 }, deviceScaleFactor: 2 });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;background:#1b1d22;color:#fff;font:600 16px/1.4 "Noto Sans CJK TC","Noto Sans TC",sans-serif;width:max-content}
      main{padding:24px;display:flex;flex-direction:column;gap:16px;align-items:flex-start}
      h2{margin:12px 0 0;font-size:22px}.row{display:flex;gap:20px;align-items:flex-start}.col{display:flex;flex-direction:column;gap:16px}.grid{display:grid;grid-template-columns:auto auto;gap:16px 20px}
      figure{margin:0}figcaption{margin:0 0 6px;padding:4px 10px;background:#3a3f4b;border-radius:6px;font-size:20px}
      img{display:block;border-radius:18px}small{display:block;margin-top:4px;font:400 13px/1.3 sans-serif;color:#b9bfca}
    </style><main>${html}</main>`);
    const size = await page.evaluate(() => ({ width: document.body.scrollWidth, height: document.body.scrollHeight }));
    await page.setViewportSize(size);
    await page.screenshot({ path: file, fullPage: true });
  } finally {
    await browser.close();
  }
  if (fs.statSync(file).size > LIMIT_PNG) {
    // pngquant 會保住太陽這類面積小的顏色（PIL 的中位切割會把它們洗淡）
    try {
      execFileSync('pngquant', ['--force', '--strip', '--quality=60-95', '--output', file, '256', '--', file]);
    } catch (error) { console.warn(`超過 4 MB 但無法用 pngquant 減色（${error.code || error.status}），保留原圖`); }
  }
  const buf = fs.readFileSync(file);
  console.log(`${file}（${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}，${(buf.length / 1048576).toFixed(2)} MB）`);
}

const SELECTORS = { current: { runner: '.hero-runner', car: '.hero-car' }, trial: { runner: '.runner', car: '.car' } };

/**
 * 截一張定格的橫幅。kind 是 current 或 trial（第一輪也是 trial 結構）。
 * align：{ runner, car } 為相對橫幅的水平中心，給了就把跑者與車移過去。回傳 { png, at }。
 */
async function still(browser, server, url, width, { kind = 'trial', tone = 'day', align, time = TIMES[tone] || NOON } = {}) {
  const { context, page, log } = await open(browser, server, url, width, { time, fixed: true });
  if (kind === 'trial') await toneApplied(page, tone);
  // 現站的元素由程式稍後才加上，車也要等它出場
  await sleep(kind === 'current' ? 2500 : 300);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((img) => img.decode().catch(() => {}))]));
  const unready = await page.evaluate(() => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const list = [...hero.querySelectorAll('img')].filter((img) => img.checkVisibility() && !(img.complete && img.naturalWidth))
      .map((img) => `圖片沒載到：${img.getAttribute('src') || img.dataset.layer || img.className || '（沒有 src）'}`);
    const values = [...hero.querySelectorAll('.count-value')].map((el) => el.textContent);
    if (values.length < 4 || values[0] === '0') list.push('倒數還沒出現（畫面仍在載入）');
    return list;
  });
  const at = await page.evaluate(([names, targets, seconds, isCurrent]) => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    document.getAnimations().forEach((a) => { a.pause(); a.currentTime = seconds * 1000; });
    if (isCurrent) {
      // 只留一台車、不留對話泡泡
      const style = document.createElement('style');
      style.textContent = '.hero-aid, .hero-dog, .hero-train, .car-say, .runner-say, .cheer { display: none !important; }';
      document.head.append(style);
      hero.querySelector('.hero-car').dataset.car = 'suv';
    }
    const box = hero.getBoundingClientRect();
    const out = {};
    for (const [key, selector] of Object.entries(names)) {
      const el = hero.querySelector(selector);
      if (!el) continue;
      if (targets) {
        el.style.setProperty('animation', 'none', 'important');
        el.style.setProperty('translate', 'none', 'important');
        el.style.setProperty('transform', 'none', 'important');
        el.style.setProperty('left', '0px', 'important');
        const r = el.getBoundingClientRect();
        el.style.setProperty('left', `${targets[key] - (r.left - box.left) - r.width / 2}px`, 'important');
      }
      const r = el.getBoundingClientRect();
      out[key] = r.left + r.width / 2 - box.left;
    }
    return out;
  }, [SELECTORS[kind], align || null, FRAME, kind === 'current']);
  const png = await page.locator(HERO).first().screenshot();
  const problems = [...log.errors, ...log.missing, ...log.external.map((u) => `外部請求 ${u}`)];
  problems.push(...unready);
  await context.close();
  if (problems.length) throw new Error(`[${kind} ${tone} ${width}] 畫面不完整，不輸出：\n  ${problems.join('\n  ')}`);
  return { png, at };
}

/** 試做頁（或 --page）某時段的定格網址。 */
const trialUrl = (url, tone, extra) => withQuery(url, [toneQuery(tone, extra), `frame=${FRAME}`].filter(Boolean).join('&'));
const currentUrl = (tone) => (tone === 'night' ? withQuery(CURRENT, `moon=${MOON}`) : CURRENT);

/** 開好伺服器與瀏覽器，做完收掉。 */
async function withTrial(run) {
  const { root, url } = target('trial');
  if (!fs.existsSync(path.join(root, url.split('?')[0]))) throw new Error(`頁面還不存在：${url}`);
  const repo = await serve(REPO);
  const trial = await serve(root);
  const browser = await launch();
  try {
    return await run({ browser, repo, trial, url });
  } finally {
    await browser.close();
    await repo.close();
    await trial.close();
  }
}

async function compare() {
  // 第一輪從 git 解到暫存資料夾，不動工作目錄
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'round1-'));
  const tar = execFileSync('git', ['-C', REPO, 'archive', ROUND1, 'experiments/blender-sea'], { maxBuffer: 256 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', old], { input: tar });
  const round1 = await serve(old);
  try {
    await withTrial(async ({ browser, repo, trial, url }) => {
      const sections = [];
      for (const width of [390, 700, 1280]) {
        const day = await still(browser, trial, trialUrl(url, 'day'), width);
        const current = await still(browser, repo, CURRENT, width, { kind: 'current', align: day.at });
        const first = await still(browser, round1, `${TRIAL}?frame=${FRAME}`, width, { align: day.at });
        const sunrise = await still(browser, trial, trialUrl(url, 'sunrise'), width, { tone: 'sunrise', time: NOON, align: day.at });
        const items = [figure('現況', current.png, ALIGN_NOTE), figure('第一輪', first.png, ALIGN_NOTE), figure('第二輪白天', day.png), figure('第二輪日出', sunrise.png)].join('');
        sections.push(`<h2>瀏覽器寬度 ${width}px</h2><div class="${width === 390 ? 'row' : 'grid'}">${items}</div>`);
      }
      await sheet('compare.png', sections.join(''));
    });
  } finally {
    await round1.close();
    fs.rmSync(old, { recursive: true, force: true });
  }
}

const sunriseSteps = () => withTrial(async ({ browser, trial, url }) => {
  const sections = [];
  for (const width of [390, 1280]) {
    const items = [];
    for (const sun of [0, 0.5, 1]) {
      const shot = await still(browser, trial, trialUrl(url, 'sunrise', { sun }), width, { tone: 'sunrise' });
      items.push(figure(`sun=${sun}`, shot.png));
    }
    sections.push(`<h2>日出・瀏覽器寬度 ${width}px</h2><div class="${width === 390 ? 'row' : 'col'}">${items.join('')}</div>`);
  }
  await sheet('sunrise-steps.png', sections.join(''));
});

const compareNight = () => withTrial(async ({ browser, repo, trial, url }) => {
  const sections = [];
  for (const width of [390, 1280]) {
    const night = await still(browser, trial, trialUrl(url, 'night'), width, { tone: 'night' });
    const current = await still(browser, repo, currentUrl('night'), width, { kind: 'current', tone: 'night', align: night.at });
    const items = figure('現況', current.png, ALIGN_NOTE) + figure('試做', night.png);
    sections.push(`<h2>夜晚（${TIME_NAMES.night}）・瀏覽器寬度 ${width}px</h2><div class="${width === 390 ? 'row' : 'col'}">${items}</div>`);
  }
  await sheet('compare-night.png', sections.join(''));
});

const compareSunset = () => withTrial(async ({ browser, repo, trial, url }) => {
  const sections = [];
  for (const width of [390, 700, 1280]) {
    const items = [];
    for (const tone of WEST) {
      const shot = await still(browser, trial, trialUrl(url, tone), width, { tone });
      const current = await still(browser, repo, CURRENT, width, { kind: 'current', tone, align: shot.at });
      items.push(figure(`現況・${TONE_NAMES[tone]}（${TIME_NAMES[tone]}）`, current.png, ALIGN_NOTE), figure(`試做・${TONE_NAMES[tone]}`, shot.png));
    }
    sections.push(`<h2>瀏覽器寬度 ${width}px</h2><div class="${width === 390 ? 'row' : 'grid'}">${items.join('')}</div>`);
  }
  await sheet('compare-sunset.png', sections.join(''));
});

const trainBox = () => {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const box = hero.getBoundingClientRect();
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const flipped = (el) => {
    let flip = false;
    for (let node = el; node && node !== hero; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (new DOMMatrix(style.transform).a < 0) flip = !flip;
      if (style.scale.startsWith('-')) flip = !flip;
      const turn = style.rotate.match(/^y (-?[\d.]+)deg$/);
      if (turn && Math.abs(Number(turn[1])) % 360 === 180) flip = !flip;
    }
    return flip;
  };
  const spans = (selector) => [...hero.querySelectorAll(selector)].filter(shown).map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width && r.right > box.left + 0.5 && r.left < box.right - 0.5).map(({ el, r }) => ({ l: r.left - box.left, r: r.right - box.left, flip: flipped(el) }));
  return { width: box.width, exists: !!hero.querySelector('img[src*="train.webp"], .train'), train: spans('img[src*="train.webp"], .train img'), car: spans('.car') };
};

const sunsetSteps = () => withTrial(async ({ browser, trial, url }) => {
  const sections = [];
  for (const width of [390, 1280]) {
    const items = [];
    for (const sun of [0, 0.5, 1]) items.push(figure(`sun=${sun}`, (await still(browser, trial, trialUrl(url, 'sunset', { sun }), width, { tone: 'sunset' })).png));
    sections.push(`<h2>日落・瀏覽器寬度 ${width}px</h2><div class="${width === 390 ? 'row' : 'col'}">${items.join('')}</div>`);
  }
  // 逐格推進到火車整段進到畫面中央
  const step = await stepper(browser, trial, withQuery(url, toneQuery('sunset')), 'sunset');
  let found = null;
  for (let t = 0; t <= 600 && found === null; t += 0.5) {
    await step.seek(t);
    const state = await step.page.evaluate(trainBox);
    if (state.train.some((r) => r.l < state.width * 0.35 && r.r > state.width * 0.45)) found = t;
  }
  if (found === null) throw new Error('600 秒內沒看到火車經過');
  sections.push(`<h2>火車經過（第 ${found} 秒）</h2>${figure('日落・1280px', await step.page.locator(HERO).first().screenshot())}`);
  await step.context.close();
  await sheet('sunset-steps.png', sections.join(''));
});

// ---- 影片 ----

const SEGMENTS = [
  { tone: 'day', from: 0, seconds: 7, label: '白天' },
  { tone: 'sunrise', from: 0, seconds: 8, label: '日出', extra: { sun: 'auto' } },
  { tone: 'night', from: 6, seconds: 5, label: '夜晚' },
];
const FPS = 30;

/** 開一頁時鐘暫停的試做頁，回傳「跳到第 t 秒」的函式（時鐘與動畫一起推進，時間只能往後）。 */
async function stepper(browser, server, url, tone, { width = 1280, scale = 2, reducedMotion, init } = {}) {
  const { context, page, log } = await open(browser, server, url, width, { time: TIMES[tone] || NOON, paused: true, scale, reducedMotion, init });
  if (tone !== 'demo') await toneApplied(page, tone);
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
  let clock = 0;
  const seek = async (seconds) => {
    const ms = Math.round(seconds * 1000);
    if (ms > clock) {
      // 頁面的計時器丟例外時記下來，檢查繼續跑
      await page.clock.runFor(ms - clock).catch((error) => log.errors.push(`計時器例外：${error.message.split('\n')[0]}`));
      clock = ms;
    }
    await page.evaluate((now) => {
      // 中途才出現的動畫，從出現那一格起算
      window.__born ||= new WeakMap();
      window.__seen ||= false;
      for (const a of document.getAnimations()) {
        if (!window.__born.has(a)) window.__born.set(a, window.__seen ? now : 0);
        a.pause();
        a.currentTime = now - window.__born.get(a);
      }
      window.__seen = true;
    }, ms);
  };
  return { context, page, seek, log };
}

const movingRects = () => {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const box = hero.getBoundingClientRect();
  return ['.car', '.runner', '.sun i', '.cloud'].map((s) => {
    const r = hero.querySelector(s)?.getBoundingClientRect();
    return r ? [r.left - box.left, r.top - box.top] : [0, 0];
  });
};

/** 實際播放幾秒後量位置，再用逐格方式跳到同一秒比對。 */
async function verifySteps(browser, server, url, segment) {
  const live = await open(browser, server, url, 1280, { time: TIMES[segment.tone] || NOON, scale: 1 });
  const samples = [];
  for (const t of [2, 5, 7].map((x) => x + segment.from / 2)) {
    await until(live.start, t);
    samples.push(await live.page.evaluate(([source]) => {
      const car = document.querySelector('.hero:not(.mini-hero) .car');
      return { t: car.getAnimations()[0].currentTime / 1000, rects: new Function(`return (${source})()`)() };
    }, [movingRects.toString()]));
  }
  await live.context.close();
  const step = await stepper(browser, server, url, segment.tone);
  let worst = 0;
  for (const sample of samples) {
    await step.seek(sample.t);
    const rects = await step.page.evaluate(movingRects);
    worst = Math.max(worst, ...rects.flatMap((r, i) => r.map((v, k) => Math.abs(v - sample.rects[i][k]))));
  }
  await step.context.close();
  return worst;
}

/** 展示模式：時鐘暫停逐格推進，走完一輪回傳每格的時段；找不到完整一輪就回傳 null。 */
async function demoCycle(browser, server, url) {
  const given = Number(option('seconds'));
  if (given > 0) return given;
  const step = await stepper(browser, server, withQuery(url, 'demo=1'), 'demo', { scale: 1 });
  const seen = [];
  const times = [];
  let end = null;
  for (let i = 0; i <= 2000 && end === null; i += 1) {
    await step.seek(i / 10);
    const tone = await step.page.locator(HERO).first().getAttribute('data-tone') || 'day';
    if (tone !== seen[seen.length - 1]) {
      // 第一段的開頭沒有淡入，換場點會偏掉：用第二段兩次出現的間隔當一輪
      if (seen.length > DEMO_ORDER.length && tone === seen[1]) end = Math.round((i / 10 - times[1]) * 10) / 10;
      seen.push(tone);
      times.push(i / 10);
    }
  }
  await step.context.close();
  return end;
}

async function demoVideo() {
  const out = option('out') ? path.resolve(option('out')) : fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'));
  if (out.startsWith(REPO + path.sep)) throw new Error('影片只放暫存資料夾');
  fs.mkdirSync(out, { recursive: true });
  await withTrial(async ({ browser, trial, url }) => {
    const seconds = await demoCycle(browser, trial, url);
    if (!seconds) throw new Error('200 秒內看不到展示模式走完一輪（data-tone 沒有回到起點）；可用 --seconds 指定');
    console.log(`展示模式一輪 ${seconds} 秒`);
    for (const [width, name] of [[1280, 'demo-desktop.mp4'], [390, 'demo-mobile.mp4']]) {
      const frames = path.join(out, `frames-${width}`);
      fs.rmSync(frames, { recursive: true, force: true });
      fs.mkdirSync(frames, { recursive: true });
      const player = await demoPlayer(browser, trial, withQuery(url, 'demo=1'), width, undefined, 2);
      const { context, page } = player;
      const box = await page.locator(HERO).first().boundingBox();
      const total = Math.round(seconds * FPS);
      // 錄第二輪，從日出淡入完成起算：開頭結尾接得起來。每格的動畫時間照展示秒數設定（和 ?at= 定格、
      // 真實播放一致），否則暫停時鐘的誤差會讓換場時新舊景錯開
      const from = seconds + 1.5;
      for (let i = 0; i < total; i += 1) {
        const at = from + i / FPS;
        await player.seek(at);
        await page.evaluate((t) => document.getAnimations().forEach((x) => {
          x.pause();
          x.currentTime = (t - Number(x.effect.target.closest('[data-born]')?.dataset.born || 0)) * 1000;
        }), at);
        await page.screenshot({ path: path.join(frames, `${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 93, clip: box });
      }
      await context.close();
      const file = path.join(out, name);
      encode(frames, file);
      console.log(`${file}（${total} 格，${(total / FPS).toFixed(1)} 秒，${(fs.statSync(file).size / 1048576).toFixed(2)} MB）`);
    }
  });
}

function encode(frames, file) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(frames, '%05d.jpg'),
    '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file]);
  fs.rmSync(frames, { recursive: true, force: true });
}

async function video() {
  if (argv.includes('--demo')) return demoVideo();
  const out = option('out') ? path.resolve(option('out')) : fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
  if (out.startsWith(REPO + path.sep)) throw new Error('影片只放暫存資料夾');
  const frames = path.join(out, 'frames');
  fs.rmSync(frames, { recursive: true, force: true });
  fs.mkdirSync(frames, { recursive: true });
  await withTrial(async ({ browser, trial, url }) => {
    let n = 0;
    for (const segment of SEGMENTS) {
      const full = withQuery(url, toneQuery(segment.tone, segment.extra));
      const worst = await verifySteps(browser, trial, full, segment);
      console.log(`[${segment.label}] 逐格與實際播放的位置最大差 ${worst.toFixed(1)}px${worst > 3 ? '（超過 3px，請檢查）' : ''}`);
      if (worst > 3) process.exitCode = 1;
      const { context, page, seek } = await stepper(browser, trial, full, segment.tone);
      await page.evaluate((label) => {
        const tag = document.createElement('div');
        tag.textContent = label;
        tag.style.cssText = 'position:absolute;z-index:99;left:12px;top:10px;padding:3px 12px;border-radius:8px;background:#000a;color:#fff;font:700 18px sans-serif';
        document.querySelector('.hero:not(.mini-hero)').append(tag);
      }, segment.label);
      const hero = page.locator(HERO).first();
      const box = await hero.boundingBox();
      for (let i = 0; i < segment.seconds * FPS; i += 1) {
        await seek(segment.from + i / FPS);
        await page.screenshot({ path: path.join(frames, `${String(n).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 93, clip: box });
        n += 1;
      }
      await context.close();
    }
    const file = path.join(out, 'hero.mp4');
    encode(frames, file);
    console.log(`${file}（${n} 格，${(n / FPS).toFixed(1)} 秒，${(fs.statSync(file).size / 1048576).toFixed(2)} MB）`);
  });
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
  // 按動畫本身編號比對（清單順序會變）；一次性的淡入淡出（CSS transition）不要求暫停
  const sample = () => page.evaluate(() => document.getAnimations().filter((a) => !(a instanceof CSSTransition)).map((a) => ({
    id: ((window.__ids ||= new WeakMap()).get(a) ?? (window.__ids.set(a, window.__next = (window.__next || 0) + 1), window.__next)),
    name: `${a.effect.target.getAttribute('class') || a.effect.target.tagName} 的 ${a.animationName || 'WAAPI'}`,
    state: a.playState, time: a.currentTime,
  })));
  await set(true);
  await sleep(300);
  const a = await sample();
  await sleep(600);
  const b = await sample();
  const before = (list, x) => list.find((y) => y.id === x.id);
  b.filter((x) => x.state === 'running' || (before(a, x) && Math.abs(x.time - before(a, x).time) > 1))
    .forEach((x) => fails.add(`[${width}] 分頁隱藏時沒有暫停：${x.name}`));
  await set(false);
  await sleep(300);
  const c = await sample();
  await sleep(600);
  const d = await sample();
  d.filter((x) => x.state === 'paused' || (x.state === 'running' && before(c, x) && !(x.time > before(c, x).time)))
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
async function layout(browser, server, url, fails, { time, label = '', west = false } = {}) {
  for (const heroWidth of LAYOUT_WIDTHS) {
    const { context, page } = await open(browser, server, url, heroWidth + 32, { time });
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
        for (const layer of hero.querySelectorAll('.layer:not(.blocks):not(.train)')) { // 消波塊與火車是單一物件，不必鋪滿
          const list = [...layer.querySelectorAll('img')].map((img) => {
            const r = img.getBoundingClientRect();
            let flip = false;
            for (let el = img; el !== layer; el = el.parentElement) if (new DOMMatrix(getComputedStyle(el).transform).a < 0) flip = !flip;
            return { img, l: r.left, r: r.right, flip, shown: img.naturalWidth > 0 && r.width > 0 && img.checkVisibility({ opacityProperty: true, visibilityProperty: true }) };
          }).filter((item) => item.shown).sort((a, b) => a.l - b.l);
          if (!list.length) continue;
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
    if (!clouds.total && !west) fails.add('找不到 .cloud，沒辦法檢查雲有沒有被切');
    clouds.worst.forEach((c) => fails.add(`${label}[橫幅 ${heroWidth}] ${c}`));
    console.log(`${label}[橫幅 ${heroWidth}] 雲 ${clouds.total} 朵，被邊緣切到 ${clouds.worst.length} 處`);
    const stops = await page.evaluate(findStopClashes);
    const tag = `${label}[橫幅 ${heroWidth}]`;
    if (stops.missing) fails.add(`${tag} 找不到 ${stops.missing}`);
    else {
      console.log(`${tag} 停靠：車與跑者重疊 ${stops.overlap.toFixed(0)}px、消波塊被車遮 ${stops.ratio === null ? '（找不到 blocks）' : `${(stops.ratio * 100).toFixed(1)}%`}`);
      if (stops.overlap > 0) fails.add(`${tag} 停靠的車和跑者水平重疊 ${stops.overlap.toFixed(0)}px`);
      if (west) { /* 山景沒有消波塊 */ } else if (!stops.blocks) fails.add(`${tag} 找不到 blocks 圖層`);
      else if (stops.ratio > 0.05) fails.add(`${tag} 停靠的車遮住消波塊 ${(stops.ratio * 100).toFixed(1)}%`);
    }
    const sky = west ? { gaps: [] } : await page.evaluate(findSkyGap);
    if (sky.missing) fails.add(`${tag} 找不到 ${sky.missing}`);
    else sky.gaps.filter((g) => g.gap < 3).forEach((g) => fails.add(`${tag} ${g.name} 底部和海平線之間沒有天空（差 ${g.gap.toFixed(1)}px）`));
    for (const [pair, ratio] of await page.evaluate(findCloudPiles)) fails.add(`${tag} 雲重疊成團：${pair} 重疊 ${(ratio * 100).toFixed(0)}%`);
    if (result.scroll > 0) fails.add(`${label}[橫幅 ${heroWidth}] 出現水平捲動，多出 ${result.scroll}px`);
    if (!result.layers) fails.add('找不到 .layer 圖層，沒辦法檢查左右空隙');
    result.gaps.forEach(([what, size]) => fails.add(`${label}[橫幅 ${heroWidth}] 圖層露出切邊：${what} ${size.toFixed(1)}px`));
    console.log(`${label}[橫幅 ${result.width}] 版面：水平捲動 ${result.scroll}px、切邊 ${result.gaps.length} 處`);
    await context.close();
  }
}

/** 白字對比：藏起文字，取標題、副標、標籤、倒數各行範圍內背景最亮的像素。 */
async function contrast(browser, server, url, fails, { time, label: toneLabel, step, widths = [390, 700, 1280] }) {
  await Promise.all(widths.map(async (width) => {
    const helper = await browser.newPage();
    const { context, page, log } = await open(browser, server, url, width, { time });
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
    if (!rects.length) fails.add('找不到標題／副標／標籤／倒數，沒辦法檢查對比');
    const hero = page.locator(HERO).first();
    const worst = new Map();
    for (let t = 0; rects.length && t <= 570; t += step) {
      await page.evaluate((ms) => window.__all.forEach((a) => { a.currentTime = ms; }), t * 1000);
      const shot = await hero.screenshot();
      const lums = await helper.evaluate(async ([data, list]) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
        g.drawImage(img, 0, 0);
        const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        return list.map((r) => {
          const d = g.getImageData(Math.floor(r.x * 2), Math.floor(r.y * 2), Math.ceil(r.w * 2), Math.ceil(r.h * 2)).data;
          let max = 0, over = 0;
          for (let i = 0; i < d.length; i += 4) {
            const l = 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
            max = Math.max(max, l);
            if (1.05 / (l + 0.05) < 4.5) over += 1;
          }
          return { max, over };
        });
      }, [shot.toString('base64'), rects]);
      lums.forEach(({ max, over }, i) => {
        const ratio = 1.05 / (max + 0.05);
        const name = rects[i].name;
        if (!worst.has(name) || ratio < worst.get(name).ratio) worst.set(name, { ratio, t, over });
      });
    }
    const label = `${toneLabel} ${width}`;
    console.log(`[對比 ${label}] ${[...worst].map(([n, w]) => `${n} ${w.ratio.toFixed(2)}:1（t=${w.t}s）`).join('、')}`);
    // 附上不合格像素數，分得出是整片背景太亮還是零星亮點（星星等）
    for (const [name, w] of worst) if (w.ratio < 4.5) fails.add(`對比不足 [${label}] ${name} 最低 ${w.ratio.toFixed(2)}:1（t=${w.t}s，該框 ${w.over} 個像素不合格）`);
    await Promise.all(log.pending);
    log.errors.forEach((e) => fails.add(`${label} 主控台錯誤：${e}`));
    log.missing.forEach((e) => fails.add(`${label} 資源錯誤：${e}`));
    log.external.forEach((e) => fails.add(`${label} 外部請求：${e}`));
    await context.close();
    await helper.close();
  }));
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
    // 換格的瞬間最容易出現零格或兩格：0.12 秒與目前換格間距的整數倍都取樣
    const poses = [...runner.querySelectorAll('.pose')];
    const step = (poses[0]?.getAnimations()[0]?.effect.getComputedTiming().duration || 720) / (poses.length || 6) / 1000;
    for (const unit of [0.12, step]) for (let k = 0; k * unit < period; k += 1) times.push(Math.round(k * unit * 1000) / 1000);
    const bad = [];
    const badPose = [];
    for (const t of times) {
      animations.forEach((a) => { a.currentTime = t * 1000; });
      if (parts.filter(visible).length !== 1) bad.push(t);
      const shown = poses.filter((el) => getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity) > 0.5).length;
      if (shown !== 1) {
        // 分辨是只壞在換格那一瞬間，還是持續一段時間
        animations.forEach((a) => { a.currentTime = t * 1000 + 1; });
        const later = poses.filter((el) => getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity) > 0.5).length;
        badPose.push({ t, shown, lasting: later !== 1 });
      }
    }
    animations.forEach((a) => a.play());
    return { period, total: times.length, bad: bad.length, first: bad[0], poses: poses.length, lasting: badPose.filter((b) => b.lasting).length, badPose: badPose.length, firstPose: badPose[0] };
  });
  if (!result) { fails.add(`[${width}] 找不到 .running 或 .drinking`); return; }
  console.log(`[${width}] 跑步／喝水${mode}：一圈 ${result.period}s 取樣 ${result.total} 格，異常 ${result.bad} 格`);
  if (result.poses !== 6) fails.add(`[${width}]${mode} .pose 應該有 6 格，找到 ${result.poses}`);
  if (result.badPose) fails.add(`[${width}]${mode} .pose 不是恰好一格可見：${result.badPose}／${result.total} 個時間點（例如 t=${result.firstPose.t}s 有 ${result.firstPose.shown} 格；過 1ms 仍錯的 ${result.lasting} 個）`);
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
    if (!img?.naturalWidth || !img.getBoundingClientRect().width || !img.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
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

/** 頁面沒有套用指定時段時要直接失敗，免得拿白天的畫面當成通過。 */
/** 雲彼此不可明顯重疊成一團：不透明像素交集超過較小那朵的 10%。 */
function findCloudPiles() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const clouds = [...hero.querySelectorAll('.cloud')].map((cloud) => ({ cloud, img: cloud.querySelector('img') }))
    .filter(({ img }) => img?.naturalWidth && img.getBoundingClientRect().width && img.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  for (const item of clouds) {
    const canvas = document.createElement('canvas');
    canvas.width = item.img.naturalWidth; canvas.height = item.img.naturalHeight;
    const g = canvas.getContext('2d');
    g.drawImage(item.img, 0, 0);
    item.data = g.getImageData(0, 0, canvas.width, canvas.height).data;
    item.flip = false;
    for (let el = item.img; el !== hero; el = el.parentElement) if (new DOMMatrix(getComputedStyle(el).transform).a < 0) item.flip = !item.flip;
  }
  const has = ({ img, data, flip }, rect, x, y) => {
    let u = (x - rect.left) / rect.width;
    const v = (y - rect.top) / rect.height;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return false;
    if (flip) u = 1 - u;
    const px = Math.min(img.naturalWidth - 1, Math.floor(u * img.naturalWidth));
    return data[(Math.floor(v * img.naturalHeight) * img.naturalWidth + px) * 4 + 3] > 96;
  };
  const area = (item, rect) => {
    let n = 0;
    for (let y = rect.top + 1; y < rect.bottom; y += 2) for (let x = rect.left + 1; x < rect.right; x += 2) if (has(item, rect, x, y)) n += 1;
    return n;
  };
  const animations = clouds.flatMap(({ cloud }) => cloud.getAnimations());
  animations.forEach((a) => a.pause());
  const worst = new Map();
  for (let t = 0; t <= 240; t += 8) {
    animations.forEach((a) => { a.currentTime = t * 1000; });
    const rects = clouds.map(({ img }) => img.getBoundingClientRect());
    for (let i = 0; i < clouds.length; i += 1) {
      for (let j = i + 1; j < clouds.length; j += 1) {
        const a = rects[i], b = rects[j];
        const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right), top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom);
        if (left >= right || top >= bottom) continue;
        let both = 0;
        for (let y = top + 1; y < bottom; y += 2) for (let x = left + 1; x < right; x += 2) if (has(clouds[i], a, x, y) && has(clouds[j], b, x, y)) both += 1;
        const ratio = both / Math.max(1, Math.min(area(clouds[i], a), area(clouds[j], b)));
        const name = `${clouds[i].cloud.className.replace('cloud ', '')} 與 ${clouds[j].cloud.className.replace('cloud ', '')}`;
        if (ratio > (worst.get(name) || 0)) worst.set(name, ratio);
      }
    }
  }
  return [...worst].filter(([, ratio]) => ratio > 0.1);
}

async function toneApplied(page, tone) {
  const actual = await page.locator(HERO).first().getAttribute('data-tone') || 'day';
  if (actual !== tone) throw new Error(`頁面沒有套用 tone=${tone}（data-tone=${actual}）`);
}

/** 每個時段×寬度的實際下載量與有沒有載錯套。 */
async function capacity(browser, server, url, tones, fails) {
  for (const width of [390, 700, 1280]) {
    const totals = {};
    for (const tone of tones) {
      const { context, page, log } = await open(browser, server, withQuery(url, toneQuery(tone)), width, { time: TIMES[tone] || NOON });
      await toneApplied(page, tone);
      await page.waitForLoadState('networkidle');
      await Promise.all(log.pending);
      const names = [...log.images.keys()];
      const total = [...log.images.values()].reduce((a, b) => a + b, 0);
      totals[tone] = total;
      const label = `[${TONE_NAMES[tone]} ${width}]`;
      console.log(`${label} 下載圖檔 ${names.length} 個，合計 ${kb(total)}`);
      if (!(total <= LIMIT)) fails.add(`${label} 下載 ${kb(total)} 超過 180 KB`);
      const wrong = width >= DESKTOP_FROM ? /-mobile(?=[-.])/ : /-desktop(?=[-.])/;
      names.filter((n) => wrong.test(n)).forEach((n) => fails.add(`${label} 下載了另一套圖層：${n}`));
      // 只能載該時段的目錄：山景用 layers-west（車身圖共用），其他時段不可載 layers-west
      names.filter((n) => (WEST.includes(tone) ? /\/layers\/(?!car-(body|wheel|gloss)\.)/.test(n) : n.includes('/layers-west/')))
        .forEach((n) => fails.add(`${label} 載了別的時段的圖層：${n}`));
      if (tone === 'day') names.filter((n) => n.includes('-sunrise')).forEach((n) => fails.add(`${label} 白天下載了日出檔：${n}`));
      if (tone === 'sunrise') {
        const own = names.filter((n) => n.includes('-sunrise'));
        if (!own.length) fails.add(`${label} 沒有下載任何 -sunrise 檔`);
        own.map((n) => n.replace('-sunrise', '')).filter((n) => log.images.has(n)).forEach((n) => fails.add(`${label} 被取代的白天檔仍下載了：${n}`));
      }
      await context.close();
    }
    if (totals.day !== undefined && totals.sunrise !== undefined) console.log(`[${width}] 日出比白天多 ${kb(totals.sunrise - totals.day)}`);
  }
}

/** 頁面內：停靠時車不遮消波塊（≤5%）、不和跑者重疊。 */
function findStopClashes() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const car = hero.querySelector('.car');
  const runner = hero.querySelector('.runner');
  if (!car || !runner) return { missing: '.car 或 .runner' };
  const animations = document.getAnimations();
  animations.forEach((a) => a.pause());
  const box = () => hero.getBoundingClientRect();
  // 找出停著（相鄰兩格不動且在畫面內）的時間，回傳那一刻
  const stopTime = (el) => {
    const own = el.getAnimations();
    const period = Math.max(0, ...own.map((a) => a.effect.getComputedTiming().duration / 1000));
    let previous;
    for (let t = 0; t < period; t += 0.25) {
      own.forEach((a) => { a.currentTime = t * 1000; });
      const x = el.getBoundingClientRect().left - box().left;
      if (previous !== undefined && Math.abs(x - previous) < 0.1 && x > 0 && x < box().width) return t;
      previous = x;
    }
    return null;
  };
  const at = { car: stopTime(car), runner: stopTime(runner) };
  if (at.car === null || at.runner === null) return { missing: '停靠時間點' };
  car.getAnimations().forEach((a) => { a.currentTime = at.car * 1000; });
  runner.getAnimations().forEach((a) => { a.currentTime = at.runner * 1000; });
  const c = car.getBoundingClientRect();
  const r = runner.getBoundingClientRect();
  const width = Math.min(c.right, r.right) - Math.max(c.left, r.left);
  // 不透明遮罩：圖片某個螢幕座標是否有像素
  const mask = (img) => {
    const rect = img.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
    return { rect, has: (x, y) => {
      if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return false;
      const px = Math.floor((x - rect.left) / rect.width * canvas.width);
      const py = Math.floor((y - rect.top) / rect.height * canvas.height);
      return data[(py * canvas.width + px) * 4 + 3] > 64;
    } };
  };
  const imgs = (selector) => [...hero.querySelectorAll(selector)].filter((img) => img.naturalWidth && img.getBoundingClientRect().width);
  const blocks = imgs('.blocks img, img.blocks, img[src*="blocks"]').map(mask);
  const body = imgs('.car img').map(mask);
  let all = 0, covered = 0;
  if (blocks.length) {
    const b = box();
    for (let y = b.top + 0.5; y < b.bottom; y += 1) {
      for (let x = b.left + 0.5; x < b.right; x += 1) {
        if (!blocks.some((m) => m.has(x, y))) continue;
        all += 1;
        if (body.some((m) => m.has(x, y))) covered += 1;
      }
    }
  }
  return { overlap: width > 0 ? width : 0, blocks: blocks.length, ratio: all ? covered / all : null };
}

/** 頁面內：右側雲的不透明底部與海平線之間要留天空。 */
function findSkyGap() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const box = hero.getBoundingClientRect();
  // 某張圖裡符合條件的第一列／最後一列（換算成螢幕座標）
  const rowY = (img, fraction, fromBottom) => {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < canvas.height; i += 1) {
      const y = fromBottom ? canvas.height - 1 - i : i;
      let n = 0;
      for (let x = 0; x < canvas.width; x += 1) if (data[(y * canvas.width + x) * 4 + 3] > 24) n += 1;
      if (n > canvas.width * fraction) {
        const r = img.getBoundingClientRect();
        return r.top + ((fromBottom ? y + 1 : y) / canvas.height) * r.height;
      }
    }
    return null;
  };
  const sea = [...hero.querySelectorAll('.sea img')].find((img) => img.naturalWidth && img.getBoundingClientRect().width);
  if (!sea) return { missing: '.sea 圖層' };
  const horizon = rowY(sea, 0.9, false);
  const right = [...hero.querySelectorAll('.cloud img')].filter((img) => {
    const r = img.getBoundingClientRect();
    return img.naturalWidth && r.width && r.left + r.width / 2 > box.left + box.width / 2 && img.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  });
  const gaps = right.map((img) => ({ name: img.parentElement.className, gap: horizon - rowY(img, 0, true) }));
  return { gaps };
}

/** 雲在倒數卡範圍內造成的可見差異：同一格畫面有雲、無雲各截一次比較。 */
async function cloudsBehindCards(browser, server, url, fails) {
  const helper = await browser.newPage();
  for (const width of [390, 700, 1280]) {
    const { context, page } = await open(browser, server, url, width, { fixed: true });
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
    const cards = await page.evaluate(() => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      const box = hero.getBoundingClientRect();
      const style = document.createElement('style');
      style.textContent = '.count-unit span { color: transparent !important; text-shadow: none !important; }';
      document.head.append(style);
      window.__all = document.getAnimations();
      window.__all.forEach((a) => a.pause());
      return [...hero.querySelectorAll('.count-unit')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }; });
    });
    const hero = page.locator(HERO).first();
    let worst = 0;
    for (let t = 0; t <= 240; t += 12) {
      await page.evaluate((ms) => window.__all.forEach((a) => { a.currentTime = ms; }), t * 1000);
      const withClouds = await hero.screenshot();
      const tag = await page.addStyleTag({ content: '.cloud { visibility: hidden !important; }' });
      const without = await hero.screenshot();
      await tag.evaluate((el) => el.remove());
      const ratio = await helper.evaluate(async ([a, b, list]) => {
        const load = async (data) => {
          const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
          g.drawImage(img, 0, 0);
          return g;
        };
        const [p, q] = await Promise.all([load(a), load(b)]);
        let changed = 0, total = 0;
        for (const r of list) {
          const rect = [Math.ceil(r.x * 2), Math.ceil(r.y * 2), Math.floor(r.w * 2) - 1, Math.floor(r.h * 2) - 1];
          const m = p.getImageData(...rect).data, n = q.getImageData(...rect).data;
          for (let i = 0; i < m.length; i += 4) {
            total += 1;
            if (Math.max(Math.abs(m[i] - n[i]), Math.abs(m[i + 1] - n[i + 1]), Math.abs(m[i + 2] - n[i + 2])) > 12) changed += 1;
          }
        }
        return total ? changed / total : 0;
      }, [withClouds.toString('base64'), without.toString('base64'), cards]);
      worst = Math.max(worst, ratio);
    }
    console.log(`[雲與倒數卡 ${width}] 最多 ${(worst * 100).toFixed(1)}% 的卡片像素看得到雲`);
    if (worst > 0.02) fails.add(`[${width}] 倒數卡範圍看得到雲：最多 ${(worst * 100).toFixed(1)}% 像素`);
    await context.close();
  }
  await helper.close();
}

/** 太陽本體在海平線上的部分，有多少沒被岬角、雲、霧擋住（取幾個雲的位置中最差的）。 */
async function sunVisibility(page, helper, horizon) {
  const hero = page.locator(HERO).first();
  const marker = await page.addStyleTag({ content: '.sun i { background: #ff00ff !important; box-shadow: none !important; filter: none !important; opacity: 1 !important; }' });
  let worst = { ratio: null, t: 0 };
  for (const t of [5, 50, 95]) {
    await page.evaluate((ms) => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ms; }), t * 1000);
    const shots = [];
    for (const css of ['', '.sun i { visibility: hidden !important; }', '.headland, .clouds, .cloud, .mist { visibility: hidden !important; }', '.headland, .clouds, .cloud, .mist, .sun i { visibility: hidden !important; }']) {
      const style = css ? await page.addStyleTag({ content: css }) : null;
      shots.push((await hero.screenshot()).toString('base64'));
      await style?.evaluate((el) => el.remove());
    }
    const result = await helper.evaluate(async ([list, limit]) => {
      const [a, b, c, d] = await Promise.all(list.map(async (data) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height);
      }));
      const differ = (p, q, i) => Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2])) > 80;
      let total = 0, seen = 0;
      for (let i = 0; i < c.data.length && Math.floor(i / 4 / c.width) < limit; i += 4) {
        if (!differ(c, d, i)) continue;
        total += 1;
        if (differ(a, b, i)) seen += 1;
      }
      return { total, seen };
    }, [shots, Math.floor(horizon * 2)]);
    if (result.total < 8) continue;
    const ratio = result.seen / result.total;
    if (worst.ratio === null || ratio < worst.ratio) worst = { ratio, t };
  }
  await marker.evaluate((el) => el.remove());
  await page.evaluate(() => document.getAnimations().forEach((a) => { a.currentTime = 5000; }));
  return worst;
}

/** sun=auto：太陽高度單調上升，途中沒有超過 0.5 秒的停頓，也沒有瞬間跳速。 */
async function sunRise(browser, server, url, fails, tone = 'sunrise') {
  const sign = tone === 'sunset' ? -1 : 1; // 日落時「高度」反過來看
  const verb = tone === 'sunset' ? '下降' : '上升';
  for (const width of [320, 390, 700, 1280]) {
    const label = `[${TONE_NAMES[tone]} ${width} sun=auto]`;
    const { context, page } = await open(browser, server, withQuery(url, toneQuery(tone, { sun: 'auto' })), width, { fixed: true, time: TIMES[tone] });
    await toneApplied(page, tone);
    const track = await page.evaluate(() => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      const disc = hero.querySelector('.sun i');
      const own = disc ? document.getAnimations().filter((a) => a.effect.target.contains(disc) && !a.effect.pseudoElement) : [];
      if (!own.length) return null;
      own.forEach((a) => a.pause());
      const span = Math.max(...own.map((a) => a.effect.getComputedTiming().endTime / 1000).filter(Number.isFinite));
      const points = [];
      for (let i = 0; i <= Math.round(span * 10); i += 1) {
        own.forEach((a) => { a.currentTime = i * 100; });
        const r = disc.getBoundingClientRect();
        const box = hero.getBoundingClientRect();
        points.push({ x: r.left + r.width / 2 - box.left, up: box.bottom - (r.top + r.height / 2) });
      }
      return { span, points };
    });
    await context.close();
    if (!track) { fails.add(`${label} 太陽沒有緩動動畫`); continue; }
    const { span } = track;
    const points = track.points.map((p) => ({ x: p.x, up: sign * p.up }));
    const low = points[0].up;
    const rise = points[points.length - 1].up - low;
    if (rise < 5) { fails.add(`${label} 太陽沒有${verb}（${rise.toFixed(1)}px）`); continue; }
    const drop = points.slice(1).reduce((max, p, i) => Math.max(max, points[i].up - p.up), 0);
    if (drop > 0.2) fails.add(`${label} 高度不是單調${verb}：有反向 ${drop.toFixed(1)}px`);
    // 途中：升高量 3%～97% 之間
    const from = points.findIndex((p) => p.up - low > rise * 0.03);
    const to = points.findIndex((p) => p.up - low >= rise * 0.97);
    const average = rise / Math.max(0.1, (to - from) / 10);
    let run = 0, longest = 0, at = 0;
    for (let i = from; i < to; i += 1) {
      run = (points[i + 1].up - points[i].up) * 10 < average * 0.1 ? run + 0.1 : 0;
      if (run > longest) { longest = run; at = (i + 1) / 10 - run; }
    }
    const velocity = (i, k) => (points[i + 1][k] - points[i][k]) * 10;
    const peak = Math.max(...points.slice(1).map((_, i) => Math.hypot(velocity(i, 'x'), velocity(i, 'up'))));
    let jump = 0, jumpAt = 0;
    for (let i = 0; i + 2 < points.length; i += 1) {
      const change = Math.hypot(velocity(i + 1, 'x') - velocity(i, 'x'), velocity(i + 1, 'up') - velocity(i, 'up'));
      if (change > jump) { jump = change; jumpAt = (i + 1) / 10; }
    }
    console.log(`${label} ${span}s ${verb} ${rise.toFixed(0)}px；途中最長高度停頓 ${longest.toFixed(1)}s；最大速度變化 ${jump.toFixed(1)}px/s（最高速 ${peak.toFixed(1)}）`);
    if (longest > 0.55) fails.add(`${label} 途中高度停頓 ${longest.toFixed(1)}s（t=${at.toFixed(1)}s 起）`);
    if (jump > Math.max(4, peak * 0.25)) fails.add(`${label} t=${jumpAt}s 速度瞬間改變 ${jump.toFixed(1)}px/s（最高速 ${peak.toFixed(1)}px/s）`);
  }
}

/** 改變視窗寬度後，車輪轉過的角度仍要等於位移 ÷ 輪半徑。 */
async function wheelCheck(browser, server, url, fails) {
  for (const [from, to] of [[1280, 390], [390, 1280], [1280, 700]]) {
    const label = `[寬度 ${from}→${to}]`;
    const { context, page, start } = await open(browser, server, url, from);
    await until(start, 1);
    await page.setViewportSize(viewOf(to));
    await sleep(500);
    const result = await page.evaluate(() => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      const car = hero.querySelector('.car');
      const wheels = [...hero.querySelectorAll('.car-wheel')];
      if (!car || !wheels.length) return null;
      const animations = [car, ...wheels].flatMap((el) => el.getAnimations());
      animations.forEach((a) => a.pause());
      const period = Math.max(...car.getAnimations().map((a) => a.effect.getComputedTiming().duration / 1000));
      const sample = (t) => {
        animations.forEach((a) => { a.currentTime = t * 1000; });
        const box = hero.getBoundingClientRect();
        const x = car.getBoundingClientRect().left - box.left;
        return { x, inside: x + car.offsetWidth > 0 && x < box.width, angles: wheels.map((w) => { const m = new DOMMatrix(getComputedStyle(w).transform); return Math.atan2(m.b, m.a); }) };
      };
      const radius = wheels[0].offsetWidth / 2;
      let travel = 0, error = 0, previous = sample(0);
      for (let i = 1; i <= Math.round(period * 60); i += 1) {
        const next = sample(i / 60);
        if (previous.inside && next.inside) {
          const expected = (next.x - previous.x) / radius;
          travel += Math.abs(expected);
          next.angles.forEach((angle, k) => {
            const turned = angle - previous.angles[k] - expected;
            error += Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned))) / wheels.length;
          });
        }
        previous = next;
      }
      return { ratio: travel ? error / travel : null, radius };
    });
    await context.close();
    if (!result || result.ratio === null) { fails.add(`${label} 量不到車輪或車沒有移動`); continue; }
    console.log(`${label} 車輪轉角與位移的誤差 ${(result.ratio * 100).toFixed(1)}%（輪半徑 ${result.radius.toFixed(1)}px）`);
    if (result.ratio > 0.05) fails.add(`${label} 車輪轉速和位移不一致（誤差 ${(result.ratio * 100).toFixed(1)}%）`);
  }
}

/** 日出 sun=0、0.5、1：海平線以下沒有太陽本體、太陽不碰文字與倒數卡。 */
async function sunChecks(browser, server, url, fails) {
  const helper = await browser.newPage();
  for (const width of [320, 340, 390, 700, 1280]) {
    for (const sun of [0, 0.5, 1]) {
      const label = `[日出 ${width} sun=${sun}]`;
      const { context, page } = await open(browser, server, withQuery(url, toneQuery('sunrise', { sun })), width, { fixed: true, time: TIMES.sunrise });
      await toneApplied(page, 'sunrise');
      await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
      const info = await page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        const box = hero.getBoundingClientRect();
        document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; });
        const disc = hero.querySelector('.sun i');
        const sea = [...hero.querySelectorAll('.sea img')].find((img) => img.naturalWidth && img.getBoundingClientRect().width);
        if (!disc || !sea) return { missing: true };
        const canvas = document.createElement('canvas');
        canvas.width = sea.naturalWidth; canvas.height = sea.naturalHeight;
        const g = canvas.getContext('2d');
        g.drawImage(sea, 0, 0);
        const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
        let row = 0;
        for (; row < canvas.height; row += 1) {
          let n = 0;
          for (let x = 0; x < canvas.width; x += 1) if (data[(row * canvas.width + x) * 4 + 3] > 24) n += 1;
          if (n > canvas.width * 0.9) break;
        }
        const s = sea.getBoundingClientRect();
        const horizon = s.top + (row / canvas.height) * s.height - box.top;
        const d = disc.getBoundingClientRect();
        const sunRect = { l: d.left - box.left, r: d.right - box.left, t: d.top - box.top, b: Math.min(d.bottom - box.top, horizon) };
        const texts = [...hero.querySelectorAll('h1, .hero-text p')].flatMap((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return [...range.getClientRects()];
        }).concat([...hero.querySelectorAll('.count-unit')].map((el) => el.getBoundingClientRect()));
        const hit = sunRect.b > sunRect.t && texts.some((r) => sunRect.l < r.right - box.left && r.left - box.left < sunRect.r && sunRect.t < r.bottom - box.top && r.top - box.top < sunRect.b);
        return { horizon, hit };
      });
      if (info.missing) { fails.add(`${label} 找不到 .sun i 或 .sea 圖層`); await context.close(); continue; }
      // 露出海平線的部分實際看得到多少：本體塗成洋紅，比較藏掉岬角、雲、霧前後
      const seen = await sunVisibility(page, helper, info.horizon);
      console.log(`${label} 露出部分可見 ${seen.ratio === null ? '0（本體完全沒露出）' : `${(seen.ratio * 100).toFixed(0)}%`}`);
      if (seen.ratio === null) fails.add(`${label} 太陽本體沒有露出海平線`);
      else if (seen.ratio < 0.9) fails.add(`${label} 太陽露出部分只看得到 ${(seen.ratio * 100).toFixed(0)}%（t=${seen.t}s，需 ≥90%）`);
      // 只藏太陽本體（光暈保留），看畫面哪裡變了
      const hero = page.locator(HERO).first();
      const shown = await hero.screenshot();
      await page.addStyleTag({ content: '.sun i { visibility: hidden !important; }' });
      const hidden = await hero.screenshot();
      const count = await helper.evaluate(async ([a, b, horizon]) => {
        const load = async (data) => {
          const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, img.width, img.height);
        };
        const [p, q] = await Promise.all([load(a), load(b)]);
        let above = 0, below = 0;
        for (let i = 0; i < p.data.length; i += 4) {
          if (Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2])) <= 16) continue;
          if (Math.floor(i / 4 / p.width) >= Math.ceil(horizon * 2) + 1) below += 1; else above += 1;
        }
        return { above, below };
      }, [shown.toString('base64'), hidden.toString('base64'), info.horizon]);
      console.log(`${label} 太陽本體像素：海平線上 ${count.above}、下 ${count.below}；碰到文字／倒數卡：${info.hit ? '是' : '否'}`);
      if (count.below > 4) fails.add(`${label} 海平線以下有太陽本體像素 ${count.below} 個`);
      if (info.hit) fails.add(`${label} 太陽和文字或倒數卡相交`);
      await context.close();
    }
  }
  await helper.close();
}

/** 桌機白天：天空中央與兩側同高度的亮度差。 */
async function skyEvenness(browser, server, url, fails) {
  const { context, page } = await open(browser, server, url, 1280, { fixed: true });
  await page.addStyleTag({ content: '.hero-text, .sun, .clouds, .cloud, .birds, .headland { visibility: hidden !important; }' });
  await page.evaluate(() => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; }));
  const shot = await page.locator(HERO).first().screenshot();
  const helper = await browser.newPage();
  const worst = await helper.evaluate(async (data) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
    g.drawImage(img, 0, 0);
    const luma = (x, y) => {
      const d = g.getImageData(Math.floor(img.width * x) - 4, Math.floor(img.height * y) - 4, 8, 8).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      return sum / 64;
    };
    let max = { diff: 0, y: 0 };
    for (let y = 0.05; y <= 0.55; y += 0.05) {
      const middle = luma(0.5, y);
      for (const x of [0.06, 0.94]) {
        const diff = Math.abs(luma(x, y) - middle);
        if (diff > max.diff) max = { diff, y };
      }
    }
    return max;
  }, shot.toString('base64'));
  console.log(`[天空亮度] 中央與兩側同高度最大差 ${worst.diff.toFixed(1)}／255（高度 ${(worst.y * 100).toFixed(0)}%）`);
  if (worst.diff > 8) fails.add(`[1280] 天空中央與兩側亮度差 ${worst.diff.toFixed(1)}／255（高度 ${(worst.y * 100).toFixed(0)}%）`);
  await helper.close();
  await context.close();
}

const decode = (page) => page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));

/** 太陽塗成洋紅後，統計本體像素：總數、在稜線以下的數量（稜線＝各欄山層最高的不透明像素）。 */
async function discPixels(page, helper) {
  const ridge = await page.evaluate(() => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const box = hero.getBoundingClientRect();
    const top = new Array(Math.ceil(box.width)).fill(Infinity);
    for (const img of hero.querySelectorAll('img')) {
      if (!/ridge-|fields-/.test(img.currentSrc) || !img.naturalWidth || !img.checkVisibility({ opacityProperty: true })) continue;
      const r = img.getBoundingClientRect();
      if (!r.width) continue;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let x = 0; x < top.length; x += 1) {
        const u = (box.left + x + 0.5 - r.left) / r.width;
        if (u < 0 || u >= 1) continue;
        const px = Math.floor(u * canvas.width);
        for (let y = 0; y < canvas.height; y += 1) {
          if (data[(y * canvas.width + px) * 4 + 3] <= 128) continue;
          top[x] = Math.min(top[x], r.top - box.top + (y / canvas.height) * r.height);
          break;
        }
      }
    }
    const disc = hero.querySelector('.sun i')?.getBoundingClientRect();
    return { top: top.map((v) => (v === Infinity ? null : v)), disc: disc && { l: disc.left - box.left, r: disc.right - box.left, t: disc.top - box.top, b: disc.bottom - box.top } };
  });
  const hero = page.locator(HERO).first();
  const marker = await page.addStyleTag({ content: '.sun i { background: #ff00ff !important; box-shadow: none !important; filter: none !important; opacity: 1 !important; }' });
  const shots = [];
  const clouds = '.clouds, .cloud, img[src*="cloud"] { visibility: hidden !important; }';
  for (const css of [clouds, `${clouds} .sun i { visibility: hidden !important; }`]) {
    const style = await page.addStyleTag({ content: css });
    shots.push((await hero.screenshot()).toString('base64'));
    await style.evaluate((el) => el.remove());
  }
  await marker.evaluate((el) => el.remove());
  const count = await helper.evaluate(async ([list, top]) => {
    const [a, b] = await Promise.all(list.map(async (data) => {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height);
    }));
    let total = 0, below = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      if (Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) <= 80) continue;
      total += 1;
      const x = Math.floor((i / 4 % a.width) / 2), y = Math.floor(i / 4 / a.width) / 2;
      if (top[x] !== null && y > top[x] + 1.5) below += 1;
    }
    return { total, below };
  }, [shots, ridge.top]);
  return { ...count, ridge };
}

/** 日落 sun=0／0.5／1 與黃昏：太陽和稜線的關係。 */
async function sunsetChecks(browser, server, url, tones, fails) {
  const helper = await browser.newPage();
  const cases = [...(tones.includes('sunset') ? [0, 0.5, 1].map((sun) => ['sunset', sun]) : []), ...(tones.includes('dusk') ? [['dusk']] : [])];
  for (const width of [320, 390, 700, 1280]) {
    for (const [tone, sun] of cases) {
      const label = `[${TONE_NAMES[tone]} ${width}${sun === undefined ? '' : ` sun=${sun}`}]`;
      const { context, page } = await open(browser, server, withQuery(url, toneQuery(tone, { sun })), width, { fixed: true, time: TIMES[tone] });
      await toneApplied(page, tone);
      await decode(page);
      await page.evaluate(() => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; }));
      const { total, below, ridge } = await discPixels(page, helper);
      console.log(`${label} 太陽本體像素 ${total}、稜線以下 ${below}`);
      if (tone === 'dusk' || sun === 1) {
        if (total > 4) fails.add(`${label} 不該看得到太陽本體，卻有 ${total} 個像素`);
      } else {
        const d = ridge.disc;
        const under = d ? ridge.top.slice(Math.max(0, Math.floor(d.l)), Math.ceil(d.r)).filter((v) => v !== null) : [];
        if (!d || !under.length) fails.add(`${label} 找不到太陽或山層（圖檔名要含 ridge-／fields-）`);
        else {
          const line = Math.min(...under);
          if (total < 8) fails.add(`${label} 看不到太陽本體`);
          if (below > 4) fails.add(`${label} 稜線以下有太陽像素 ${below} 個`);
          if (sun === 0 && d.b > line + 2) fails.add(`${label} 太陽應在山上方，底部卻低於稜線 ${(d.b - line).toFixed(1)}px`);
          if (sun === 0.5 && (d.b < line - 3 || d.t > line)) fails.add(`${label} 太陽應碰到稜線：圓盤 ${d.t.toFixed(0)}～${d.b.toFixed(0)}、稜線 ${line.toFixed(0)}`);
        }
      }
      await context.close();
    }
  }
  await helper.close();
}

/** 火車和路上的車不可同時在畫面內；也要真的看得到火車由右往左。 */
async function trainCheck(browser, server, url, tone, fails) {
  // 圖檔裡車頭朝哪邊記在 manifest
  let faces = 'left';
  try {
    faces = JSON.parse(fs.readFileSync(path.join(server.root, path.dirname(url.split('?')[0]), 'layers-west/manifest.json'), 'utf8')).layers.train.faces || faces;
  } catch { /* 沒有 manifest 就用預設 */ }
  for (const width of [390, 1280]) {
    const label = `[${TONE_NAMES[tone]} ${width}]`;
    const step = await stepper(browser, server, withQuery(url, toneQuery(tone)), tone, { width, scale: 1 });
    let both = 0, first = null, seen = 0, rightward = 0, backward = 0, previous = null, exists = false;
    for (let t = 0; t <= 600; t += 0.25) {
      await step.seek(t);
      const state = await step.page.evaluate(trainBox);
      exists ||= state.exists;
      if (!exists && t > 5) break;
      const train = state.train[0];
      if (train) {
        seen += 1;
        if (previous && train.r - previous.r > 2 && train.l - previous.l > 2) rightward += 1;
        const moved = previous ? train.l - previous.l || train.r - previous.r : 0;
        const headLeft = (faces === 'left') !== train.flip;
        if (Math.abs(moved) > 2 && Math.abs(moved) < 100 && headLeft !== moved < 0) backward += 1;
        if (state.car.length) { both += 1; first ??= t; }
      }
      previous = train || null;
    }
    await step.context.close();
    console.log(`${label} 火車：600 秒內在畫面 ${(seen / 4).toFixed(0)}s，和車同框 ${(both / 4).toFixed(1)}s`);
    if (!seen) fails.add(`${label} 600 秒內沒看到火車`);
    if (both) fails.add(`${label} 火車和車同時在畫面內 ${(both / 4).toFixed(1)}s（第一次 t=${first}s）`);
    if (rightward > 2) fails.add(`${label} 火車不是由右往左`);
    if (backward > 2) fails.add(`${label} 火車車頭方向和行進方向相反（倒著開 ${(backward / 4).toFixed(1)}s）`);
  }
}

/** 海邊與山景同一 frame：跑者腳底、路面高度、車輪接地（都從橫幅底邊量）一致。 */
async function alignCheck(browser, server, url, tones, fails) {
  for (const width of [320, 390, 700, 1280]) {
    const measureScene = async (tone) => {
      const { context, page } = await open(browser, server, trialUrl(url, tone), width, { fixed: true, time: TIMES[tone] || NOON });
      await toneApplied(page, tone);
      await decode(page);
      const result = await page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; });
        const bottom = hero.getBoundingClientRect().bottom;
        const runner = hero.querySelector('.runner').getBoundingClientRect();
        const wheel = hero.querySelector('.car-wheel');
        const w = wheel.getBoundingClientRect();
        // 兩景路面同一張美術：母圖 y=658 是路面上緣；shore 圖從 580 起高 140，road 圖從 640 起高 80
        const road = [...hero.querySelectorAll('img')].find((img) => /(shore|road)-/.test(img.currentSrc) && img.getBoundingClientRect().height && img.checkVisibility({ opacityProperty: true }));
        let surface = null;
        if (road) {
          const r = road.getBoundingClientRect();
          const [from, height] = road.currentSrc.includes('shore-') ? [580, 140] : [640, 80];
          surface = bottom - (r.top + ((658 - from) / height) * r.height);
        }
        return { 跑者腳底: bottom - runner.bottom, 路面高度: surface, 車輪接地: bottom - (w.top + w.height / 2 + wheel.offsetHeight / 2) };
      });
      await context.close();
      return result;
    };
    const sea = await measureScene('day');
    for (const tone of tones) {
      const west = await measureScene(tone);
      const text = Object.keys(sea).map((k) => `${k} ${sea[k]?.toFixed(1)}／${west[k]?.toFixed(1)}`).join('、');
      console.log(`[對齊 ${width} 白天／${TONE_NAMES[tone]}] ${text}`);
      for (const key of Object.keys(sea)) {
        if (sea[key] === null || west[key] === null) fails.add(`[對齊 ${width} ${TONE_NAMES[tone]}] 量不到${key}`);
        else if (Math.abs(sea[key] - west[key]) > 1) fails.add(`[對齊 ${width}] ${TONE_NAMES[tone]}的${key}和白天差 ${Math.abs(sea[key] - west[key]).toFixed(1)}px`);
      }
    }
  }
}

/** 展示模式：順序、跑者連續、淡化約 1.5 秒、沒有空白格、對比、?at= 定格。 */
async function demoChecks(browser, server, url, fails) {
  const seconds = await demoCycle(browser, server, url);
  if (!seconds) { fails.add('[展示] 200 秒內 data-tone 沒有走完一輪（可用 --seconds 指定）'); return; }
  const full = withQuery(url, 'demo=1');
  const helper = await browser.newPage();
  for (const width of [390, 1280]) {
    const label = `[展示 ${width}]`;
    const { context, page, seek, log } = await stepper(browser, server, full, 'demo', { width, scale: 1 });
    const rects = await page.evaluate(() => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      const box = hero.getBoundingClientRect();
      const list = [['標題', 'h1'], ['副標', '.hero-text p:not(.count-label)'], ['標籤', '.count-label'], ['倒數數字', '.count-value'], ['天時分秒', '.count-unit span:not(.count-value)']].flatMap(([name, sel]) => [...hero.querySelectorAll(sel)].flatMap((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()].map((r) => ({ name, x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }));
      }));
      const style = document.createElement('style');
      style.textContent = 'h1, .hero-text p, .count-unit span { color: transparent !important; text-shadow: none !important; }';
      document.head.append(style);
      return list;
    });
    const hero = page.locator(HERO).first();
    const frames = [];
    const worst = new Map();
    const bad = new Set();
    const tones = [];
    let jump = 0, jumpAt = 0, blank = 0, previous = null, split = 0;
    const roads = [];
    // 多走一小段，最後一次換回起點的淡化也看得到
    for (let i = 0; i <= Math.round((seconds + 3) * 10); i += 1) {
      const t = i / 10;
      await seek(t);
      const state = await page.evaluate(() => {
        const el = document.querySelector('.hero:not(.mini-hero)');
        const box = el.getBoundingClientRect();
        const runners = [...el.querySelectorAll('.runner')].filter((r) => r.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map((r) => r.getBoundingClientRect().left - box.left);
        const broken = [...el.querySelectorAll('img')].filter((img) => img.checkVisibility({ opacityProperty: true }) && !(img.complete && img.naturalWidth)).length;
        return { tone: el.dataset.tone || 'day', runners, broken, width: box.width };
      });
      if (tones[tones.length - 1]?.tone !== state.tone) tones.push({ tone: state.tone, t });
      if (i % 10 === 0) for (const item of await page.evaluate(findBadAnimations)) bad.add(item);
      if (i % 50 === 0) for (const item of await page.evaluate(findDeadAnimations)) bad.add(item);
      const [x] = state.runners;
      if (state.runners.some((v) => Math.abs(v - x) > 1)) split += 1;
      // 0.1 秒內移動超過 12px 就不是跑步（出畫面後繞回左邊除外）
      if (previous !== null && x !== undefined && previous > -20 && previous < state.width - 20 && Math.abs(x - previous) > jump) { jump = Math.abs(x - previous); jumpAt = t; }
      if (previous !== null && x === undefined && previous > 0 && previous < state.width - 40) bad.add(`跑者在 t=${t}s 消失（x=${previous.toFixed(0)}）`);
      previous = x ?? null;
      const movers = await page.addStyleTag({ content: HIDE_MOVERS });
      roads.push({ t, road: await roadPatches(helper, await hero.screenshot()) });
      await movers.evaluate((el) => el.remove());
      const shot = (await hero.screenshot()).toString('base64');
      const info = await helper.evaluate(async ([data, list]) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
        g.drawImage(img, 0, 0);
        const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        const lums = list.map((r) => {
          const d = g.getImageData(Math.floor(r.x), Math.floor(r.y), Math.ceil(r.w), Math.ceil(r.h)).data;
          let max = 0;
          for (let i = 0; i < d.length; i += 4) max = Math.max(max, 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]));
          return max;
        });
        // 下三分之一若幾乎只有一個顏色，就是空白格
        const low = g.getImageData(0, Math.floor(img.height * 0.67), img.width, Math.floor(img.height * 0.3)).data;
        const colors = new Map();
        for (let i = 0; i < low.length; i += 16) { const key = `${low[i] >> 3},${low[i + 1] >> 3},${low[i + 2] >> 3}`; colors.set(key, (colors.get(key) || 0) + 1); }
        const flat = Math.max(...colors.values()) / (low.length / 16);
        // 天空取樣：三塊小區域的中位數
        const sky = [0.03, 0.5, 0.97].flatMap((u) => {
          const d = g.getImageData(Math.floor(img.width * u) - 4, 4, 8, 8).data;
          return [0, 1, 2].map((c) => [...Array(64).keys()].map((k) => d[k * 4 + c]).sort((a, b) => a - b)[32]);
        });
        return { lums, flat, sky };
      }, [shot, rects]);
      if (info.flat > 0.97 || state.broken) blank += 1;
      frames.push({ t, sky: info.sky });
      info.lums.forEach((l, k) => {
        const ratio = 1.05 / (l + 0.05);
        const name = rects[k].name;
        if (!worst.has(name) || ratio < worst.get(name).ratio) worst.set(name, { ratio, t });
      });
    }
    const road = worstJump(roads);
    console.log(`${label} 播放中路面亮度最突出的一步 ${road.d.toFixed(1)}，比前後多 ${road.excess.toFixed(1)}`);
    if (road.bad) fails.add(`${label} 播放中路面亮度突跳 ${road.d.toFixed(1)}：t=${road.t.toFixed(1)}→${(road.t + 0.1).toFixed(1)} 由 ${road.a.toFixed(1)} 變 ${road.b.toFixed(1)}`);
    const order = tones.slice(0, DEMO_ORDER.length).map((x) => x.tone);
    console.log(`${label} 一輪 ${seconds}s，順序 ${tones.map((x) => `${x.tone}@${x.t}`).join(' → ')}`);
    if (order.join() !== DEMO_ORDER.join()) fails.add(`${label} 時段順序是 ${order.join('→')}，應為 ${DEMO_ORDER.join('→')}`);
    for (const change of tones.slice(1)) {
      const window_ = frames.filter((f) => f.t >= change.t - 2.5 && f.t <= change.t + 2.5);
      const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
      const a = window_[0].sky, b = window_[window_.length - 1].sky;
      const total = distance(a, b);
      if (total < 30) { console.log(`${label} 換到 ${change.tone}：天空顏色差太小，量不出淡化時間`); continue; }
      const from = window_.find((f) => distance(f.sky, a) > total * 0.05);
      const to = window_.find((f) => distance(f.sky, b) < total * 0.05 && (!from || f.t > from.t - 0.1));
      const length = from && to ? to.t - from.t + 0.1 : NaN;
      console.log(`${label} 換到 ${change.tone}：淡化約 ${length.toFixed(1)}s`);
      if (!(length >= 0.9 && length <= 1.9)) fails.add(`${label} 換到 ${change.tone} 的淡化 ${length.toFixed(1)}s（應約 1.5s）`);
    }
    if (jump > 12) fails.add(`${label} 跑者位置不連續：t=${jumpAt}s 跳了 ${jump.toFixed(0)}px`);
    if (split) fails.add(`${label} 換場時兩個跑者位置不一致（${split} 格）`);
    if (blank) fails.add(`${label} 有 ${blank} 格空白或缺圖`);
    console.log(`[對比 ${label}] ${[...worst].map(([n, w]) => `${n} ${w.ratio.toFixed(2)}:1（t=${w.t}s）`).join('、')}`);
    for (const [name, w] of worst) if (w.ratio < 4.5) fails.add(`對比不足 ${label} ${name} 最低 ${w.ratio.toFixed(2)}:1（t=${w.t}s）`);
    bad.forEach((item) => fails.add(`${label} 動畫：${item}`));
    await Promise.all(log.pending);
    log.errors.forEach((e) => fails.add(`${label} 主控台錯誤：${e}`));
    log.missing.forEach((e) => fails.add(`${label} 資源錯誤：${e}`));
    log.external.forEach((e) => fails.add(`${label} 外部請求：${e}`));
    await context.close();

    // ?at= 定格：同一網址兩次要一樣，時段要和實際播放一致
    for (const change of tones.slice(0, DEMO_ORDER.length)) {
      const at = change.t + 3;
      const shots = [];
      let tone;
      for (let k = 0; k < 2; k += 1) {
        const x = await open(browser, server, withQuery(full, `at=${at}`), width, { fixed: true });
        await decode(x.page);
        await sleep(k ? 900 : 300);
        tone = await x.page.locator(HERO).first().getAttribute('data-tone') || 'day';
        shots.push(await x.page.locator(HERO).first().screenshot());
        await x.context.close();
      }
      if (tone !== change.tone) fails.add(`${label} ?at=${at} 是 ${tone}，播放到那一秒是 ${change.tone}`);
      if (await diffRatio(helper, shots[0], shots[1]) > 0.001) fails.add(`${label} ?at=${at} 沒有定格`);
    }

    // 分頁隱藏與減少動態效果
    const live = await open(browser, server, full, width);
    await until(live.start, 1);
    const local = new Set();
    await visibility(live.page, width, local);
    await live.context.close();
    const calm = await open(browser, server, full, width, { reducedMotion: 'reduce' });
    await until(calm.start, 3);
    const running = await calm.page.evaluate((allowed) => document.getAnimations()
      .filter((a) => a.playState === 'running' && a.effect.getComputedTiming().activeDuration > 2000 && !(a.effect.target.matches(allowed) && !a.effect.pseudoElement))
      .map((a) => `${a.effect.target.getAttribute('class') || a.effect.target.tagName} 的 ${a.animationName || a.transitionProperty || 'WAAPI'}`), CALM);
    running.forEach((r) => local.add(`減少動態效果時仍在播放：${r}`));
    await runnerFrames(calm.page, width, local, '（展示・減少動態）');
    await calm.context.close();
    local.forEach((e) => fails.add(`${label} ${e}`));
  }
  await demoFrozenChecks(browser, server, url, fails);
  await demoNarrowContrast(browser, server, url, seconds, fails);
  await helper.close();
}

/**
 * 夜晚月亮。期望值只依 docs/js/sky.js、moon.js 算（不看試做頁的程式）。
 * 規格是「升高後移出畫面」：升落進度約 0.9 開始移出右上角，0.97 後沒有月亮與月光帶。
 */
async function moonChecks(browser, server, url, fails) {
  const repo = await serve(REPO);
  const context = await browser.newContext();
  await context.route((u) => u.protocol.startsWith('http') && u.hostname !== '127.0.0.1', (route) => route.abort());
  const calc = await context.newPage();
  await calc.goto(`${repo.origin}/docs/info.html`);
  const expected = (iso, phase) => calc.evaluate(async ([when, given]) => {
    const { skyAt } = await import('/docs/js/sky.js');
    const { moonPhase } = await import('/docs/js/moon.js');
    const date = new Date(when);
    const value = given ?? moonPhase(date);
    const sky = skyAt(date, value);
    const up = sky.body === 'moon';
    return { phase: value, up, progress: up ? (sky.x - 10) / 80 : null, lit: (1 - Math.cos(2 * Math.PI * value)) / 2 };
  }, [iso, phase]);
  const at = (value) => { // value 是 18–30 的台灣時間
    const day = value < 24 ? 2 : 3;
    const minutes = Math.round((value % 24) * 60);
    return `2027-01-0${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00+08:00`;
  };
  const clock = (value) => `${String(Math.floor(value % 24)).padStart(2, '0')}:${String(Math.round((value % 1) * 60)).padStart(2, '0')}`;
  const cases = [];
  for (const moon of [0, 0.02, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
    for (const hour of ['19', '22', '23:30', '25', '28', '29:30']) {
      const [h, m = 0] = hour.split(':').map(Number);
      cases.push({ iso: at(h + m / 60), phase: moon, query: `moon=${moon}&hour=${hour}` });
    }
  }
  // 邊界：升起前、半空、移出前、移出後、落下後
  for (const moon of [0.5, 0.55, 0.6, 0.7]) {
    const rise = (6 + moon * 24) % 24;
    for (const progress of [-0.05, 0.5, 0.86, 0.985, 1.05]) {
      let hour = rise + progress * 12;
      while (hour < 18) hour += 24;
      while (hour >= 30) hour -= 24;
      if (hour < 18) continue;
      const value = Math.round(hour * 60) / 60;
      cases.push({ iso: at(value), phase: moon, query: `moon=${moon}&hour=${clock(value)}` });
    }
  }
  // 只給月相：頁面要自己挑看得清楚的時間
  for (const moon of [0.1, 0.25, 0.4, 0.5, 0.75, 0.9]) cases.push({ iso: at(21), phase: moon, query: `moon=${moon}`, mustShow: true });
  cases.push({ iso: at(21), phase: 0, query: 'moon=0' });
  // 不給參數：照現在的日期時間
  for (const iso of ['2027-01-02T19:00', '2027-01-08T21:00', '2027-01-15T21:00', '2027-01-16T02:00', '2027-01-22T19:00', '2027-01-29T02:00', '2027-02-02T05:00', '2027-02-12T23:30', '2027-04-10T20:00']) {
    cases.push({ iso: `${iso}:00+08:00`, query: '', phase: null });
  }
  const tally = [];
  await Promise.all([390, 1280].map(async (width) => {
    const helper = await browser.newPage();
    const count = { 應可見: 0, 應不可見: 0, 不判定: 0 };
    for (const item of cases) {
      const want = await expected(item.iso, item.phase);
      let should = null; // true 應可見、false 應不可見、null 不判定
      if (item.mustShow) should = true;
      else if (want.lit < 0.02 || !want.up || want.progress > 0.975) should = false;
      else if (want.progress >= 0.1 && want.progress <= 0.88 && want.lit >= 0.09) should = true;
      count[should === null ? '不判定' : should ? '應可見' : '應不可見'] += 1;
      const why = want.lit < 0.02 ? '新月' : !want.up ? '未升起或已落下' : `升落進度 ${want.progress.toFixed(2)}`;
      const label = `[月亮 ${width} ${item.query || item.iso.slice(0, 16)}]`;
      const x = await open(browser, server, withQuery(url, ['tone=night', item.query].filter(Boolean).join('&')), width, { fixed: true, time: new Date(item.iso) });
      await toneApplied(x.page, 'night');
      await decode(x.page);
      await sleep(100);
      const horizon = await x.page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; });
        const sea = [...hero.querySelectorAll('.sea img')].find((img) => img.naturalWidth && img.getBoundingClientRect().width);
        return sea ? sea.getBoundingClientRect().top - hero.getBoundingClientRect().top : null;
      });
      // 月光帶：海面上的倒影
      const band = await x.page.evaluate(() => [...document.querySelectorAll('.hero:not(.mini-hero) .path, .hero:not(.mini-hero) .sunglint, .hero:not(.mini-hero) .gold')]
        .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && Number(getComputedStyle(el).opacity) > 0.02).map((el) => el.getAttribute('class')));
      const hero = x.page.locator(HERO).first();
      await x.page.addStyleTag({ content: '.moon-lit { fill: #ff00ff !important; opacity: 1 !important; fill-opacity: 1 !important; } .moon { filter: none !important; } .moon-dark { visibility: hidden !important; } .headland, .clouds, .cloud, .mist { visibility: hidden !important; }' });
      const shown = (await hero.screenshot()).toString('base64');
      const hide = await x.page.addStyleTag({ content: '.moon { visibility: hidden !important; }' });
      const hidden = (await hero.screenshot()).toString('base64');
      await hide.evaluate((el) => el.remove());
      const pixels = await helper.evaluate(async ([a, b, limit]) => {
        const load = async (data) => {
          const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, img.width, img.height);
        };
        const [p, q] = await Promise.all([load(a), load(b)]);
        let total = 0, below = 0;
        for (let i = 0; i < p.data.length; i += 4) {
          if (Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2])) <= 60) continue;
          total += 1;
          if (limit !== null && Math.floor(i / 4 / p.width) > limit * 2 + 3) below += 1;
        }
        return { total, below };
      }, [shown, hidden, horizon]);
      const seen = pixels.total > 3;
      if (horizon === null) fails.add(`${label} 找不到海面，量不出海平線`);
      if (should === true && !seen) fails.add(`${label} 應該看得到月亮卻沒有（${why}、月相 ${want.phase.toFixed(2)}）`);
      if (should === false && seen) fails.add(`${label} 不該有月亮卻看得到（${why}、月相 ${want.phase.toFixed(2)}，${pixels.total} 像素）`);
      if (should === false && band.length) fails.add(`${label} 不該有月光帶卻看得到：${band.join('、')}（${why}）`);
      if (pixels.below > 4) fails.add(`${label} 海平線以下有月亮像素 ${pixels.below} 個`);
      await x.context.close();
    }
    tally.push(`${width}px ${cases.length} 組（應可見 ${count.應可見}、應不可見 ${count.應不可見}、不判定 ${count.不判定}）`);
    await helper.close();
  }));
  console.log(`[月亮] ${tally.join('；')}`);
  await context.close();
  await repo.close();
}

/** 月亮（夜晚）與太陽（日落）不可碰到標題、副標、標籤的文字。 */
async function textOverlapChecks(browser, server, url, tones, fails) {
  const cases = [];
  if (tones.includes('night')) {
    cases.push(['night', 'moon=0.5&hour=23:10']);
    for (let hour = 18.5; hour <= 29; hour += 0.5) cases.push(['night', `moon=0.5&hour=${Math.floor(hour % 24)}:${hour % 1 ? '30' : '00'}`]);
    for (const moon of [0.1, 0.25, 0.4, 0.5, 0.75, 0.9]) cases.push(['night', `moon=${moon}`]);
  }
  if (tones.includes('sunset')) for (const sun of [0, 0.25, 0.5, 0.75]) cases.push(['sunset', `sun=${sun}`]);
  let hits = 0;
  await Promise.all([320, 329, 344, 390, 591, 700, 1280].map(async (width) => {
    for (const [tone, query] of cases) {
      const { context, page } = await open(browser, server, withQuery(url, `tone=${tone}&${query}`), width, { fixed: true, time: TIMES[tone] });
      await toneApplied(page, tone);
      await decode(page);
      const found = await page.evaluate((selector) => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; });
        const el = hero.querySelector(selector);
        if (!el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
        const shape = el.getBoundingClientRect();
        if (!shape.width || !shape.height) return [];
        const disc = (el.closest('.moon') || el).getBoundingClientRect();
        const cx = disc.left + disc.width / 2, cy = disc.top + disc.height / 2;
        const radius = (disc.width / 2) * (el.closest('.moon') ? 100 / 104 : 1);
        return [['標題', 'h1'], ['副標', '.hero-text p:not(.count-label)'], ['標籤', '.count-label']].flatMap(([name, sel]) => {
          const text = hero.querySelector(sel);
          if (!text) return [];
          const range = document.createRange();
          range.selectNodeContents(text);
          return [...range.getClientRects()].filter((r) => {
            const top = r.top + r.height * 0.15, bottom = r.bottom - r.height * 0.15; // 行框上下留白不算字
            const boxHit = shape.left < r.right && r.left < shape.right && shape.top < bottom && top < shape.bottom;
            return boxHit && Math.hypot(cx - Math.max(r.left, Math.min(cx, r.right)), cy - Math.max(top, Math.min(cy, bottom))) < radius;
          }).map(() => name);
        });
      }, tone === 'night' ? '.moon-lit' : '.sun i');
      if (found.length) {
        hits += 1;
        fails.add(`[${TONE_NAMES[tone]} ${width} ${query}] ${tone === 'night' ? '月亮' : '太陽'}碰到文字：${[...new Set(found)].join('、')}`);
      }
      await context.close();
    }
  }));
  console.log(`[文字重疊] ${cases.length} 組 × 7 種寬度，碰到 ${hits} 組`);
}

/** 車停靠時車燈光束不可中途熄滅（黃昏、夜晚）。取樣方式同頁面的 ?frame=。 */
async function beamCheck(browser, server, url, tone, fails) {
  for (const width of [390, 1280]) {
    const label = `[${TONE_NAMES[tone]} ${width}]`;
    const { context, page } = await open(browser, server, withQuery(url, toneQuery(tone)), width, { fixed: true, time: TIMES[tone] });
    await toneApplied(page, tone);
    const result = await page.evaluate(() => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      const car = hero.querySelector('.car');
      const beam = car?.querySelector('.beam');
      if (!beam) return null;
      const animations = document.getAnimations();
      animations.forEach((a) => a.pause());
      const at = (t) => {
        animations.forEach((a) => { a.currentTime = t * 1000; });
        return car.getBoundingClientRect().left - hero.getBoundingClientRect().left;
      };
      const alpha = () => {
        let value = 1;
        for (let node = beam; node && node !== hero; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.visibility === 'hidden') return 0;
          value *= Number(style.opacity);
        }
        return value;
      };
      // 停靠與剛起步時車都整台在畫面裡：光束亮過之後，離開畫面前不可熄滅
      let stopped = 0, lit = false;
      const dark = [];
      for (let k = 0; k <= 2400; k += 1) {
        const t = k / 10;
        const next = at(t + 0.05);
        const x = at(t);
        if (x + car.offsetWidth <= 0 || x >= hero.clientWidth) lit = false;
        if (x < 0 || x + car.offsetWidth > hero.clientWidth) continue;
        if (Math.abs(next - x) <= 0.05) stopped += 1;
        const value = alpha();
        if (value >= 0.9) lit = true;
        else if (value < 0.5 && lit) dark.push(t);
      }
      return { stopped, dark: dark.length, first: dark[0] };
    });
    await context.close();
    if (!result) { fails.add(`${label} 找不到車燈光束 .car .beam`); continue; }
    console.log(`${label} 車停靠取樣 ${result.stopped} 格，光束熄滅 ${result.dark} 格`);
    if (!result.stopped) fails.add(`${label} 240 秒內沒看到車停靠`);
    if (result.dark) fails.add(`${label} 車停靠／起步時車燈光束中途熄滅 ${(result.dark / 10).toFixed(1)}s（第一次 ?frame=${result.first}）`);
  }
}

// 路面亮度取樣：母圖 y=580～720 切成 3 列 × 8 欄
const ROAD_ROWS = [[580, 640], [640, 660], [660, 720]];
// 突跳＝同一塊每 0.1 秒的亮度（0～255）變化超過 ROAD_JUMP，而且比前後兩步都多出 ROAD_EXCESS。
// 正常淡化每步很平均（亮暗差大的換場約 6～7），只看絕對值會誤判；審查缺陷是單步 17 以上
const ROAD_JUMP = 8;
const ROAD_EXCESS = 5;
const HIDE_MOVERS = '.car, .runner, .train { visibility: hidden !important; }'; // 人車與火車移動會干擾取樣
const roadPatches = (helper, png) => helper.evaluate(async ([data, rows]) => {
  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
  const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
  g.drawImage(img, 0, 0);
  return rows.flatMap(([from, to]) => {
    const top = Math.floor((img.height * from) / 720), height = Math.max(1, Math.floor((img.height * (to - from)) / 720));
    return [...Array(8).keys()].map((k) => {
      const d = g.getImageData(Math.floor((img.width * k) / 8), top, Math.floor(img.width / 8), height).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      return sum / (d.length / 4);
    });
  });
}, [png.toString('base64'), ROAD_ROWS]);
/** 找出超出前後步伐最多的那一步；bad 表示達到突跳門檻。 */
const worstJump = (frames) => {
  const near = (i) => i >= 0 && i + 1 < frames.length && frames[i + 1].t - frames[i].t <= 0.15;
  let worst = { d: 0, excess: -Infinity, bad: false };
  for (let i = 0; i + 1 < frames.length; i += 1) {
    // 前後兩步都量得到才判定：取樣窗邊缺一步時，正常淡化的斜率會被當成突跳
    if (!near(i - 1) || !near(i) || !near(i + 1)) continue;
    frames[i].road.forEach((from, k) => {
      const step = (j) => Math.abs(frames[j + 1].road[k] - frames[j].road[k]);
      const d = step(i);
      const excess = d - Math.max(step(i - 1), step(i + 1));
      const bad = d > ROAD_JUMP && excess > ROAD_EXCESS;
      if (bad > worst.bad || (bad === worst.bad && excess > worst.excess)) worst = { d, excess, bad, t: frames[i].t, a: from, b: frames[i + 1].road[k] };
    });
  }
  return worst;
};
const jumpText = (w) => `at=${w.t.toFixed(1)}→${(w.t + 0.1).toFixed(1)} 由 ${w.a.toFixed(1)} 變 ${w.b.toFixed(1)}`;

// 展示模式窄寬的文字對比：手機換行與雲的位置和 390 不同
const NARROW = [320, 330, 344, 359];

/**
 * 窄寬展示模式：整輪每 0.5 秒取一格（每段含淡入中段），分 ?at= 定格與逐格播放兩條路徑，
 * 白字（標題、副標、標籤、倒數）各行背後最亮像素要 ≥4.5:1。
 */
async function demoNarrowContrast(browser, server, url, seconds, fails) {
  const full = withQuery(url, 'demo=1');
  const times = [...Array(Math.ceil((seconds + 2) * 2)).keys()].map((k) => k / 2);
  const prepare = () => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const box = hero.getBoundingClientRect();
    const list = [['標題', 'h1'], ['副標', '.hero-text p:not(.count-label)'], ['標籤', '.count-label'], ['倒數數字', '.count-value'], ['天時分秒', '.count-unit span:not(.count-value)']].flatMap(([name, sel]) => [...hero.querySelectorAll(sel)].flatMap((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].map((r, line) => ({ name: name === '副標' || name === '標籤' ? `${name}第 ${line + 1} 行` : name, x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }));
    }));
    const style = document.createElement('style');
    style.textContent = 'h1, .hero-text p, .count-unit span { color: transparent !important; text-shadow: none !important; }';
    document.head.append(style);
    return list;
  };
  await Promise.all(NARROW.map(async (width) => {
    const helper = await browser.newPage();
    const worst = new Map();
    const measure = async (png, rects, t, how) => {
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
      }, [png.toString('base64'), rects]);
      lums.forEach((l, i) => {
        const ratio = 1.05 / (l + 0.05);
        const key = `${how} ${rects[i].name}`;
        if (!worst.has(key) || ratio < worst.get(key).ratio) worst.set(key, { ratio, t });
      });
    };
    for (const t of times) {
      const x = await open(browser, server, withQuery(full, `at=${t}`), width, { fixed: true });
      await decode(x.page);
      await sleep(100);
      const rects = await x.page.evaluate(prepare);
      await measure(await x.page.locator(HERO).first().screenshot(), rects, t, '定格');
      await x.context.close();
    }
    const step = await stepper(browser, server, full, 'demo', { width });
    const rects = await step.page.evaluate(prepare);
    for (let k = 0; k <= times[times.length - 1] * 10; k += 1) {
      await step.seek(k / 10); // 淡入要逐格推進，才和實際播放一致
      if (k % 5 === 0) await measure(await step.page.locator(HERO).first().screenshot(), rects, k / 10, '播放');
    }
    await step.context.close();
    const low = [...worst].reduce((a, b) => (b[1].ratio < a[1].ratio ? b : a));
    console.log(`[對比 展示 ${width}] ${times.length} 個時間點，最低 ${low[0]} ${low[1].ratio.toFixed(2)}:1（at=${low[1].t}）`);
    for (const [key, w] of worst) if (w.ratio < 4.5) fails.add(`對比不足 [展示 ${width}] ${key} 最低 ${w.ratio.toFixed(2)}:1（at=${w.t}）`);
    await helper.close();
  }));
}

/** ?at= 定格畫面在每個換場前後，路面亮度不可突跳；at=Infinity 仍要有風景。 */
async function demoFrozenChecks(browser, server, url, fails) {
  const full = withQuery(url, 'demo=1');
  const helper = await browser.newPage();
  for (const width of [390, 1280]) {
    const label = `[展示 ${width}]`;
    // 用固定的換場時間（不用播放時量到的，那會隨載入快慢前移約 1 秒），每次取前 1 秒到後 2 秒
    const times = CHANGES.flatMap((c) => span(c.at - 1, c.at + 2, 0.1));
    const frames = new Array(times.length);
    let next = 0;
    await Promise.all([0, 1, 2].map(async () => {
      while (next < times.length) {
        const i = next;
        next += 1;
        const x = await open(browser, server, withQuery(full, `at=${times[i]}`), width, { fixed: true, scale: 1 });
        await x.page.addStyleTag({ content: HIDE_MOVERS });
        await decode(x.page);
        await sleep(150);
        frames[i] = { t: times[i], road: await roadPatches(helper, await x.page.locator(HERO).first().screenshot()) };
        await x.context.close();
      }
    }));
    const worst = worstJump(frames);
    console.log(`${label} ?at= 定格路面亮度每 0.1s 最突出的一步 ${worst.d.toFixed(1)}，比前後多 ${worst.excess.toFixed(1)}（${worst.d ? jumpText(worst) : ''}）`);
    if (worst.bad) fails.add(`${label} ?at= 定格路面亮度突跳 ${worst.d.toFixed(1)}：${jumpText(worst)}`);

    for (const value of ['Infinity', '1e999']) {
      const x = await open(browser, server, withQuery(full, `at=${value}`), width, { fixed: true });
      await decode(x.page);
      await sleep(500);
      const state = await x.page.evaluate(() => {
        const hero = document.querySelector('.hero:not(.mini-hero)');
        const layers = [...hero.querySelectorAll('.scene:not([hidden]) img')].filter((img) => img.naturalWidth && img.getBoundingClientRect().width
          && img.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
        return { layers: layers.length, sky: [...hero.querySelectorAll('.sky')].some((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) };
      });
      if (state.layers < 3 || !state.sky) fails.add(`${label} ?demo=1&at=${value} 沒有風景（看得到的圖層 ${state.layers} 張）`);
      x.log.errors.forEach((e) => fails.add(`${label} ?at=${value} 主控台錯誤：${e}`));
      await x.context.close();
    }
  }
  await helper.close();
}

// ---- 太陽路徑、反光、換場、人物明度 ----
// 與頁面的命名約定：日盤是 `.sun i`（每一顆日盤都要是它）、光暈是 `.sun::before`、反光是 .gold／.sunglint／.glint、
// 倒數卡 .count-unit、跑者 .runner > svg、車身 img.car-body、路面圖檔名含 shore-／road-。展示模式每段 9 秒。

const PHONE_WIDTHS = [320, 360, 390, 429, 430];
const PATH_WIDTHS = [...PHONE_WIDTHS, 700, 1280];
const REFLECTIONS = '.gold, .sunglint, .glint';
// 日出手機：sun=0／0.5／1 的日盤中心 x（橫幅寬 %）
const RISE_X = [62, 66, 70];
// 「約」的容許值（百分點）：390 是主要規格收 2（7px）；其他手機 3；320 文字與卡片最擠收 5
const riseTolerance = (width) => (width === 390 ? 2 : width === 320 ? 5 : 3);
// 山口「約 2/3」：容許 5 個百分點（390 約 18px），320 收 7
const PASS_X = 200 / 3;
const passTolerance = (width) => (width === 320 ? 7 : 5);
const CARD_GAP = 8;
// 反光元素外框中心與日盤中心：3px 或橫幅寬 1%（兩者同一個 CSS 變數定位，差異只來自取整）
const reflectLimit = (w) => Math.max(3, w * 0.01);
// 反光像素重心：碎光圖案本身左右不對稱，收 8px 或橫幅寬 4%
const glintLimit = (w) => Math.max(8, w * 0.04);

/** 頁面內：看得到的日盤、倒數卡與文字的距離、反光元素中心。座標以橫幅左上角為原點。 */
function sunLayout() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const box = hero.getBoundingClientRect();
  const shown = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const disc = [...hero.querySelectorAll('.sun i')].find((el) => shown(el) && el.getBoundingClientRect().width);
  if (!disc) return null;
  const d = disc.getBoundingClientRect();
  const x = d.left + d.width / 2, y = d.top + d.height / 2, r = d.width / 2;
  const gap = (q, inset = 0) => Math.hypot(x - Math.max(q.left, Math.min(x, q.right)), y - Math.max(q.top + q.height * inset, Math.min(y, q.bottom - q.height * inset))) - r;
  const cards = Math.min(...[...hero.querySelectorAll('.count-unit')].map((el) => gap(el.getBoundingClientRect())));
  const text = Math.min(...[...hero.querySelectorAll('h1, .hero-text p')].flatMap((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].map((q) => gap(q, 0.15)); // 行框上下留白不算字
  }));
  const reflections = [...hero.querySelectorAll('.gold, .sunglint, .glint')]
    .filter((el) => shown(el) && el.getBoundingClientRect().width && Number(getComputedStyle(el).opacity) > 0.02)
    .map((el) => { const q = el.getBoundingClientRect(); return { name: el.getAttribute('class'), x: q.left + q.width / 2 - box.left }; });
  return { x: x - box.left, y: y - box.top, r, width: box.width, cards, text, reflections };
}

const initHelper = async (browser) => {
  const helper = await browser.newPage();
  await helper.evaluate(() => {
    window.load = async (data) => {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const g = new OffscreenCanvas(img.width, img.height).getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height);
    };
    window.delta = (p, q, i) => Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
  });
  return helper;
};
const shotWith = async (page, css) => {
  const style = css ? await page.addStyleTag({ content: css }) : null;
  const png = (await page.locator(HERO).first().screenshot()).toString('base64');
  await style?.evaluate((el) => el.remove());
  return png;
};

/** 反光：藏掉前後的差異像素，回傳加權重心與碰到左右邊緣的像素數。 */
async function reflectionPixels(page, helper) {
  // 單獨渲染反光層（和全部藏起來比），避免藏掉混色圖層時其他圖層的重新合成雜訊
  const alone = '.hero * { visibility: hidden !important; }';
  const only = `${alone} .hero :is(.gold, .gold *, .sunglint, .sunglint *, .glint) { visibility: visible !important; }`;
  const shots = [await shotWith(page, only), await shotWith(page, alone)];
  return helper.evaluate(async ([a, b]) => {
    const [p, q] = await Promise.all([load(a), load(b)]);
    let n = 0, sum = 0, weight = 0, edge = 0;
    for (let i = 0; i < p.data.length; i += 4) {
      const d = delta(p, q, i);
      if (d <= 8) continue;
      const x = (i / 4) % p.width;
      n += 1; sum += (x + 0.5) * d; weight += d;
      if (x < 2 || x >= p.width - 2) edge += 1;
    }
    return { n, x: weight ? sum / weight / 2 : null, edge: edge };
  }, shots);
}

/** 光暈（含本體外緣的 box-shadow）有多少明顯像素進到倒數卡外擴 8px 的範圍。 */
async function haloOnCards(page, helper) {
  const cards = await page.evaluate(() => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const box = hero.getBoundingClientRect();
    return [...hero.querySelectorAll('.count-unit')].map((el) => { const r = el.getBoundingClientRect(); return [r.left - box.left - 8, r.top - box.top - 8, r.right - box.left + 8, r.bottom - box.top + 8]; });
  });
  const shots = [await shotWith(page), await shotWith(page, '.sun::before { visibility: hidden !important; } .sun i { box-shadow: none !important; }')];
  return helper.evaluate(async ([a, b, list]) => {
    const [p, q] = await Promise.all([load(a), load(b)]);
    let n = 0;
    for (let i = 0; i < p.data.length; i += 4) {
      // 差 12／255 以上才算看得出光暈
      if (delta(p, q, i) <= 12) continue;
      const x = ((i / 4) % p.width) / 2, y = Math.floor(i / 4 / p.width) / 2;
      if (list.some(([l, t, r, bt]) => x >= l && x < r && y >= t && y < bt)) n += 1;
    }
    return n;
  }, [...shots, cards]);
}

/** 一串位置（sun 由 0 到 1 等距）的連續性。回傳問題清單。 */
function pathProblems(points, tone, width, viewport) {
  const bad = [];
  const n = points.length - 1;
  const sign = tone === 'sunrise' ? 1 : -1; // 日出往上、日落往下
  const dx = points.slice(1).map((p, i) => p.x - points[i].x);
  const up = points.slice(1).map((p, i) => sign * (points[i].y - p.y));
  const totalX = points[n].x - points[0].x;
  const totalY = up.reduce((a, b) => a + b, 0);
  const at = (i) => `sun=${(i / n).toFixed(2)}→${((i + 1) / n).toFixed(2)}`;
  const worst = (list, test) => list.map((v, i) => ({ v, i })).filter(({ v }) => test(v)).sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];
  // 單步上限：平均步幅的 2.5 倍（淺弧兩端快慢不同），另給 3–4px 底限吸收取整
  const jumpY = worst(up, (v) => Math.abs(v) > Math.max(4, (Math.abs(totalY) / n) * 2.5));
  if (jumpY) bad.push(`垂直跳位 ${Math.abs(jumpY.v).toFixed(1)}px（${at(jumpY.i)}，平均每步 ${(totalY / n).toFixed(1)}px）`);
  const jumpX = worst(dx, (v) => Math.abs(v) > (tone === 'sunset' ? 3 : Math.max(3, (Math.abs(totalX) / n) * 2.5)));
  if (jumpX) bad.push(`水平跳位 ${Math.abs(jumpX.v).toFixed(1)}px（${at(jumpX.i)}）`);
  const back = worst(up, (v) => v < -0.3);
  if (back) bad.push(`垂直方向反向 ${(-back.v).toFixed(1)}px（${at(back.i)}）`);
  const turn = tone === 'sunrise' ? worst(dx, (v) => v < -0.3) : worst(dx, (v) => v * (Math.sign(totalX) || 1) < -0.3);
  if (turn) bad.push(`水平方向反向 ${Math.abs(turn.v).toFixed(1)}px（${at(turn.i)}）`);
  if (tone === 'sunrise' && PHONE_WIDTHS.includes(viewport)) {
    // 淺弧：全程都在往右走（每步至少平均的四分之一），不是先橫移再直升
    const stall = totalX > 0 ? dx.findIndex((v) => v < (totalX / n) * 0.25) : 0;
    if (stall >= 0) bad.push(`不是連續淺弧：${at(stall)} 水平只走 ${dx[stall].toFixed(2)}px（全程 ${totalX.toFixed(0)}px）`);
  }
  if (viewport === 1280 && tone === 'sunrise' && !(totalX >= 8 && totalX <= totalY)) bad.push(`桌機日出應向右微斜：水平 ${totalX.toFixed(0)}px、上升 ${totalY.toFixed(0)}px（需 8px ≤ 水平 ≤ 上升）`);
  return bad;
}

/** sun 0→1 每 0.05 取樣：路徑、規格位置、與卡片文字的距離、反光；日落另查山口與遮擋；最後抽樣實際播放。 */
async function sunPathChecks(browser, server, url, tone, fails) {
  const name = TONE_NAMES[tone];
  const values = [...Array(21).keys()].map((k) => k / 20);
  const ends = new Map();
  for (const width of PATH_WIDTHS) {
    const label = `[${name}路徑 ${width}]`;
    const helper = await initHelper(browser);
    const points = [];
    for (const sun of values) {
      const { context, page } = await open(browser, server, withQuery(url, toneQuery(tone, { sun })), width, { fixed: true, time: TIMES[tone] });
      await toneApplied(page, tone);
      await decode(page);
      await page.evaluate(() => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; }));
      const info = await page.evaluate(sunLayout);
      if (!info) { fails.add(`${label} sun=${sun} 找不到日盤 .sun i`); await context.close(); continue; }
      points.push({ ...info, sun });
      if ([0, 0.5, 1].includes(sun)) {
        const pct = (info.x / info.width) * 100;
        const glint = await reflectionPixels(page, helper);
        console.log(`${label} sun=${sun} 中心 x ${pct.toFixed(1)}%、y ${info.y.toFixed(1)}，距倒數卡 ${info.cards.toFixed(1)}px、距文字 ${info.text.toFixed(1)}px；反光中心 ${info.reflections.map((r) => `${r.name} ${(r.x - info.x).toFixed(1)}`).join('、')}px、像素重心 ${glint.x === null ? '無' : (glint.x - info.x).toFixed(1)}px、貼邊 ${glint.edge}`);
        if (tone === 'sunrise' && PHONE_WIDTHS.includes(width) && Math.abs(pct - RISE_X[sun * 2]) > riseTolerance(width)) fails.add(`${label} sun=${sun} 日盤中心 x 在 ${pct.toFixed(1)}%，應約 ${RISE_X[sun * 2]}%（±${riseTolerance(width)}）`);
        if (tone === 'sunset' && sun === 0 && Math.abs(pct - PASS_X) > passTolerance(width)) fails.add(`${label} 落日 x 在 ${pct.toFixed(1)}%，山口應約在 2/3（±${passTolerance(width)}）`);
        if (!info.reflections.length) fails.add(`${label} sun=${sun} 找不到反光（${REFLECTIONS}）`);
        for (const r of info.reflections) if (Math.abs(r.x - info.x) > reflectLimit(info.width)) fails.add(`${label} sun=${sun} 反光 ${r.name} 中心偏離太陽 ${(r.x - info.x).toFixed(1)}px（上限 ${reflectLimit(info.width).toFixed(1)}）`);
        // 日落接近落下時反光只剩很淡的幾點，像素太少就不判重心
        if (glint.n >= 100 && Math.abs(glint.x - info.x) > glintLimit(info.width)) fails.add(`${label} sun=${sun} 反光像素重心偏離太陽 ${(glint.x - info.x).toFixed(1)}px（上限 ${glintLimit(info.width).toFixed(1)}）`);
        if (tone === 'sunrise' && glint.n < 100) fails.add(`${label} sun=${sun} 看不到反光（只有 ${glint.n} 個像素）`);
        if (glint.edge > 4) fails.add(`${label} sun=${sun} 反光被左右邊緣切到（邊緣 2px 內 ${glint.edge} 個像素）`);
        if (tone === 'sunrise' && width === 1280) {
          const halo = await haloOnCards(page, helper);
          console.log(`${label} sun=${sun} 光暈進到倒數卡外 8px 的像素 ${halo}`);
          if (halo > 8) fails.add(`${label} sun=${sun} 光暈貼到倒數卡（卡外 8px 內 ${halo} 個像素）`);
        }
        if (tone === 'sunset') await passCheck(page, helper, label, sun, info, fails);
      }
      await context.close();
    }
    await helper.close();
    if (points.length !== values.length) continue;
    ends.set(width, [points[0], points[points.length - 1]]);
    pathProblems(points, tone, points[0].width, width).forEach((b) => fails.add(`${label} ${b}`));
    // 日落只有完整露出的 sun=0 適用 8px（之後本來就往下沉）；日出整條路徑都查
    const relevant = tone === 'sunrise' ? points : points.slice(0, 1);
    const near = relevant.reduce((a, b) => (b.cards < a.cards ? b : a));
    console.log(`${label} 距倒數卡最近 ${near.cards.toFixed(1)}px（sun=${near.sun}，要求 ≥${CARD_GAP}）`);
    if (near.cards < CARD_GAP) fails.add(`${label} sun=${near.sun} 日盤距倒數卡只有 ${near.cards.toFixed(1)}px（需 ≥${CARD_GAP}）`);
    // 日落的下半段太陽在山後，只看稜線以上還看得到的部分（sun ≤ 0.5）
    const clash = points.filter((p) => (tone === 'sunrise' || p.sun <= 0.5) && (p.cards < 0 || p.text < 0));
    if (clash.length) fails.add(`${label} 日盤和倒數卡或文字相交（sun=${clash.map((p) => p.sun).join('、')}）`);
  }
  await autoSamples(browser, server, url, tone, ends, fails);
}

/** 日落：山口在落日的位置；0 完整、0.5 下半被稜線遮住、1 看不到。 */
async function passCheck(page, helper, label, sun, info, fails) {
  const { total, ridge } = await discPixels(page, helper);
  const ratio = total / (Math.PI * info.r * info.r * 4); // 截圖是 2 倍
  console.log(`${label} sun=${sun} 日盤露出 ${(ratio * 100).toFixed(0)}%`);
  if (sun === 0 && ratio < 0.9) fails.add(`${label} sun=0 應看到完整日盤，只露出 ${(ratio * 100).toFixed(0)}%`);
  // 「下半部被遮住」：露出面積四分之一到四分之三
  if (sun === 0.5 && !(ratio >= 0.25 && ratio <= 0.75)) fails.add(`${label} sun=0.5 日盤應被稜線遮住下半，露出 ${(ratio * 100).toFixed(0)}%`);
  if (sun === 1 && total > 4) fails.add(`${label} sun=1 不該看到日盤，有 ${total} 個像素`);
  if (sun !== 0) return;
  // 山口：落日左右各 25% 寬內的稜線都要比落日正下方高至少 4px
  const lines = (from, to) => ridge.top.slice(Math.max(0, Math.round(from)), Math.min(ridge.top.length, Math.round(to))).filter((v) => v !== null);
  const reach = info.width * 0.25;
  const floor = Math.max(...lines(info.x - info.r, info.x + info.r));
  const left = floor - Math.min(...lines(info.x - reach, info.x - info.r));
  const right = floor - Math.min(...lines(info.x + info.r, info.x + reach));
  console.log(`${label} 山口深度：左 ${left.toFixed(1)}px、右 ${right.toFixed(1)}px`);
  if (!(left >= 4 && right >= 4)) fails.add(`${label} 落日不在山口：兩側稜線只比下方高 左 ${left.toFixed(1)}、右 ${right.toFixed(1)}px（各需 ≥4）`);
}

/** sun=auto 實際播放（各寬度同時開）：每約 0.25 秒抽樣，不跳位、方向一致、反光跟著走、不碰卡片。 */
async function autoSamples(browser, server, url, tone, ends, fails) {
  const sign = tone === 'sunrise' ? 1 : -1;
  await Promise.all(PATH_WIDTHS.map(async (width) => {
    const label = `[${TONE_NAMES[tone]} auto 播放 ${width}]`;
    const { context, page, start } = await open(browser, server, withQuery(url, toneQuery(tone, { sun: 'auto' })), width, { time: TIMES[tone], scale: 1 });
    await toneApplied(page, tone);
    await decode(page);
    const samples = [];
    while (Date.now() - start < 21500) {
      const before = Date.now();
      const info = await page.evaluate(sunLayout);
      if (info) samples.push({ ...info, t: (before + Date.now()) / 2000 - start / 1000 });
      await sleep(250);
    }
    await context.close();
    if (samples.length < 20) { fails.add(`${label} 抽不到日盤（${samples.length} 筆）`); return; }
    const first = samples[0], last = samples[samples.length - 1];
    const totalX = last.x - first.x, totalY = last.y - first.y;
    let worst = null, backY = 0, backX = 0, off = 0, near = Infinity;
    samples.forEach((p, i) => {
      for (const r of p.reflections) off = Math.max(off, Math.abs(r.x - p.x));
      if (tone === 'sunrise' || Math.abs(p.y - first.y) < p.r) near = Math.min(near, p.cards, p.text);
      if (!i) return;
      const q = samples[i - 1];
      const dt = Math.min(1, p.t - q.t + 0.05);
      // 20 秒走完全程；單步超過平均速度的 2.5 倍另加 3px 算跳位
      const over = Math.max(Math.abs(p.x - q.x) - ((Math.abs(totalX) / 20) * 2.5 * dt + 3), Math.abs(p.y - q.y) - ((Math.abs(totalY) / 20) * 2.5 * dt + 3));
      if (over > 0 && (!worst || over > worst.over)) worst = { over, t: p.t, x: p.x - q.x, y: p.y - q.y };
      backY = Math.max(backY, sign * (p.y - q.y));
      backX = Math.max(backX, -(p.x - q.x) * (tone === 'sunrise' ? 1 : Math.sign(totalX) || 1));
    });
    console.log(`${label} ${samples.length} 筆；位移 x ${totalX.toFixed(1)}、y ${totalY.toFixed(1)}px；反光最大偏差 ${off.toFixed(1)}px；距卡片文字最近 ${near.toFixed(1)}px`);
    if (worst) fails.add(`${label} 約 ${worst.t.toFixed(1)}s 跳位：x ${worst.x.toFixed(1)}、y ${worst.y.toFixed(1)}px`);
    if (backY > 0.5 || backX > 0.5) fails.add(`${label} 方向反向：水平 ${backX.toFixed(1)}、垂直 ${backY.toFixed(1)}px`);
    if (off > reflectLimit(first.width) + 1) fails.add(`${label} 反光中心偏離太陽 ${off.toFixed(1)}px`);
    if (near < 0) fails.add(`${label} 日盤和倒數卡或文字相交 ${(-near).toFixed(1)}px`);
    const end = ends.get(width);
    if (end && Math.hypot(last.x - end[1].x, last.y - end[1].y) > 3) fails.add(`${label} 終點和 sun=1 定格差 ${Math.hypot(last.x - end[1].x, last.y - end[1].y).toFixed(1)}px`);
  }));
}

// ---- 換場逐格 ----

const SEG_SECONDS = 9;
const CHANGES = DEMO_ORDER.map((tone, i) => ({ at: (i + 1) * SEG_SECONDS, from: tone, to: DEMO_ORDER[(i + 1) % DEMO_ORDER.length] }));
const span = (from, to, step) => [...Array(Math.round((to - from) / step) + 1).keys()].map((k) => Math.round((from + k * step) * 1000) / 1000);
// 殘影門檻：日盤塗成洋紅後，藏掉它前後任一通道差 ≥12／255。洋紅和天色通常差 150 以上，
// 相當於有效不透明度約 8% 以上；更淡的圓在漸層天空上幾乎看不出來。至少 12 個像素才算一顆。
const DISC_DELTA = 12;
const DISC_PIXELS = 12;
const DISC_JUMP = 8; // 相鄰 0.05 秒日盤位移超過這個值＝沒退完就換位置（正常移動不到 1px）
const ROAD_COVER = 0.6; // 橫幅最下緣路面帶，藏掉路面圖後至少這麼多像素要改變
const RUNNER_PIXELS = 120; // 1 倍截圖下跑者至少要有的可見像素（正常約 500）
const BODY_DROP = 0.5; // 換場時跑者腳底允許的取整誤差（px）
// 車身突跳：相鄰 0.05 秒同一批車身點的平均亮度變化超過 4.5%（且 ≥3／255），又比前後兩步多出 3.5%（且 ≥2.5）。
// 0.7 秒的燈光淡變每步約 3% 以內且步伐平均；已知缺陷是單步 9–15%
const carJump = (d, around, base) => Math.abs(d) > Math.max(3, base * 0.045) && Math.abs(d) - around > Math.max(2.5, base * 0.035);

/** 一格畫面的所有量測（1 倍截圖）。判斷都以實際像素為準。 */
async function probeFrame(page, helper) {
  const state = await page.evaluate(() => {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const box = hero.getBoundingClientRect();
    const rel = (r) => ({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
    const alpha = (el) => {
      let value = 1;
      for (let node = el; node && node !== hero; node = node.parentElement) {
        const s = getComputedStyle(node);
        if (s.display === 'none') return 0;
        value *= Number(s.opacity);
      }
      return getComputedStyle(el).visibility === 'visible' ? value : 0;
    };
    const suns = [...hero.querySelectorAll('.sun i')].flatMap((el, k) => {
      el.dataset.probe = k;
      const r = el.getBoundingClientRect();
      return r.width && alpha(el) > 0.02 && r.right > box.left && r.left < box.right ? [{ k, ...rel(r) }] : [];
    });
    const texts = [...hero.querySelectorAll('h1, .hero-text p, .count-value, .count-unit')].map((el) => {
      let r = el.getBoundingClientRect();
      if (!el.matches('.count-unit, .count-value')) { const range = document.createRange(); range.selectNodeContents(el); r = range.getBoundingClientRect(); }
      return { name: el.getAttribute('class') || el.tagName.toLowerCase(), alpha: alpha(el), ...rel(r) };
    });
    const runners = [...hero.querySelectorAll('.runner')].filter((el) => alpha(el) > 0.02);
    const runner = runners[0];
    const svg = runner?.querySelector('svg');
    const body = [...hero.querySelectorAll('img.car-body')].find((el) => alpha(el) > 0.02 && el.getBoundingClientRect().width);
    let car = null;
    if (body?.naturalWidth) {
      if (!window.__carPoints) {
        // 車身圖上不透明的取樣點（避開左右車燈與下緣車輪）
        const c = document.createElement('canvas');
        c.width = body.naturalWidth; c.height = body.naturalHeight;
        const g = c.getContext('2d');
        g.drawImage(body, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        window.__carPoints = [];
        for (let v = 0.08; v < 0.72; v += 0.06) for (let u = 0.12; u < 0.88; u += 0.025) if (d[(Math.floor(v * c.height) * c.width + Math.floor(u * c.width)) * 4 + 3] > 240) window.__carPoints.push([u, v]);
      }
      const r = rel(body.getBoundingClientRect());
      car = window.__carPoints.map(([u, v]) => [r.x + u * r.w, r.y + v * r.h]);
    }
    return { width: box.width, height: box.height, tone: hero.dataset.tone, suns, texts, car,
      runner: runner && { ...rel(runner.getBoundingClientRect()), alpha: alpha(svg || runner), feet: box.bottom - runner.getBoundingClientRect().bottom, art: svg ? box.bottom - svg.getBoundingClientRect().bottom : null } };
  });
  const normal = await shotWith(page);
  const bare = await shotWith(page, '.count-unit, .hero-text h1, .hero-text p, .runner { visibility: hidden !important; } .runner * { visibility: hidden !important; }');
  const noRoad = await shotWith(page, 'img[src*="shore-"], img[src*="road-"] { visibility: hidden !important; }');
  const mark = '.sun i { background: #ff00ff !important; box-shadow: none !important; } .sun i::before, .sun i::after { display: none !important; }';
  const none = state.suns.length ? await shotWith(page, `${mark} .sun i { visibility: hidden !important; }`) : null;
  const only = [];
  for (const sun of state.suns) only.push(await shotWith(page, `${mark} .sun i:not([data-probe="${sun.k}"]) { visibility: hidden !important; }`));
  const measured = await helper.evaluate(async ([list, s, limit]) => {
    const [a, b, c, z, ...suns] = await Promise.all(list.map((d) => (d ? load(d) : null)));
    const count = (p, q, r, min) => {
      let n = 0, total = 0;
      for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(p.height, Math.ceil(r.y + r.h)); y += 1) {
        for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(p.width, Math.ceil(r.x + r.w)); x += 1) {
          total += 1;
          if (delta(p, q, (y * p.width + x) * 4) >= min) n += 1;
        }
      }
      return { n, ratio: total ? n / total : 0 };
    };
    const discs = s.suns.map((sun, i) => ({ x: sun.x + sun.w / 2, y: sun.y + sun.h / 2, d: sun.w, n: count(suns[i], z, { x: sun.x - 1, y: sun.y - 1, w: sun.w + 2, h: sun.h + 2 }, limit).n }));
    // 用藏掉跑者的那張（b）量，跑者與他的燈經過車前不算車身變暗
    const luma = (x, y) => {
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      let v = 0;
      for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
        const i = ((y0 + dy) * b.width + x0 + dx) * 4;
        v += w * (0.2126 * b.data[i] + 0.7152 * b.data[i + 1] + 0.0722 * b.data[i + 2]);
      }
      return v;
    };
    return {
      discs,
      texts: s.texts.map((r) => count(a, b, r, 16).ratio),
      runner: s.runner ? count(a, b, { x: s.runner.x - 4, y: s.runner.y - 4, w: s.runner.w + 8, h: s.runner.h + 8 }, 16).n : 0,
      road: count(a, c, { x: 0, y: a.height * (680 / 720), w: a.width, h: a.height }, 6).ratio,
      car: s.car && s.car.map(([x, y]) => (x >= 0 && y >= 0 && x < a.width - 1 && y < a.height - 1 ? luma(x, y) : null)),
    };
  }, [[normal, bare, noRoad, none, ...only], state, DISC_DELTA]);
  // 幾乎完全重合的兩個日盤看起來是一顆
  const suns = [];
  for (const disc of measured.discs.filter((d) => d.n >= DISC_PIXELS).sort((x, y) => y.n - x.n)) {
    if (!suns.some((o) => Math.hypot(o.x - disc.x, o.y - disc.y) < 0.2 * Math.min(o.d, disc.d) && Math.max(o.d, disc.d) / Math.min(o.d, disc.d) < 1.25)) suns.push(disc);
  }
  const texts = state.texts.map((r, k) => ({ name: r.name, alpha: r.alpha, seen: measured.texts[k] }));
  return { width: state.width, runner: state.runner, runnerPixels: measured.runner, road: measured.road, car: measured.car, texts, suns };
}

/** 一個換場窗（依時間排好的格）的判斷。 */
function judgeWindow(frames, change, label, fails, summary) {
  const tag = `${label} ${TONE_NAMES[change.from]}→${TONE_NAMES[change.to]}`;
  const list = (items) => `${items.length} 格（t=${items[0].t}～${items[items.length - 1].t}）`;
  const two = frames.filter((f) => f.suns.length > 1);
  if (two.length) fails.add(`${tag} 同時看得到 ${Math.max(...two.map((f) => f.suns.length))} 顆太陽：${list(two)}，例如像素 ${two[0].suns.map((s) => `x=${s.x.toFixed(0)},y=${s.y.toFixed(0)}:${s.n}px`).join(' 與 ')}`);
  for (let i = 1; i < frames.length; i += 1) {
    const [a, b] = [frames[i - 1].suns, frames[i].suns];
    if (a.length !== 1 || b.length !== 1 || Math.hypot(a[0].x - b[0].x, a[0].y - b[0].y) <= DISC_JUMP) continue;
    fails.add(`${tag} 日盤沒退完就跳位：t=${frames[i - 1].t}→${frames[i].t} 由 (${a[0].x.toFixed(0)},${a[0].y.toFixed(0)}) 到 (${b[0].x.toFixed(0)},${b[0].y.toFixed(0)})`);
    break;
  }
  // 藏掉前後要有像素改變：倒數卡一半以上，文字行框至少 2%
  const hidden = frames.filter((f) => f.texts.length < 8 || f.texts.some((r) => r.seen < (r.name === 'count-unit' ? 0.5 : 0.02)));
  if (hidden.length) fails.add(`${tag} 標題／文字／倒數看不到：${list(hidden)}`);
  const faded = frames.filter((f) => f.texts.some((r) => r.alpha < 0.99));
  if (faded.length) fails.add(`${tag} 標題／文字／倒數被淡化：${list(faded)}`);
  const lost = frames.filter((f) => !f.runner || f.runner.alpha < 0.99 || (f.runner.x >= 0 && f.runner.x + f.runner.w <= f.width && f.runnerPixels < RUNNER_PIXELS));
  if (lost.length) fails.add(`${tag} 跑者消失或變淡：${list(lost)}`);
  const road = frames.reduce((a, f) => (f.road < a.road ? f : a));
  if (road.road < ROAD_COVER) fails.add(`${tag} 路面看不到：t=${road.t} 只有 ${(road.road * 100).toFixed(0)}%`);
  summary.road = Math.min(summary.road, road.road);
  const runnerPx = frames.filter((f) => f.runner && f.runner.x >= 0 && f.runner.x + f.runner.w <= f.width).map((f) => f.runnerPixels);
  if (runnerPx.length) summary.runner = Math.min(summary.runner, ...runnerPx);
  // 車身：相鄰兩格都在畫面內的同一批取樣點
  const steps = frames.slice(1).map((f, i) => {
    const a = frames[i].car, b = f.car;
    if (!a || !b) return null;
    const both = a.map((v, k) => [v, b[k]]).filter(([x, y]) => x !== null && y !== null);
    if (both.length < a.length * 0.3 || both.length < 12) return null;
    const mean = (j) => both.reduce((s, p) => s + p[j], 0) / both.length;
    return { base: mean(0), d: mean(1) - mean(0), t: frames[i].t, next: f.t };
  });
  let worst = null;
  steps.forEach((s, i) => {
    if (!s) return;
    if (Math.abs(s.d / s.base) > summary.car) summary.car = Math.abs(s.d / s.base);
    const around = Math.max(Math.abs(steps[i - 1]?.d || 0), Math.abs(steps[i + 1]?.d || 0));
    if (carJump(s.d, around, s.base) && (!worst || Math.abs(s.d) > Math.abs(worst.d))) worst = s;
  });
  summary.carSteps += steps.filter(Boolean).length;
  if (worst) fails.add(`${tag} 車身亮度突跳 ${((worst.d / worst.base) * 100).toFixed(1)}%：t=${worst.t}→${worst.next} 由 ${worst.base.toFixed(1)} 變 ${(worst.base + worst.d).toFixed(1)}`);
}

/**
 * 展示模式的逐格播放頁，seek 用「展示秒數」。stepper 暫停時鐘時頁面已經走了一小段（隨載入快慢浮動，
 * 可到約 1 秒），在同一頁記下展示腳本啟動的時刻（defer 腳本跑完就是 DOMContentLoaded）算出差值，
 * 並讓一開始就有的動畫對齊。
 */
async function demoPlayer(browser, server, url, width, reducedMotion, scale = 1) {
  const init = () => document.addEventListener('DOMContentLoaded', () => { window.__demoStart = performance.now(); });
  const step = await stepper(browser, server, url, 'demo', { width, scale, reducedMotion, init });
  const lead = await step.page.evaluate(() => (performance.now() - window.__demoStart) / 1000);
  if (!(lead >= 0 && lead <= 5)) throw new Error(`量不到展示模式的起點（差 ${lead}s）`);
  await step.page.evaluate((ms) => {
    window.__born = new WeakMap();
    for (const a of document.getAnimations()) window.__born.set(a, -ms);
    window.__seen = true;
  }, lead * 1000);
  return { ...step, lead, seek: (demoTime) => step.seek(Math.max(0, demoTime - lead)) };
}

/** 五次換場（含 45→0）：?at= 每 0.05 秒與逐格播放兩條路徑；另查減少動態效果時直接切換。 */
async function transitionChecks(browser, server, url, fails) {
  const full = withQuery(url, 'demo=1');
  const feet = new Map();
  const probe = async (page, helper, t, width) => {
    const state = await probeFrame(page, helper);
    if (state.runner) {
      const list = feet.get(width) || feet.set(width, []).get(width);
      list.push({ t, feet: state.runner.feet, art: state.runner.art });
    }
    return { t, ...state };
  };
  const report = (label, windows) => {
    const summary = { road: 1, runner: Infinity, car: 0, carSteps: 0 };
    windows.forEach((frames, i) => judgeWindow(frames, CHANGES[i], label, fails, summary));
    console.log(`${label} 換場逐格 ${windows.reduce((n, f) => n + f.length, 0)} 格：單幀最多 ${Math.max(...windows.flat().map((f) => f.suns.length))} 顆太陽；路面最少 ${(summary.road * 100).toFixed(0)}%、跑者最少 ${summary.runner}px、車身單步最大 ${(summary.car * 100).toFixed(1)}%（可比較 ${summary.carSteps} 步）`);
  };
  const windows = CHANGES.map((c) => span(c.at - 1, c.at + 2, 0.05));
  await Promise.all([390, 1280].map(async (width) => {
    // ?at= 定格：三個分頁同時取
    const helper = await initHelper(browser);
    const times = windows.flat();
    const frames = new Array(times.length);
    let next = 0;
    await Promise.all([0, 1, 2].map(async () => {
      while (next < times.length) {
        const i = next;
        next += 1;
        const x = await open(browser, server, withQuery(full, `at=${times[i]}`), width, { fixed: true, scale: 1 });
        await decode(x.page);
        await sleep(120);
        frames[i] = await probe(x.page, helper, times[i], width);
        await x.context.close();
      }
    }));
    let offset = 0;
    report(`[換場 ?at= ${width}]`, windows.map((w) => frames.slice(offset, offset += w.length)));

    // 逐格播放：窗外也每 0.1 秒推進，換場的計時器與動畫才和實際播放一致
    const step = await demoPlayer(browser, server, full, width);
    const played = [];
    let clock = step.lead;
    for (const w of windows) {
      for (; clock < w[0] - 0.05; clock += 0.1) await step.seek(clock);
      const list = [];
      for (const t of w) { await step.seek(t); list.push(await probe(step.page, helper, t, width)); }
      played.push(list);
      clock = w[w.length - 1] + 0.1;
    }
    await step.context.close();
    report(`[換場 播放 ${width}]`, played);

    const values = feet.get(width) || [];
    for (const key of ['feet', 'art']) {
      const low = values.reduce((a, b) => (b[key] < a[key] ? b : a));
      const high = values.reduce((a, b) => (b[key] > a[key] ? b : a));
      if (high[key] - low[key] > BODY_DROP) { fails.add(`[換場 ${width}] 跑者腳底 y 改變 ${(high[key] - low[key]).toFixed(1)}px（t=${low.t} 距底 ${low[key].toFixed(1)}、t=${high.t} 距底 ${high[key].toFixed(1)}）`); break; }
    }
    console.log(`[換場 ${width}] 跑者腳底距橫幅底 ${Math.min(...values.map((v) => v.feet)).toFixed(1)}～${Math.max(...values.map((v) => v.feet)).toFixed(1)}px`);

    // 減少動態效果：直接切換，換場後 0.1 秒就和 1.6 秒後一樣
    const calm = await demoPlayer(browser, server, full, width, 'reduce');
    let now = calm.lead;
    for (const change of CHANGES) {
      const shots = [];
      for (const t of [change.at + 0.1, change.at + 1.6]) {
        for (; now < t - 0.1; now += 0.1) await calm.seek(now);
        await calm.seek(t);
        const hide = '.runner, .cloud, .train, .hero-text { visibility: hidden !important; }';
        // 剛切換完的第一張截圖偶爾還是舊畫面：先讀一次版面並丟掉一張
        await calm.page.evaluate(() => getComputedStyle(document.querySelector('.hero:not(.mini-hero)')).opacity);
        await shotWith(calm.page, hide);
        shots.push(Buffer.from(await shotWith(calm.page, hide), 'base64'));
        now = t;
      }
      const tone = await calm.page.locator(HERO).first().getAttribute('data-tone');
      const ratio = await diffRatio(helper, shots[0], shots[1]);
      console.log(`[換場 減少動態 ${width}] ${TONE_NAMES[change.from]}→${TONE_NAMES[change.to]}：切換後 0.1s 與 1.6s 差 ${(ratio * 100).toFixed(2)}% 像素`);
      if (tone !== change.to) fails.add(`[換場 減少動態 ${width}] t=${change.at + 1.6} 應是 ${change.to}，實際 ${tone}`);
      if (ratio > 0.002) fails.add(`[換場 減少動態 ${width}] ${TONE_NAMES[change.from]}→${TONE_NAMES[change.to]} 沒有直接切換（切換後 0.1s 與 1.6s 差 ${(ratio * 100).toFixed(2)}% 像素）`);
    }
    await calm.context.close();
    await helper.close();
  }));
}

/** 夜晚、黃昏（390、1 倍）：跑者本體和相鄰路面的明度（CIE L*）差。 */
const RUNNER_DL = 20; // 本體像素與路面中位 L* 差的中位數下限（L* 滿分 100）：兩成的明度階，手機 1 倍畫面暗景裡一眼分得出人形
async function runnerContrast(browser, server, url, tone, fails) {
  const helper = await initHelper(browser);
  const { context, page } = await open(browser, server, withQuery(url, toneQuery(tone)), 390, { fixed: true, time: TIMES[tone], scale: 1 });
  await toneApplied(page, tone);
  await decode(page);
  const label = `[${TONE_NAMES[tone]} 390 DPR1]`;
  const results = [];
  for (const t of [4, 5, 8, 9.5, 14, 18]) {
    const inside = await page.evaluate((ms) => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ms; });
      const r = hero.querySelector('.runner svg').getBoundingClientRect(), box = hero.getBoundingClientRect();
      return r.left >= box.left && r.right <= box.right;
    }, t * 1000);
    if (!inside) continue;
    const shots = [await shotWith(page), await shotWith(page, '.runner svg { visibility: hidden !important; } .runner svg * { visibility: hidden !important; }'), await shotWith(page, '.runner svg { filter: none !important; }')];
    const value = await helper.evaluate(async ([a, b, c]) => {
      const [shown, bare, plain] = await Promise.all([load(a), load(b), load(c)]);
      const { width: w, height: h } = shown;
      const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
      const lightness = (img, i) => { const y = 0.2126 * lin(img.data[i]) + 0.7152 * lin(img.data[i + 1]) + 0.0722 * lin(img.data[i + 2]); return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y; };
      // 本體：不含外緣光暈的剪影
      const mask = new Set();
      for (let i = 0; i < w * h; i += 1) if (delta(plain, bare, i * 4) > 40) mask.add(i);
      // 相鄰路面：剪影外 2–7px、落在路面帶（母圖 y ≥ 640）
      const near = new Set(), ring = new Set();
      for (const i of mask) {
        for (let dy = -7; dy <= 7; dy += 1) {
          for (let dx = -7; dx <= 7; dx += 1) {
            const j = i + dy * w + dx;
            if (j < 0 || j >= w * h) continue;
            (Math.max(Math.abs(dx), Math.abs(dy)) <= 1 ? near : ring).add(j);
          }
        }
      }
      const median = (list) => list.sort((x, y) => x - y)[list.length >> 1];
      const road = [...ring].filter((j) => !near.has(j) && Math.floor(j / w) >= h * (640 / 720)).map((j) => lightness(bare, j * 4));
      if (mask.size < 50 || road.length < 50) return null;
      const base = median(road);
      const body = [...mask].map((i) => lightness(shown, i * 4));
      return { road: base, body: median([...body]), diff: median(body.map((v) => Math.abs(v - base))), n: mask.size };
    }, shots);
    if (value) results.push({ t, ...value });
  }
  await context.close();
  await helper.close();
  if (!results.length) { fails.add(`${label} 量不到跑者本體或路面`); return; }
  const low = results.reduce((a, b) => (b.diff < a.diff ? b : a));
  console.log(`${label} 跑者與路面明度差（L*）${results.map((r) => `t=${r.t}:${r.diff.toFixed(1)}`).join('、')}；最低一格本體 L* ${low.body.toFixed(1)}、路面 ${low.road.toFixed(1)}`);
  if (low.diff < RUNNER_DL) fails.add(`${label} 跑者和路面明度差只有 ${low.diff.toFixed(1)}（t=${low.t}，需 ≥${RUNNER_DL}；本體 L* ${low.body.toFixed(1)}、路面 ${low.road.toFixed(1)}）`);
}

// 夜晚、黃昏的反光與車頂冷光（390、1 倍）。藏掉某一組前後比，亮度差（CIE L*）≥10 的像素才算看得到；
// 下限取目前畫面最小值的六到八成，最亮的像素另要差 ≥20。車頂線取 .car-edge 的第一條 path
const GLOWS = [
  { name: '肩胸反光斜帶', selector: '.runner .sash', host: '.runner', min: 5 },
  { name: '腳踝反光', selector: '.runner .reflect:not(.sash)', host: '.runner', min: 10 },
  { name: '車頂冷光線', selector: '.car-edge path:first-of-type', host: '.car', min: 40 },
];
const GLOW_STEP = 10;
const GLOW_PEAK = 20;
async function glowChecks(browser, server, url, tone, fails) {
  const helper = await initHelper(browser);
  const { context, page } = await open(browser, server, withQuery(url, toneQuery(tone)), 390, { fixed: true, time: TIMES[tone], scale: 1 });
  await toneApplied(page, tone);
  await decode(page);
  const worst = GLOWS.map(() => ({ n: Infinity, peak: Infinity, frames: 0 }));
  // 跑步六格各取一次，另取停下喝水與車停靠時
  for (const t of [4, 4.12, 4.24, 4.36, 4.48, 4.6, 5, 6, 8, 9.5]) {
    const inside = await page.evaluate(([ms, hosts]) => {
      const hero = document.querySelector('.hero:not(.mini-hero)');
      document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ms; });
      const box = hero.getBoundingClientRect();
      return hosts.map((s) => { const r = hero.querySelector(s)?.getBoundingClientRect(); return !!r && r.left >= box.left && r.right <= box.right; });
    }, [t * 1000, GLOWS.map((g) => g.host)]);
    const normal = await shotWith(page);
    for (const [k, glow] of GLOWS.entries()) {
      if (!inside[k]) continue;
      const hidden = await shotWith(page, `${glow.selector} { visibility: hidden !important; }`);
      const found = await helper.evaluate(async ([a, b, min]) => {
        const [p, q] = await Promise.all([load(a), load(b)]);
        const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
        const lightness = (img, i) => { const y = 0.2126 * lin(img.data[i]) + 0.7152 * lin(img.data[i + 1]) + 0.0722 * lin(img.data[i + 2]); return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y; };
        let n = 0, peak = 0;
        for (let i = 0; i < p.data.length; i += 4) {
          if (!delta(p, q, i)) continue;
          const d = lightness(p, i) - lightness(q, i);
          peak = Math.max(peak, d);
          if (d >= min) n += 1;
        }
        return { n, peak };
      }, [normal, hidden, GLOW_STEP]);
      const w = worst[k];
      w.frames += 1;
      if (found.n < w.n) { w.n = found.n; w.t = t; }
      w.peak = Math.min(w.peak, found.peak);
    }
  }
  await context.close();
  await helper.close();
  GLOWS.forEach((glow, k) => {
    const w = worst[k];
    const label = `[${TONE_NAMES[tone]} 390 DPR1] ${glow.name}`;
    if (!w.frames) { fails.add(`${label} 找不到 ${glow.host} 或沒有整個在畫面內的時刻`); return; }
    console.log(`${label}：${w.frames} 格，最少 ${w.n} 個像素（下限 ${glow.min}，t=${w.t}）、最亮處亮度差最低 ${w.peak.toFixed(0)}`);
    if (w.n < glow.min || w.peak < GLOW_PEAK) fails.add(`${label}看不到：t=${w.t} 只有 ${w.n} 個像素亮度差 ≥${GLOW_STEP}（需 ≥${glow.min}），最亮處差 ${w.peak.toFixed(0)}（需 ≥${GLOW_PEAK}）`);
  });
}

// ---- 播放途中切換減少動態效果、五輪換場的跑者 ----

/** 頁面內：天空、中遠景、路面各有多少不透明度（各風景取最大的一張，再把疊著的風景合起來）。 */
function sceneCover() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const box = hero.getBoundingClientRect();
  const groups = { 天空: '.sky', 中遠景: '.sea img, .ridges .layer:not(.dim) img', 路面: 'img[src*="shore-"], img[src*="road-"]' };
  return Object.fromEntries(Object.entries(groups).map(([name, selector]) => {
    const scenes = new Map();
    for (const el of hero.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= box.left || r.left >= box.right || (el.tagName === 'IMG' && !el.naturalWidth)) continue;
      let alpha = getComputedStyle(el).visibility === 'visible' ? 1 : 0;
      let scene = el;
      for (let node = el; node && node !== hero; node = node.parentElement) {
        const style = getComputedStyle(node);
        alpha *= style.display === 'none' ? 0 : Number(style.opacity);
        if (node.classList.contains('scene')) scene = node;
      }
      scenes.set(scene, Math.max(alpha, scenes.get(scene) || 0));
    }
    return [name, 1 - [...scenes.values()].reduce((rest, a) => rest * (1 - a), 1)];
  }));
}

const COVER = 0.9;
/** 實際播放（不暫停時鐘、不暫停動畫）途中切換系統的減少動態效果。at 是展示秒數。 */
const TOGGLES = [
  { name: '開→關', from: 'reduce', flips: [12] },
  { name: '關→開', from: 'no-preference', flips: [12] },
  { name: '換場途中關→開', from: 'no-preference', flips: [18.4] },
  { name: '換場途中開→關', from: 'reduce', flips: [18.4] },
];
async function toggleChecks(browser, server, url, fails) {
  await Promise.all([390, 1280].flatMap((width) => TOGGLES.map(async (item) => {
    const label = `[切換減少動態 ${width} ${item.name}]`;
    const init = () => document.addEventListener('DOMContentLoaded', () => { window.__demoStart = performance.now(); });
    const { context, page } = await open(browser, server, withQuery(url, 'demo=1'), width, { fixed: true, scale: 1, reducedMotion: item.from, init });
    const until_ = async (seconds) => {
      const now = await page.evaluate(() => (performance.now() - window.__demoStart) / 1000);
      await sleep(Math.max(0, (seconds - now) * 1000));
    };
    let mode = item.from;
    const seen = [];
    for (const at of item.flips) {
      await until_(at);
      mode = mode === 'reduce' ? 'no-preference' : 'reduce';
      await page.emulateMedia({ reducedMotion: mode });
      // 切換後 2 秒，以及下一段淡化完成後
      const next = (Math.floor((at + 2) / SEG_SECONDS) + 1) * SEG_SECONDS + 3;
      for (const [when, t] of [['切換後 2 秒', at + 2], ['下一段', next]]) {
        await until_(t);
        const cover = await page.evaluate(sceneCover);
        const tone = await page.locator(HERO).first().getAttribute('data-tone');
        seen.push(`${when}（${tone}）${Object.entries(cover).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' ')}`);
        const gone = Object.entries(cover).filter(([, v]) => !(v >= COVER));
        if (gone.length) fails.add(`${label} ${when}（展示 ${t.toFixed(1)}s、${tone}）看不到：${gone.map(([k, v]) => `${k} ${v.toFixed(2)}`).join('、')}（需 ≥${COVER}）`);
      }
    }
    console.log(`${label} ${seen.join('；')}`);
    await context.close();
  })));
}

// ---- 真實時鐘：播放中的畫面要和同一秒的 ?at= 定格一致 ----

/** 頁面內：各風景層的不透明度、各時段太陽的 y、跑者與車的 x。 */
function liveState() {
  const hero = document.querySelector('.hero:not(.mini-hero)');
  const box = hero.getBoundingClientRect();
  const alpha = (el) => {
    let value = 1;
    for (let node = el; node && node !== hero; node = node.parentElement) {
      const style = getComputedStyle(node);
      value *= style.display === 'none' ? 0 : Number(style.opacity);
    }
    return value;
  };
  const layers = {}, suns = {};
  for (const scene of hero.querySelectorAll('.scene')) {
    const key = `${scene.dataset.tone} ${[...scene.classList].find((c) => c.startsWith('part-')) || '風景'}`;
    layers[key] = Math.max(layers[key] || 0, alpha(scene));
    const disc = scene.querySelector('.sun i');
    if (disc && disc.getBoundingClientRect().width) suns[scene.dataset.tone] = { y: disc.getBoundingClientRect().top - box.top, alpha: alpha(disc) };
  }
  const x = (s) => hero.querySelector(s).getBoundingClientRect().left - box.left;
  return { layers, suns, runner: x('.runner'), car: x('.car') };
}

// 容許的時間差 0.05 秒再加一格畫面：拿 ?at=t−0.06、t、t+0.06 三張定格的數值範圍比，
// 另給取整餘量（不透明度 0.03、位置 1px）。跑得快的車也用範圍涵蓋，不必另訂位移門檻
const LIVE_SLACK = 0.06;
const LIVE_ALPHA = 0.03;
const LIVE_PX = 1;
/** hide：在第幾秒把分頁藏 1 秒；samples：要比對的展示秒數（隱藏的時間不算）。 */
const LIVE_RUNS = [
  { name: '連續播放', samples: [9.4, 18.4, 19.1] },
  { name: '隱藏 1 秒後', hide: 6, samples: [9.4, 10.1] },
  { name: '換場前才隱藏 1 秒', hide: 15, samples: [18.4, 19.1] },
];

function liveDiff(live, refs) {
  const bad = [];
  const within = (name, value, list, eps, digits) => {
    const low = Math.min(...list), high = Math.max(...list);
    if (!(value >= low - eps && value <= high + eps)) bad.push(`${name} ${value.toFixed(digits)}（定格 ${low.toFixed(digits)}${high - low > eps ? `～${high.toFixed(digits)}` : ''}）`);
  };
  for (const key of new Set([live, ...refs].flatMap((s) => Object.keys(s.layers)))) within(`${key} 不透明度`, live.layers[key] || 0, refs.map((s) => s.layers[key] || 0), LIVE_ALPHA, 2);
  // 太陽只比兩邊都看得到的
  for (const [tone, sun] of Object.entries(live.suns)) {
    if (sun.alpha >= 0.05 && refs.every((s) => s.suns[tone]?.alpha >= 0.05)) within(`${tone} 太陽 y`, sun.y, refs.map((s) => s.suns[tone].y), LIVE_PX, 1);
  }
  within('跑者 x', live.runner, refs.map((s) => s.runner), LIVE_PX, 1);
  within('車 x', live.car, refs.map((s) => s.car), LIVE_PX, 1);
  return bad;
}

// 展示時鐘的起點：頁面在 syncPause 裡讀完 document.hidden 緊接著就記下起點，之後的首次排版要花幾十毫秒，
// 所以記「載入完成前最後一次讀 document.hidden」的時刻，不用載入完成的時刻
function markDemoStart() {
  let last;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => { if (window.__demoStart === undefined) last = performance.now(); return false; } });
  document.addEventListener('DOMContentLoaded', () => { window.__demoStart = last ?? performance.now(); });
}

async function liveChecks(browser, server, url, fails) {
  const full = withQuery(url, 'demo=1');
  const init = markDemoStart;
  await Promise.all([390, 1280].flatMap((width) => LIVE_RUNS.map(async (item) => {
    const label = `[真實時鐘 ${width} ${item.name}]`;
    const { context, page } = await open(browser, server, full, width, { real: true, scale: 1, init });
    // 在同一個畫格裡取展示時間（文件時間軸，動畫就是照它算的）與畫面狀態，機器忙也不會對錯時間
    const at = (seconds, then) => page.evaluate(([target, source, hide]) => new Promise((resolve) => {
      const read = new Function(`return (${source})()`);
      const tick = () => requestAnimationFrame(() => {
        const t = (document.timeline.currentTime - window.__demoStart - (window.__hiddenFor || 0)) / 1000;
        if (t < target) { tick(); return; }
        if (!hide) { resolve({ t, state: read() }); return; }
        const set = (hidden) => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
          document.dispatchEvent(new Event('visibilitychange'));
        };
        const from = performance.now();
        set(true);
        setTimeout(() => {
          window.__hiddenFor = (window.__hiddenFor || 0) + performance.now() - from;
          set(false);
          resolve({ t });
        }, 1000);
      });
      tick();
    }), [seconds, liveState.toString(), then === 'hide']);
    const seen = [];
    if (item.hide) await at(item.hide, 'hide');
    for (const target of item.samples) seen.push(await at(target));
    await context.close();
    let worst = 0;
    for (const { t, state } of seen) {
      const refs = [];
      for (const offset of [-LIVE_SLACK, 0, LIVE_SLACK]) {
        const x = await open(browser, server, withQuery(full, `at=${(t + offset).toFixed(3)}`), width, { fixed: true, scale: 1 });
        await decode(x.page);
        refs.push(await x.page.evaluate(liveState));
        await x.context.close();
      }
      const bad = liveDiff(state, refs);
      worst += bad.length;
      if (bad.length) fails.add(`${label} 展示 ${t.toFixed(2)}s 的畫面和 ?at= 定格不一致：${bad.join('、')}`);
    }
    console.log(`${label} 比對 ${seen.map((s) => `${s.t.toFixed(2)}s`).join('、')}，不一致 ${worst} 項`);
  })));
}

/**
 * 五輪展示的每次換場，前、中、後跑者都要整個在橫幅內（?at= 定格）。
 * 390、1280 查跑者外框（較嚴）；320 查人物圖形本身：外框左右有留白，窄橫幅上人物完整時外框可以略超出。
 */
const ROUNDS = 5;
async function runnerRounds(browser, server, url, fails) {
  const full = withQuery(url, 'demo=1');
  const moments = [...Array(ROUNDS * CHANGES.length).keys()].flatMap((k) => [['前', -0.1], ['中', 0.75], ['後', 1.6]]
    .map(([when, offset]) => ({ when, change: CHANGES[k % CHANGES.length], at: Math.round(((k + 1) * SEG_SECONDS + offset) * 100) / 100 })));
  await Promise.all([320, 390, 1280].map(async (width) => {
    const out = [];
    let next = 0;
    await Promise.all([0, 1, 2].map(async () => {
      while (next < moments.length) {
        const item = moments[next];
        next += 1;
        const x = await open(browser, server, withQuery(full, `at=${item.at}`), width, { fixed: true, scale: 1 });
        const state = await x.page.evaluate((byFigure) => {
          const hero = document.querySelector('.hero:not(.mini-hero)');
          const box = hero.getBoundingClientRect();
          const runner = hero.querySelector('.runner');
          if (!runner || !runner.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return { gone: true };
          let { left, right } = runner.getBoundingClientRect();
          if (byFigure) {
            // 目前可見的圖形（跑姿或喝水）的 getBBox，加上線寬的一半，換成畫面座標
            const shown = (el) => {
              for (let node = el; node && node !== runner; node = node.parentElement) {
                const style = getComputedStyle(node);
                if (style.display === 'none' || Number(style.opacity) < 0.5) return false;
              }
              return getComputedStyle(el).visibility === 'visible';
            };
            const xs = [...runner.querySelectorAll('svg :is(path, circle, ellipse, rect, line, polygon, polyline)')].filter(shown).flatMap((el) => {
              const b = el.getBBox(), m = el.getScreenCTM(), style = getComputedStyle(el);
              const pad = style.stroke === 'none' ? 0 : Number.parseFloat(style.strokeWidth) / 2;
              return [b.x - pad, b.x + b.width + pad].flatMap((u) => [b.y - pad, b.y + b.height + pad].map((v) => m.a * u + m.c * v + m.e));
            });
            if (!xs.length) return { gone: true };
            left = Math.min(...xs);
            right = Math.max(...xs);
          }
          return { left: left - box.left, right: right - box.left, width: box.width };
        }, width === 320);
        if (state.gone || state.left < -0.5 || state.right > state.width + 0.5) out.push({ ...item, ...state });
        await x.context.close();
      }
    }));
    console.log(`[五輪換場 ${width}] ${moments.length} 個時刻（查${width === 320 ? '人物圖形' : '跑者外框'}），跑者不在橫幅內 ${out.length} 個`);
    if (!out.length) return;
    out.sort((a, b) => a.at - b.at);
    fails.add(`[五輪換場 ${width}] 跑者不在橫幅內 ${out.length}／${moments.length} 個時刻，例如 ${out.slice(0, 4).map((o) => `at=${o.at} ${TONE_NAMES[o.change.from]}→${TONE_NAMES[o.change.to]}・${o.when}（${o.gone ? '看不到' : `x=${o.left.toFixed(1)}～${o.right.toFixed(1)}，橫幅寬 ${o.width.toFixed(0)}`}）`).join('、')}`);
  }));
}

// ---- 日落 → 黃昏：同一景漸暗，不退景 ----

// 母圖高 720：量天空、山、田、路面四區（列範圍）；山到田那一帶另查有沒有變成空景
const MELT_BANDS = { 天空: [0, 330], 山: [440, 520], 田: [560, 630], 路面: [665, 720] };
const MELT_EMPTY = [440, 630];
const MELT_ALPHA = 0.02; // 兩份中遠景不透明度和與 1 的差
const MELT_TRAIN = 0.5; // 兩份火車的位置差（px）
const MELT_STEP = 3; // 各區平均亮度（0～255）每 0.05 秒最多變化
// 山、田、鐵道圖層對畫面的貢獻（藏掉前後的平均差）：途中不可低於頭尾較小值的七成
const MELT_KEEP = 0.7;

/** 頁面內：兩份山景（中遠景）各自的不透明度與火車 x。 */
function meltState() {
    const hero = document.querySelector('.hero:not(.mini-hero)');
    const box = hero.getBoundingClientRect();
    return [...hero.querySelectorAll('.scene')].filter((s) => s.querySelector('.ridges')).map((scene) => {
      let alpha = 1;
      for (let node = scene; node && node !== hero; node = node.parentElement) {
        const style = getComputedStyle(node);
        alpha *= style.display === 'none' || style.visibility === 'hidden' ? 0 : Number(style.opacity);
      }
      const train = scene.querySelector('.train');
      return { tone: scene.dataset.tone, alpha, train: train && train.getBoundingClientRect().width ? train.getBoundingClientRect().left - box.left : null };
    });
  }

async function meltFrame(page, helper) {
  const state = await page.evaluate(meltState);
  const movers = '.car, .runner, .runner *, .train, .hero-text { visibility: hidden !important; }';
  await page.evaluate(() => getComputedStyle(document.querySelector('.hero:not(.mini-hero)')).opacity);
  const shots = [await shotWith(page, movers), await shotWith(page, `${movers} .ridges, .ridges *, .layer.fields, .layer.fields *, .layer.rail, .layer.rail * { visibility: hidden !important; }`)];
  const measured = await helper.evaluate(async ([a, b, bands, empty]) => {
    const [p, q] = await Promise.all([load(a), load(b)]);
    const rows = ([from, to]) => [Math.floor((p.height * from) / 720), Math.floor((p.height * to) / 720)];
    const luma = Object.fromEntries(Object.entries(bands).map(([name, band]) => {
      const [from, to] = rows(band);
      let sum = 0;
      for (let i = from * p.width * 4; i < to * p.width * 4; i += 4) sum += 0.2126 * p.data[i] + 0.7152 * p.data[i + 1] + 0.0722 * p.data[i + 2];
      return [name, sum / ((to - from) * p.width)];
    }));
    const [from, to] = rows(empty);
    let diff = 0;
    for (let i = from * p.width * 4; i < to * p.width * 4; i += 4) diff += delta(p, q, i);
    return { luma, land: diff / ((to - from) * p.width) };
  }, [...shots, MELT_BANDS, MELT_EMPTY]);
  return { far: state, ...measured };
}

/** 不透明度和、交叉淡化、火車：定格與真實播放共用。回傳 null 表示看不到火車。 */
function judgeFar(frames, label, fails) {
  const at = (f) => `t=${f.t.toFixed(2)}`;
  const sum = frames.map((f) => f.far.reduce((s, x) => s + x.alpha, 0));
  const off = frames.map((f, i) => ({ f, v: sum[i] })).reduce((a, b) => (Math.abs(b.v - 1) > Math.abs(a.v - 1) ? b : a));
  if (Math.abs(off.v - 1) > MELT_ALPHA) fails.add(`${label} 中遠景不透明度和不是 1：${at(off.f)} 為 ${off.v.toFixed(2)}（退景或疊兩份）`);
  const middle = frames[Math.floor(frames.length / 2)];
  if (middle.far.filter((x) => x.alpha > 0.2 && x.alpha < 0.8).length !== 2) fails.add(`${label} 換場中段不是兩份中遠景交叉淡化：${at(middle)} 為 ${middle.far.map((x) => `${x.tone} ${x.alpha.toFixed(2)}`).join('、')}`);
  // 火車：兩份同位置，而且一路往左；每一步和「平均速度 × 實際間隔」差不到 1px（或兩成）
  let apart = { d: 0 };
  const track = [];
  for (const f of frames) {
    const xs = f.far.filter((x) => x.alpha > 0.01 && x.train !== null).map((x) => x.train);
    if (!xs.length) { fails.add(`${label} 看不到火車：${at(f)}`); return null; }
    const d = Math.max(...xs) - Math.min(...xs);
    if (d > apart.d) apart = { d, f };
    track.push(xs[0]);
  }
  if (apart.d > MELT_TRAIN) fails.add(`${label} 兩份火車位置差 ${apart.d.toFixed(1)}px（${at(apart.f)}）`);
  const speed = (track[track.length - 1] - track[0]) / (frames[frames.length - 1].t - frames[0].t);
  if (!(speed < 0)) fails.add(`${label} 火車沒有往前（由右往左）開`);
  const odd = track.slice(1).findIndex((x, i) => {
    const want = speed * (frames[i + 1].t - frames[i].t);
    return x - track[i] > 0.1 || Math.abs(x - track[i] - want) > Math.max(1, Math.abs(want) * 0.2);
  });
  if (odd >= 0) fails.add(`${label} 火車前進不連續：${at(frames[odd])} 這一步 ${(track[odd + 1] - track[odd]).toFixed(1)}px（平均速度 ${speed.toFixed(0)}px/s）`);
  return { sum: `${Math.min(...sum).toFixed(2)}～${Math.max(...sum).toFixed(2)}`, apart: apart.d };
}

function judgeMelt(frames, label, fails) {
  const at = (f) => `t=${f.t.toFixed(2)}`;
  const far = judgeFar(frames, label, fails);
  if (!far) return;
  const note = [];
  for (const name of Object.keys(MELT_BANDS)) {
    const values = frames.map((f) => f.luma[name]);
    const first = values[0], last = values[values.length - 1];
    const jumps = values.slice(1).map((v, i) => Math.abs(v - values[i]));
    const big = Math.max(...jumps);
    note.push(`${name} ${first.toFixed(1)}→${last.toFixed(1)}（單步最大 ${big.toFixed(1)}）`);
    if (!(last < first)) fails.add(`${label} ${name}沒有整體變暗：${first.toFixed(1)} → ${last.toFixed(1)}`);
    if (big > MELT_STEP) fails.add(`${label} ${name}亮度單步變化 ${big.toFixed(1)}（${at(frames[jumps.indexOf(big)])}，上限 ${MELT_STEP}）`);
  }
  const land = frames.map((f) => f.land);
  const floor = Math.min(land[0], land[land.length - 1]) * MELT_KEEP;
  const low = frames.reduce((a, b) => (b.land < a.land ? b : a));
  if (!(low.land >= floor && low.land > 3)) fails.add(`${label} 山田帶出現空景：${at(low)} 圖層貢獻 ${low.land.toFixed(1)}（頭尾 ${land[0].toFixed(1)}／${land[land.length - 1].toFixed(1)}，需 ≥${floor.toFixed(1)}）`);
  console.log(`${label} ${note.join('、')}；不透明度和 ${far.sum}、火車差 ${far.apart.toFixed(2)}px、山田圖層貢獻 ${land[0].toFixed(1)}→最低 ${low.land.toFixed(1)}→${land[land.length - 1].toFixed(1)}`);
}

/** 展示 27.0～28.5 秒：?at= 定格每 0.05 秒查全部項目；真實時鐘播放逐畫格查不透明度和與火車。 */
async function meltChecks(browser, server, url, fails) {
  const full = withQuery(url, 'demo=1');
  // 換場最後一格舊景就移除；27.0 起、28.5 止
  const times = span(27, 28.5, 0.05);
  await Promise.all([390, 1280].map(async (width) => {
    const helper = await initHelper(browser);
    const frozen = [];
    for (const t of times) {
      const x = await open(browser, server, withQuery(full, `at=${t}`), width, { fixed: true, scale: 1 });
      await decode(x.page);
      await sleep(120);
      frozen.push({ t, ...(await meltFrame(x.page, helper)) });
      await x.context.close();
    }
    judgeMelt(frozen, `[日落→黃昏 ?at= ${width}]`, fails);
    // 真實播放（不裝假時鐘）。換場那一刻的計時器可能晚幾毫秒，從 27.05 起算
    const { context, page } = await open(browser, server, full, width, { real: true, scale: 1, init: markDemoStart });
    const played = await page.evaluate(([source]) => new Promise((resolve) => {
      const read = new Function(`return (${source})()`);
      const out = [];
      const tick = () => requestAnimationFrame(() => {
        const t = (document.timeline.currentTime - window.__demoStart) / 1000;
        if (t > 28.5) { resolve(out); return; }
        if (t >= 27.05) out.push({ t, far: read() });
        tick();
      });
      tick();
    }), [meltState.toString()]);
    await context.close();
    const label = `[日落→黃昏 播放 ${width}]`;
    if (played.length < 8) fails.add(`${label} 只取到 ${played.length} 個畫格`);
    else {
      const far = judgeFar(played, label, fails);
      if (far) console.log(`${label} 真實播放 ${played.length} 個畫格：不透明度和 ${far.sum}、火車差 ${far.apart.toFixed(2)}px`);
    }
    await helper.close();
  }));
}

// ---- 手機（831 以下）夜晚月亮 ----

const MOON_WIDTHS = [320, 360, 389, 390, 429, 430, 700];
const MOON_SEAMS = [[389, 390], [429, 430], [591, 592]];
const MOON_PHASES = [0.1, 0.25, 0.4, 0.5, 0.75];
const MOON_HOURS = ['19:30', '21:00', '0:00', '3:00', '4:20'];
const MOON_RIGHT = 8; // 月亮與倒影的像素距橫幅右緣
const MOON_LEFT = 1; // 左側只要求不貼邊
const MOON_GAP = 6; // 月亮圓盤距倒數卡與文字
const MOON_SEAM = 0.5; // 跨斷點時中心 x（橫幅寬 %）的差
const moonReflectLimit = (w) => Math.max(3, w * 0.01);

async function moonLayoutChecks(browser, server, url, fails) {
  const cases = MOON_PHASES.flatMap((moon) => MOON_HOURS.map((hour) => {
    const [h, m] = hour.split(':').map(Number);
    const value = (h < 12 ? h + 24 : h) + m / 60;
    // 和 moonChecks 同一套判準：升落進度 0.1～0.88 且照亮 ≥9% 時一定要看得到
    const progress = ((value - ((6 + moon * 24) % 24) + 48) % 24) / 12;
    return { moon, hour, key: `moon=${moon}&hour=${hour}`, should: progress >= 0.1 && progress <= 0.88 && (1 - Math.cos(2 * Math.PI * moon)) / 2 >= 0.09 };
  }));
  const widths = [...new Set([...MOON_WIDTHS, ...MOON_SEAMS.flat()])];
  const centers = new Map();
  const queue = [...widths];
  await Promise.all([0, 1, 2].map(async () => {
    while (queue.length) {
      const width = queue.shift();
      const full = MOON_WIDTHS.includes(width);
      const helper = await initHelper(browser);
      const found = new Map();
      let seen = 0;
      const worst = { right: Infinity, left: Infinity, gap: Infinity, off: 0, cloud: 0 };
      for (const item of cases) {
        const label = `[手機月亮 ${width} ${item.key}]`;
        const x = await open(browser, server, withQuery(url, `tone=night&${item.key}`), width, { fixed: true, time: TIMES.night, scale: 1 });
        await toneApplied(x.page, 'night');
        await decode(x.page);
        const info = await x.page.evaluate(() => {
          const hero = document.querySelector('.hero:not(.mini-hero)');
          document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 5000; });
          const box = hero.getBoundingClientRect();
          const moon = hero.querySelector('.moon');
          const shown = (el) => el && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
          if (!shown(moon)) return { width: box.width };
          const m = moon.getBoundingClientRect();
          const cx = m.left + m.width / 2, cy = m.top + m.height / 2, r = (m.width / 2) * (100 / 104);
          const gap = (q, inset = 0) => Math.hypot(cx - Math.max(q.left, Math.min(cx, q.right)), cy - Math.max(q.top + q.height * inset, Math.min(cy, q.bottom - q.height * inset))) - r;
          const rects = [...hero.querySelectorAll('.count-unit')].map((el) => gap(el.getBoundingClientRect()))
            .concat([...hero.querySelectorAll('h1, .hero-text p')].flatMap((el) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              return [...range.getClientRects()].map((q) => gap(q, 0.15));
            }));
          const reflections = [...hero.querySelectorAll('.gold, .sunglint, .path')].filter(shown)
            .map((el) => { const q = el.getBoundingClientRect(); return { name: el.getAttribute('class'), x: q.left + q.width / 2 - box.left }; });
          return { width: box.width, x: cx - box.left, y: cy - box.top, r, gap: Math.min(...rects), reflections };
        });
        let pixels = null;
        if (info.x !== undefined) {
          const alone = '.hero * { visibility: hidden !important; }';
          const only = `${alone} .hero :is(.moon, .moon-lit, .gold, .gold *, .sunglint, .sunglint *, .path) { visibility: visible !important; }`;
          const mark = '.moon-lit { fill: #ff00ff !important; } .moon { filter: none !important; }';
          const clouds = '.cloud { visibility: hidden !important; }';
          const shots = [await shotWith(x.page, only), await shotWith(x.page, alone)];
          // 雲在漂移的兩端各查一次
          const covers = [];
          for (const end of [2, 3]) {
            await x.page.evaluate((k) => document.querySelectorAll('.hero .cloud').forEach((c) => c.getAnimations().forEach((a) => {
              const t = a.effect.getTiming();
              a.currentTime = t.delay + k * t.duration;
            })), end);
            covers.push([await shotWith(x.page, mark), await shotWith(x.page, `${mark} ${clouds}`)]);
          }
          pixels = await helper.evaluate(async ([list, disc, pairs]) => {
            const [a, b] = await Promise.all(list.map(load));
            let n = 0, min = Infinity, max = -Infinity;
            for (let i = 0; i < a.data.length; i += 4) {
              if (delta(a, b, i) <= 8) continue;
              const px = (i / 4) % a.width;
              n += 1;
              min = Math.min(min, px);
              max = Math.max(max, px + 1);
            }
            let covered = 0;
            for (const pair of pairs) {
              const [p, q] = await Promise.all(pair.map(load));
              let count = 0;
              for (let y = Math.max(0, Math.floor(disc.y - disc.r)); y < Math.min(p.height, disc.y + disc.r); y += 1) {
                for (let px = Math.max(0, Math.floor(disc.x - disc.r)); px < Math.min(p.width, disc.x + disc.r); px += 1) {
                  if (Math.hypot(px + 0.5 - disc.x, y + 0.5 - disc.y) <= disc.r - 0.5 && delta(p, q, (y * p.width + px) * 4) > 12) count += 1;
                }
              }
              covered = Math.max(covered, count);
            }
            return { n, left: min, right: a.width - max, covered };
          }, [shots, { x: info.x, y: info.y, r: info.r }, covers]);
        }
        await x.context.close();
        if (!pixels || pixels.n < 4) {
          if (item.should) fails.add(`${label} 應該看得到月亮卻沒有`);
          continue;
        }
        seen += 1;
        found.set(item.key, (info.x / info.width) * 100);
        if (!full) continue;
        worst.right = Math.min(worst.right, pixels.right);
        worst.left = Math.min(worst.left, pixels.left);
        worst.gap = Math.min(worst.gap, info.gap);
        worst.cloud = Math.max(worst.cloud, pixels.covered);
        if (pixels.right < MOON_RIGHT) fails.add(`${label} 月亮或倒影距右緣只有 ${pixels.right}px（需 ≥${MOON_RIGHT}）`);
        if (pixels.left < MOON_LEFT) fails.add(`${label} 月亮或倒影被左緣切到`);
        if (info.gap < MOON_GAP) fails.add(`${label} 月亮距倒數卡或文字只有 ${info.gap.toFixed(1)}px（需 ≥${MOON_GAP}）`);
        if (pixels.covered > 2) fails.add(`${label} 雲蓋住月亮 ${pixels.covered} 個像素`);
        if (!info.reflections.length) fails.add(`${label} 找不到月亮的倒影`);
        for (const r of info.reflections) {
          worst.off = Math.max(worst.off, Math.abs(r.x - info.x));
          if (Math.abs(r.x - info.x) > moonReflectLimit(info.width)) fails.add(`${label} 倒影 ${r.name} 中心和月亮差 ${(r.x - info.x).toFixed(1)}px（上限 ${moonReflectLimit(info.width).toFixed(1)}）`);
        }
      }
      centers.set(width, found);
      if (full) console.log(`[手機月亮 ${width}] ${cases.length} 組中看得到 ${seen} 組；右側最少 ${worst.right}px、左側最少 ${worst.left}px、距卡片文字最近 ${worst.gap.toFixed(1)}px、雲蓋住最多 ${worst.cloud} 像素、倒影中心最大差 ${worst.off.toFixed(1)}px`);
      await helper.close();
    }
  }));
  for (const [a, b] of MOON_SEAMS) {
    let worst = null, n = 0;
    for (const [key, pct] of centers.get(a)) {
      if (!centers.get(b).has(key)) continue;
      n += 1;
      const d = Math.abs(centers.get(b).get(key) - pct);
      if (!worst || d > worst.d) worst = { d, key, a: pct, b: centers.get(b).get(key) };
    }
    if (!worst) { fails.add(`[手機月亮 ${a}→${b}] 沒有兩邊都看得到月亮的組合`); continue; }
    console.log(`[手機月亮 ${a}→${b}] ${n} 組，中心 x 最大差 ${worst.d.toFixed(2)}%`);
    if (worst.d > MOON_SEAM) fails.add(`[手機月亮 ${a}→${b}] 位置跳換：${worst.key} 由 ${worst.a.toFixed(1)}% 到 ${worst.b.toFixed(1)}%（上限差 ${MOON_SEAM}）`);
  }
}

/** 展示模式定格截圖。 */
async function demoStill(browser, server, url, width, at) {
  const { context, page, log } = await open(browser, server, withQuery(url, `demo=1&at=${at}`), width, { fixed: true });
  await decode(page);
  await page.evaluate(() => document.fonts.ready);
  await sleep(300);
  const png = await page.locator(HERO).first().screenshot();
  const problems = [...log.errors, ...log.missing, ...log.external.map((u) => `外部請求 ${u}`)];
  await context.close();
  if (problems.length) throw new Error(`[換場 at=${at} ${width}] 畫面不完整，不輸出：\n  ${problems.join('\n  ')}`);
  return png;
}

const transitionSteps = () => withTrial(async ({ browser, trial, url }) => {
  const sections = [];
  for (const width of [390, 1280]) {
    sections.push(`<h2>展示模式換場・瀏覽器寬度 ${width}px</h2>`);
    for (const change of CHANGES) {
      const items = [];
      for (const [when, offset] of [['前', -0.1], ['中', 0.75], ['後', 1.6]]) {
        const at = Math.round((change.at + offset) * 100) / 100;
        // 桌機的圖縮小顯示，整張才壓得到 4 MB 以下
        items.push(figure(`${TONE_NAMES[change.from]}→${TONE_NAMES[change.to]}・${when}（at=${at}）`, await demoStill(browser, trial, url, width, at), '', width === 1280 ? 0.55 : 1));
      }
      sections.push(`<div class="row">${items.join('')}</div>`);
    }
  }
  await sheet('transition-steps.png', sections.join(''));
});

async function check() {
  const { root, url } = target('trial');
  if (!fs.existsSync(path.join(root, url.split('?')[0]))) throw new Error(`頁面還不存在：${url}`);
  const only = option('tone');
  if (only && only !== 'demo' && !TONE_NAMES[only]) throw new Error(`--tone 只能是 ${[...Object.keys(TONE_NAMES), 'demo'].join('、')}`);
  const fails = new Set();
  const all = new Map();
  const server = await serve(root);
  const browser = await launch();
  const started = Date.now();
  try {
    const tones = only === 'demo' ? [] : only ? [only] : Object.keys(TONE_NAMES);
    const west = tones.filter((t) => WEST.includes(t));
    await capacity(browser, server, url, tones, fails);
    if (tones.includes('day')) {
      await skyEvenness(browser, server, url, fails);
      await cloudsBehindCards(browser, server, url, fails);
      await wheelCheck(browser, server, url, fails);
    }
    if (tones.includes('sunrise')) {
      await sunChecks(browser, server, url, fails);
      await sunRise(browser, server, url, fails);
      await sunPathChecks(browser, server, url, 'sunrise', fails);
    }
    if (west.length) {
      await sunsetChecks(browser, server, url, west, fails);
      await alignCheck(browser, server, url, west, fails);
      for (const tone of west) await trainCheck(browser, server, url, tone, fails);
      if (west.includes('sunset')) {
        await sunRise(browser, server, url, fails, 'sunset');
        await sunPathChecks(browser, server, url, 'sunset', fails);
      }
    }
    if (tones.includes('night')) {
      await moonChecks(browser, server, url, fails);
      await moonLayoutChecks(browser, server, url, fails);
    }
    if (tones.includes('night') || tones.includes('sunset')) await textOverlapChecks(browser, server, url, tones, fails);
    for (const tone of tones.filter((t) => t === 'dusk' || t === 'night')) {
      await beamCheck(browser, server, url, tone, fails);
      await runnerContrast(browser, server, url, tone, fails);
      await glowChecks(browser, server, url, tone, fails);
    }
    if (!only || only === 'demo') {
      await demoChecks(browser, server, url, fails);
      await transitionChecks(browser, server, url, fails);
      await toggleChecks(browser, server, url, fails);
      await runnerRounds(browser, server, url, fails);
      await liveChecks(browser, server, url, fails);
      await meltChecks(browser, server, url, fails);
    }
    for (const tone of tones) {
      await pageChecks(browser, server, withQuery(url, toneQuery(tone)), tone, fails, all);
      const variants = { night: [MOON, 0, 0.5].map((moon) => ({ moon })), sunrise: [0, 0.5, 1].map((sun) => ({ sun })), sunset: [0, 0.5, 1].map((sun) => ({ sun })), day: [{}], dusk: [{}] }[tone];
      for (const extra of variants) {
        const label = TONE_NAMES[tone] + Object.entries(extra).map(([k, v]) => ` ${k}=${v}`).join('');
        const narrow = ['sunset', 'dusk', 'night'].includes(tone) ? [320, 344, 591] : [];
        await contrast(browser, server, withQuery(url, toneQuery(tone, extra)), fails, { time: TIMES[tone], label, step: tone === 'day' ? 3 : 7, widths: [...narrow, 390, 700, 1280] });
      }
      console.log(`---- ${TONE_NAMES[tone]} 完成（累計 ${((Date.now() - started) / 1000).toFixed(0)}s）`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (all.size) console.log(`載入過的圖檔聯集：${all.size} 個，${kb([...all.values()].reduce((a, b) => a + b, 0))}`);
  if (fails.size) {
    console.error(`\n檢查失敗（${fails.size} 項）：\n- ${[...fails].join('\n- ')}`);
    process.exitCode = 1;
  } else console.log('\n檢查通過');
}

/** 單一時段的頁面檢查。 */
async function pageChecks(browser, server, url, tone, found, all) {
  const full = tone === 'day';
  const time = TIMES[tone];
  const tag = `[${TONE_NAMES[tone]}] `;
  const fails = { add: (message) => found.add(tag + message) };
    for (const width of Object.keys(VIEWS)) {
      const { context, page, log, start } = await open(browser, server, url, width, { init: watchStyles, time });
      await toneApplied(page, tone);
      // 分幾個時間點取樣，抓到晚一點才開始的動畫（車子進出場等）
      for (const t of full ? [0.3, 2, 5, 9, 13, 18] : [0.3, 5, 9]) {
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
      if (full) {
        const seam = await seams(browser, page, width);
        console.log(`[${width}] 檢查了 ${seam.count} 個循環動畫的接縫`);
        seam.bad.forEach((e) => fails.add(e));
      }
      await context.close();

      // 重新開一頁做分頁隱藏與車／跑者檢查，不受上面暫停動畫影響
      const live = await open(browser, server, url, width, { time });
      await until(live.start, 1);
      await visibility(live.page, width, fails);
      if (full) await motion(live.page, width, fails);
      await runnerFrames(live.page, width, fails);
      (await live.page.evaluate(findDeadAnimations)).forEach((e) => fails.add(`[${width}] 動畫沒生效：${e}`));
      await live.context.close();

      const still = await open(browser, server, url, width, { reducedMotion: 'reduce', time });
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
    await layout(browser, server, url, found, { time, label: tag, west: WEST.includes(tone) });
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

const COMMANDS = { current: () => shoot('current'), trial: () => shoot('trial'), compare, 'sunrise-steps': sunriseSteps, 'compare-tones': compareNight, 'compare-sunset': compareSunset, 'sunset-steps': sunsetSteps, 'transition-steps': transitionSteps, video, check, measure };
if (!COMMANDS[command]) {
  console.error(`用法：node compare.cjs ${Object.keys(COMMANDS).join('|')}`);
  process.exit(2);
}
COMMANDS[command]().catch((error) => { console.error(error.message); process.exit(1); });
