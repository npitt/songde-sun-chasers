'use strict';
// 首頁橫幅的截圖、並排比較與檢查工具。
// 用法（node compare.cjs …）：
//   current|trial [--tone sunrise|night] [--sun 0~1|auto] [--at 2,6,10] [--out 資料夾]
//   compare | sunrise-steps | compare-tones | video [--out 資料夾] [--page 試做頁]
//   check [--tone day|sunrise|night] [--page 試做頁]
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
const TIMES = { sunrise: new Date('2027-01-02T06:45:00+08:00'), night: new Date('2027-01-02T21:00:00+08:00') };
const MOON = 0.4;
const TONE_NAMES = { day: '白天', sunrise: '日出', night: '夜晚' };
const TIME_NAMES = { sunrise: '06:45', night: '21:00' };
const ROUND1 = 'd5d98b1'; // 第一輪的提交
const FRAME = 5; // 並排比較用的 ?frame 秒數
const toneQuery = (tone, { moon = MOON, sun } = {}) => [
  tone === 'day' ? '' : `tone=${tone}`, tone === 'night' ? `moon=${moon}` : '', tone === 'sunrise' && sun !== undefined ? `sun=${sun}` : '',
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
async function open(browser, { origin, root }, url, width, { reducedMotion = 'no-preference', init, time = NOON, fixed, paused, scale = 2 } = {}) {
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
  if (fixed) await page.clock.setFixedTime(time);
  else await page.clock.install({ time: paused ? new Date(time.getTime() - 1000) : time });
  await page.addInitScript((seed) => {
    let s = seed;
    Math.random = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
  }, SEED);
  if (init) await page.addInitScript(init);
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
const figure = (label, png, note = '') => {
  const width = png.readUInt32BE(16) / 2;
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

// ---- 影片 ----

const SEGMENTS = [
  { tone: 'day', from: 0, seconds: 7, label: '白天' },
  { tone: 'sunrise', from: 0, seconds: 8, label: '日出', extra: { sun: 'auto' } },
  { tone: 'night', from: 6, seconds: 5, label: '夜晚' },
];
const FPS = 30;

/** 開一頁時鐘暫停的試做頁，回傳「跳到第 t 秒」的函式（時鐘與動畫一起推進，時間只能往後）。 */
async function stepper(browser, server, url, tone) {
  const { context, page } = await open(browser, server, url, 1280, { time: TIMES[tone] || NOON, paused: true });
  await toneApplied(page, tone);
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
  let clock = 0;
  const seek = async (seconds) => {
    const ms = Math.round(seconds * 1000);
    if (ms > clock) { await page.clock.runFor(ms - clock); clock = ms; }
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
  return { context, page, seek };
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

async function video() {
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
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(frames, '%05d.jpg'),
      '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file]);
    fs.rmSync(frames, { recursive: true, force: true });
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
async function layout(browser, server, url, fails, { time, label = '' } = {}) {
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
        for (const layer of hero.querySelectorAll('.layer:not(.blocks)')) { // blocks 是單一物件，不必鋪滿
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
    if (!clouds.total) fails.add('找不到 .cloud，沒辦法檢查雲有沒有被切');
    clouds.worst.forEach((c) => fails.add(`${label}[橫幅 ${heroWidth}] ${c}`));
    console.log(`${label}[橫幅 ${heroWidth}] 雲 ${clouds.total} 朵，被邊緣切到 ${clouds.worst.length} 處`);
    const stops = await page.evaluate(findStopClashes);
    const tag = `${label}[橫幅 ${heroWidth}]`;
    if (stops.missing) fails.add(`${tag} 找不到 ${stops.missing}`);
    else {
      console.log(`${tag} 停靠：車與跑者重疊 ${stops.overlap.toFixed(0)}px、消波塊被車遮 ${stops.ratio === null ? '（找不到 blocks）' : `${(stops.ratio * 100).toFixed(1)}%`}`);
      if (stops.overlap > 0) fails.add(`${tag} 停靠的車和跑者水平重疊 ${stops.overlap.toFixed(0)}px`);
      if (!stops.blocks) fails.add(`${tag} 找不到 blocks 圖層`);
      else if (stops.ratio > 0.05) fails.add(`${tag} 停靠的車遮住消波塊 ${(stops.ratio * 100).toFixed(1)}%`);
    }
    const sky = await page.evaluate(findSkyGap);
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
async function contrast(browser, server, url, fails, { time, label: toneLabel, step, log: seen }) {
  await Promise.all([390, 700, 1280].map(async (width) => {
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
async function sunRise(browser, server, url, fails) {
  for (const width of [320, 390, 700, 1280]) {
    const label = `[日出 ${width} sun=auto]`;
    const { context, page } = await open(browser, server, withQuery(url, toneQuery('sunrise', { sun: 'auto' })), width, { fixed: true, time: TIMES.sunrise });
    await toneApplied(page, 'sunrise');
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
    if (!track) { fails.add(`${label} 太陽沒有緩升動畫`); continue; }
    const { points, span } = track;
    const low = points[0].up;
    const rise = points[points.length - 1].up - low;
    if (rise < 5) { fails.add(`${label} 太陽沒有上升（${rise.toFixed(1)}px）`); continue; }
    const drop = points.slice(1).reduce((max, p, i) => Math.max(max, points[i].up - p.up), 0);
    if (drop > 0.2) fails.add(`${label} 高度不是單調上升：有下降 ${drop.toFixed(1)}px`);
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
    console.log(`${label} ${span}s 升 ${rise.toFixed(0)}px；途中最長高度停頓 ${longest.toFixed(1)}s；最大速度變化 ${jump.toFixed(1)}px/s（最高速 ${peak.toFixed(1)}）`);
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

async function check() {
  const { root, url } = target('trial');
  if (!fs.existsSync(path.join(root, url.split('?')[0]))) throw new Error(`頁面還不存在：${url}`);
  const only = option('tone');
  if (only && !TONE_NAMES[only]) throw new Error(`--tone 只能是 ${Object.keys(TONE_NAMES).join('、')}`);
  const fails = new Set();
  const all = new Map();
  const server = await serve(root);
  const browser = await launch();
  const started = Date.now();
  try {
    const tones = only ? [only] : Object.keys(TONE_NAMES);
    await capacity(browser, server, url, tones, fails);
    if (tones.includes('day')) {
      await skyEvenness(browser, server, url, fails);
      await cloudsBehindCards(browser, server, url, fails);
      await wheelCheck(browser, server, url, fails);
    }
    if (tones.includes('sunrise')) {
      await sunChecks(browser, server, url, fails);
      await sunRise(browser, server, url, fails);
    }
    for (const tone of tones) {
      await pageChecks(browser, server, withQuery(url, toneQuery(tone)), tone, fails, all);
      const variants = { night: [MOON, 0, 0.5].map((moon) => ({ moon })), sunrise: [0, 0.5, 1].map((sun) => ({ sun })), day: [{}] }[tone];
      for (const extra of variants) {
        const label = TONE_NAMES[tone] + Object.entries(extra).map(([k, v]) => ` ${k}=${v}`).join('');
        await contrast(browser, server, withQuery(url, toneQuery(tone, extra)), fails, { time: TIMES[tone], label, step: tone === 'day' ? 3 : 7 });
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
    await layout(browser, server, url, found, { time, label: tag });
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

const COMMANDS = { current: () => shoot('current'), trial: () => shoot('trial'), compare, 'sunrise-steps': sunriseSteps, 'compare-tones': compareNight, video, check, measure };
if (!COMMANDS[command]) {
  console.error(`用法：node compare.cjs ${Object.keys(COMMANDS).join('|')}`);
  process.exit(2);
}
COMMANDS[command]().catch((error) => { console.error(error.message); process.exit(1); });
