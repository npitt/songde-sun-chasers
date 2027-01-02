'use strict';
// 首頁新版橫幅（設計第 2–6 節、第 8 節的前端測試 1–10）。多半用示範模式 ?hero=new 開啟；index.html 預設是 sea，關回 off 的行為由測試換掉開關來測。
// 時間用 page.clock 控制；一圈的動畫不等它跑，直接把動畫的 currentTime 撥到要看的那一刻。
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startStatic, routeContext, chromium, ROOT } = require('../helpers/web');

const INDEX = fs.readFileSync(path.join(ROOT, 'docs/index.html'), 'utf8');
const TONES = ['dawn', 'sunrise', 'day', 'sunset', 'dusk', 'night'];
const AT = { dawn: '05:15', sunrise: '06:45', day: '12:00', sunset: '17:15', dusk: '18:45', night: '21:00' };
const at = (clock, date = '2026-12-29') => new Date(`${date}T${clock.length === 5 ? `${clock}:00` : clock}+08:00`);
const ON = 'main .hero[data-scene-on]';

let site; let browser; let images;
before(async () => {
  site = await startStatic();
  browser = await chromium.launch();
  images = await import(pathToFileURL(path.join(ROOT, 'docs/js/hero-images.js')).href);
});
after(async () => { await browser?.close(); await site?.close(); });

