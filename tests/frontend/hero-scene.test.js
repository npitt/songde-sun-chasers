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
async function open({ query = '', raw, time = at('12:00'), width = 390, height = 844, reduced = false, before: prepare, wait = 'scene', off = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', reducedMotion: reduced ? 'reduce' : 'no-preference' });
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
const sample = (page, step = 0.2) => page.evaluate((gap) => {
  const { T } = window;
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
    '場景樣式檔 404': ['**/docs/css/hero-scene.css', () => true],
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
      await page.locator('link[href$="hero-scene.css"]').waitFor({ state: 'attached' });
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
        await page.locator('link[href$="hero-scene.css"]').waitFor({ state: 'attached' });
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
    const before_ = await page.evaluate(() => {
      const { T } = window;
      window.__keep = ['.sb-ridges', '.sb-rail', '.sb-road', '.sb-train', '.sb-runner'].map((s) => T.q(s));
      return { x: T.x('.sb-train') };
    });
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
      assert.ok(s.trains.length === 2 && Math.abs(s.trains[0] - s.trains[1]) < 0.5 && s.trains[0] <= before_.x + 0.5 && before_.x - s.trains[0] < 80, `火車跳位：${before_.x} → ${s.trains}`);
    }
    await page.waitForFunction(() => window.T.parts().length === 3);
    const after_ = await page.evaluate(() => ({
      same: ['.sb-ridges', '.sb-rail', '.sb-road', '.sb-train', '.sb-runner'].every((s, i) => window.T.q(s) === window.__keep[i]), parts: window.T.parts(), x: window.T.x('.sb-train'),
    }));
    assert.deepEqual([after_.same, after_.parts], [true, ['dusk', 'dusk', 'dusk']]);
    assert.ok(after_.x <= before_.x + 0.5 && before_.x - after_.x < 120, `火車位置不連續：${before_.x} → ${after_.x}`);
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
      assert.equal(new Set(posing.map((f) => f.runner)).size, 1, '擺姿勢時不動');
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
    test(`火車（${tone}）：由右往左通過`, () => using({ query: `&tone=${tone}&ride=suv&event=train&extra=none` }, async ({ page }) => {
      const { frames, width } = await sample(page, 0.5);
      const moving = frames.filter((f) => f.train < width && f.train > -200);
      assert.ok(moving.length > 10);
      assert.ok(moving.every((f, i) => i === 0 || f.train < moving[i - 1].train));
    }));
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

  const SCENE_FILES = /\/img\/hero\/|hero-scene\.(js|css)|hero-art\.js|hero-images\.js|hero-plan\.js/;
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
        return { data: Object.keys(hero.dataset).filter((k) => k.startsWith('scene')), link: document.querySelectorAll('link[href*="hero-scene"]').length, container: getComputedStyle(hero).containerType, sky: hero.dataset.sky, rain: hero.dataset.rain ?? null };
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
  for (const [name, raw, off] of [['示範模式 off', '?mock=1&role=none', true], ['正式模式 off', '', true], ['正式模式', '', false], ['示範模式 hero=new', '?mock=1&role=none&hero=new', false]]) {
    test(`舊 iOS（沒有 Object.hasOwn、at、findLast、structuredClone）${name}：登入區、天色、小橫幅、倒數都正常`, () => using({ raw, off, wait: 'sky', before: oldSafari }, async ({ page }) => {
      await page.locator('#login .card').waitFor();
      await page.locator('.mini-hero[data-sky="day"]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('main .hero').getAttribute('data-sky'), 'day');
      const seconds = () => page.locator('#countdown .count-value').last().textContent();
      const first = await seconds();
      await page.clock.runFor(2000);
      assert.notEqual(await seconds(), first, '倒數照走');
      // 開著橫幅的兩種：場景還在載入時就看會誤判
      if (!off) await page.locator(ON).waitFor();
      await page.waitForLoadState('networkidle');
      // 新橫幅要嘛整個正常，要嘛留在舊橫幅
      const state = await scene(page);
      if (state.on) assert.deepEqual([state.shown, state.oldRunner], [true, false]);
      else assert.deepEqual([state.shown, state.oldRunner], [false, true]);
    }));
  }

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
          await page.locator('link[href$="hero-scene.css"]').waitFor({ state: 'attached' });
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
      assert.deepEqual([count > 8, files.size], sea ? [true, 7] : [false, 0], `${count} 處、${files.size} 張`);
      if (!sea) assert.equal(count, 0);
    }));
  }

  /** 每一處的週期，以及把同一時刻撥給該處所有動畫後：來浪的不透明度、水花是否已離開空白格。 */
  const surfTimeline = () => {
    const step = 0.02;
    return [...document.querySelectorAll('main .hero .sb-surf')].map((spot, index) => {
      const wave = spot.querySelector('.sb-wave');
      const spray = spot.querySelector('.sb-spray img');
      const anims = spot.getAnimations({ subtree: true });
      const period = Number.parseFloat(spot.style.getPropertyValue('--t'));
      for (const a of anims) a.pause();
      const frames = [];
      for (let time = 0; time < period * 3; time += step) {
        for (const a of anims) a.currentTime = time * 1000;
        const matrix = spray && new DOMMatrix(getComputedStyle(spray).transform);
        frames.push({ time, wave: wave ? Number(getComputedStyle(wave).opacity) : null, splash: matrix ? `${Math.round(matrix.m41)},${Math.round(matrix.m42)}` : null });
      }
      return { index, cls: spot.className, period, front: !!spot.closest('.sb-foam-front'), hasWave: !!wave, hasSpray: !!spray, frames };
    });
  };
  /** 水花每次從空白格開始噴的時刻。 */
  const onsets = ({ frames }) => {
    // 空白格是停最久的那一格
    const counts = new Map();
    for (const f of frames) counts.set(f.splash, (counts.get(f.splash) || 0) + 1);
    const blank = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    return frames.filter((f, i) => i && f.splash !== blank && frames[i - 1].splash === blank).map((f) => f.time);
  };
  test('浪花：各處週期不同；同一處浪先到才濺；前排的小水花跟在後面那處之後', () => using({ query: '&tone=day&ride=suv', width: 1280 }, async ({ page }) => {
    // 同一景的浪花動畫起點一致，撥到同一時刻才代表畫面
    const starts = await page.evaluate(() => [...document.querySelectorAll('main .hero .sb-surf')].flatMap((s) => s.getAnimations({ subtree: true })).map((a) => a.startTime));
    assert.ok(starts.length > 30 && Math.max(...starts) - Math.min(...starts) < 50, `起點差 ${Math.max(...starts) - Math.min(...starts)}ms`);
    const spots = await page.evaluate(surfTimeline);
    const back = spots.filter((v) => !v.front);
    assert.equal(new Set(back.map((v) => v.period)).size, back.length, `後排週期重複：${back.map((v) => v.period)}`);
    // 前排是後排撞上後從縫隙擠過來的：跟某一處同週期，晚 0.2–1.5 秒
    for (const front of spots.filter((v) => v.front)) {
      const source = back.find((v) => v.period === front.period && v.hasSpray);
      assert.ok(source, `前排第 ${front.index} 處沒有對應的來源`);
      const mine = onsets(front);
      const theirs = onsets(source);
      assert.ok(mine.length >= 2 && theirs.length >= 2, `前排第 ${front.index} 處沒量到水花 ${mine.length}/${theirs.length}`);
      for (const t of mine.filter((v) => v > front.period)) {
        const lag = t - Math.max(...theirs.filter((v) => v <= t));
        assert.ok(lag > 0.2 && lag < 1.5, `前排第 ${front.index} 處落後 ${lag.toFixed(2)} 秒`);
      }
    }
    const noWave = [];
    const splashing = back.filter((v) => v.hasSpray);
    assert.ok(splashing.length >= 5);
    for (const spot of splashing) {
      if (!spot.hasWave) { noWave.push(spot.cls); continue; }
      const peak = Math.max(...spot.frames.map((f) => f.wave));
      const arrivals = spot.frames.filter((f, i) => i && f.wave >= peak - 0.005 && spot.frames[i - 1].wave < peak - 0.005).map((f) => f.time);
      const hits = onsets(spot).filter((v) => v > spot.period);
      assert.ok(hits.length >= 1 && arrivals.length >= 2, `第 ${spot.index} 處沒量到浪或水花 ${arrivals.length}/${hits.length}`);
      for (const t of hits) {
        const lag = t - Math.max(...arrivals.filter((v) => v <= t + 0.05));
        assert.ok(lag > -0.05 && lag < spot.period * 0.15, `第 ${spot.index} 處（週期 ${spot.period}）浪到 ${lag.toFixed(2)} 秒後才濺`);
      }
    }
    assert.deepEqual(noWave, [], '這些地方沒有浪打過來就濺起水花');
  }));

  for (const width of [390, 1280]) {
    test(`浪花（${width}）：大水花在消波塊後面、不蓋路面；動畫只動 transform／opacity；隱藏時暫停`, () => using({ query: '&tone=day&ride=suv', width }, async ({ page }) => {
      const state = await page.evaluate(() => {
        const far = document.querySelector('main .hero .sb-part-far');
        const blocks = far.querySelector('.sb-blocks');
        const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        const road = document.querySelector('main .hero .sb-slot-road');
        const anims = [...far.querySelectorAll('.sb-surf')].flatMap((s) => s.getAnimations({ subtree: true }));
        return {
          bursts: far.querySelectorAll('.sb-burst').length,
          burstsBehind: [...far.querySelectorAll('.sb-burst')].every((el) => after(el, blocks)),
          slapsInFront: [...far.querySelectorAll('.sb-foam-front .sb-spray')].every((el) => el.classList.contains('sb-slap')),
          roadAbove: after(far.parentElement, road),
          zFree: [...far.querySelectorAll('.sb-foam, .sb-surf, .sb-blocks'), far.parentElement, road].every((el) => getComputedStyle(el).zIndex === 'auto'),
          props: [...new Set(anims.flatMap((a) => a.effect.getKeyframes().flatMap((k) => Object.keys(k))).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)))].sort(),
          count: anims.length,
        };
      });
      assert.ok(state.bursts >= 1 && state.count > 25, JSON.stringify(state));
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
      assert.ok(first.length > 25 && first.every(([play]) => play === 'paused'));
      await setHidden(page, false);
      await page.waitForFunction(() => [...document.querySelectorAll('main .hero .sb-surf')].flatMap((s) => s.getAnimations({ subtree: true })).every((a) => a.playState === 'running'));
    }));
  }

  for (const width of [390, 1280]) {
    test(`減少動態的浪花（${width}）：不顯示濺起、沒有動畫，停在輕微的碎浪`, () => using({ query: '&tone=day&ride=suv', width, reduced: true }, async ({ page }) => {
      const state = await page.evaluate(() => {
        const { T } = window;
        const spots = [...document.querySelectorAll('main .hero .sb-surf')].filter((s) => s.checkVisibility());
        const all = (sel) => spots.flatMap((s) => [...s.querySelectorAll(sel)]);
        return {
          spots: spots.length, sprays: all('.sb-spray').filter((el) => el.checkVisibility()).length,
          anims: spots.flatMap((s) => s.getAnimations({ subtree: true })).length,
          washes: all('.sb-wash').map((el) => Number(getComputedStyle(el).opacity)),
          waves: all('.sb-wave').map((el) => Number(getComputedStyle(el).opacity)),
        };
      });
      assert.ok(state.spots >= 6);
      assert.deepEqual([state.sprays, state.anims], [0, 0]);
      assert.ok(state.washes.length && state.washes.every((v) => v > 0 && v <= 0.8), `${state.washes}`);
      assert.ok(state.waves.some((v) => v > 0) && state.waves.some((v) => v === 0), '只有部分地方留一道碎浪');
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