// 頁面裡的量測工具
function tools() {
  const root = () => document.querySelector('main .hero .sb');
  const T = {
    q: (sel) => root().querySelector(sel),
    /** 一圈的動畫（不含樣式的 animation、transition，也不含整個場景的淡入與換場計時）。 */
    lapAnims: () => root().getAnimations({ subtree: true }).filter((a) => !a.animationName && !a.transitionProperty && a.effect.target !== root() && a.effect.getTiming().duration > 3000),
    duration: () => T.q('.sb-runner').getAnimations()[0].effect.getTiming().duration / 1000,
    seek(seconds) { for (const a of T.lapAnims()) { a.pause(); a.currentTime = seconds * 1000; } },
    /** 讓這一圈自然結束；回傳時下一圈（或換場）已經開始。 */
    endLap: () => new Promise((resolve) => {
      const runner = T.q('.sb-runner').getAnimations()[0];
      runner.addEventListener('finish', () => resolve(), { once: true });
      runner.currentTime = runner.effect.getTiming().duration - 20;
      runner.play();
    }),
    /** 實際看得到的不透明度：往上乘到橫幅；display:none、visibility:hidden 算 0。 */
    opacity(el) {
      if (!el || getComputedStyle(el).visibility === 'hidden') return 0;
      let value = 1;
      for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none') return 0;
        value *= Number(style.opacity);
      }
      return value;
    },
    x: (sel) => { const el = T.q(sel); return el ? el.getBoundingClientRect().left - root().getBoundingClientRect().left : null; },
    tone: () => root()?.dataset.tone,
    parts: () => [...root().querySelectorAll('.sb-scene')].map((el) => el.dataset.tone),
    feet: () => T.q('.sb-runner .sb-fig').getBoundingClientRect().bottom - root().getBoundingClientRect().bottom,
  };
  /** 逐格撥時間前先把停靠的骨架建出來：先暫停收起的鬧鐘，再讓打開的鬧鐘響完，等該畫的骨架都畫出來。 */
  T.openRigs = async () => {
    const scene = root();
    const marks = scene.getAnimations().filter((a) => a.id === 'sb-close' || a.id === 'sb-open');
    if (!marks.length) return;
    for (const a of marks) if (a.id === 'sb-close') a.pause();
    for (const a of marks) if (a.id === 'sb-open' && a.playState !== 'finished') a.finish();
    const waiting = () => [...scene.querySelectorAll('.sb-rig:not([data-off])')].some((el) => !el.closest('[data-off]') && el.querySelector('svg').style.display === 'none');
    for (let i = 0; i < 120 && waiting(); i += 1) await new Promise((r) => requestAnimationFrame(r));
    if (waiting()) throw new Error('骨架沒有建出來');
  };
  window.T = T;
}
function seeded(seed) {
  let a = seed;
  Math.random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 開首頁。query 接在 ?mock=1&hero=new&role=none 後面；raw 指定整段查詢字串。
 * before(context, page) 在開頁前掛路由或初始化腳本。wait：'scene' 等新橫幅蓋上，'sky' 只等天色畫好。
 */
async function open({ query = '', raw, time = at('12:00'), width = 390, height = 844, reduced = false, before: prepare, wait = 'scene', off = false, scale = 1 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', deviceScaleFactor: scale, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const external = [];
  await routeContext(context, { external });
  if (off) await context.route('**/docs/index.html*', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: INDEX.replace('data-scene="sea"', 'data-scene="off"') }));
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.addInitScript(seeded, 7);
  await page.addInitScript(tools);
  await prepare?.(context, page);
  await page.clock.install({ time });
  await page.goto(`${site.origin}/docs/index.html${raw ?? `?mock=1&hero=new&role=none${query}`}`);
  await page.locator('main .hero[data-sky]').waitFor();
  if (wait === 'scene') await page.locator(ON).waitFor();
  return { page, context, errors, requests, external };
}
async function using(options, run) {
  const opened = await open(options);
  try {
    await run(opened);
    assert.deepEqual(opened.errors, [], '不可有未處理的錯誤');
  } finally { await opened.context.close(); }
}
const heroImages = (requests) => [...new Set(requests.filter((u) => u.includes('/img/hero/')).map((u) => u.slice(u.indexOf('img/hero/'))))].sort();
const setFiles = (tone, width, car) => images.setFor(tone, width, car).map((name) => images.IMAGES[name].file);
const height = (page) => page.evaluate(() => document.querySelector('main .hero').getBoundingClientRect().height);
const scene = (page) => page.evaluate(() => {
  const hero = document.querySelector('main .hero');
  return {
    on: hero.hasAttribute('data-scene-on'), roots: hero.querySelectorAll('.sb').length, shown: !!hero.querySelector('.sb')?.checkVisibility(),
    oldRunner: hero.querySelector('#runner').checkVisibility(),
  };
});
const OLD = { on: false, oldRunner: true };
/** 跳到指定時間並讓頁面立刻重畫（等同每分鐘那一次通知）。 */
const jump = async (page, time) => {
  await page.clock.setSystemTime(time);
  await page.evaluate(async () => (await import('./js/sky.js')).refreshSky());
};
const setHidden = (page, hidden) => page.evaluate((value) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const toneIs = (page, tone) => page.waitForFunction((name) => window.T.tone() === name, tone);
/** 逐格看完這一圈。 */
const sample = (page, step = 0.2) => page.evaluate(async (gap) => {
  const { T } = window;
  await T.openRigs();
  const duration = T.duration();
  const width = document.querySelector('main .hero').clientWidth;
  const frames = [];
  const box = () => T.q('.sb-runner').closest('.sb').getBoundingClientRect();
  for (let t = 0; t < duration; t += gap) {
    T.seek(t);
    const says = [...T.q('.sb-runner').closest('.sb').querySelectorAll('.sb-say')].filter((el) => el.textContent && T.opacity(el) > 0.5).map((el) => {
      const r = el.getBoundingClientRect();
      const b = box();
      return { who: el.parentElement.className.match(/sb-(runner|car|dog)/)[1], text: el.textContent, inside: r.left >= b.left - 0.5 && r.right <= b.right + 0.5 };
    });
    frames.push({
      t, says, runner: T.x('.sb-runner'), car: T.x('.sb-car'), dog: T.x('.sb-dog'), crew: T.x('.sb-crew'), buddy: T.x('.sb-buddy'), train: T.x('.sb-train'),
      crewSeen: T.opacity(T.q('.sb-crew')), drinking: T.opacity(T.q('.sb-runner .sb-drinking')), photo: T.opacity(T.q('.sb-runner .sb-photo')),
      running: T.opacity(T.q('.sb-runner .sb-running')), flash: T.opacity(T.q('.sb-flash')), feet: T.feet(),
      sun: T.q('.sb-sun i')?.getBoundingClientRect().width ?? 0,
    });
  }
  return { duration, width, frames };
}, step);
const seen = (x, width, size = 30) => x !== null && x + size > 0 && x < width;

describe('首頁新版橫幅', { concurrency: 4 }, () => {
  // ── 測試 1 ──
  for (const tone of TONES) {
    test(`${tone}：畫面是該時段，只下載該組圖（390 寬）`, () => using({ query: `&tone=${tone}&ride=suv` }, async ({ page, requests }) => {
      assert.deepEqual(await scene(page), { on: true, roots: 1, shown: true, oldRunner: false });
      const view = await page.evaluate(() => ({ root: window.T.tone(), parts: window.T.parts(), sky: document.querySelector('main .hero').dataset.sky }));
      assert.deepEqual(view, { root: tone, parts: [tone, tone, tone], sky: tone });
      assert.deepEqual(heroImages(requests), setFiles(tone, 390, 'suv').sort());
      await page.waitForFunction(() => [...document.querySelectorAll('.sb img')].every((i) => i.complete));
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.sb img[data-img]')].filter((i) => !i.naturalWidth).map((i) => i.dataset.img)), [], '沒有破圖');
      // 類別與 id 在實際畫面上也都是 sb-
      assert.deepEqual(await page.evaluate(() => [...new Set([...document.querySelectorAll('.sb, .sb *')].flatMap((el) => [...el.classList, ...(el.id ? [el.id] : [])]))].filter((n) => n !== 'sb' && !n.startsWith('sb-'))), []);
    }));
  }

  test('桌機寬度只下載桌機那一組與抽中的車', () => using({ query: '&tone=sunset&ride=white', width: 1280 }, async ({ page, requests }) => {
    assert.deepEqual(heroImages(requests), setFiles('sunset', 1280, 'white').sort());
    assert.equal(await page.locator('.sb-car').getAttribute('data-car'), 'white');
  }));

  for (const [tone, rises] of [['sunrise', true], ['sunset', false]]) {
    test(`${tone} 的日盤高度隨 sun 參數${rises ? '上升' : '下沉'}`, async () => {
      const tops = [];
      for (const sun of [0, 0.5, 1]) {
        await using({ query: `&tone=${tone}&sun=${sun}&ride=suv` }, async ({ page }) => {
          tops.push(await page.evaluate(() => window.T.q('.sb-sun i').getBoundingClientRect().top - window.T.q('.sb-sun').closest('.sb').getBoundingClientRect().top));
        });
      }
      const sorted = [...tops].sort((a, b) => (rises ? b - a : a - b));
      assert.deepEqual(tops, sorted, `${tops}`);
      assert.ok(Math.abs(tops[2] - tops[0]) > 20, `移動太少：${tops}`);
    });
  }

  test('離下一段 5 分鐘內才先下載下一組圖', () => using({ query: '&ride=suv', time: at('16:20') }, async ({ page, requests }) => {
    assert.deepEqual(heroImages(requests), setFiles('day', 390, 'suv').sort());
    const both = [...new Set([...setFiles('day', 390, 'suv'), ...setFiles('sunset', 390, 'suv')])].sort();
    await jump(page, at('16:26'));
    for (let i = 0; i < 100 && heroImages(requests).length < both.length; i += 1) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(heroImages(requests), both);
  }));

  // ── 測試 2：失敗與延遲 ──
  const FAILURES = {
    '圖全部 404': ['**/docs/img/hero/**', () => true],
    '只有一張圖 404': ['**/docs/img/hero/dog.*', () => true],
    '場景樣式檔 404': ['**/docs/css/hero-banner.css', () => true],
    '場景程式 404': ['**/docs/js/hero-scene.js', () => true],
  };
  for (const [name, [pattern]] of Object.entries(FAILURES)) {
    test(`${name}：開頁停在舊橫幅，倒數照走、不跳版`, async () => {
      await using({
        wait: 'sky', before: (context) => context.route(pattern, (r) => r.fulfill({ status: 404, body: '' })),
      }, async ({ page }) => {
        const start = await height(page);
        await page.waitForLoadState('networkidle');
        const seconds = () => page.locator('#countdown .count-value').last().textContent();
        const first = await seconds();
        await page.clock.runFor(3000);
        assert.notEqual(await seconds(), first, '倒數照走');
        const state = await scene(page);
        assert.deepEqual({ on: state.on, oldRunner: state.oldRunner }, OLD);
        assert.equal(state.shown, false, '沒有蓋上半套的新場景');
        assert.ok(Math.abs(await height(page) - start) <= 1);
        // 舊橫幅沒有被暫停：跑者在跑、補給車照樣會來
        await page.clock.fastForward(100000);
        await page.locator('main .hero .hero-car.passing').waitFor({ state: 'attached' });
        assert.ok(await page.evaluate(() => document.querySelector('main .hero .hero-runner').getAnimations().some((a) => a.playState === 'running')));
      });
    });
  }

  test('開頁圖片失敗後，恢復連線（online）會換上新橫幅', () => {
    let broken = true;
    return using({ wait: 'sky', before: (context) => context.route('**/docs/img/hero/**', (r) => (broken ? r.abort() : r.continue())) }, async ({ page }) => {
      await page.waitForLoadState('networkidle');
      assert.equal((await scene(page)).on, false);
      broken = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.locator(ON).waitFor();
    });
  });

  test('圖片延遲：載完前是舊橫幅（可點、高度相同），載完才蓋上；焦點移到新跑者', () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    return using({ wait: 'sky', before: (context) => context.route('**/docs/img/hero/**', async (r) => { await gate; await r.continue(); }) }, async ({ page }) => {
      await page.locator('link[href$="hero-banner.css"]').waitFor({ state: 'attached' });
      const start = await height(page);
      const state = await scene(page);
      assert.deepEqual({ on: state.on, oldRunner: state.oldRunner, shown: state.shown }, { ...OLD, shown: false });
      await page.locator('#runner').dispatchEvent('click');
      assert.match(await page.locator('#cheer').textContent(), /！$/);
      await page.locator('#runner').focus();
      release();
      await page.locator(ON).waitFor();
      assert.ok(Math.abs(await height(page) - start) <= 1);
      assert.equal(await page.evaluate(() => document.activeElement.className), 'sb-runner');
    });
  });

  test('換時段時下一組圖失敗：留在現景繼續播放；恢復後等該圈跑完才換', () => {
    let broken = true;
    const west = /ridge|fields|rim|rail|road-|west-cloud|train/;
    return using({
      query: '&ride=suv&event=none', time: at('16:29'),
      before: (context) => context.route('**/docs/img/hero/**', (r) => (broken && west.test(r.request().url()) ? r.abort() : r.continue())),
    }, async ({ page }) => {
      let loaded = 0;
      let failed = 0;
      page.on('requestfinished', (r) => { if (west.test(r.url())) loaded += 1; });
      page.on('requestfailed', (r) => { if (west.test(r.url())) failed += 1; });
      const total = setFiles('sunset', 390, 'suv').filter((f) => west.test(f)).length;
      const until = async (done) => { for (let i = 0; i < 200 && !done(); i += 1) await new Promise((r) => setTimeout(r, 50)); assert.ok(done()); };
      await jump(page, at('16:30:10'));
      await until(() => failed >= total);
      await page.evaluate(() => window.T.endLap());
      assert.deepEqual(await scene(page), { on: true, roots: 1, shown: true, oldRunner: false });
      assert.deepEqual(await page.evaluate(() => window.T.parts()), ['day', 'day', 'day']);
      broken = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await until(() => loaded >= total);
      await page.clock.runFor(1000);
      assert.deepEqual(await page.evaluate(() => window.T.parts()), ['day', 'day', 'day'], '圖到了也要等這一圈跑完');
      await page.evaluate(() => window.T.endLap());
      await toneIs(page, 'sunset');
    });
  });

  test('節省流量模式：不下載場景的圖，留在舊橫幅', () => using({
    wait: 'sky', before: (context, page) => page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } })),
  }, async ({ page, requests }) => {
    await page.waitForLoadState('networkidle');
    assert.deepEqual(heroImages(requests), []);
    assert.equal((await scene(page)).on, false);
  }));

  // ── 只缺車款圖時改用另一台 ──
  const BODY = { white: /\/white-(body|gloss)/, suv: /\/car-(body|gloss)/ };
  const DRAW = { white: 0.1, suv: 0.9 }; // 固定亂數，抽車落在哪一台
  /** 固定抽到 car，網址符合 broken 任一項的圖載不到。 */
  const drawn = (car, broken = []) => async (context, page) => {
    await page.addInitScript((value) => { Math.random = () => value; }, DRAW[car]);
    await context.route('**/docs/img/hero/**', (r) => (broken.some((re) => re.test(r.request().url())) ? r.abort() : r.continue()));
  };
  const carRequests = (requests, car) => requests.filter((u) => BODY[car].test(u));
  const quiet = async (page, requests) => {
    for (let i = 0; i < 15; i += 1) {
      const count = requests.length;
      await page.waitForTimeout(400);
      if (requests.length === count) return;
    }
    assert.fail(`請求一直沒有停（${requests.length} 個），疑似無限重試`);
  };
  for (const [car, other] of [['white', 'suv'], ['suv', 'white']]) {
    test(`抽到 ${car}、線上正常：只請求這一台的圖`, () => using({ before: drawn(car) }, async ({ page, requests }) => {
      await quiet(page, requests);
      assert.equal(await page.locator('.sb-car').getAttribute('data-car'), car);
      assert.ok(carRequests(requests, car).length >= 2);
      assert.deepEqual(carRequests(requests, other), []);
    }));

    for (const [name, broken] of [['整台', BODY[car]], ['只缺高光', new RegExp(`/${car === 'suv' ? 'car' : 'white'}-gloss`)]]) {
      test(`抽到 ${car} 但圖載不到（${name}）：改用 ${other}，備齊才換上`, () => {
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        return using({
          wait: 'sky',
          before: async (context, page) => {
            await drawn(car, [broken])(context, page);
            // 另一台的車身先卡住（後掛的路由先處理）
            await context.route((url) => BODY[other].test(url.pathname) && url.pathname.includes('-body'), async (r) => { await gate; await r.continue(); });
          },
        }, async ({ page, requests }) => {
          for (let i = 0; i < 100 && !carRequests(requests, other).length; i += 1) await page.waitForTimeout(50);
          await page.waitForTimeout(500);
          assert.equal((await scene(page)).on, false, '另一台還沒備齊就蓋上了');
          release();
          await page.locator(ON).waitFor();
          assert.equal(await page.locator('.sb-car').getAttribute('data-car'), other);
          assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.sb-car img')].filter((i) => !i.complete || !i.naturalWidth).map((i) => i.src)), []);
        });
      });
    }

    test(`抽到 ${car}、兩台車都載不到：留在舊橫幅，不無限重試`, () => using({ wait: 'sky', before: drawn(car, [BODY.white, BODY.suv]) }, async ({ page, requests }) => {
      await quiet(page, requests);
      const { on, oldRunner, shown } = await scene(page);
      assert.deepEqual({ on, oldRunner, shown }, { on: false, oldRunner: true, shown: false });
      const count = () => [carRequests(requests, car).length, carRequests(requests, other).length];
      const first = count();
      assert.ok(first[0] >= 2 && first[0] <= 4 && first[1] >= 2 && first[1] <= 4, `${first}`);
      // 下一分鐘最多再各試一輪
      await page.clock.fastForward(61000);
      await quiet(page, requests);
      const second = count();
      assert.ok(second[0] - first[0] <= 2 && second[1] - first[1] <= 2, `${first} → ${second}`);
    }));

    test(`抽到 ${car}、風景圖也缺：不換車，留在舊橫幅`, () => using({ wait: 'sky', before: drawn(car, [BODY[car], /\/sea-/]) }, async ({ page, requests }) => {
      await quiet(page, requests);
      assert.equal((await scene(page)).on, false);
      assert.deepEqual(carRequests(requests, other), [], '風景缺時不該去抓另一台');
    }));

    test(`?ride=${car} 指定的車載不到：不替換`, () => using({ query: `&ride=${car}`, wait: 'sky', before: drawn(other, [BODY[car]]) }, async ({ page, requests }) => {
      await quiet(page, requests);
      assert.equal((await scene(page)).on, false);
      assert.deepEqual(carRequests(requests, other), []);
    }));
  }

  // 破曉的藍車另有一張高光圖（car-gloss-sunrise），夜裡用不到，可以只讓換時段那一次缺車
  for (const [name, broken, want] of [['只缺抽中那台：換場時改用白車', [/car-gloss-sunrise/], 'dawn'], ['兩台都缺：留在現景與原本的車', [/car-gloss-sunrise/, BODY.white], 'night']]) {
    test(`換時段時${name}`, () => using({ query: '&event=none', time: at('04:29'), before: drawn('suv', broken) }, async ({ page, requests }) => {
      await quiet(page, requests);
      await jump(page, at('04:30:10'));
      await quiet(page, requests);
      await page.evaluate(() => window.T.endLap());
      await page.waitForFunction((tone) => window.T.tone() === tone && window.T.parts().length === 3, want);
      assert.equal(await page.locator('.sb-car').getAttribute('data-car'), want === 'dawn' ? 'white' : 'suv');
      assert.equal((await scene(page)).on, true);
    }));
  }

  // ── 測試 3：不跳版 ──
  for (const width of [320, 360, 390, 430, 600, 768, 1280]) {
    test(`${width} 寬：載入前後、六個時段、長標籤、賽事中，橫幅高度差 ≤1px`, () => {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      return using({ width, time: at(AT.dawn), wait: 'sky', before: (context) => context.route('**/docs/img/hero/**', async (r) => { await gate; await r.continue(); }) }, async ({ page }) => {
        await page.locator('link[href$="hero-banner.css"]').waitFor({ state: 'attached' });
        const heights = { 載入前: await height(page) };
        release();
        await page.locator(ON).waitFor();
        for (const tone of TONES) {
          await jump(page, at(AT[tone]));
          await toneIs(page, tone);
          heights[tone] = await height(page);
        }
        await jump(page, at('12:00', '2027-04-10'));
        await page.clock.runFor(2000);
        await page.locator('.count-done').waitFor();
        await toneIs(page, 'day');
        heights.賽事中 = await height(page);
        const values = Object.values(heights);
        assert.ok(Math.max(...values) - Math.min(...values) <= 1, JSON.stringify(heights));
      });
    });
  }

  test('長標籤（兩行）時，新舊橫幅高度一樣，換上時不跳', async () => {
    for (const width of [320, 390, 1280]) {
      await using({ width }, async ({ page }) => {
        const measure = () => page.evaluate(() => {
          document.querySelector('.count-label').textContent = '距離 4/10（六）06:00（暫定，隊伍起跑時間還沒設定）還有';
          const hero = document.querySelector('main .hero');
          const after = hero.getBoundingClientRect().height;
          hero.removeAttribute('data-scene-on');
          hero.querySelector('.sb').hidden = true;
          const before = hero.getBoundingClientRect().height;
          hero.setAttribute('data-scene-on', '');
          hero.querySelector('.sb').hidden = false;
          return [before, after];
        });
        const [before_, after_] = await measure();
        assert.ok(Math.abs(before_ - after_) <= 1, `${width}: ${before_} → ${after_}`);
      });
    }
  });

  // ── 測試 4：換場 ──
  /** 換場中逐格看：撥動換場的動畫。回傳每一格的太陽（含月亮）、路面、跑者、舊新中遠景的不透明度。 */
  const swapFrames = () => {
    const { T } = window;
    const root = T.q('.sb-runner').closest('.sb');
    const anims = root.getAnimations({ subtree: true }).filter((a) => /^sb-(in|out)$/.test(a.animationName) || (!a.animationName && !a.transitionProperty && [1500, 750].includes(a.effect.getTiming().duration)));
    for (const a of anims) a.pause();
    const frames = [];
    for (let ms = 0; ms < 1500; ms += 50) {
      for (const a of anims) a.currentTime = ms;
      const far = [...root.querySelectorAll('.sb-part-far')];
      const suns = far.reduce((n, part) => n + [part.querySelector('.sb-sun i'), part.querySelector('.sb-moon')]
        .filter((el) => el && el.getBoundingClientRect().width > 0 && T.opacity(el) > 0.02).length, 0);
      frames.push({
        ms, suns, far: far.map((el) => T.opacity(el)), road: Math.max(...[...root.querySelectorAll('.sb-part-road')].map((el) => T.opacity(el))),
        sky: Math.max(...[...root.querySelectorAll('.sb-part-sky')].map((el) => T.opacity(el))),
        runner: T.opacity(T.q('.sb-runner .sb-running')), feet: T.feet(), parts: root.querySelectorAll('.sb-scene').length,
      });
    }
    for (const a of anims) { a.currentTime = 1400; a.play(); }
    return frames;
  };
  for (const [from, start, next, to] of [['sunrise', '07:29', '07:30:10', 'day'], ['day', '16:29', '16:30:10', 'sunset'], ['dusk', '19:29', '19:30:10', 'night'], ['night', '04:29', '04:30:10', 'dawn']]) {
    test(`${from}→${to}：等該圈跑完；先退舊景再出新景，最多一顆太陽，路面與跑者都在，舊景移除`, () => using({ query: '&ride=suv&event=none&moon=0.5', time: at(start) }, async ({ page }) => {
      const feet = await page.evaluate(() => window.T.feet());
      await page.waitForLoadState('networkidle');
      await jump(page, at(next));
      await page.waitForLoadState('networkidle');
      await page.clock.runFor(2000);
      assert.deepEqual(await page.evaluate(() => [window.T.tone(), ...window.T.parts()]), [from, from, from, from], '這一圈還沒跑完，不換');
      const frames = await page.evaluate(`(async () => { await window.T.endLap(); return (${swapFrames})(); })()`);
      assert.equal(frames[0].parts, 6, '換場中新舊各三層');
      for (const f of frames) {
        const label = `${f.ms}ms ${JSON.stringify(f)}`;
        assert.ok(f.suns <= 1, `同時兩顆太陽／月亮：${label}`);
        assert.ok(f.road > 0.99, `路面不見：${label}`);
        assert.ok(f.sky > 0.99, `天空透明：${label}`);
        assert.ok(f.runner === 1 || f.runner === 0, label);
        assert.ok(Math.abs(f.feet - feet) <= 0.6, `跑者腳底移動：${label}`);
        const [old, fresh] = f.far;
        assert.ok(Math.min(old, fresh) < 0.02, `中遠景重疊：${label}`);
        if (f.ms < 650) assert.ok(old > 0 && fresh < 0.02, `0–0.7 秒是舊景退場：${label}`);
        if (f.ms >= 700 && f.ms <= 800) assert.ok(old < 0.02 && fresh < 0.02, `0.7–0.8 秒兩景都不在：${label}`);
        if (f.ms > 850) assert.ok(old < 0.02 && fresh > 0, `0.8 秒後是新景：${label}`);
      }
      await page.waitForFunction(() => window.T.parts().length === 3);
      assert.deepEqual(await page.evaluate(() => [window.T.tone(), ...window.T.parts()]), [to, to, to, to]);
      // 換完後人車換成新時段的樣子，跑者仍站在同一條線上
      const now = await page.evaluate(() => window.T.feet());
      assert.ok(Math.abs(now - feet) <= 0.6, `跑者腳底移動：${feet} → ${now}`);
    }));
  }

  test('日落→黃昏：不退景，同一組山田鐵道路面保留、3 秒漸暗、火車位置連續', () => using({ query: '&ride=suv&event=train&train=0', time: at('17:59') }, async ({ page }) => {
    // 加快動畫時間軸，讓火車自然開進畫面（撥動單支動畫的話，換場重排時會被對時蓋掉）
    const rate = await page.context().newCDPSession(page);
    await rate.send('Animation.enable');
    await rate.send('Animation.setPlaybackRate', { playbackRate: 8 });
    await page.waitForFunction(() => window.T.x('.sb-train') < 200);
    await rate.send('Animation.setPlaybackRate', { playbackRate: 1 });
    // 火車等速：同寬度路過汽車的 2 倍。之後每次量位置都連同時間軸一起記，才能精算該在哪裡
    const speed = ((await page.evaluate(() => document.querySelector('main .hero').clientWidth)) + 72 + 12) / 7 * 2;
    const before_ = await page.evaluate(() => {
      const { T } = window;
      window.__keep = ['.sb-ridges', '.sb-rail', '.sb-road', '.sb-train', '.sb-runner'].map((s) => T.q(s));
      return { x: T.x('.sb-train'), at: document.timeline.currentTime };
    });
    const expected = (at) => before_.x - (speed * (at - before_.at)) / 1000;
    await jump(page, at('18:00:10'));
    const mid = await page.evaluate(() => {
      const { T } = window;
      const root = T.q('.sb-runner').closest('.sb');
      const fades = root.getAnimations({ subtree: true }).filter((a) => !a.animationName && !a.transitionProperty && a.effect.getTiming().duration === 3000);
      const samples = [];
      for (const ms of [0, 1500, 2990]) {
        for (const a of fades) { a.pause(); a.currentTime = ms; }
        const over = [...root.querySelectorAll('.sb-part-far')].at(-1);
        samples.push({
          over: T.opacity(over),
          // 原來那份和黃昏那份兩兩相加（相加混色），加起來要一直是完整的一景
          base: window.__keep.slice(0, 3).map((el) => T.opacity(el)),
          blend: getComputedStyle(over).mixBlendMode,
          attached: window.__keep.every((el) => el.isConnected),
          at: document.timeline.currentTime,
          trains: [...root.querySelectorAll('.sb-train')].map((el) => el.getBoundingClientRect().left - root.getBoundingClientRect().left),
          far: root.querySelectorAll('.sb-part-far').length, leaving: root.querySelectorAll('.sb-leave, .sb-enter').length,
        });
      }
      for (const a of fades) a.play();
      return samples;
    });
    assert.deepEqual(mid.map((s) => Math.round(s.over * 100) / 100), [0, 0.5, 1], '3 秒漸暗');
    for (const s of mid) {
      assert.equal(s.attached, true, '原來的山、鐵道、路面全程都在');
      // 疊法二選一：原景不動、黃昏蓋上去；或兩份等速對調並相加混色。任何一刻都不能透出底色
      assert.ok(s.base.every((v) => Math.abs(v - 1) < 0.02 || (s.blend === 'plus-lighter' && Math.abs(v + s.over - 1) < 0.02)), JSON.stringify(s));
      assert.equal(s.leaving, 0, '沒有退景');
      assert.ok(s.trains.length === 2 && Math.abs(s.trains[0] - s.trains[1]) < 0.5 && Math.abs(s.trains[0] - expected(s.at)) < 3, `火車跳位：應在 ${expected(s.at)}，實際 ${s.trains}`);
    }
    await page.waitForFunction(() => window.T.parts().length === 3);
    const after_ = await page.evaluate(() => ({
      same: ['.sb-ridges', '.sb-rail', '.sb-road', '.sb-train', '.sb-runner'].every((s, i) => window.T.q(s) === window.__keep[i]), parts: window.T.parts(), x: window.T.x('.sb-train'), at: document.timeline.currentTime,
    }));
    assert.deepEqual([after_.same, after_.parts], [true, ['dusk', 'dusk', 'dusk']]);
    assert.ok(Math.abs(after_.x - expected(after_.at)) < 3, `火車位置不連續：應在 ${expected(after_.at)}，實際 ${after_.x}`);
  }));

  test('日落→黃昏時車在路上：等車離場才變', () => using({ query: '&ride=suv&event=car', time: at('17:59') }, async ({ page }) => {
    await jump(page, at('18:00:10'));
    await page.clock.runFor(1000);
    assert.equal(await page.evaluate(() => window.T.tone()), 'sunset');
    await page.evaluate(() => window.T.endLap());
    await toneIs(page, 'dusk');
  }));

  // 不必等這一圈的四種情況
  const IMMEDIATE = {
    分頁隱藏: async (page) => { await setHidden(page, true); await jump(page, at('16:30:10')); },
    捲出畫面: async (page) => {
      await page.addStyleTag({ content: 'body { padding-bottom: 3000px; }' });
      await page.evaluate(() => window.scrollTo(0, 2000));
      await page.waitForFunction(() => window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
      await jump(page, at('16:30:10'));
    },
    睡眠醒來: async (page) => { await jump(page, at('16:45')); },
    減少動態: async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForFunction(() => window.T.duration() === 70);
      await jump(page, at('16:30:10'));
    },
  };
  for (const [name, run] of Object.entries(IMMEDIATE)) {
    test(`${name}時換時段：立即換、不淡化`, () => using({ query: '&ride=suv&event=none', time: at('16:29') }, async ({ page }) => {
      await page.waitForLoadState('networkidle');
      await run(page);
      await toneIs(page, 'sunset');
      assert.deepEqual(await page.evaluate(() => [window.T.parts(), document.querySelectorAll('.sb-enter, .sb-leave').length]), [['sunset', 'sunset', 'sunset'], 0]);
      assert.equal((await scene(page)).on, true);
    }));
  }

  test('睡眠醒來仍在同一時段後，之後的換時段照樣等該圈跑完', () => using({ query: '&ride=suv&event=none', time: at('12:00') }, async ({ page, requests }) => {
    await jump(page, at('16:27')); // 睡了四個多小時，醒來還是白天
    // 下一組圖（日落）先載好
    const want = setFiles('sunset', 390, 'suv');
    for (let i = 0; i < 100 && !want.every((f) => heroImages(requests).includes(f)); i += 1) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 1000));
    await jump(page, at('16:28'));
    await jump(page, at('16:29'));
    await jump(page, at('16:30:05'));
    await page.clock.runFor(500);
    assert.equal(await page.evaluate(() => window.T.tone()), 'day', '這一圈還沒跑完就換掉了');
  }));

  // ── 測試 5：事件與停靠 ──
  for (const [event, tone] of [['car', 'day'], ['dog', 'day']]) {
    test(`${event}：從左到右通過、經過跑者時喊話、1.1 秒後回話；泡泡消失後仍在跑`, () => using({ query: `&tone=${tone}&ride=suv&event=${event}&stop=drink&extra=none` }, async ({ page }) => {
      const { frames, width } = await sample(page, 0.1);
      const shown = frames.filter((f) => seen(f[event], width));
      assert.ok(shown.length > 20, '有通過畫面');
      assert.ok(shown.every((f, i) => i === 0 || f[event] > shown[i - 1][event]), '一路往右');
      const said = (who) => frames.filter((f) => f.says.some((s) => s.who === who));
      assert.ok(said(event).length && said('runner').length, '有喊話也有回話');
      const start = (who) => said(who)[0].t;
      assert.ok(Math.abs(start('runner') - start(event) - 1.1) < 0.35, `${start(event)} → ${start('runner')}`);
      const meet = frames.find((f) => Math.abs(f.t - start(event)) < 0.01);
      assert.ok(Math.abs(meet[event] - meet.runner) < 90 && seen(meet[event], width), '喊話時兩者在一起');
      assert.ok(frames.every((f) => f.says.every((s) => s.inside)), '泡泡不超出橫幅');
      if (event === 'dog') assert.match(said('dog')[0].says.find((s) => s.who === 'dog').text, /^汪/);
      const last = said(event).at(-1);
      const later = frames.find((f) => f.t >= last.t + 0.3);
      assert.ok(seen(last[event], width) && later[event] > last[event], '泡泡結束後還在跑');
    }));
  }

  for (const viewport of [390, 1280]) {
    test(`補給（${viewport}）：車停下、隊友下車、跑者停下喝水並排在車後，之後車開走`, () => using({ query: '&tone=day&ride=suv&event=aid&extra=buddy', width: viewport }, async ({ page }) => {
      const { frames, duration, width } = await sample(page, 0.1);
      // 手機（排程寬度 <560）跑速 34 px/秒：跑者趕不到 6.9 秒時整串補給延後 d，太早到則晚進場
      const parked = Math.max(...frames.filter((f) => f.crewSeen === 1).map((f) => f.car));
      const stopX = parked - 62;
      const phone = viewport < 592;
      const d = phone ? Math.max(0, (stopX + 42) / 34 + 0.2 - 6.9) : 0;
      const late = phone ? Math.max(0, 6.7 - (stopX + 42) / 34) : 0;
      const want = phone ? Math.max(late + (width + 50) / 34 + 4.4, 15.2 + d) : 26;
      assert.ok(Math.abs(duration - want) < 0.002, `圈長 ${duration}，應為 ${want}`);
      const between = (from, to) => frames.filter((f) => f.t > from + 0.001 && f.t < to - 0.001);
      const stopped = between(6.9 + d, 10.9 + d);
      assert.ok(new Set(stopped.map((f) => f.runner)).size === 1 && stopped.every((f) => f.drinking === 1 && f.running === 0), '跑者在 6.9+d～10.9+d 停下喝水');
      assert.ok(Math.abs(stopped[0].runner + 3 - stopX) < 0.1, `跑者停在車左 62px：${stopped[0].runner}`);
      assert.ok(between(5.5 + d, 6.5 + d).every((f) => f.drinking === 0 && f.running === 1) && between(11 + d, 12 + d).every((f) => f.drinking === 0 && f.running === 1), '前後在跑');
      assert.equal(new Set(between(2.95 + d, 12.2 + d).map((f) => f.car)).size, 1, '車 2.95+d～12.2+d 停著');
      assert.ok(between(2 + d, 2.9 + d).every((f) => f.car < parked - 0.1) && between(12.3 + d, 13 + d).every((f) => f.car > parked), '車進站與開走');
      assert.ok(between(0, 4 + d).every((f) => f.crewSeen === 0) && between(4.3 + d, 11.6 + d).every((f) => f.crewSeen === 1) && between(11.9 + d, duration).every((f) => f.crewSeen === 0), '隊友 4+d 出現、11.6+d 消失');
      const at8 = frames.find((f) => f.t >= 8 + d);
      const at9 = frames.find((f) => f.t >= 9 + d);
      assert.equal(at8.car, at9.car, '車停住');
      assert.equal(at8.runner, at9.runner, '跑者停住');
      assert.deepEqual([at8.crewSeen, at8.drinking, at8.running, at8.photo], [1, 1, 0, 0]);
      assert.ok(at8.runner < at8.crew && at8.crew < at8.car, `順序：跑者 ${at8.runner}、隊友 ${at8.crew}、車 ${at8.car}`);
      assert.ok(at8.car >= 0 && at8.car < width - 70);
      assert.ok(frames.some((f) => f.says.some((s) => s.who === 'car')), '遞水時喊話');
      // 圈末人車都在畫面外（取樣最後一格可能差 0.1 秒，撥到圈末看）
      const end = await page.evaluate(() => { window.T.seek(window.T.duration()); return { car: window.T.x('.sb-car'), runner: window.T.x('.sb-runner'), crewSeen: window.T.opacity(window.T.q('.sb-crew')), drinking: window.T.opacity(window.T.q('.sb-runner .sb-drinking')) }; });
      assert.ok(end.car >= width && end.runner >= width && end.crewSeen === 0 && end.drinking === 0, JSON.stringify(end));
      assert.ok(frames.every((f) => Math.abs(f.feet - frames[0].feet) < 0.6), '腳底不變');
    }));
  }

  for (const [stop, tone] of [['drink', 'day'], ['photo', 'night']]) {
    test(`停下來${stop === 'drink' ? '喝水' : '拍照'}：停住、換姿勢${stop === 'photo' ? '、閃光' : ''}，之後繼續跑`, () => using({ query: `&tone=${tone}&ride=suv&event=none&stop=${stop}&extra=none` }, async ({ page }) => {
      const { frames, width } = await sample(page, 0.1);
      const pose = stop === 'drink' ? 'drinking' : 'photo';
      const posing = frames.filter((f) => f[pose] === 1 && f.running === 0);
      assert.ok(posing.length > 30);
      assert.ok(frames.every((f) => (f[pose] === 1) === (f.running === 0)), '姿勢和跑步圖剛好二選一');
      // 停住（位置不變）的那一段：4 秒
      const parked = posing.filter((f) => Math.abs(f.runner - posing[Math.floor(posing.length / 2)].runner) < 0.005);
      const [arrive, leave] = [parked[0].t, parked.at(-1).t];
      assert.ok(Math.abs(leave - arrive - 4) <= 0.21, `停了 ${leave - arrive} 秒`);
      // 換上與換回的時刻：停妥前 0.35 秒、起步後 0.1 秒（取樣 0.1 秒）
      assert.ok(Math.abs(arrive - posing[0].t - 0.35) <= 0.11 && Math.abs(posing.at(-1).t - leave - 0.1) <= 0.11, `停妥 ${arrive}、起步 ${leave}，姿勢 ${posing[0].t}～${posing.at(-1).t}`);
      assert.equal(posing.at(-1).t - posing[0].t < posing.length * 0.1, true, '中間沒有斷掉');
      assert.ok(seen(posing[0].runner, width, 38) && posing[0].runner + 38 <= width);
      assert.equal(frames.some((f) => f[stop === 'drink' ? 'photo' : 'drinking'] > 0), false);
      assert.equal(frames.some((f) => f.flash > 0.5), stop === 'photo');
      assert.ok(frames.at(-1).runner >= width, '跑出畫面');
      assert.ok(frames.every((f) => !seen(f.car, width, 72) && !seen(f.dog, width)), '沒有事件');
    }));
  }

  test('陪跑：跟在後面 30px，換背心顏色', () => using({ query: '&tone=night&ride=suv&event=none&extra=buddy' }, async ({ page }) => {
    const { frames, width } = await sample(page, 1);
    assert.ok(frames.every((f) => Math.abs(f.runner - f.buddy - 30 - (-3)) <= 1 || Math.abs(f.runner - f.buddy - 30) <= 4), JSON.stringify(frames.slice(0, 3)));
    assert.ok(frames.some((f) => seen(f.buddy, width, 38)));
    assert.notEqual(...await page.evaluate(() => ['.sb-runner .sb-vest', '.sb-buddy .sb-vest'].map((s) => getComputedStyle(window.T.q(s)).fill)));
  }));

  test('沒有陪跑、沒有事件時，陪跑的人與車狗火車都在畫面外', () => using({ query: '&tone=dusk&ride=suv&event=none&extra=none' }, async ({ page }) => {
    const { frames, width } = await sample(page, 1);
    assert.ok(frames.every((f) => !seen(f.buddy, width, 38) && !seen(f.car, width, 72) && !seen(f.dog, width) && !seen(f.train, width, 200) && !f.says.length));
  }));

  for (const tone of ['sunset', 'dusk']) {
    for (const viewport of [390, 1280]) {
      test(`火車（${tone} ${viewport}）：由右往左等速通過，速度是路過汽車的 ${viewport < 592 ? 2 : 1.8} 倍`, () => using({ query: `&tone=${tone}&ride=suv&event=train&extra=none`, width: viewport }, async ({ page }) => {
        const { frames, width, duration } = await sample(page, 0.25);
        const { train, height } = await page.evaluate(() => ({ train: window.T.q('.sb-train').getBoundingClientRect().width, height: document.querySelector('main .hero').clientHeight }));
        const speed = ((width + (viewport < 592 ? 72 : 84) + 12) / 7) * (viewport < 592 ? 2 : 1.8);
        const seconds = Math.min((width + 16 + 900 * (height / 720)) / speed, duration);
        assert.ok(Math.abs(train - 900 * (height / 720)) < 1, `火車長 ${train}`);
        // 頭尾是停在畫面外等著與走完：起點在右緣外 8px、終點車尾在左緣外 8px
        const [start, end] = [frames[0].train, frames.at(-1).train];
        assert.ok(Math.abs(start - (width + 8)) < 1 && Math.abs(end + train + 8) < 1.5, `起訖 ${start}、${end}`);
        const moving = frames.filter((f) => f.train < start - 0.5 && f.train > end + 0.5);
        assert.ok(moving.length > 10);
        assert.ok(Math.abs(moving.length - seconds / 0.25) <= 1.5, `通過 ${moving.length * 0.25} 秒，應約 ${seconds}`);
        for (let i = 1; i < moving.length; i += 1) assert.ok(Math.abs((moving[i - 1].train - moving[i].train) / (moving[i].t - moving[i - 1].t) - speed) < 0.2, `速度 ${(moving[i - 1].train - moving[i].train) / 0.25}，應為 ${speed}`);
      }));
    }
  }

  test('日出追太陽：跑到太陽下面時說「追到了！」一次，太陽閃大一下', () => using({ query: '&tone=sunrise&sun=0.6&ride=suv&event=none&extra=chase' }, async ({ page }) => {
    const { frames } = await sample(page, 0.1);
    const caught = frames.filter((f) => f.says.some((s) => s.text === '追到了！'));
    assert.ok(caught.length, '有說追到了');
    assert.ok(caught.at(-1).t - caught[0].t < 2.5, '一圈一次');
    const sunLeft = await page.evaluate(() => window.T.q('.sb-sun').getBoundingClientRect().left - window.T.q('.sb-sun').closest('.sb').getBoundingClientRect().left);
    assert.ok(Math.abs(caught[0].runner + 22 - sunLeft) < 30, `跑者 ${caught[0].runner} 太陽 ${sunLeft}`);
    assert.ok(Math.max(...frames.map((f) => f.sun)) > frames[0].sun * 1.15, '太陽放大');
  }));

  test('下雨撐傘、飄雨、不停下來；海鳥只在白天與日出', async () => {
    await using({ query: '&tone=day&ride=suv&rain=1&stop=drink&event=none', wait: 'scene' }, async ({ page }) => {
      await page.locator('main .hero[data-rain]').waitFor();
      await page.evaluate(() => window.T.endLap());
      const [umbrella, rain, duration, birds, width] = await page.evaluate(() => [window.T.opacity(window.T.q('.sb-runner .sb-umbrella')), window.T.opacity(window.T.q('.sb-rain')), window.T.duration(), window.T.opacity(window.T.q('.sb-birds')), document.querySelector('main .hero').clientWidth]);
      assert.deepEqual([umbrella, rain, birds], [1, 1, 1]);
      // 390 寬：不停、不陪跑的一圈 = (橫幅寬 + 50) ÷ 34 秒
      assert.ok(Math.abs(duration - (width + 50) / 34) < 1e-6, `${duration}`);
      const { frames } = await sample(page, 0.2);
      assert.ok(frames.every((f) => f.drinking === 0 && f.photo === 0), '下雨不停');
      assert.ok(frames.every((f, i) => i === 0 || Math.abs((f.runner - frames[i - 1].runner) / (f.t - frames[i - 1].t) - 34) < 0.2), '全程 34 px/秒');
    });
    await using({ query: '&tone=night&ride=suv' }, async ({ page }) => {
      assert.deepEqual(await page.evaluate(() => [window.T.opacity(window.T.q('.sb-runner .sb-umbrella')), window.T.opacity(window.T.q('.sb-rain')), window.T.opacity(window.T.q('.sb-birds'))]), [0, 0, 0]);
    });
  });

  test('雲量：clear 只留小朵；cloudy 全部顯示、蓋灰藍遮罩、太陽變淡、星星隱藏', async () => {
    const look = async (tone, cloud) => {
      let result;
      await using({ query: `&tone=${tone}&ride=suv&cloud=${cloud}&moon=0.5` }, async ({ page }) => {
        await page.locator('main .hero[data-cloud]').waitFor();
        result = await page.evaluate(() => {
          const { T } = window;
          return {
            clouds: ['.sb-cloud-a', '.sb-cloud-c'].map((s) => (getComputedStyle(T.q(s)).visibility === 'visible' ? 1 : 0)),
            cover: Number(getComputedStyle(T.q('.sb-overcast')).opacity),
            sun: Number(getComputedStyle(T.q('.sb-sun')).opacity),
            stars: getComputedStyle(T.q('.sb-stars circle') ?? T.q('.sb-stars')).visibility,
          };
        });
      });
      return result;
    };
    assert.deepEqual(await look('night', 5), { clouds: [0, 1], cover: 0, sun: 1, stars: 'visible' });
    assert.deepEqual(await look('night', 90), { clouds: [1, 1], cover: 0.38, sun: 0.6, stars: 'hidden' });
    assert.equal((await look('day', 50)).cover, 0);
  });

  // ── 測試 6：跑者按鈕 ──
  test('跑者按鈕：滑鼠、鍵盤都可加油，一次只出一句；按鈕 ≥44px，泡泡不超出橫幅', () => using({ query: '&tone=day&ride=suv&event=none&stop=drink&frame=9' }, async ({ page }) => {
    const button = page.locator('.sb-runner');
    const size = await button.boundingBox();
    assert.ok(size.width >= 43.5 && size.height >= 43.5, JSON.stringify(size));
    assert.equal(await button.getAttribute('aria-label'), '幫跑者加油');
    assert.equal(await page.evaluate(() => !!window.T.q('.sb-runner').closest('[aria-hidden="true"]')), false);
    await page.evaluate(() => {
      window.__cheers = 0;
      new MutationObserver((list) => { for (const m of list) if (m.addedNodes.length && m.target.matches('.sb-cheer, .cheer')) window.__cheers += 1; })
        .observe(document.querySelector('main .hero'), { childList: true, subtree: true });
    });
    const cheer = page.locator('.sb-cheer');
    await button.click(); // 真的點得到，沒有被別的層蓋住
    assert.match(await cheer.textContent(), /！$/);
    assert.equal(await page.evaluate(() => window.__cheers), 1, '一次點擊只送出一次');
    assert.equal(await page.locator('#cheer').textContent(), '', '舊按鈕不跟著出字');
    const inside = await page.evaluate(() => {
      const r = window.T.q('.sb-cheer').getBoundingClientRect(); const b = document.querySelector('main .hero').getBoundingClientRect();
      return r.left >= b.left && r.right <= b.right;
    });
    assert.ok(inside);
    await page.clock.runFor(1600);
    assert.equal(await cheer.textContent(), '');
    for (const key of ['Enter', 'Space']) {
      await button.focus();
      await page.keyboard.press(key);
      assert.match(await cheer.textContent(), /！$/, key);
      await page.clock.runFor(1600);
    }
    assert.equal(await page.evaluate(() => window.__cheers), 3);
  }));

  test('新橫幅開著時舊橫幅停著：舊元素看不到、車狗火車不再出動、不重播', () => using({ query: '&tone=day&car=1&dog=1&event=none' }, async ({ page }) => {
    await page.clock.fastForward(200000);
    await page.clock.fastForward(100000);
    const old = await page.evaluate(() => {
      const hero = document.querySelector('main .hero');
      const list = [...hero.querySelectorAll(':scope > [class^="hero-"]:not(.hero-text)')];
      return {
        count: list.length, shown: list.filter((el) => el.checkVisibility()).map((el) => el.className), passing: hero.querySelectorAll('.passing').length,
        saying: hero.querySelectorAll('.saying').length, before: getComputedStyle(hero, '::before').content, after: getComputedStyle(hero, '::after').content,
        running: list.flatMap((el) => el.getAnimations({ subtree: true })).filter((a) => a.playState === 'running').length,
      };
    });
    assert.ok(old.count >= 10);
    assert.deepEqual({ ...old, count: 0 }, { count: 0, shown: [], passing: 0, saying: 0, before: 'none', after: 'none', running: 0 });
  }));

  // ── 測試 7：暫停與減少動態 ──
  const frozen = (page) => page.evaluate(async () => {
    const root = document.querySelector('main .hero .sb');
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const anims = () => root.getAnimations({ subtree: true }).filter((a) => !a.transitionProperty);
    const read = () => new Map(anims().map((a) => [a, Math.round(a.currentTime ?? -1)]));
    // 樣式改成暫停後 playState 立刻是 paused，但要到下一格畫面才真的停住（pending）；忙的時候兩格 rAF 還不夠
    await Promise.all(anims().map((a) => a.ready));
    await frame();
    const first = read();
    const x = root.querySelector('.sb-runner').getBoundingClientRect().left;
    const t = document.timeline.currentTime;
    while (document.timeline.currentTime - t < 400) await frame();
    const moved = [...read()].filter(([a, v]) => first.has(a) && first.get(a) !== v).map(([a]) => `${a.animationName || 'lap'}:${a.playState}`);
    return { count: first.size, moved: moved.length, names: moved.slice(0, 5), runner: root.querySelector('.sb-runner').getBoundingClientRect().left - x, running: root.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && !a.transitionProperty).length };
  });
  const PAUSES = {
    分頁隱藏: [(page) => setHidden(page, true), (page) => setHidden(page, false)],
    捲出畫面: [async (page) => { await page.addStyleTag({ content: 'body { padding-bottom: 3000px; }' }); await page.evaluate(() => window.scrollTo(0, 2000)); }, (page) => page.evaluate(() => window.scrollTo(0, 0))],
  };
  for (const [name, [leave, back]] of Object.entries(PAUSES)) {
    test(`${name}時全部動畫停住，回來從原處接著播（不補跑）`, () => using({ query: '&tone=day&ride=suv&event=car&rain=1' }, async ({ page }) => {
      await page.locator('main .hero[data-rain][data-cloud]').waitFor();
      await leave(page);
      await page.waitForFunction(() => window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
      const state = await frozen(page);
      assert.ok(state.count > 10);
      assert.deepEqual([state.moved, state.runner, state.running], [0, 0, 0], JSON.stringify(state));
      const x = await page.evaluate(() => window.T.x('.sb-runner'));
      await page.clock.fastForward(60000);
      await back(page);
      await page.waitForFunction(() => !window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
      const resumed = await page.evaluate(() => window.T.x('.sb-runner'));
      assert.ok(resumed >= x - 0.5 && resumed - x < 60, `接著原處：${x} → ${resumed}`);
      await page.waitForFunction((from) => window.T.x('.sb-runner') > from + 2, resumed);
    }));
  }

  test('減少動態：跑者 70 秒慢跑、車停路邊、沒有事件與喊話、雨靜止、換場直接切換，點跑者只出文字', () => using({ query: '&ride=suv&event=car&stop=drink&extra=buddy&rain=1', time: at('16:29'), reduced: true }, async ({ page }) => {
    await page.locator('main .hero[data-rain]').waitFor();
    const { duration, frames, width } = await sample(page, 2);
    assert.equal(duration, 70);
    assert.ok(frames.every((f, i) => i === 0 || f.runner > frames[i - 1].runner), '跑者仍慢慢跑');
    assert.equal(new Set(frames.map((f) => f.car)).size, 1);
    assert.ok(seen(frames[0].car, width, 72), '車停在畫面裡');
    assert.ok(frames.every((f) => !f.says.length && f.drinking === 0 && !seen(f.dog, width) && !seen(f.buddy, width, 38)));
    assert.equal(await page.evaluate(() => [...window.T.q('.sb-rain').querySelectorAll('i')].flatMap((el) => el.getAnimations()).length), 0, '雨絲靜止');
    await page.evaluate(() => { for (const a of window.T.lapAnims()) a.play(); });
    await page.locator('.sb-runner').dispatchEvent('click');
    assert.match(await page.locator('.sb-cheer').textContent(), /！$/);
    assert.equal(await page.evaluate(() => window.T.q('.sb-fig').getAnimations().length), 0, '不跳');
    await page.waitForLoadState('networkidle');
    await jump(page, at('16:30:10'));
    await toneIs(page, 'sunset');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.sb-scene').length), 3);
    assert.ok(seen(await page.evaluate(() => window.T.x('.sb-car')), width, 72), '換場後車仍停著');
  }));

  test('播放中雙向切換減少動態、隱藏再回來、跨 430／592／832 改寬度：場景都在，元素、動畫、監聽不累積', () => using({
    query: '&ride=suv&event=car', time: at('17:15'),
    before: (context, page) => page.addInitScript(() => {
      window.__listeners = 0;
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function patched(type, ...rest) {
        if (['visibilitychange', 'change', 'click', 'online', 'pageshow', 'resize', 'scroll'].includes(type)) window.__listeners += 1;
        return add.call(this, type, ...rest);
      };
    }),
  }, async ({ page }) => {
    const settle = async (width) => {
      await page.waitForFunction(() => {
        const hero = document.querySelector('main .hero');
        const root = hero.querySelector('.sb');
        return hero.hasAttribute('data-scene-on') && root && !root.hasAttribute('data-paused') && !root.getAnimations().length;
      });
      await page.waitForLoadState('networkidle');
      const state = await page.evaluate(() => {
        const root = document.querySelector('main .hero .sb');
        return {
          roots: document.querySelectorAll('.sb').length, parts: root.querySelectorAll('.sb-scene').length, cars: root.querySelectorAll('.sb-car').length,
          elements: root.querySelectorAll(':not(.sb-stars *)').length, lap: window.T.lapAnims().length, runner: window.T.q('.sb-runner').getAnimations().length,
          broken: [...root.querySelectorAll('img[data-img]')].filter((i) => i.complete && !i.naturalWidth).length,
        };
      });
      const expect = setFiles('sunset', width, 'suv').find((f) => f.includes('ridge-far'));
      await page.waitForFunction((file) => window.T.q('.sb-ridge-far img').src.endsWith(file), expect);
      return state;
    };
    const cycle = async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForFunction(() => window.T.duration() === 70);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.waitForFunction(() => window.T.duration() !== 70);
      await setHidden(page, true);
      await setHidden(page, false);
      for (const width of [440, 600, 900, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const state = await settle(width);
        assert.deepEqual([state.roots, state.parts, state.cars, state.runner, state.broken], [1, 3, 1, 1, 0], `${width} ${JSON.stringify(state)}`);
      }
      return settle(390);
    };
    const first = await cycle();
    const listeners = await page.evaluate(() => window.__listeners);
    await cycle();
    const third = await cycle();
    assert.equal(third.elements, first.elements, '元素不累積');
    assert.ok(third.lap <= first.lap, `動畫累積：${first.lap} → ${third.lap}`);
    assert.equal(await page.evaluate(() => window.__listeners), listeners, '監聽重複掛上');
    assert.equal((await scene(page)).oldRunner, false);
  }));

  test('改寬度後另一組圖載不到：先退回舊橫幅（舊橫幅恢復運作），載到後換回新橫幅', () => {
    let broken = false;
    return using({ query: '&tone=day&ride=suv&car=1', before: (context) => context.route('**/docs/img/hero/*', (r) => (broken ? r.abort() : r.continue())) }, async ({ page }) => {
      broken = true;
      await page.setViewportSize({ width: 900, height: 844 });
      await page.waitForFunction(() => !document.querySelector('main .hero').hasAttribute('data-scene-on'));
      const state = await scene(page);
      assert.deepEqual({ oldRunner: state.oldRunner, shown: state.shown }, { oldRunner: true, shown: false });
      await page.clock.fastForward(100000);
      await page.locator('main .hero .hero-car.passing').waitFor({ state: 'attached' });
      broken = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.locator(ON).waitFor();
      assert.equal(await page.locator('.sb').count(), 1);
    });
  });

  // ── 測試 8、9：正式模式、預設開啟與關回 ──
  for (const [name, raw] of [['正式模式', ''], ['示範模式不帶 hero', '?mock=1&role=none']]) {
    test(`預設開啟（${name}）：載好就換上新橫幅，舊畫面收起來`, () => using({ raw }, async ({ page, requests }) => {
      assert.match(INDEX, /<section class="hero" data-scene="sea"/, 'index.html 要維持 sea');
      const state = await scene(page);
      assert.deepEqual([state.on, state.roots, state.shown, state.oldRunner], [true, 1, true, false]);
      assert.equal(await page.evaluate(() => window.T.tone()), 'day');
      assert.ok(heroImages(requests).length > 0);
    }));
  }

  const SCENE_FILES = /\/img\/hero\/|hero-banner\.css|hero-scene\.js|hero-art\.js|hero-images\.js|hero-plan\.js/;
  const structure = (page) => page.evaluate(() => [...document.querySelector('main .hero').children].map((el) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') || '').split(' ')[0]}`));
  const STRUCTURE = ['div.hero-sun', 'div.hero-clouds', 'svg.hero-art', 'button.hero-runner', 'div.hero-text', 'span.hero-train', 'span.hero-birds', 'div.hero-road',
    'div.hero-posts', 'div.hero-lamps', 'span.hero-car', 'span.hero-dog', 'div.hero-aid'];

  for (const [name, raw] of [['示範模式不帶 hero', '?mock=1&role=none'], ['正式模式帶一堆示範參數', '?hero=new&tone=night&hour=21&sun=0.5&rain=1&cloud=90&moon=0.5&ride=white&event=train&frame=5']]) {
    test(`關回 off（${name}）：不請求任何場景檔案與圖，畫面結構與原本相同`, () => using({ off: true, raw, wait: 'sky' }, async ({ page, requests }) => {
      await page.waitForLoadState('load');
      await page.clock.fastForward(300000);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(requests.filter((u) => SCENE_FILES.test(u)), []);
      assert.deepEqual(await structure(page), STRUCTURE);
      const state = await page.evaluate(() => {
        const hero = document.querySelector('main .hero');
        return { data: Object.keys(hero.dataset).filter((k) => k.startsWith('scene')), link: document.querySelectorAll('link[href*="hero-banner"]').length, container: getComputedStyle(hero).containerType, sky: hero.dataset.sky, rain: hero.dataset.rain ?? null };
      });
      assert.deepEqual(state, { data: [], link: 0, container: 'normal', sky: 'day', rain: null });
    }));
  }

  test('開關打開後的正式模式：?hero=old、tone、ride、frame、event 全部無效', () => using({
    raw: '?hero=old&tone=night&hour=21&sun=0.5&rain=1&cloud=90&moon=0.5&ride=white&event=aid&frame=5', wait: 'scene',
  }, async ({ page }) => {
    assert.equal(await page.evaluate(() => window.T.tone()), 'day');
    assert.equal(await page.locator('main .hero[data-rain]').count(), 0);
    assert.equal(await page.locator('main .hero').getAttribute('data-cloud'), 'partly');
    const { frames, width } = await sample(page, 0.5);
    assert.ok(frames.every((f) => !seen(f.crew, width, 38)), '沒有照 event=aid（正式模式第一圈固定是路過車）');
    assert.ok(frames.some((f) => seen(f.car, width, 72)), '第一圈有路過車');
    await page.evaluate(() => { for (const a of window.T.lapAnims()) a.play(); });
    await page.waitForFunction(() => window.T.x('.sb-runner') > -30);
    // 車款照抽籤，不看 ride：同一個固定種子下帶不帶參數要一樣
    const car = await page.locator('.sb-car').getAttribute('data-car');
    await page.goto(`${site.origin}/docs/index.html?ride=${car === 'white' ? 'suv' : 'white'}`);
    await page.locator(ON).waitFor();
    assert.equal(await page.locator('.sb-car').getAttribute('data-car'), car);
  }));

  test('關回 off 後，正式模式 ?hero=new 不能打開開關', () => using({ off: true, raw: '?hero=new', wait: 'sky' }, async ({ page, requests }) => {
    await page.waitForLoadState('load');
    await page.waitForLoadState('networkidle');
    assert.deepEqual(requests.filter((u) => SCENE_FILES.test(u)), []);
  }));

  test('?hero=old：開關打開也不請求任何場景檔案', () => using({ raw: '?mock=1&role=none&hero=old', wait: 'sky' }, async ({ page, requests }) => {
    await page.waitForLoadState('load');
    await page.clock.fastForward(300000);
    await page.waitForLoadState('networkidle');
    assert.deepEqual(requests.filter((u) => SCENE_FILES.test(u)), []);
    assert.deepEqual(await structure(page), STRUCTURE);
  }));

  // ── 舊瀏覽器、中途出錯、載圖中轉向 ──
  const oldSafari = (context, page) => page.addInitScript(() => {
    delete Object.hasOwn;
    delete Array.prototype.at;
    delete String.prototype.at;
    delete Array.prototype.findLast;
    delete window.structuredClone;
  });
  for (const [name, raw, off, wants] of [
    ['示範模式 off', '?mock=1&role=none', true, false], ['正式模式 off', '', true, false],
    ['示範模式 hero=new', '?mock=1&role=none&hero=new', false, true], ['正式模式', '', false, true],
  ]) {
    test(`舊 iOS（沒有 Object.hasOwn、at、findLast、structuredClone）${name}：登入區、天色、小橫幅、倒數都正常`, () => using({ raw, off, wait: 'sky', before: oldSafari }, async ({ page }) => {
      await page.locator('#login .card').waitFor();
      await page.locator('.mini-hero[data-sky="day"]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('main .hero').getAttribute('data-sky'), 'day');
      const seconds = () => page.locator('#countdown .count-value').last().textContent();
      const first = await seconds();
      await page.clock.runFor(2000);
      assert.notEqual(await seconds(), first, '倒數照走');
      // 缺這些 API 的手機一樣要換上新橫幅；沒開開關的維持原本
      if (wants) await page.locator(ON).waitFor();
      await page.waitForLoadState('networkidle');
      const state = await scene(page);
      assert.deepEqual([state.on, state.shown, state.oldRunner], wants ? [true, true, false] : [false, false, true]);
      if (!wants) return;
      const { frames, width } = await sample(page, 0.5);
      assert.ok(frames.some((f) => seen(f.runner, width, 38)) && frames.some((f) => seen(f.car, width, 72)), '人車照常');
    }));
  }

  // ── 快取混到新舊檔：版本對不上就留在舊橫幅 ──
  const DOCS_FILE = (file) => fs.readFileSync(path.join(ROOT, 'docs', file), 'utf8');
  const otherBuild = (file) => {
    const text = DOCS_FILE(file).replace(/BUILD_[0-9a-f]{8}/g, 'BUILD_deadbeef');
    assert.ok(text.includes('BUILD_deadbeef'), `${file} 沒有版本標記`);
    return text;
  };
  const MIXED = [
    ['樣式版本不符', 'css/hero-banner.css', () => otherBuild('css/hero-banner.css')],
    ['樣式是沒有版本標記的舊內容', 'css/hero-banner.css', () => DOCS_FILE('css/hero-banner.css').replace(/:root \{ --sb-build:[^}]*\}/, '')],
    ['樣式是空的', 'css/hero-banner.css', () => ''],
    ...['hero-scene', 'hero-art', 'hero-plan', 'hero-images'].map((name) => [`${name}.js 版本不符`, `js/${name}.js`, () => otherBuild(`js/${name}.js`)]),
  ];
  for (const [name, file, body] of MIXED) {
    test(`新舊檔混用（${name}）：留在舊橫幅、不破版、沒有未捕捉的錯誤`, () => {
      let served = 0;
      return using({
        wait: 'sky',
        before: (context) => context.route(`**/docs/${file}`, (r) => { served += 1; return r.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript', body: body() }); }),
      }, async ({ page }) => {
        const start = await height(page);
        await page.waitForLoadState('load');
        await page.waitForLoadState('networkidle');
        await page.clock.runFor(2000);
        await page.waitForLoadState('networkidle');
        assert.ok(served > 0, '沒有攔到那個檔，測試無效');
        const state = await scene(page);
        assert.deepEqual([state.on, state.roots, state.oldRunner], [false, 0, true]);
        assert.ok(Math.abs(await height(page) - start) <= 1, '跳版');
        assert.equal(await page.locator('link[href$="hero-banner.css"]').count(), 0, '不留下不同版的樣式');
        const seconds = () => page.locator('#countdown .count-value').last().textContent();
        const first = await seconds();
        await page.clock.runFor(2000);
        assert.notEqual(await seconds(), first);
        await page.clock.fastForward(100000);
        await page.locator('main .hero .hero-car.passing').waitFor({ state: 'attached' }); // 舊橫幅照常
      });
    });
  }

  test('浪花：漏掉結束事件的浪，下一圈開始時補排', () => using({
    query: '&tone=day&ride=suv&event=none', width: 1280,
    before: (context, page) => page.addInitScript(() => window.addEventListener('animationend', (event) => { if (event.animationName === 'sb-wave') { window.__lost = (window.__lost || 0) + 1; event.stopPropagation(); } }, true)),
  }, async ({ page }) => {
    const rate = await page.context().newCDPSession(page);
    await rate.send('Animation.enable');
    await rate.send('Animation.setPlaybackRate', { playbackRate: 6 });
    await page.waitForFunction(() => window.__lost >= 4, null, { timeout: 20000 });
    await rate.send('Animation.setPlaybackRate', { playbackRate: 1 });
    const read = () => page.evaluate(() => [...document.querySelectorAll('main .hero .sb-foam-back .sb-surf:not([data-off])')].map((el) => {
      const wave = el.getAnimations({ subtree: true }).find((a) => a.animationName === 'sb-wave');
      return { born: Number(el.dataset.born), done: !wave || wave.playState === 'finished' };
    }));
    const before_ = await read();
    const stuck = before_.filter((v) => v.done).length;
    assert.ok(stuck >= 3, `漏掉事件後應該有停住的浪：${stuck}`);
    await page.waitForTimeout(300);
    assert.deepEqual((await read()).map((v) => v.born), before_.map((v) => v.born), '這一圈結束前沒有人補');
    await page.evaluate(() => window.T.endLap());
    await page.waitForFunction(() => {
      const list = [...document.querySelectorAll('main .hero .sb-foam-back .sb-surf:not([data-off])')];
      return list.every((el) => el.getAnimations({ subtree: true }).some((a) => a.animationName === 'sb-wave' && a.playState === 'running'));
    }, null, { timeout: 5000 });
    const after_ = await read();
    before_.forEach((v, i) => { if (v.done) assert.ok(after_[i].born > v.born, `第 ${i} 道沒補排`); });
  }));

  const failingAnimate = (context, page) => page.addInitScript(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function patched(...args) {
      if (window.__boom ?? sessionStorage.getItem('boom')) throw new Error('animate 故意出錯');
      return animate.apply(this, args);
    };
  });
  const backToOld = async (page) => {
    await page.waitForFunction(() => {
      const hero = document.querySelector('main .hero');
      return !hero.hasAttribute('data-scene-on') && !hero.querySelector('.sb') && hero.querySelector('#runner').checkVisibility();
    });
    const seconds = () => page.locator('#countdown .count-value').last().textContent();
    const first = await seconds();
    await page.clock.runFor(2000);
    assert.notEqual(await seconds(), first, '倒數照走');
    await page.clock.fastForward(100000);
    await page.locator('main .hero .hero-car.passing').waitFor({ state: 'attached' }); // 舊橫幅恢復運作
    assert.ok(await page.evaluate(() => document.querySelector('main .hero .hero-runner').getAnimations().some((a) => a.playState === 'running')));
    assert.equal(await page.locator('main .hero .sb').count(), 0, '沒有殘留新場景');
  };
  test('建場景時 animate 丟錯：留在舊橫幅、不留半套場景', () => using({
    wait: 'sky', before: async (context, page) => { await failingAnimate(context, page); await page.addInitScript(() => { window.__boom = true; }); },
  }, async ({ page }) => {
    await page.waitForLoadState('networkidle');
    await backToOld(page);
  }));
  test('換圈時 animate 丟錯：回到舊橫幅', () => using({ query: '&ride=suv&event=none', before: failingAnimate }, async ({ page }) => {
    await page.evaluate(() => { window.__boom = true; return window.T.endLap(); });
    await backToOld(page);
  }));
  for (const [name, start, next] of [['日→日落換場', '16:29', '16:30:10'], ['日落→黃昏漸暗', '17:59', '18:00:10']]) {
    test(`${name}時 animate 丟錯：回到舊橫幅`, () => using({ query: '&ride=suv&event=none', time: at(start), before: failingAnimate }, async ({ page }) => {
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => { window.__boom = true; });
      await jump(page, at(next)).catch(() => {});
      await page.evaluate(() => (window.T.q('.sb-runner') ? window.T.endLap() : null)).catch(() => {});
      await backToOld(page);
    }));
  }

  test('載圖途中 390→844：不必等下一分鐘就載新寬度的圖並換上', () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    return using({ query: '&ride=suv', wait: 'sky', before: (context) => context.route('**/docs/img/hero/**', async (r) => { await gate; await r.continue(); }) }, async ({ page, requests }) => {
      for (let i = 0; i < 200 && !heroImages(requests).length; i += 1) await new Promise((r) => setTimeout(r, 50));
      assert.ok(heroImages(requests).length, '載圖中');
      await page.setViewportSize({ width: 844, height: 390 });
      await page.clock.runFor(500);
      release();
      await page.locator(ON).waitFor(); // 上限 15 秒，遠短於每分鐘一次的重畫
      const wide = setFiles('day', 844, 'suv').find((f) => f.includes('/sea-'));
      assert.ok((await page.locator('.sb-sea img').first().getAttribute('src')).endsWith(wide));
    });
  });

  // ── 淡入期間、陰天的日月 ──
  for (const [tone, what, old] of [['day', '太陽', ':scope > .hero-sun'], ['night', '月亮', ':scope > .hero-sun .moon']]) {
    for (const width of [390, 1280]) {
      test(`首次淡入期間最多一顆看得到的${what}（${width}）`, () => {
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        return using({ query: `&tone=${tone}&ride=suv&moon=0.5`, width, wait: 'sky', before: (context) => context.route('**/docs/img/hero/**', async (r) => { await gate; await r.continue(); }) }, async ({ page }) => {
          await page.locator('link[href$="hero-banner.css"]').waitFor({ state: 'attached' });
          // 放慢動畫時間軸，淡入中間才取得到樣
          const rate = await page.context().newCDPSession(page);
          await rate.send('Animation.enable');
          await rate.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
          release();
          const bad = [];
          let samples = 0;
          for (let i = 0; i < 120; i += 1) {
            const seenNow = await page.evaluate((selector) => {
              const hero = document.querySelector('main .hero');
              const root = hero.querySelector('.sb');
              const { T } = window;
              const cover = root ? T.opacity(root) : 0;
              const list = [];
              const add = (el, alpha, who) => {
                const r = el?.getBoundingClientRect();
                if (r && r.width > 0 && alpha > 0.05) list.push({ who, alpha: Number(alpha.toFixed(2)), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
              };
              const before = hero.querySelector(selector);
              add(before, T.opacity(before) * (1 - cover), '舊');
              const fresh = root?.querySelector(selector.includes('moon') ? '.sb-moon' : '.sb-sun i');
              add(fresh, T.opacity(fresh), '新'); // T.opacity 已含外框的淡入
              return { list, done: hero.hasAttribute('data-scene-on'), cover };
            }, old);
            if (seenNow.cover > 0 && !seenNow.done) samples += 1;
            const [a, b] = seenNow.list;
            if (b && Math.hypot(a.x - b.x, a.y - b.y) > 4) bad.push({ cover: Number(seenNow.cover.toFixed(2)), ...seenNow });
            if (seenNow.done) break;
            await new Promise((r) => setTimeout(r, 120));
          }
          await rate.send('Animation.setPlaybackRate', { playbackRate: 1 });
          await page.locator(ON).waitFor();
          assert.deepEqual(bad.slice(0, 2), [], `同時看得到兩顆（取樣 ${samples} 次）`);
        });
      });
    }
  }

  for (const width of [360, 390, 768]) {
    test(`月亮落下時淡出（${width}）：晴天與陰天，--mp 0.95 都比 0.90 淡`, async () => {
      const result = {};
      for (const cloud of [5, 90]) {
        await using({ query: `&tone=night&moon=0.5&ride=suv&cloud=${cloud}`, width }, async ({ page }) => {
          await page.locator('main .hero[data-cloud]').waitFor();
          result[cloud] = await page.evaluate(() => [0.9, 0.95].map((mp) => {
            window.T.q('.sb-part-far').style.setProperty('--mp', String(mp));
            return Number(window.T.opacity(window.T.q('.sb-moon')).toFixed(3));
          }));
        });
      }
      for (const [cloud, [high, low]] of Object.entries(result)) assert.ok(low < high - 0.05, `cloud=${cloud}: 0.90 → ${high}、0.95 → ${low}`);
    });
  }

  // ── 手機的小步慢跑 ──
  /** 目前看得到的是哪一套跑姿。 */
  const gait = (page) => page.evaluate(() => {
    const fig = window.T.q('.sb-runner .sb-fig');
    const jog = fig.querySelector('.sb-jog');
    const wide = [...fig.querySelectorAll('.sb-stride .sb-pose')];
    return {
      jog: window.T.opacity(jog), wide: wide.filter((g) => window.T.opacity(g) > 0.5).length,
      stripCycle: getComputedStyle(jog.querySelector('.sb-strip')).animationDuration,
      stripSteps: getComputedStyle(jog.querySelector('.sb-strip')).animationTimingFunction,
      wideCycle: [...new Set(wide.map((g) => getComputedStyle(g).animationDuration))],
    };
  });
  for (const [width, phone] of [[390, true], [591, true], [592, false], [1280, false]]) {
    test(`跑姿（${width}）：${phone ? '手機是 12 格小步慢跑、週期約 0.87 秒' : '桌機是原本的六格、0.72 秒'}`, () => using({ query: '&tone=day&ride=suv&event=none&stop=none', width }, async ({ page }) => {
      const seenGait = await gait(page);
      if (phone) assert.deepEqual([seenGait.jog, seenGait.wide, seenGait.stripCycle, seenGait.stripSteps], [1, 0, '0.87s', 'steps(12)']);
      else assert.deepEqual([seenGait.jog, seenGait.wide, seenGait.wideCycle], [0, 1, ['0.72s']]);
    }));
  }

  test('桌機跑姿的圖形和改版前一模一樣（六格路徑指紋）', () => using({ query: '&tone=day&ride=suv', width: 1280 }, async ({ page }) => {
    // 指紋取自 f3194e2 的 hero-art.js
    assert.deepEqual(await page.evaluate(() => {
      const poses = [...window.T.q('.sb-runner .sb-fig').querySelectorAll('.sb-pose')];
      const text = poses.map((g) => [...g.querySelectorAll('path, circle, g')].map((e) => ['class', 'd', 'stroke-width', 'transform', 'cx', 'cy', 'r'].map((a) => e.getAttribute(a)).join()).join(';')).join('|');
      let hash = 2166136261;
      for (const c of text) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
      return [poses.length, hash];
    }), [6, 787002883]);
  }));

  for (const [who, extra] of [['跑者', 'none'], ['陪跑', 'buddy']]) {
    test(`手機跑步（390，${who}）：支撐腳著地期間相對路面每步滑動 <2px`, () => using({ query: `&tone=night&ride=suv&event=none&extra=${extra}` }, async ({ page }) => {
      const result = await page.evaluate((selector) => {
        const { T } = window;
        const box = T.q(selector);
        const strip = box.querySelector('.sb-strip');
        const road = document.querySelector('main .hero').getBoundingClientRect().left;
        const move = strip.getAnimations()[0];
        move.pause();
        const cycle = move.effect.getTiming().duration / 1000;
        const step = cycle / 12;
        const samples = [];
        // 在跑動段取兩個多週期，每一格取中點；身體位置用排程的動畫、腳的姿勢用長圖的動畫，同一個時刻
        for (let i = 0; i < 40; i += 1) {
          const t = 3 + (i + 0.5) * step;
          T.seek(t);
          move.currentTime = t * 1000;
          const frame = Math.round(-new DOMMatrix(getComputedStyle(strip).transform).m41 / 38);
          const pose = strip.querySelectorAll('.sb-step')[frame];
          // 兩條腿各自的腳踝（腿部路徑的終點）換成畫面座標
          const ankles = [...pose.querySelectorAll('path.sb-skin')].filter((p) => p.getAttribute('stroke-width') === '2.2').map((p) => {
            const end = p.getPointAtLength(p.getTotalLength()).matrixTransform(p.getScreenCTM());
            return { x: end.x - road, y: end.y };
          });
          samples.push({ t, frame, ankles, body: T.x(selector) });
        }
        return { cycle, samples };
      }, who === '跑者' ? '.sb-runner' : '.sb-buddy');
      const { cycle, samples } = result;
      assert.ok(Math.abs(cycle - 0.87) < 0.01, `週期 ${cycle}`);
      assert.equal(new Set(samples.map((v) => v.frame)).size, 12);
      assert.ok(samples.every((v) => v.ankles.length === 2));
      const travelled = (samples.at(-1).body - samples[0].body) / (samples.at(-1).t - samples[0].t);
      assert.ok(Math.abs(travelled - 34) < 0.1, `身體速度 ${travelled}`);
      // 每條腿：腳踝最低（著地）的連續格是一步
      const stances = [];
      for (const leg of [0, 1]) {
        const ground = Math.max(...samples.map((v) => v.ankles[leg].y));
        let run = [];
        for (const v of [...samples, { ankles: [{ y: 0 }, { y: 0 }] }]) {
          if (v.ankles[leg].y > ground - 0.6) run.push(v.ankles[leg].x);
          else { if (run.length > 1) stances.push(run); run = []; }
        }
      }
      assert.ok(stances.filter((r) => r.length >= 4).length >= 4, `著地段（每步至少 4 格，才量得到整步）${stances.map((r) => r.length)}`);
      for (const run of stances) assert.ok(Math.max(...run) - Math.min(...run) < 2, `滑動 ${run.map((x) => x.toFixed(1))}`);
    }));
  }

  for (const width of [320, 390, 591, 592, 1280]) {
    test(`減少動態（${width}）：看得到跑者（只有一套跑姿、沒被蓋住）`, () => using({ query: '&tone=day&ride=suv', width, reduced: true }, async ({ page }) => {
      const state = await page.evaluate(() => {
        const { T } = window;
        T.seek(T.duration() / 2);
        const runner = T.q('.sb-runner');
        const poses = [...runner.querySelectorAll('.sb-stride .sb-pose')].filter((g) => T.opacity(g) > 0.5);
        const r = poses[0]?.getBoundingClientRect();
        const box = document.querySelector('main .hero').getBoundingClientRect();
        const hit = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          poses: poses.length, jog: T.opacity(runner.querySelector('.sb-jog')),
          big: !!r && r.width > 12 && r.height > 25, inside: !!r && r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom + 1,
          onTop: !!hit && runner.contains(hit),
        };
      });
      assert.deepEqual(state, { poses: 1, jog: 0, big: true, inside: true, onTop: true });
    }));
  }

  // ── 浪花 ──
  const SURF = /\/img\/hero\/surf-/;
  for (const tone of TONES) {
    const sea = !['sunset', 'dusk'].includes(tone);
    test(`浪花（${tone}）：${sea ? '有，圖有下載' : '沒有，也不下載'}`, () => using({ query: `&tone=${tone}&ride=suv`, width: 1280 }, async ({ page, requests }) => {
      const count = await page.evaluate(() => document.querySelectorAll('main .hero .sb-surf').length);
      const files = new Set(requests.filter((u) => SURF.test(u)));
      assert.deepEqual([count, files.size], sea ? [10, 7] : [0, 0], `${count} 處、${files.size} 張`);
    }));
  }

  const lanesAt = (width) => (width < 592 ? 5 : 8);
  /** 一道浪的畫面狀態：位置大小、開始時刻、各部分看得見的程度。 */
  const surfSpots = (page) => page.evaluate(() => [...document.querySelectorAll('main .hero .sb-surf')].map((el) => ({
    off: el.hasAttribute('data-off'), front: !!el.closest('.sb-foam-front'), born: Number(el.dataset.born),
    style: el.getAttribute('style'), delay: Number.parseFloat(el.style.getPropertyValue('--d')), t: Number.parseFloat(el.style.getPropertyValue('--t')),
    hit: !el.querySelector('.sb-spray').hasAttribute('data-off'), images: [...el.querySelectorAll('img')].filter((i) => i.getAttribute('src')).length,
  })));
  /** 換浪的那一刻記下舊的那道還看得見多少。 */
  const watchSwaps = () => {
    window.__swaps = [];
    const set = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function patched(name, value) {
      if (name === 'data-off' && this.classList?.contains('sb-surf') && !this.hasAttribute('data-off') && this.dataset.born) {
        const part = (sel) => { const el = this.querySelector(sel); return el ? Number(getComputedStyle(el).opacity) : 0; };
        const spray = this.querySelector('.sb-spray');
        let splash = 0;
        if (!spray.hasAttribute('data-off')) {
          // 水花是序列圖：停在最後一格（空白）才算看不見
          const m = new DOMMatrix(getComputedStyle(spray.firstElementChild).transform);
          const size = spray.firstElementChild.getBoundingClientRect();
          const burst = spray.classList.contains('sb-burst');
          const last = burst ? [-5 / 6, -3 / 4] : [-3 / 4, -2 / 3];
          const box = { w: spray.firstElementChild.offsetWidth, h: spray.firstElementChild.offsetHeight };
          splash = size.width && (Math.abs(m.m41 - last[0] * box.w) > 1 || Math.abs(m.m42 - last[1] * box.h) > 1) ? 1 : 0;
        }
        window.__swaps.push({ born: this.dataset.born, front: !!this.closest('.sb-foam-front'), wave: part('.sb-wave'), wash: part('.sb-wash'), splash, style: this.getAttribute('style') });
      }
      return set.call(this, name, value);
    };
  };
  const speedUp = async (page, playbackRate) => {
    const rate = await page.context().newCDPSession(page);
    await rate.send('Animation.enable');
    await rate.send('Animation.setPlaybackRate', { playbackRate });
    return rate;
  };

  for (const width of [390, 1280]) {
    test(`浪花（${width}）：道數 ${lanesAt(width)}；每道只播一次、看不見時才換位置，長時間一直換新的`, () => using({
      query: '&tone=day&ride=suv', width, before: (context, page) => page.addInitScript(watchSwaps),
    }, async ({ page }) => {
      const spots = await surfSpots(page);
      assert.equal(spots.filter((v) => !v.off && !v.front).length, lanesAt(width));
      assert.equal(spots.filter((v) => !v.off && v.front).length, 2);
      assert.deepEqual(await page.evaluate(() => [...new Set([...document.querySelectorAll('main .hero .sb-surf')].flatMap((s) => s.getAnimations({ subtree: true })).map((a) => a.effect.getTiming().iterations))]), [1], '每道只播一次');
      await page.evaluate(() => { window.__swaps = []; });
      // 看一陣子不換浪時，樣式不可自己改變
      const first = await page.evaluate(() => [...document.querySelectorAll('main .hero .sb-surf')].map((el) => [el.dataset.born, el.getAttribute('style')]));
      await page.waitForTimeout(700);
      const later = await page.evaluate(() => [...document.querySelectorAll('main .hero .sb-surf')].map((el) => [el.dataset.born, el.getAttribute('style')]));
      later.forEach(([born, style], i) => { if (born === first[i][0]) assert.equal(style, first[i][1], `第 ${i} 道沒換浪卻移動了`); });
      await speedUp(page, 10);
      await page.waitForFunction((n) => window.__swaps.length >= n, lanesAt(width) * 6, { timeout: 30000 });
      const swaps = await page.evaluate(() => window.__swaps);
      const seenWhileSwapped = swaps.filter((v) => v.wave > 0.02 || v.wash > 0.02 || v.splash);
      assert.deepEqual(seenWhileSwapped.slice(0, 3), [], `看得見時就換掉了 ${seenWhileSwapped.length}/${swaps.length}`);
      const back = swaps.filter((v) => !v.front); // 前排沿用後排那道的長度
      const distinct = (re) => new Set(back.map((v) => v.style.match(re)[1])).size / back.length;
      assert.ok(distinct(/--x:\s*([-\d.]+)/) > 0.6, '位置沒有一直換');
      // 長度在 5–7.4 秒間抽、樣式只記到毫秒（約 2000 種），幾十道裡偶爾撞到一兩個是正常的；固定週期會整批重複
      const lengths = back.map((v) => v.style.match(/--t:\s*([\d.]+)/)[1]);
      assert.ok(lengths.length - new Set(lengths).size <= 3, `週期固定：${lengths}`);
      assert.deepEqual((await surfSpots(page)).filter((v) => !v.off).length, lanesAt(width) + 2);
    }));

    test(`浪花（${width}）：同一組浪先到才濺；前排兩處各跟後排前兩道、晚 0.32–0.62 秒`, () => using({ query: '&tone=day&ride=suv&frame=7', width }, async ({ page }) => {
      const spots = (await surfSpots(page)).filter((v) => !v.off);
      const back = spots.filter((v) => !v.front);
      spots.filter((v) => v.front).forEach((front, i) => {
        const lag = front.born + front.delay - (back[i].born + back[i].delay);
        assert.ok(lag >= 0.319 && lag <= 0.621, `前排第 ${i} 個晚 ${lag}`);
        assert.equal(front.t, back[i].t);
      });
      const result = await page.evaluate(() => [...document.querySelectorAll('main .hero .sb-foam-back .sb-surf:not([data-off])')].filter((s) => s.querySelector('.sb-spray:not([data-off])')).map((spot) => {
        const anims = spot.getAnimations({ subtree: true });
        const t = Number.parseFloat(spot.style.getPropertyValue('--t'));
        const delay = Number.parseFloat(spot.style.getPropertyValue('--d'));
        for (const a of anims) a.pause();
        let blank; let splashed = null; let peak = 0; let arrived = null;
        for (let share = 0; share <= 1; share += 0.005) {
          for (const a of anims) a.currentTime = (delay + share * t) * 1000;
          const m = new DOMMatrix(getComputedStyle(spot.querySelector('.sb-spray img')).transform);
          const cell = `${Math.round(m.m41)},${Math.round(m.m42)}`;
          blank ??= cell;
          if (splashed === null && cell !== blank) splashed = share;
          const opacity = Number(getComputedStyle(spot.querySelector('.sb-wave')).opacity);
          if (opacity > peak + 1e-4) { peak = opacity; arrived = share; }
        }
        return { arrived, splashed, peak };
      }));
      assert.ok(result.length >= 2, '至少兩道打消波塊的有水花');
      for (const r of result) assert.ok(r.peak > 0.99 && r.splashed >= r.arrived - 0.006 && r.splashed - r.arrived < 0.03, JSON.stringify(r));
    }));

    test(`浪花（${width}）：大水花在消波塊後面、不蓋路面；動畫數符合道數、只動 transform／opacity；隱藏時暫停`, () => using({ query: '&tone=day&ride=suv', width }, async ({ page }) => {
      const state = await page.evaluate(() => {
        const far = document.querySelector('main .hero .sb-part-far');
        const blocks = far.querySelector('.sb-blocks');
        const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        const road = document.querySelector('main .hero .sb-slot-road');
        const live = [...far.querySelectorAll('.sb-surf:not([data-off])')];
        const anims = live.flatMap((s) => s.getAnimations({ subtree: true }));
        return {
          bursts: far.querySelectorAll('.sb-burst').length,
          burstsBehind: [...far.querySelectorAll('.sb-burst')].every((el) => after(el, blocks)),
          slapsInFront: [...far.querySelectorAll('.sb-foam-front .sb-spray')].every((el) => el.classList.contains('sb-slap')),
          roadAbove: after(far.parentElement, road),
          zFree: [...far.querySelectorAll('.sb-foam, .sb-surf, .sb-blocks'), far.parentElement, road].every((el) => getComputedStyle(el).zIndex === 'auto'),
          props: [...new Set(anims.flatMap((a) => a.effect.getKeyframes().flatMap((k) => Object.keys(k))).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))].sort(),
          count: anims.length,
          // 每處：浪頭（後排）＋泡沫＋有水花時的序列圖
          want: live.reduce((n, s) => n + (s.querySelector('.sb-wave') ? 1 : 0) + 1 + (s.querySelector('.sb-spray:not([data-off])') ? 1 : 0), 0),
        };
      });
      assert.equal(state.bursts, 2, JSON.stringify(state));
      assert.ok(state.count === state.want && state.count >= 2 * lanesAt(width) + 2, JSON.stringify(state));
      assert.deepEqual([state.burstsBehind, state.slapsInFront, state.roadAbove, state.zFree, state.props], [true, true, true, true, ['opacity', 'transform']]);
      await setHidden(page, true);
      await page.waitForFunction(() => window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
      // 樣式改成暫停後，playState 立刻是 paused，但要到下一格才真的停住（pending）；等 ready 再讀時間
      const surfState = () => page.evaluate(async () => {
        const anims = [...document.querySelectorAll('main .hero .sb-surf')].flatMap((s) => s.getAnimations({ subtree: true }));
        await Promise.all(anims.map((a) => a.ready));
        return anims.map((a) => [a.playState, Math.round(a.currentTime)]);
      });
      const first = await surfState();
      await page.waitForTimeout(400);
      assert.deepEqual(await surfState(), first);
      assert.ok(first.length >= 2 * lanesAt(width) + 2 && first.every(([play]) => play === 'paused'), JSON.stringify(first));
      await setHidden(page, false);
      await page.waitForFunction(() => {
        const list = [...document.querySelectorAll('main .hero .sb-surf')].flatMap((s) => s.getAnimations({ subtree: true }));
        return list.some((a) => a.playState === 'running') && list.every((a) => a.playState !== 'paused');
      });
    }));
  }

  for (const width of [390, 1280]) {
    test(`減少動態的浪花（${width}）：不顯示濺起、沒有動畫，停在輕微的碎浪`, () => using({ query: '&tone=day&ride=suv', width, reduced: true }, async ({ page }) => {
      const state = await page.evaluate(() => {
        const spots = [...document.querySelectorAll('main .hero .sb-surf')].filter((s) => s.checkVisibility());
        const all = (sel) => spots.flatMap((s) => [...s.querySelectorAll(sel)]);
        return {
          back: spots.filter((s) => !s.closest('.sb-foam-front')).length, sprays: all('.sb-spray').filter((el) => el.checkVisibility()).length,
          anims: spots.flatMap((s) => s.getAnimations({ subtree: true })).length,
          washes: all('.sb-wash').map((el) => Number(getComputedStyle(el).opacity)),
          waves: all('.sb-wave').map((el) => Number(getComputedStyle(el).opacity)),
          style: spots.map((s) => s.getAttribute('style')),
        };
      });
      assert.equal(state.back, lanesAt(width));
      assert.deepEqual([state.sprays, state.anims], [0, 0]);
      assert.ok(state.washes.length && state.washes.every((v) => v > 0 && v <= 0.8), `${state.washes}`);
      assert.ok(state.waves.some((v) => v > 0) && state.waves.some((v) => v === 0), '只有部分地方留一道碎浪');
      await page.clock.runFor(30000);
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('main .hero .sb-surf')].filter((s) => s.checkVisibility()).map((s) => s.getAttribute('style'))), state.style, '靜止');
    }));
  }

  /** ?frame= 停住時整個浪花與海鳥的畫面。 */
  const stillPicture = async (query, seed, width = 390) => {
    let picture;
    await using({ query, width, before: (context, page) => page.addInitScript((value) => { let a = value; Math.random = () => ((a = (a * 48271) % 2147483647) - 1) / 2147483646; }, seed) }, async ({ page }) => {
      picture = await page.evaluate(() => ({
        surf: [...document.querySelectorAll('main .hero .sb-surf')].map((el) => [el.getAttribute('style'), el.hasAttribute('data-off'), [...el.querySelectorAll('.sb-wave, .sb-wash')].map((i) => getComputedStyle(i).opacity)]),
        birds: [...document.querySelectorAll('main .hero .sb-bird')].filter((el) => el.checkVisibility()).map((el) => [el.style.width, getComputedStyle(el).transform, getComputedStyle(el.querySelector('.sb-wings')).transform]),
      }));
    });
    return picture;
  };
  test('?frame= 可重現：同一秒的浪花與海鳥和 Math.random 無關、每次一樣；不同秒不同', async () => {
    const query = '&tone=day&ride=suv&event=none&frame=12';
    const a = await stillPicture(query, 11);
    assert.deepEqual(await stillPicture(query, 999), a);
    assert.ok(a.surf.filter(([, off]) => !off).length === 7);
    let birds = a.birds.length;
    const other = await stillPicture('&tone=day&ride=suv&event=none&frame=33', 11);
    assert.notDeepEqual(other.surf, a.surf);
    // 至少有一個時刻畫面上有鳥，才算驗到鳥的重現
    for (const frame of [4, 5, 40, 61]) {
      if (birds) break;
      const first = await stillPicture(`&tone=day&ride=suv&event=none&frame=${frame}`, 11);
      assert.deepEqual(await stillPicture(`&tone=day&ride=suv&event=none&frame=${frame}`, 999), first);
      birds = first.birds.length;
    }
    assert.ok(birds > 0, '沒有任何一個時刻看得到鳥');
  });

  // ── 海鳥 ──
  const birdState = (page) => page.evaluate(() => {
    const all = [...document.querySelectorAll('main .hero .sb-bird')];
    return {
      shown: all.filter((el) => el.checkVisibility()).length,
      anims: all.reduce((n, el) => n + el.getAnimations({ subtree: true }).length, 0),
      still: all.filter((el) => el.checkVisibility()).map((el) => getComputedStyle(el).transform),
    };
  });
  for (const tone of TONES) {
    const flies = tone === 'day' || tone === 'sunrise';
    test(`海鳥（${tone}）：${flies ? '會飛來' : '沒有鳥、也沒有鳥的動畫'}`, () => using({ query: `&tone=${tone}&ride=suv` }, async ({ page }) => {
      if (flies) {
        await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].some((el) => el.checkVisibility() && el.getAnimations().length));
        return;
      }
      await speedUp(page, 20);
      for (let i = 0; i < 6; i += 1) {
        await page.waitForTimeout(250); // 20 倍速下約 30 秒的場景時間
        const state = await birdState(page);
        assert.deepEqual([state.shown, state.anims], [0, 0], `${tone} 出現了鳥`);
      }
    }));
  }

  for (const [tone, width] of [['day', 390], ['sunrise', 1280]]) {
    test(`海鳥（${tone} ${width}）：從一側外飛到另一側外、不瞬移不消失；飛完不留動畫，空檔後再來；不占用 Math.random`, () => using({
      query: `&tone=${tone}&ride=suv`, width,
      before: (context, page) => page.addInitScript(() => {
        window.__stolen = 0;
        const random = Math.random;
        Math.random = () => { if (/drawFlock|layoutFlock|rhythm|flyBirds|startBirds|waitBirds|stepSurf|rockWave|shoreWave|startSurf|moveSurf|placeSurf/.test(new Error().stack)) window.__stolen += 1; return random(); };
      }),
    }, async ({ page }) => {
      const fly = async () => {
        await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].some((el) => el.getAnimations().length), null, { timeout: 30000 });
        await speedUp(page, 1); // 量飛行時一律原速（上一輪為了跳過空檔調快過）
        return page.evaluate(() => {
          const birds = [...document.querySelectorAll('main .hero .sb-bird')].filter((el) => !el.hasAttribute('data-off'));
          const anims = birds.flatMap((el) => el.getAnimations({ subtree: true }));
          const props = [...new Set(anims.flatMap((a) => a.effect.getKeyframes().flatMap((k) => Object.keys(k))).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))].sort();
          const seconds = birds[0].getAnimations()[0].effect.getTiming().duration / 1000;
          for (const a of anims) a.pause();
          const hero = document.querySelector('main .hero').getBoundingClientRect();
          const tracks = birds.map(() => []);
          for (let t = 0; t < seconds; t += 0.1) {
            for (const a of anims) a.currentTime = t * 1000;
            birds.forEach((el, i) => {
              const r = el.getBoundingClientRect();
              tracks[i].push({ left: r.left - hero.left, right: r.right - hero.left, x: r.left + r.width / 2 - hero.left, y: r.top + r.height / 2 - hero.top, opacity: window.T.opacity(el) });
            });
          }
          for (const a of anims) { a.currentTime = seconds * 1000 - 50; a.play(); }
          return { tracks, props, width: hero.width, count: birds.length };
        });
      };
      for (let round = 0; round < 2; round += 1) {
        const { tracks, props, width: w, count } = await fly();
        assert.ok(count >= 1 && count <= 5);
        assert.deepEqual(props, ['opacity', 'transform']);
        for (const track of tracks) {
          const direction = Math.sign(track.at(-1).x - track[0].x);
          const out = (p, side) => (side < 0 ? p.right <= 1 : p.left >= w - 1);
          assert.ok(out(track[0], -direction), `起點在畫面裡 ${JSON.stringify(track[0])}`);
          // 最後一格比終點早不到 0.1 秒
          assert.ok(track.at(-1)[direction > 0 ? 'left' : 'right'] * direction >= (direction > 0 ? w - 12 : -12), `終點在畫面裡 ${JSON.stringify(track.at(-1))}`);
          for (let i = 1; i < track.length; i += 1) {
            const [a, b] = [track[i - 1], track[i]];
            if (b.right <= 0 || b.left >= w) continue;
            assert.ok((b.x - a.x) * direction > 0 && Math.abs(b.x - a.x) < 10 && Math.abs(b.y - a.y) < 8, `瞬移 ${JSON.stringify([a, b])}`);
            assert.ok(b.opacity > 0.15, `中途消失 ${JSON.stringify(b)}`);
          }
        }
        await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].every((el) => el.hasAttribute('data-off') && !el.getAnimations({ subtree: true }).length));
        await page.waitForTimeout(500);
        assert.deepEqual([(await birdState(page)).shown, (await birdState(page)).anims], [0, 0], '空檔時留著鳥或動畫');
        await speedUp(page, 20);
      }
      assert.equal(await page.evaluate(() => window.__stolen), 0, '海鳥或浪花用了 Math.random');
    }));
  }

  test('海鳥：分頁隱藏時暫停', () => using({ query: '&tone=day&ride=suv' }, async ({ page }) => {
    await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].some((el) => el.getAnimations().length));
    await setHidden(page, true);
    const read = () => page.evaluate(async () => {
      const anims = [...document.querySelectorAll('main .hero .sb-bird')].flatMap((el) => el.getAnimations({ subtree: true }));
      await Promise.all(anims.map((a) => a.ready));
      return anims.map((a) => [a.playState, Math.round(a.currentTime)]);
    });
    await page.waitForFunction(() => window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
    const first = await read();
    await page.waitForTimeout(400);
    assert.deepEqual(await read(), first);
    assert.ok(first.length >= 2 && first.every(([play]) => play === 'paused'));
    await setHidden(page, false);
    await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].flatMap((el) => el.getAnimations({ subtree: true })).every((a) => a.playState === 'running'));
  }));

  for (const width of [390, 1280]) {
    test(`海鳥：減少動態（${width}）只留一兩隻靜止的`, () => using({ query: '&tone=day&ride=suv', width, reduced: true }, async ({ page }) => {
      const first = await birdState(page);
      assert.ok(first.shown >= 1 && first.shown <= 2, `${first.shown}`);
      assert.equal(first.anims, 0);
      await page.clock.runFor(30000);
      assert.deepEqual(await birdState(page), first);
    }));
  }

  for (const [from, to] of [[390, 844], [844, 390]]) {
    test(`轉向 ${from}→${to}：浪花換成 ${lanesAt(to)} 道並繼續播放，海鳥繼續飛`, () => using({ query: '&tone=day&ride=suv', width: from }, async ({ page }) => {
      await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].some((el) => el.getAnimations().length));
      await page.setViewportSize({ width: to, height: 800 });
      await page.waitForFunction((n) => document.querySelector('main .hero').hasAttribute('data-scene-on') && document.querySelectorAll('main .hero .sb-foam-back .sb-surf:not([data-off])').length === n, lanesAt(to));
      await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-surf:not([data-off]) img')].every((i) => !i.getAttribute('src') || (i.complete && i.naturalWidth)));
      const spots = await surfSpots(page);
      assert.equal(spots.filter((v) => !v.off && v.front).length, 2);
      assert.ok(spots.filter((v) => !v.off).every((v) => v.style.includes('--x') && v.images >= 2), '沒填好就顯示');
      const count = () => page.evaluate(() => [...document.querySelectorAll('main .hero .sb-surf:not([data-off])')].flatMap((s) => s.getAnimations({ subtree: true })).filter((a) => a.playState === 'running').length);
      await speedUp(page, 10);
      const born = () => page.evaluate(() => [...document.querySelectorAll('main .hero .sb-foam-back .sb-surf:not([data-off])')].map((el) => Number(el.dataset.born)));
      const before_ = await born();
      await page.waitForFunction((old) => [...document.querySelectorAll('main .hero .sb-foam-back .sb-surf:not([data-off])')].every((el, i) => Number(el.dataset.born) > old[i]), before_, { timeout: 30000 });
      assert.ok(await count() > 0);
      await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-bird')].some((el) => el.getAnimations().some((a) => a.playState === 'running')), null, { timeout: 30000 });
    }));
  }

  // ── 轉向（844 ↔ 390）：?frame= 把第一圈停在該秒，轉向後看同一刻 ──
  const PORTRAIT = { width: 390, height: 844 };
  const LANDSCAPE = { width: 844, height: 390 };
  // 這幾個測試要兩次開頁抽到同一串亂數（固定種子）。外人首頁查完公開進度會用亂數排下一次，
  // 回應早到晚到就讓停靠點不同，所以讓示範的進度查詢一直不回來
  const noProgress = (context) => context.route('**/docs/js/mock.js', (r) => r.fulfill({
    contentType: 'text/javascript', body: `${fs.readFileSync(path.join(ROOT, 'docs/js/mock.js'), 'utf8')}\nmockPublic = () => new Promise(() => {});\n`,
  }));
  const look = (page) => page.evaluate(() => {
    const { T } = window;
    const width = document.querySelector('main .hero').clientWidth;
    const anim = T.q('.sb-runner').getAnimations()[0];
    const stop = T.opacity(T.q('.sb-runner .sb-drinking'));
    return {
      width, t: anim.currentTime / 1000, duration: anim.effect.getTiming().duration / 1000,
      share: (T.x('.sb-runner') + 3 + 42) / (width + 50), // 整圈走了幾成
      x: T.x('.sb-runner') + 3, drinking: stop,
      says: [...T.q('.sb-runner').closest('.sb').querySelectorAll('.sb-say')].filter((el) => el.textContent && T.opacity(el) > 0.5).map((el) => el.parentElement.className.match(/sb-(runner|car|dog)/)[1]).sort(),
      car: T.x('.sb-car'), dog: T.x('.sb-dog'),
    };
  });
  const turn = async (page, size) => {
    const before_ = await look(page);
    await page.setViewportSize(size);
    await page.waitForFunction((old) => {
      const hero = document.querySelector('main .hero');
      const src = hero.querySelector('.sb-sea img').getAttribute('src');
      return hero.clientWidth !== old && hero.hasAttribute('data-scene-on') && src.includes(innerWidth >= 592 ? 'sea-desktop' : 'sea-mobile') && window.T.q('.sb-runner').getAnimations().length === 1;
    }, before_.width);
    await page.clock.runFor(400);
    return look(page);
  };
  /** 先整圈掃一遍，找出要停在第幾秒。 */
  const pick = async (size, query, find) => {
    let frame;
    await using({ before: noProgress, query, width: size.width, height: size.height }, async ({ page }) => {
      const { frames } = await sample(page, 0.1);
      frame = find(frames);
    });
    assert.ok(frame > 0, `找不到要停的時刻：${frame}`);
    return Number(frame.toFixed(2));
  };
  const middle = (list) => list[Math.floor(list.length / 2)]?.t;
  for (const [dir, from, to] of [['844→390', LANDSCAPE, PORTRAIT], ['390→844', PORTRAIT, LANDSCAPE]]) {
    test(`轉向 ${dir} 一般圈：跑者相對位置連續、不提早結束`, () => using({ before: noProgress, query: '&tone=night&ride=suv&event=none&extra=none&frame=6', width: from.width, height: from.height }, async ({ page }) => {
      const a = await look(page);
      const b = await turn(page, to);
      assert.ok(Math.abs(a.share - b.share) < 0.01, `${a.share} → ${b.share}`);
      assert.ok(b.t < b.duration && b.duration !== a.duration, JSON.stringify([a, b]));
    }));

    for (const [name, find] of [
      ['停留前', (frames) => frames.find((f) => f.drinking === 1).t / 2],
      ['停留中（剛停下）', (frames) => frames.find((f) => f.drinking === 1).t + 0.3],
      ['停留中（快起步）', (frames) => frames.findLast((f) => f.drinking === 1).t - 0.3],
      ['停留後', (frames) => middle(frames.filter((f) => f.t > frames.findLast((g) => g.drinking === 1).t && f.running === 1 && f.runner < 300))],
    ]) {
      test(`轉向 ${dir} ${name}：轉完仍是${name}、位置連續`, async () => {
        const query = '&tone=day&ride=suv&event=none&stop=drink&extra=none';
        const frame = await pick(from, query, find);
        await using({ before: noProgress, query: `${query}&frame=${frame}`, width: from.width, height: from.height }, async ({ page }) => {
          const a = await look(page);
          const b = await turn(page, to);
          assert.equal(b.drinking, a.drinking, `停留中變成跑動或反過來：${JSON.stringify([a, b])}`);
          const during = name.startsWith('停留中');
          assert.equal(a.drinking, during ? 1 : 0);
          assert.ok(b.t < b.duration);
          // 停靠點依寬度的比例；前後兩段各看走了幾成
          const stopAt = (v) => (during ? v.x / v.width : v.share);
          const limit = during ? 0.005 : name === '停留前' ? 0.04 : 0.14;
          assert.ok(Math.abs(stopAt(a) - stopAt(b)) < limit, `${stopAt(a)} → ${stopAt(b)}`);
        });
      });
    }

    for (const [who, name] of [['car', '車'], ['dog', '狗']]) {
      test(`轉向 ${dir} 有${name}（喊話中）：車狗與泡泡取消、整圈不再出現，跑者比例不變；下一圈照常`, async () => {
        const query = `&tone=night&ride=suv&event=${who}&extra=none`;
        const frame = await pick(from, query, (frames) => middle(frames.filter((f) => f.says.some((v) => v.who === who))));
        await using({ before: noProgress, query: `${query}&frame=${frame}`, width: from.width, height: from.height }, async ({ page }) => {
          const a = await look(page);
          const b = await turn(page, to);
          assert.ok(a.says.includes(who) && seen(a[who], a.width, who === 'car' ? 72 : 34), JSON.stringify(a));
          assert.deepEqual(b.says, [], '轉向後沒有泡泡');
          assert.ok(!seen(b.car, b.width, 84) && !seen(b.dog, b.width, 34), `轉向後車狗還在畫面上：${JSON.stringify(b)}`);
          assert.ok(Math.abs(a.share - b.share) < 0.01, `跑者從全程的 ${(a.share * 100).toFixed(1)}% 跳到 ${(b.share * 100).toFixed(1)}%`);
          assert.ok(b.t < b.duration);
          const gone = (list) => list.every((f) => !f.says.length && !seen(f.car, b.width, 84) && !seen(f.dog, b.width, 34));
          assert.ok(gone((await sample(page, 0.1)).frames), '這一圈剩下的部分又出現了');
          // 轉回原方向，這一圈仍然沒有
          await turn(page, from);
          assert.ok(gone((await sample(page, 0.2)).frames), '轉回來又出現了');
          await page.evaluate(() => window.T.endLap());
          const next = await sample(page, 0.1);
          assert.ok(next.frames.some((f) => seen(f[who], next.width, 34)) && next.frames.some((f) => f.says.some((v) => v.who === who)) && next.frames.some((f) => f.says.some((v) => v.who === 'runner')), `下一圈沒有${name}`);
        });
      });
    }
  }

  test('寬度變了但時刻沒變（1280→844）：車、泡泡與跑者原樣沿用', async () => {
    const query = '&tone=night&ride=suv&event=car&extra=none';
    const size = { width: 1280, height: 800 };
    const frame = await pick(size, query, (frames) => middle(frames.filter((f) => f.says.some((v) => v.who === 'car'))));
    await using({ before: noProgress, query: `${query}&frame=${frame}`, width: size.width, height: size.height }, async ({ page }) => {
      const a = await look(page);
      const b = await turn(page, LANDSCAPE);
      assert.deepEqual([b.t, b.duration, b.says], [a.t, a.duration, a.says]);
      assert.ok((await sample(page, 0.2)).frames.some((f) => seen(f.car, b.width, 84)), '車還在這一圈');
    });
  });

  // ── 停靠的骨架：遞水、喝水、拍照 ──
  /**
   * 逐格撥時間，收下停靠附近每一刻的畫面。位置相對各自人物框（隊友走路的位移另外扣掉，記在 walk）。
   * from、to 是停妥與起步的時刻（由跑者位置不動的那一段量出）。
   */
  const rigRows = (page, gap = 0.02) => page.evaluate(async (step) => {
    const { T } = window;
    await T.openRigs();
    const root = T.q('.sb-runner').closest('.sb');
    const anims = root.getAnimations({ subtree: true }).filter((a) => !a.transitionProperty && a.effect.target !== root && !a.id);
    const runner = T.q('.sb-runner');
    const crewBox = T.q('.sb-crew');
    const at = (t) => { for (const a of anims) { a.pause(); a.currentTime = t * 1000; } };
    const duration = T.duration();
    // 停妥的時段
    const xs = [];
    for (let t = 0; t < duration; t += 0.05) { at(t); xs.push([t, T.x('.sb-runner')]); }
    const runs = [];
    for (let i = 1, start = 0; i <= xs.length; i += 1) {
      if (i === xs.length || Math.abs(xs[i][1] - xs[start][1]) > 0.005) { runs.push([xs[start][0], xs[i - 1][0], xs[start][1]]); start = i; }
    }
    const width = document.querySelector('main .hero').clientWidth;
    const still = runs.filter(([a, b, x]) => b - a > 3.5 && x > -30 && x < width)[0];
    if (!still) return { still: null };
    // 停妥與起步的精確時刻：由拍照、喝水層的出現消失與停住時段推得
    const from = still[0];
    const inJog = (el) => {
      const jog = el.closest('.sb-jog');
      if (!jog) return true;
      const b = jog.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2 >= b.left && r.left + r.width / 2 <= b.right;
    };
    const shown = (el) => el.getBoundingClientRect().width > 0 && T.opacity(el) > 0.5 && inJog(el);
    const centre = (el, o) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top]; };
    const body = (fig, walk) => {
      const o = fig.getBoundingClientRect();
      const heads = [];
      const hands = [];
      for (const c of fig.querySelectorAll('circle.sb-skin-f')) {
        if (!shown(c)) continue;
        const [x, y] = centre(c, o);
        (c.getAttribute('r') === '4.3' ? heads : hands).push([x - walk, y]);
      }
      return { heads, hands };
    };
    const rows = [];
    for (let t = from - 4; t < from + 6; t += step) {
      at(t);
      const crewAlpha = T.opacity(crewBox);
      const walkEl = crewBox.querySelector('.sb-walk');
      const walk = walkEl ? new DOMMatrix(getComputedStyle(walkEl).transform).e * 0.95 : 0;
      // 水瓶相對所屬人物是不是亮著（隊友整個淡入淡出時，水瓶跟著淡，仍算一個）
      const bottles = [...root.querySelectorAll('.sb-held, .sb-held2, .sb-stowed')].filter((el) => {
        const owner = el.closest('.sb-crew, .sb-runner');
        const whole = T.opacity(owner);
        return whole > 0 && el.getBoundingClientRect().width > 0 && T.opacity(el) / whole > 0.5;
      }).map((el) => { const [x, y] = centre(el, root.getBoundingClientRect()); return { who: el.closest('.sb-crew') ? 'crew' : 'me', kind: el.classList[0], x, y }; });
      const car = T.q('.sb-car').getBoundingClientRect();
      const figure = crewBox.getBoundingClientRect();
      const flip = crewBox.querySelector('.sb-flip-crew');
      rows.push({
        t, u: t - from, bottles, crewAlpha, walk,
        me: body(runner, 0), crew: body(crewBox, walk),
        flip: flip ? new DOMMatrix(getComputedStyle(flip).transform).a : null,
        sideOn: T.opacity(crewBox.querySelector('.sb-side-on')) / (crewAlpha || 1),
        faceOn: T.opacity(crewBox.querySelector('.sb-face-on')) / (crewAlpha || 1),
        rig: Math.max(T.opacity(runner.querySelector('.sb-drinking')), T.opacity(runner.querySelector('.sb-photo'))),
        run: Math.max(...[...runner.querySelectorAll('.sb-running')].map((el) => (getComputedStyle(el).display === 'none' ? 0 : T.opacity(el)))),
        runnerX: T.x('.sb-runner'), carX: car.left, crewCentre: figure.left + walk + figure.width / 2, carLeft: car.left, carRight: car.right,
        phone: [...runner.querySelectorAll('.sb-phone')].filter((el) => T.opacity(el) > 0.5 && el.getBoundingClientRect().width > 0).length,
      });
    }
    return { still: [still[0], still[1]], rows };
  }, gap);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  /** 相隔 0.1 秒（rows 取樣 0.02 秒）的頭與手最大位移。 */
  const jumps = (rows, who, include) => {
    const worst = { head: { d: 0 }, hand: { d: 0 } };
    for (let i = 5; i < rows.length; i += 1) {
      const [a, b] = [rows[i - 5], rows[i]];
      if (!include(a) || !include(b)) continue;
      const head = a[who].heads.length && b[who].heads.length ? dist(a[who].heads[0], b[who].heads[0]) : 0;
      const hand = Math.max(0, ...b[who].hands.map((p) => (a[who].hands.length ? Math.min(...a[who].hands.map((q) => dist(p, q))) : 0)));
      if (head > worst.head.d) worst.head = { d: Number(head.toFixed(2)), u: Number(b.u.toFixed(2)) };
      if (hand > worst.hand.d) worst.hand = { d: Number(hand.toFixed(2)), u: Number(b.u.toFixed(2)) };
    }
    return worst;
  };
  const AID = '&event=aid&stop=aid&extra=none';
  for (const [width, ride, tone] of [[390, 'suv', 'day'], [390, 'white', 'night'], [1280, 'suv', 'night'], [1280, 'white', 'day']]) {
    test(`遞水（${width} ${ride} ${tone}）：隊友在場任一刻剛好一個水瓶；隊友拿 → 重合時換給跑者 → 喝完重合時換回`, () => using({ query: `&tone=${tone}&ride=${ride}${AID}`, width }, async ({ page }) => {
      const { rows } = await rigRows(page);
      const present = rows.filter((r) => r.crewAlpha > 0);
      assert.ok(present.length > 300, `隊友在場的取樣 ${present.length}`);
      const wrong = present.filter((r) => r.bottles.length !== 1).map((r) => `${r.u.toFixed(2)}: ${r.bottles.map((b) => `${b.who}.${b.kind}`).join('+') || '沒有'}`);
      assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} 格不是剛好一個`);
      const owners = present.map((r) => r.bottles[0].who);
      assert.deepEqual(owners.filter((w, i) => w !== owners[i - 1]), ['crew', 'me', 'crew']);
      for (let i = 1; i < present.length; i += 1) {
        const [a, b] = [present[i - 1], present[i]];
        if (a.bottles[0].who === b.bottles[0].who) continue;
        const gap = Math.hypot(a.bottles[0].x - b.bottles[0].x, a.bottles[0].y - b.bottles[0].y);
        assert.ok(gap <= 2.5, `換手時兩邊的水瓶差 ${gap.toFixed(1)}px（u=${b.u.toFixed(2)}）`);
        assert.ok(b.rig === 1 && b.u > 0 && b.u < 4, '換手在停留的 4 秒內');
      }
    }));

    test(`遞水（${width} ${ride} ${tone}）：隊友從車旁淡入走出、走回淡出；轉身不壓扁；骨架時段正確`, () => using({ query: `&tone=${tone}&ride=${ride}${AID}`, width }, async ({ page }) => {
      const { rows, still } = await rigRows(page);
      assert.ok(Math.abs(still[1] - still[0] - 4) <= 0.11, `停留 ${still[1] - still[0]} 秒`);
      const present = rows.filter((r) => r.crewAlpha > 0);
      for (let i = 1; i < rows.length; i += 1) assert.ok(Math.abs(rows[i].crewAlpha - rows[i - 1].crewAlpha) <= 0.1, `隊友突然${rows[i].crewAlpha > rows[i - 1].crewAlpha ? '出現' : '消失'} u=${rows[i].u.toFixed(2)}`);
      for (const edge of [present[0], present.at(-1)]) {
        assert.ok(edge.crewCentre > edge.carLeft - 6 && edge.crewCentre < edge.carRight + 6, `出現／消失時不在車旁：人 ${edge.crewCentre}、車 ${edge.carLeft}～${edge.carRight}`);
      }
      const walked = Math.max(...present.map((r) => r.walk)) - Math.min(...present.map((r) => r.walk));
      assert.ok(walked > 30, `走了 ${walked}px`);
      // 走路最快是走回那段：36px、0.87 秒、起停緩衝，約 62px/秒；每秒 30 格，一格最多約 2.1px
      for (let i = 1; i < present.length; i += 1) assert.ok(Math.abs(present[i].walk - present[i - 1].walk) <= 2.2, `隊友瞬移 u=${present[i].u.toFixed(2)}：${(present[i].walk - present[i - 1].walk).toFixed(1)}px`);
      assert.deepEqual([...new Set(present.map((r) => r.flip))].sort(), [-1, 1], 'scaleX 只有 -1、1');
      for (let i = 0; i < present.length; i += 1) {
        const r = present[i];
        assert.equal(Math.round(r.sideOn) + Math.round(r.faceOn), 1, `側身與正面剛好一組 u=${r.u.toFixed(2)}`);
        if (i && r.flip !== present[i - 1].flip) assert.ok(r.faceOn > 0.9 && present[i - 1].faceOn > 0.9, '翻面藏在正面那一段裡');
      }
      // 停妥前 0.35 秒換上骨架、起步後 0.1 秒換回；任一刻跑者都看得到，而且只有一套
      assert.ok(rows.every((r) => r.rig + r.run === 1), '跑者看不到或兩套重疊');
      assert.ok(rows.every((r) => r.me.heads.length === 1), '跑者的頭不是剛好一顆');
      const posing = rows.filter((r) => r.rig === 1);
      assert.ok(Math.abs(posing[0].u + 0.35) <= 0.07 && Math.abs(posing.at(-1).u - 4.1) <= 0.07, `骨架 ${posing[0].u}～${posing.at(-1).u}`);
      const parked = rows.filter((r) => r.u > 0.05 && r.u < 3.95);
      assert.ok(parked.every((r) => Math.abs(r.runnerX - parked[0].runnerX) < 0.01), '停妥到起步之間位置不變');
    }));
  }

  for (const [kind, tone] of [['drink', 'day'], ['photo', 'night']]) {
    test(`${kind === 'drink' ? '自己喝水' : '拍照'}：${kind === 'drink' ? '水瓶從後腰拿出、放回，任一刻剛好一個' : '只有手機、沒有水瓶'}；隊友不出場`, () => using({ query: `&tone=${tone}&ride=suv&event=none&stop=${kind}&extra=none` }, async ({ page }) => {
      const { rows } = await rigRows(page);
      const posing = rows.filter((r) => r.rig === 1);
      assert.ok(posing.length > 200);
      if (kind === 'drink') {
        assert.deepEqual(posing.filter((r) => r.bottles.length !== 1).map((r) => r.u.toFixed(2)).slice(0, 5), []);
        const order = posing.map((r) => r.bottles[0].kind);
        assert.deepEqual(order.filter((k, i) => k !== order[i - 1]), ['sb-stowed', 'sb-held', 'sb-stowed']);
        for (let i = 1; i < posing.length; i += 1) {
          const [a, b] = [posing[i - 1].bottles[0], posing[i].bottles[0]];
          if (a.kind !== b.kind) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= 2.5, `拿出／放回時水瓶跳 ${Math.hypot(a.x - b.x, a.y - b.y).toFixed(1)}px`);
        }
      } else {
        assert.ok(posing.every((r) => !r.bottles.length));
        const phone = posing.map((r) => r.phone);
        assert.deepEqual(phone.filter((k, i) => k !== phone[i - 1]), [0, 1, 0]);
      }
      assert.ok(rows.every((r) => r.rig + r.run === 1 && r.me.heads.length === 1));
    }));
  }

  // 頭 ≤3px、手 ≤8px（相隔 0.1 秒，390 寬）。位置相對人物框；隊友走路的整體位移扣掉
  for (const [name, query, who] of [['遞水的跑者', AID, 'me'], ['遞水的隊友', AID, 'crew'], ['自己喝水', '&event=none&stop=drink&extra=none', 'me'], ['拍照', '&event=none&stop=photo&extra=none', 'me']]) {
    test(`動作連續（${name}）：相隔 0.1 秒頭 ≤3px、手 ≤8px`, () => using({ query: `&tone=day&ride=suv${query}` }, async ({ page }) => {
      const { rows } = await rigRows(page);
      const worst = jumps(rows, who, who === 'crew' ? (r) => r.crewAlpha > 0 : (r) => r.rig === 1);
      assert.ok(worst.head.d > 0 && worst.hand.d > 0, '沒量到東西');
      assert.ok(worst.head.d <= 3 && worst.hand.d <= 8, `頭 ${worst.head.d}px（u=${worst.head.u}）、手 ${worst.hand.d}px（u=${worst.hand.u}）`);
    }));
  }

  test('跑步圖和骨架互換的瞬間不跳姿勢：步態不論停在哪一格，頭 ≤3px、手 ≤8px', async () => {
    const report = [];
    for (const kind of ['drink', 'photo', 'aid']) {
      await using({ query: `&tone=day&ride=suv&event=${kind === 'aid' ? 'aid' : 'none'}&stop=${kind}&extra=none` }, async ({ page }) => {
        const { still } = await rigRows(page, 0.5);
        report.push(...await page.evaluate(async ({ from, name }) => {
          const { T } = window;
          const runner = T.q('.sb-runner');
          const root = runner.closest('.sb');
          const anims = root.getAnimations({ subtree: true }).filter((a) => !a.transitionProperty && a.effect.target !== root && !a.id);
          const strip = anims.filter((a) => a.animationName === 'sb-strip');
          const at = (t) => { for (const a of anims) if (a.animationName !== 'sb-strip') { a.pause(); a.currentTime = t * 1000; } };
          const body = () => {
            const o = runner.getBoundingClientRect();
            const heads = []; const hands = [];
            for (const c of runner.querySelectorAll('circle.sb-skin-f')) {
              const r = c.getBoundingClientRect();
              const jog = c.closest('.sb-jog')?.getBoundingClientRect();
              if (!r.width || T.opacity(c) < 0.5 || (jog && (r.left + r.width / 2 < jog.left || r.left + r.width / 2 > jog.right))) continue;
              (c.getAttribute('r') === '4.3' ? heads : hands).push([r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top]);
            }
            return { heads, hands };
          };
          const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
          return [['換上骨架', from - 0.35 + 0.02, from - 0.35 - 0.02], ['換回跑步', from + 4.1 - 0.02, from + 4.1 + 0.02]].map(([edge, rigAt, runAt]) => {
            at(rigAt);
            const rig = body();
            at(runAt);
            const worst = { edge: `${name} ${edge}`, head: 0, hand: 0 };
            for (let k = 0; k < 12; k += 1) {
              for (const a of strip) { a.pause(); a.currentTime = (k + 0.5) * 72.5; }
              const run = body();
              worst.head = Math.max(worst.head, Number(d(rig.heads[0], run.heads[0]).toFixed(1)));
              worst.hand = Math.max(worst.hand, Number(Math.max(...rig.hands.map((h) => Math.min(...run.hands.map((q) => d(h, q))))).toFixed(1)));
            }
            return worst;
          });
        }, { from: still[0], name: kind }));
      });
    }
    assert.equal(report.length, 6);
    assert.deepEqual(report.filter((r) => r.head > 3 || r.hand > 8), []);
  });

  // 不撥時間、讓它自己播：骨架的建立與收起走真正的鬧鐘
  const live = (page, until) => page.evaluate(async (limit) => {
    const { T } = window;
    const root = T.q('.sb-runner').closest('.sb');
    const runner = T.q('.sb-runner');
    const crew = T.q('.sb-crew');
    const log = [];
    const lapAnim = runner.getAnimations()[0];
    while ((lapAnim.currentTime ?? 0) / 1000 < limit && runner.getAnimations()[0] === lapAnim) {
      await new Promise((r) => requestAnimationFrame(r));
      const drawn = (el) => !el.closest('[data-off]') && el.querySelector('svg').style.display !== 'none';
      const rigs = [...runner.querySelectorAll('.sb-rig')].filter((el) => T.opacity(el) > 0.5);
      const runSeen = [...runner.querySelectorAll('.sb-running')].some((el) => getComputedStyle(el).display !== 'none' && T.opacity(el) > 0.5);
      const alpha = T.opacity(crew);
      log.push({
        t: lapAnim.currentTime / 1000,
        seen: runSeen || rigs.some(drawn),
        crew: alpha > 0.02 && drawn(crew.querySelector('.sb-rig')) ? 1 : alpha > 0.02 ? -1 : 0,
        bottles: alpha > 0.02 ? [...root.querySelectorAll('.sb-held, .sb-held2, .sb-stowed')].filter((el) => el.getBoundingClientRect().width > 0 && T.opacity(el) / (T.opacity(el.closest('.sb-crew, .sb-runner')) || 1) > 0.5 && T.opacity(el.closest('.sb-crew, .sb-runner')) > 0).length : null,
        boneAnims: [...root.querySelectorAll('[data-b]')].reduce((n, el) => n + el.getAnimations().length, 0),
        painted: [...root.querySelectorAll('.sb-rig')].filter(drawn).length,
      });
    }
    return log;
  }, until);
  for (const width of [390, 1280]) {
    test(`實際播放（${width}）：跑者一直看得到、隊友出場就有骨架與一個水瓶；停靠以外沒有骨架動畫、不繪製`, () => using({ query: `&tone=day&ride=suv${AID}`, width }, async ({ page }) => {
      const rate = await page.context().newCDPSession(page);
      await rate.send('Animation.enable');
      await rate.send('Animation.setPlaybackRate', { playbackRate: 3 });
      const log = await live(page, 17);
      assert.ok(log.length > 100, `${log.length}`);
      assert.deepEqual(log.filter((f) => !f.seen).map((f) => f.t.toFixed(2)).slice(0, 5), [], '跑者消失');
      assert.deepEqual(log.filter((f) => f.crew === -1).map((f) => f.t.toFixed(2)).slice(0, 5), [], '隊友出場時骨架還沒畫');
      assert.ok(log.some((f) => f.crew === 1));
      assert.deepEqual(log.filter((f) => f.bottles !== null && f.bottles !== 1).map((f) => `${f.t.toFixed(2)}:${f.bottles}`).slice(0, 5), []);
      // 開場與收起之後：沒有 [data-b] 動畫、沒有畫出任何骨架
      const early = log.filter((f) => f.t < 2.5);
      const late = log.filter((f) => f.t > 15.5);
      assert.ok(early.length && late.length && log.some((f) => f.boneAnims > 10 && f.painted >= 2));
      for (const f of [...early, ...late]) assert.deepEqual([f.boneAnims, f.painted], [0, 0], `t=${f.t.toFixed(2)}`);
    }));
  }

  test('不停靠的圈沒有任何骨架動畫與繪製', () => using({ query: '&tone=night&ride=suv&event=car&extra=none' }, async ({ page }) => {
    const state = await page.evaluate(() => {
      const root = window.T.q('.sb-runner').closest('.sb');
      return {
        anims: [...root.querySelectorAll('[data-b]')].reduce((n, el) => n + el.getAnimations().length, 0),
        marks: root.getAnimations().filter((a) => a.id === 'sb-open' || a.id === 'sb-close').length,
        painted: [...root.querySelectorAll('.sb-rig')].filter((el) => el.checkVisibility() && el.querySelector('svg').checkVisibility() && window.T.opacity(el) > 0).length,
      };
    });
    assert.deepEqual(state, { anims: 0, marks: 0, painted: 0 });
  }));

  /** 實際播放時逐格記下跑者目前那一套圖的頭頂、髖與雙腳（相對人物框）。 */
  const figureLog = (page, until) => page.evaluate(async (limit) => {
    const { T } = window;
    const runner = T.q('.sb-runner');
    const lap = runner.getAnimations()[0];
    const log = [];
    while ((lap.currentTime ?? 0) / 1000 < limit && runner.getAnimations()[0] === lap) {
      await new Promise((r) => requestAnimationFrame(r));
      const o = runner.getBoundingClientRect();
      const shown = (el) => {
        if (T.opacity(el) < 0.5 || el.closest('svg').style.display === 'none') return false;
        const jog = el.closest('.sb-jog');
        if (!jog) return true;
        // 跑步長圖：只有目前這一格在框裡
        const b = jog.getBoundingClientRect();
        const step = el.closest('.sb-step').getBoundingClientRect();
        const x = step.left + step.width / 2;
        return x >= b.left && x <= b.right;
      };
      const pick = (sel) => [...runner.querySelectorAll(sel)].filter(shown);
      const head = pick('circle.sb-skin-f[r="4.3"]')[0];
      const hips = pick('path.sb-skin[stroke-width="2.2"]').map((p) => { const s = p.getPointAtLength(0).matrixTransform(p.getScreenCTM()); return [s.x - o.left, s.y - o.top]; }).sort((a, b) => a[1] - b[1]);
      const feet = pick('path.sb-shoe').map((p) => { const r = p.getBoundingClientRect(); return r.left + r.width / 2 - o.left; });
      const rig = [...runner.querySelectorAll('.sb-rig')].some((el) => T.opacity(el) > 0.5 && el.querySelector('svg').style.display !== 'none');
      log.push({ t: lap.currentTime / 1000, rig, top: head ? head.getBoundingClientRect().top - o.top : null, hip: hips[0] ?? null, feet });
    }
    return log;
  }, until);
  test('跑步圖↔骨架切換那一刻（390，喝水、拍照、遞水）：頭頂與髖的高度差 ≤1px，雙腳不突然同在身後', async () => {
    const bad = [];
    let switches = 0;
    // 不同的亂數種子：停靠點不同，切換時跑步圖停在不同的格。三種停靠同時播，省時間
    for (const seed of [3, 11, 29]) {
      await Promise.all(['drink', 'photo', 'aid'].map((kind) => using({ query: `&tone=day&ride=suv&event=${kind === 'aid' ? 'aid' : 'none'}&stop=${kind}&extra=none`, before: (context, page) => page.addInitScript(seeded, seed) }, async ({ page }) => {
          const log = await figureLog(page, kind === 'aid' ? 16 : 12);
          assert.ok(log.every((f) => f.top !== null && f.hip && f.feet.length === 2), `${kind} 量不到人物`);
          const behind = (f) => f.feet.every((x) => x < f.hip[0] - 2);
          for (let i = 1; i < log.length; i += 1) {
            const [a, b] = [log[i - 1], log[i]];
            if (a.rig === b.rig) continue;
            switches += 1;
            const label = `${kind} 種子 ${seed} ${b.rig ? '換上骨架' : '換回跑步'}（${b.t.toFixed(2)} 秒）`;
            const [top, hip] = [Math.abs(a.top - b.top), Math.abs(a.hip[1] - b.hip[1])];
            if (top > 1 || hip > 1) bad.push(`${label}：頭頂差 ${top.toFixed(1)}、髖差 ${hip.toFixed(1)}`);
            if (behind(b) && !behind(a)) bad.push(`${label}：雙腳突然同在身後`);
          }
        })));
    }
    assert.equal(switches, 18, '每一圈換上、換回各一次');
    assert.deepEqual(bad, []);
  });

  test('開啟事件沒送到（sb-open 的結束事件被擋）：跑步圖照常，跑者不消失', () => using({
    query: `&tone=day&ride=suv${AID}`,
    before: (context, page) => page.addInitScript(() => {
      const real = Object.getOwnPropertyDescriptor(Animation.prototype, 'onfinish');
      window.__blocked = 0;
      Object.defineProperty(Animation.prototype, 'onfinish', { ...real, set(handler) { if (this.id === 'sb-open') { window.__blocked += 1; return; } real.set.call(this, handler); } });
    }),
  }, async ({ page }) => {
    assert.ok(await page.evaluate(() => window.__blocked) >= 2, '沒有擋到事件，測試無效');
    const rate = await page.context().newCDPSession(page);
    await rate.send('Animation.enable');
    await rate.send('Animation.setPlaybackRate', { playbackRate: 3 });
    const log = await live(page, 17);
    assert.ok(log.some((f) => f.t > 7 && f.t < 10), '沒有播到停靠');
    assert.deepEqual(log.filter((f) => !f.seen).map((f) => f.t.toFixed(2)).slice(0, 5), [], '跑者消失');
  }));

  // ── 遠側手：看不看得到用像素判斷（座標在短褲後面也算蓋住） ──
  const ZOOM = 7; // 放大 7 倍截圖：整顆手掌約 300 像素
  /** 只留要看的東西、背景塗純綠、遠側手臂塗洋紅。solo 是 'rig'、'rest'（拿掉遠側手臂的身體）、'arm'、'palm'。 */
  const PROBE = `
    .sb { background: #00ff00 !important; }
    .sb-rig { filter: none !important; }
    [data-probe] .sb * { visibility: hidden !important; }
    [data-probe] .sb .solo, [data-probe] .sb .solo * { visibility: visible !important; }
    [data-probe="rest"] .sb .far-arm, [data-probe="rest"] .sb .far-arm * { visibility: hidden !important; }
    .far-arm path { stroke: #ff00ff !important; }
    .far-arm circle { fill: #ff00ff !important; }`;
  /** 撥到 t 秒，替 who 的骨架做記號；回傳截圖範圍與髖、面向。骨架沒畫出來時回傳 null。 */
  const aim = (page, t, who) => page.evaluate(async ([seconds, name]) => {
    const { T } = window;
    await T.openRigs();
    const root = document.querySelector('main .hero .sb');
    window.__probe ??= root.getAnimations({ subtree: true }).filter((a) => !a.transitionProperty && a.effect.target !== root && !a.id);
    for (const a of window.__probe) { a.pause(); a.currentTime = seconds * 1000; }
    for (const el of root.querySelectorAll('.solo, .far-arm')) el.classList.remove('solo', 'far-arm');
    const fig = T.q(name === 'crew' ? '.sb-crew' : '.sb-runner');
    const rig = [...fig.querySelectorAll('.sb-rig')].find((el) => T.opacity(el) > 0.5 && el.querySelector('svg').style.display !== 'none');
    if (!rig || (name === 'crew' && T.opacity(rig.querySelector('.sb-side-on')) < 0.5)) return null;
    const arm = rig.querySelector('[data-b="uF"]');
    arm.classList.add('far-arm');
    rig.classList.add('solo');
    const box = fig.getBoundingClientRect();
    const hip = rig.querySelector('[data-b="tN"]').getScreenCTM();
    const clip = { x: Math.floor(box.left) - 14, y: Math.floor(box.top) - 10, width: 70, height: 66 };
    return {
      clip, hipX: hip.e - clip.x, hipY: hip.f - clip.y,
      facing: name === 'crew' ? Math.sign(new DOMMatrix(getComputedStyle(rig.querySelector('.sb-flip-crew')).transform).a) : 1,
      holding: [...fig.querySelectorAll('.sb-held, .sb-held2')].some((el) => T.opacity(el) > 0.5),
    };
  }, [t, who]);
  const solo = (page, mode) => page.evaluate((value) => {
    const hero = document.querySelector('main .hero');
    for (const el of hero.querySelectorAll('.solo')) el.classList.remove('solo');
    const arm = hero.querySelector('.far-arm');
    const target = value === 'palm' ? arm.querySelector('[data-b="fF"] > circle') : value === 'arm' ? arm : arm.closest('.sb-rig');
    target.classList.add('solo');
    hero.setAttribute('data-probe', value);
  }, mode);
  const shoot = async (page, clip) => (await page.screenshot({ clip })).toString('base64');
  /** 量一格：palm 是看得到的手掌占整顆的比例，low 是其中落在腰以下的部分；behind 是凸出背後輪廓外的遠側手臂占整隻的比例。 */
  const measure = async (page, view) => {
    const shots = {};
    for (const mode of ['rig', 'palm']) { await solo(page, mode); shots[mode] = await shoot(page, view.clip); }
    await solo(page, 'rest');
    shots.rest = await shoot(page, view.clip);
    await solo(page, 'arm');
    shots.arm = await shoot(page, view.clip);
    // 手掌在完整身體裡看得到多少：身體全畫，只把手掌塗另一色（藍；人物身上沒有這個顏色）
    await solo(page, 'rig');
    await page.evaluate(() => document.querySelector('main .hero .far-arm [data-b="fF"] > circle').style.setProperty('fill', '#0000ff', 'important'));
    shots.palmSeen = await shoot(page, view.clip);
    await page.evaluate(() => { document.querySelector('main .hero .far-arm [data-b="fF"] > circle').style.removeProperty('fill'); document.querySelector('main .hero').removeAttribute('data-probe'); });
    return page.evaluate(async ([data, info, zoom]) => {
      const read = async (b64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${b64}`;
        await image.decode();
        const g = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
        g.drawImage(image, 0, 0);
        return { d: g.getImageData(0, 0, image.width, image.height).data, w: image.width };
      };
      const [seen, palm, rest, arm, rig] = await Promise.all(['palmSeen', 'palm', 'rest', 'arm', 'rig'].map((k) => read(data[k])));
      const magenta = (d, i) => d[i] > 180 && d[i + 1] < 90 && d[i + 2] > 180;
      const blue = (d, i) => d[i] < 90 && d[i + 1] < 90 && d[i + 2] > 180;
      const green = (d, i) => d[i] < 60 && d[i + 1] > 220 && d[i + 2] < 60;
      let palmAll = 0; let palmSeen = 0; let palmLow = 0; let armAll = 0; let behind = 0;
      for (let i = 0; i < seen.d.length; i += 4) {
        const x = (i / 4) % seen.w;
        const y = Math.floor(i / 4 / seen.w);
        if (magenta(palm.d, i)) palmAll += 1;
        if (blue(seen.d, i)) { palmSeen += 1; if (y > (info.hipY - 1) * zoom) palmLow += 1; }
        if (magenta(arm.d, i)) armAll += 1;
        // 背後：身體（不含遠側手臂）輪廓外、且在髖的後方
        if (magenta(rig.d, i) && green(rest.d, i) && (x - info.hipX * zoom) * info.facing < 0) behind += 1;
      }
      return { palmAll, armAll, seen: palmSeen, palm: palmSeen / palmAll, low: palmLow / palmAll, behind: behind / armAll };
    }, [shots, view, ZOOM]);
  };
  /** 停妥的秒數。 */
  const arrivedAt = async (page) => (await rigRows(page, 0.5)).still[0];
  const every = (from, to, step = 0.3) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => Number((from + i * step).toFixed(2)));
  /** 逐一量指定的時刻（u 相對停妥）。 */
  const probe = async (page, who, moments) => {
    const from = await arrivedAt(page);
    await page.addStyleTag({ content: PROBE });
    const out = [];
    for (const u of moments) {
      const view = await aim(page, from + u, who);
      if (!view) continue;
      const m = await measure(page, view);
      assert.ok(m.palmAll > 150 && m.armAll > m.palmAll * 2, `量不到手：${JSON.stringify(m)}`);
      out.push({ u, holding: view.holding, ...m });
    }
    return out;
  };
  // 門檻 8%：垂著的遠側手在短褲前緣會露出一小條（實測 3–7%），寬度不到 1 CSS px、肉眼看不到；
  // 手移到胯下前方或手臂擺背後時是 60% 以上，仍分得很開
  const HIDDEN = 0.08;
  const over = (list, key) => list.filter((f) => f[key] > HIDDEN).map((f) => `u=${f.u} ${(f[key] * 100).toFixed(0)}%${key === 'palm' ? `（${f.seen}/${f.palmAll} 像素）` : ''}`);
  // 手垂著的時段：跑者停著的 u 0.2–3.7（開頭還在和跑步姿勢混合；3.7 以後是起跑前手臂開始擺動，露手是正常動作，
  // 那段的平順由「相隔 0.1 秒手 ≤8px」管。拍照扣掉雙手舉手機那段）；隊友站定、扣掉握拳加油
  const REST = {
    drink: every(0.2, 3.7), aid: every(0.2, 3.7), photo: [...every(0.2, 0.4, 0.04), ...every(3.55, 3.7, 0.03)],
    crew: [...every(-1.5, 0.9), ...every(2.9, 3.5, 0.2)],
  };
  for (const kind of ['drink', 'photo', 'aid']) {
    test(`跑者停靠時遠側手掌看不到、遠側手臂不凸出背後（${kind}）：可見像素 ≤8%`, () => using({
      query: `&tone=day&ride=suv&event=${kind === 'aid' ? 'aid' : 'none'}&stop=${kind}&extra=none`, scale: ZOOM,
    }, async ({ page }) => {
      const list = await probe(page, 'me', REST[kind]);
      assert.ok(list.length >= (kind === 'photo' ? 6 : 12), `取樣 ${list.length}`);
      assert.deepEqual({ 手掌: over(list, 'palm'), 背後: over(list, 'behind') }, { 手掌: [], 背後: [] });
    }));
  }
  for (const width of [390, 1280]) {
    test(`隊友空手時（${width}）手掌不露在胯下；站定時手掌看不到、手臂不凸出背後`, () => using({ query: `&tone=day&ride=suv${AID}`, width, scale: ZOOM }, async ({ page }) => {
      const rest = await probe(page, 'crew', REST.crew);
      // 交出水瓶到接回之間（含握拳加油、手舉起來的時刻）：腰以下不可看到手掌
      const empty = await probe(page, 'crew', every(0.7, 3.1, 0.25));
      assert.ok(rest.length >= 10 && empty.filter((f) => !f.holding).length >= 8, `取樣 ${rest.length}／${empty.length}`);
      assert.deepEqual({ 胯下: over(empty, 'low'), 站定手掌: over(rest, 'palm'), 背後: over(rest, 'behind') }, { 胯下: [], 站定手掌: [], 背後: [] });
    }));
  }

  for (const [kind, tone, want] of [['drink', 'night', true], ['photo', 'night', true], ['aid', 'dusk', true], ['drink', 'day', false]]) {
    test(`停靠骨架的腳踝反光帶（${kind} ${tone}）：${want ? '兩腳都有' : '白天不亮'}`, () => using({ query: `&tone=${tone}&ride=suv&event=${kind === 'aid' ? 'aid' : 'none'}&stop=${kind}&extra=none` }, async ({ page }) => {
      const { still } = await rigRows(page, 0.5);
      const ankles = await page.evaluate((t) => {
        const { T } = window;
        const root = T.q('.sb-runner').closest('.sb');
        for (const a of root.getAnimations({ subtree: true })) if (!a.transitionProperty && a.effect.target !== root && !a.id) { a.pause(); a.currentTime = t * 1000; }
        const rig = [...T.q('.sb-runner').querySelectorAll('.sb-rig')].find((el) => T.opacity(el) > 0.5);
        return ['sF', 'sN'].map((name) => {
          const foot = rig.querySelector(`[data-b="${name}"]`).getScreenCTM();
          return [...rig.querySelectorAll('.sb-reflect:not(.sb-sash)')].some((el) => {
            const r = el.getBoundingClientRect();
            return T.opacity(el) > 0.5 && r.width + r.height > 0 && Math.hypot(r.left + r.width / 2 - foot.e, r.top + r.height / 2 - foot.f) <= 5;
          });
        });
      }, still[0] + 2);
      assert.deepEqual(ankles, [want, want]);
    }));
  }

  /** 停住的畫面：水瓶、骨架與各節角度。 */
  const posed = (page) => page.evaluate(() => {
    const { T } = window;
    const root = T.q('.sb-runner').closest('.sb');
    const crew = T.q('.sb-crew');
    return {
      bottles: [...root.querySelectorAll('.sb-held, .sb-held2, .sb-stowed')].filter((el) => { const owner = el.closest('.sb-crew, .sb-runner'); return T.opacity(owner) > 0 && el.getBoundingClientRect().width > 0 && T.opacity(el) / T.opacity(owner) > 0.5; }).map((el) => `${el.closest('.sb-crew') ? 'crew' : 'me'}.${el.classList[0]}`),
      crew: T.opacity(crew) > 0.9, rig: T.opacity(T.q('.sb-runner .sb-drinking')), run: Math.max(...[...T.q('.sb-runner').querySelectorAll('.sb-running')].map((el) => (getComputedStyle(el).display === 'none' ? 0 : T.opacity(el)))),
      bones: [...root.querySelectorAll('.sb-rig:not([data-off]) [data-b]')].filter((el) => !el.closest('.sb-photo')).map((el) => getComputedStyle(el).transform),
      // 該看得到的骨架層（外層亮著）卻沒畫出 SVG
      undrawn: [...root.querySelectorAll('.sb-rig:not([data-off])')].filter((el) => !el.closest('[data-off]') && T.opacity(el) > 0 && el.querySelector('svg').style.display === 'none').length,
      states: [...new Set([...root.querySelectorAll('[data-b]')].flatMap((el) => el.getAnimations().map((a) => a.playState)))],
    };
  });
  const arrival = async (size) => {
    let from;
    await using({ query: `&tone=day&ride=suv${AID}`, ...size }, async ({ page }) => { from = (await rigRows(page, 0.5)).still[0]; });
    return from;
  };
  // u：相對停妥。走出中、遞出中、跑者喝水、喊加油、交還後、轉身
  const MOMENTS = [[-2.2, 'crew', 1], [0.3, 'crew', 1], [1.6, 'me', 1], [3.4, 'crew', 1], [3.72, 'crew', 1]];
  for (const [width, height, other] of [[390, 844, { width: 844, height: 390 }], [1280, 800, { width: 390, height: 844 }]]) {
    test(`?frame= 停在遞水各時刻（${width}）：骨架畫得出、一個水瓶、同一秒每次一樣；轉向後仍剛好一個`, async () => {
      const from = await arrival({ width, height });
      for (const [u, holder] of MOMENTS) {
        const query = `&tone=day&ride=suv${AID}&frame=${(from + u).toFixed(2)}`;
        let first;
        await using({ query, width, height }, async ({ page }) => {
          first = await posed(page);
          assert.equal(first.undrawn, 0, `u=${u} 骨架沒畫`);
          assert.ok(first.bones.length > 10);
          assert.deepEqual(first.bottles.map((b) => b.split('.')[0]), [holder], `u=${u}`);
          assert.ok(first.rig + first.run === 1);
          assert.ok(first.states.every((s) => s !== 'running'), `${first.states}`);
          await page.setViewportSize(other);
          await page.locator(ON).waitFor();
          await page.waitForFunction((narrow) => document.querySelector('main .hero .sb-sea img').getAttribute('src').includes(narrow ? 'sea-mobile' : 'sea-desktop'), other.width < 592);
          await page.clock.runFor(500);
          const turnedView = await posed(page);
          // 停靠前轉向時手機的跑者刻意晚進場，補給時刻不同；停妥之後轉向要看到同一個階段
          assert.ok(turnedView.bottles.length <= 1 && (!turnedView.crew || turnedView.bottles.length === 1), `轉向後 u=${u}：${turnedView.bottles}`);
          assert.equal(turnedView.undrawn, 0);
          assert.ok(turnedView.rig + turnedView.run === 1, '跑者看不到');
          if (u > 0) assert.deepEqual([turnedView.bottles.map((b) => b.split('.')[0]), turnedView.rig], [[holder], first.rig], `轉向後 u=${u}`);
          await page.setViewportSize({ width, height });
          await page.waitForFunction((narrow) => document.querySelector('main .hero .sb-sea img').getAttribute('src').includes(narrow ? 'sea-mobile' : 'sea-desktop'), width < 592);
          await page.clock.runFor(500);
          const back = await posed(page);
          assert.ok(back.bottles.length <= 1 && (!back.crew || back.bottles.length === 1) && back.undrawn === 0, `轉回 u=${u}：${back.bottles}`);
        });
        await using({ query, width, height }, async ({ page }) => assert.deepEqual(await posed(page), first, `u=${u} 不可重現`));
      }
    });
  }

  for (const [name, leave, back] of [['分頁隱藏', (page) => setHidden(page, true), (page) => setHidden(page, false)],
    ['捲出畫面', async (page) => { await page.addStyleTag({ content: 'body { padding-bottom: 3000px; }' }); await page.evaluate(() => window.scrollTo(0, 2000)); }, (page) => page.evaluate(() => window.scrollTo(0, 0))]]) {
    test(`遞水中${name}：骨架停住、仍是一個水瓶，回來接著演完並收起`, () => using({ query: `&tone=day&ride=suv${AID}` }, async ({ page }) => {
      const rate = await page.context().newCDPSession(page);
      await rate.send('Animation.enable');
      await rate.send('Animation.setPlaybackRate', { playbackRate: 3 });
      await page.waitForFunction(() => window.T.opacity(window.T.q('.sb-runner .sb-drinking')) === 1 && window.T.q('.sb-runner .sb-drinking svg').style.display !== 'none');
      await rate.send('Animation.setPlaybackRate', { playbackRate: 1 });
      await leave(page);
      await page.waitForFunction(() => window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
      const read = async () => {
        await page.evaluate(() => Promise.all([...window.T.q('.sb-runner').closest('.sb').querySelectorAll('[data-b]')].flatMap((el) => el.getAnimations()).map((a) => a.ready)));
        return posed(page);
      };
      const first = await read();
      await page.waitForTimeout(500);
      assert.deepEqual(await read(), first);
      assert.deepEqual([first.bottles.length, first.undrawn, first.states.includes('running')], [1, 0, false]);
      await page.clock.fastForward(60000);
      await back(page);
      await page.waitForFunction(() => !window.T.q('.sb-runner').closest('.sb').hasAttribute('data-paused'));
      assert.equal((await posed(page)).bottles.length, 1);
      await rate.send('Animation.setPlaybackRate', { playbackRate: 3 });
      await page.waitForFunction(() => [...window.T.q('.sb-runner').closest('.sb').querySelectorAll('[data-b]')].every((el) => !el.getAnimations().length) && window.T.q('.sb-runner .sb-drinking svg').style.display === 'none', null, { timeout: 30000 });
    }));
  }

  test('減少動態：沒有隊友、沒有骨架動畫與繪製', () => using({ query: `&tone=day&ride=suv${AID}`, reduced: true }, async ({ page }) => {
    const state = await posed(page);
    assert.deepEqual([state.crew && await page.evaluate(() => window.T.x('.sb-crew') > -30), state.rig, state.run, state.states], [false, 0, 1, []]);
    assert.equal(await page.evaluate(() => [...window.T.q('.sb-runner').closest('.sb').querySelectorAll('.sb-rig')].filter((el) => el.checkVisibility() && el.querySelector('svg').checkVisibility() && window.T.opacity(el) > 0 && window.T.x('.sb-crew') > -30).length), 0);
  }));

  // ── 月亮位置（規則式，不寫死座標） ──
  for (const width of [320, 360, 390, 430, 600, 768, 832, 900, 1280]) {
    test(`月亮與倒影（${width}）：升起後到落下前不超出橫幅、不碰倒數卡與文字`, () => using({ query: '&tone=night&moon=0.5&ride=suv', width }, async ({ page }) => {
      const bad = await page.evaluate(() => {
        const hero = document.querySelector('main .hero');
        const box = hero.getBoundingClientRect();
        const rects = [...hero.querySelectorAll('.count-unit')].map((el) => ['倒數卡', el.getBoundingClientRect()]);
        for (const el of hero.querySelectorAll('h1, .hero-text p')) {
          const range = document.createRange();
          range.selectNodeContents(el);
          for (const r of range.getClientRects()) rects.push(['文字', r]);
        }
        const hit = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
        const far = window.T.q('.sb-part-far');
        const found = [];
        for (let mp = 0.1; mp <= 0.901; mp += 0.05) {
          far.style.setProperty('--mp', mp.toFixed(2));
          const things = [['月亮', '.sb-moon'], ['倒影', '.sb-path'], ['倒影', '.sb-gold']].map(([name, s]) => [name, far.querySelector(s)])
            .filter(([, el]) => el && getComputedStyle(el).display !== 'none');
          if (!things.some(([n]) => n === '月亮') || !things.some(([n]) => n === '倒影')) found.push(`mp=${mp.toFixed(2)} 缺月亮或倒影`);
          for (const [name, el] of things) {
            const full = el.getBoundingClientRect();
            // 倒影帶用 clip-path 裁成梯形，左右緣以畫得出來的範圍計
            const xs = [...getComputedStyle(el).clipPath.matchAll(/([\d.]+)% [\d.]+%?/g)].map((m) => Number(m[1]) / 100);
            const r = xs.length ? { top: full.top, bottom: full.bottom, left: full.left + full.width * Math.min(...xs), right: full.left + full.width * Math.max(...xs) } : full;
            if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) found.push(`mp=${mp.toFixed(2)} ${name}超出橫幅（右緣超出 ${Math.max(0, r.right - box.right).toFixed(1)}px、上緣超出 ${Math.max(0, box.top - r.top).toFixed(1)}px）`);
            for (const [what, other] of rects) if (hit(r, other)) found.push(`mp=${mp.toFixed(2)} ${name}碰到${what}`);
          }
        }
        return [...new Set(found)];
      });
      assert.deepEqual(bad, []);
    }));
  }

  // ── 測試 10：文字對比 ──
  const contrast = async (page) => {
    const rects = await page.evaluate(() => {
      document.getAnimations().forEach((a) => a.pause());
      const hero = document.querySelector('main .hero');
      const box = hero.getBoundingClientRect();
      const list = [];
      for (const el of hero.querySelectorAll('h1, .hero-text p, .count-value, .count-unit span')) {
        const range = document.createRange();
        range.selectNodeContents(el);
        for (const r of range.getClientRects()) list.push({ name: el.textContent.slice(0, 8), x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
      }
      const style = document.createElement('style');
      style.id = 'no-text';
      style.textContent = '.hero-text, .hero-text * { color: transparent !important; text-shadow: none !important; -webkit-text-stroke-color: transparent !important; transition: none !important; }';
      document.head.append(style);
      return list;
    });
    assert.ok(rects.length >= 8);
    const shot = await page.locator('main .hero').screenshot();
    const low = await page.evaluate(async ([data, list]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const g = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true });
      g.drawImage(image, 0, 0);
      const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return list.map((r) => {
        const d = g.getImageData(Math.floor(r.x), Math.floor(r.y), Math.ceil(r.w), Math.ceil(r.h)).data;
        let max = 0;
        for (let i = 0; i < d.length; i += 4) max = Math.max(max, 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]));
        return { name: r.name, ratio: Number((1.05 / (max + 0.05)).toFixed(2)) };
      }).filter((r) => r.ratio < 4.5);
    }, [shot.toString('base64'), rects]);
    await page.evaluate(() => document.getElementById('no-text').remove());
    return low;
  };
  for (const width of [390, 700, 1280]) {
    test(`文字對比 ≥4.5:1（${width}）：六個時段與陰天`, async () => {
      const bad = {};
      for (const tone of TONES) {
        for (const cloud of [45, 90]) {
          await using({ query: `&tone=${tone}&cloud=${cloud}&ride=suv&moon=0.5&frame=5`, width }, async ({ page }) => {
            await page.locator('main .hero[data-cloud]').waitFor();
            const low = await contrast(page);
            if (low.length) bad[`${tone} cloud=${cloud}`] = low;
          });
        }
      }
      assert.deepEqual(bad, {});
    });
  }
  test('文字對比 ≥4.5:1：換場中段與日落→黃昏漸暗中段', async () => {
    const bad = {};
    for (const width of [390, 1280]) {
      for (const [start, next, length] of [['16:29', '16:30:10', 1500], ['07:29', '07:30:10', 1500], ['17:59', '18:00:10', 3000]]) {
        await using({ query: '&ride=suv&event=none', time: at(start), width }, async ({ page }) => {
          await page.waitForLoadState('networkidle');
          await jump(page, at(next));
          await page.evaluate(async (ms) => {
            const root = window.T.q('.sb-runner').closest('.sb');
            if (ms === 1500) await window.T.endLap();
            for (const share of [0.3]) {
              for (const a of root.getAnimations({ subtree: true })) {
                if (/^sb-(in|out)$/.test(a.animationName) || (!a.animationName && !a.transitionProperty && [ms, ms / 2].includes(a.effect.getTiming().duration))) { a.pause(); a.currentTime = ms * share; }
              }
            }
          }, length);
          const low = await contrast(page);
          if (low.length) bad[`${next} ${width}`] = low;
        });
      }
    }
    assert.deepEqual(bad, {});
  });
});
