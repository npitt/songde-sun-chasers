'use strict';
// 橫幅共用的天空（示範模式）：喊話泡泡結束後車與狗仍在畫面上跑的回歸測試，以及 sky.js 的 onSky、suspend
// （首頁橫幅設計第 3、4、8 節）。新版場景畫面的測試不在這裡。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { startStatic, routeContext, chromium } = require('../helpers/web');

let site; let browser;
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const NOON = '2026-12-29T12:00:00+08:00';
async function open(query, { time = NOON, install = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await routeContext(context, { external: [] });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (install) await page.clock.install({ time: new Date(time) });
  else await page.clock.setFixedTime(new Date(time)); // 只固定日期，計時器與動畫照常
  // hero=old：這裡測的是原本的橫幅，新版開關打開後舊元素才不會被暫停
  await page.goto(`${site.origin}/docs/index.html${query}&hero=old`);
  await page.locator('main .hero[data-sky] .hero-car').waitFor({ state: 'attached' });
  return { page, context, errors };
}

for (const [name, selector, keyframes] of [['補給車', '.hero-car', 'car-pass'], ['狗', '.hero-dog', 'dog-run']]) {
  test(`${name}喊話的泡泡消失後，${name}繼續在畫面上跑，之後才正常離場`, async () => {
    const param = selector === '.hero-car' ? 'car' : 'dog';
    const { page, context, errors } = await open(`?mock=1&stop=drink&extra=none&${param}=5`);
    try {
      await page.evaluate(([sel, anim]) => {
        const el = document.querySelector(`main .hero ${sel}`);
        const bubble = el.querySelector('.car-say');
        const at = () => ({ passing: el.classList.contains('passing'), left: el.getBoundingClientRect().left, edge: el.parentElement.getBoundingClientRect().right });
        window.__seen = {};
        el.addEventListener('animationend', (event) => {
          if (event.target === bubble) setTimeout(() => {
            window.__seen.afterBubble = at();
            setTimeout(() => { window.__seen.later = at(); }, 250);
          }, 0);
          if (event.target === el && event.animationName === anim) window.__seen.ownEnd = true;
        });
      }, [selector, keyframes]);
      await page.waitForFunction(() => window.__seen.later, null, { timeout: 30000 });
      const { afterBubble, later } = await page.evaluate(() => window.__seen);
      assert.equal(afterBubble.passing, true, '泡泡結束後還在經過中');
      assert.ok(afterBubble.left < afterBubble.edge, `泡泡結束時還在畫面上（${afterBubble.left} < ${afterBubble.edge}）`);
      assert.equal(later.passing, true);
      assert.ok(later.left > afterBubble.left, `還在往右跑：${afterBubble.left} → ${later.left}`);
      await page.waitForFunction((sel) => !document.querySelector(`main .hero ${sel}`).classList.contains('passing'), selector, { timeout: 20000 });
      assert.equal(await page.evaluate(() => window.__seen.ownEnd), true, '自己的動畫跑完才離場');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('onSky：訂閱立即給一次，重畫與天氣到了都通知；取消後不再給；訂閱者丟錯不影響其他人與橫幅', async () => {
  const { page, context, errors } = await open('?mock=1&moon=0.25&rain=1&cloud=45');
  try {
    await page.locator('main .hero[data-cloud]').waitFor();
    const first = await page.evaluate(async () => {
      const sky = await import('./js/sky.js');
      window.__sky = sky;
      window.__got = [];
      sky.onSky(() => { throw new Error('訂閱者故意出錯'); });
      window.__off = sky.onSky((s) => window.__got.push(s));
      return window.__got.slice();
    });
    assert.equal(first.length, 1, '訂閱時立即給一次');
    assert.deepEqual(Object.keys(first[0]).sort(), ['cloud', 'hour', 'moon', 'phase', 'rain', 'sky']);
    const { moon, ...rest } = first[0];
    assert.deepEqual(rest, { sky: 'day', hour: 12, phase: 0.25, cloud: 'partly', rain: true });
    assert.equal(moon, 0, '上弦月中午剛升起');

    await page.clock.setFixedTime(new Date('2026-12-29T17:15:00+08:00'));
    const again = await page.evaluate(() => { window.__sky.refreshSky(); return { got: window.__got.at(-1), count: window.__got.length, hero: document.querySelector('main .hero').dataset.sky }; });
    assert.equal(again.count, 2);
    assert.deepEqual([again.got.sky, again.got.hour, again.hero], ['sunset', 17.25, 'sunset']);

    const count = await page.evaluate(() => { window.__off(); window.__sky.refreshSky(); return window.__got.length; });
    assert.equal(count, 2, '取消後不再通知');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('onSky：訂閱時天氣還沒到，雲量是 null；天氣到了再通知一次', async () => {
  // 示範模式的天氣立刻就有，所以用正式模式卡住天氣服務
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await routeContext(context, { external: [] });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await context.route('https://api.open-meteo.com/**', async (route) => { await gate; await route.fallback(); });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${site.origin}/docs/index.html?mock=0`);
    await page.locator('main .hero[data-sky]').waitFor();
    await page.evaluate(async () => { window.__got = []; (await import('./js/sky.js')).onSky((s) => window.__got.push(s)); });
    assert.deepEqual(await page.evaluate(() => window.__got.map((s) => [s.cloud, s.rain])), [[null, false]]);
    release();
    await page.waitForFunction(() => window.__got.at(-1).cloud === 'partly');
  } finally { release(); await context.close(); }
});

test('onSky：同一函式訂兩次，取消一次只取消那次；快照改不動；一個訂閱者丟錯不影響其他人', async () => {
  const { page, context, errors } = await open('?mock=1');
  try {
    await page.locator('main .hero[data-cloud]').waitFor();
    const seen = await page.evaluate(async () => {
      const sky = await import('./js/sky.js');
      let twice = 0;
      const same = () => { twice += 1; };
      const offFirst = sky.onSky(same);
      sky.onSky(same);
      let armed = false;
      sky.onSky(() => { if (armed) throw new Error('訂閱者故意出錯'); });
      sky.onSky((s) => {
        for (const change of [() => { s.sky = 'changed'; }, () => { delete s.hour; }]) {
          try { change(); } catch { /* 改不動 */ }
        }
      });
      const got = [];
      sky.onSky((s) => got.push({ sky: s.sky, hour: s.hour }));
      armed = true;
      const counts = [];
      const run = () => { const before = twice; sky.refreshSky(); counts.push(twice - before); };
      run();
      offFirst();
      run();
      return { counts, got };
    });
    assert.deepEqual(seen.counts, [2, 1], '兩次訂閱各通知一次；取消一次後剩一次');
    assert.deepEqual(seen.got, Array(3).fill({ sky: 'day', hour: 12 }), '其他訂閱者照常收到原值');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('示範模式 ?tone= 與 ?hour= 決定大小橫幅的天色；正式模式一律不讀', async () => {
  for (const [query, sky] of [['?mock=1&tone=night', 'night'], ['?mock=1&tone=sunset&sun=1', 'sunset'], ['?mock=1&hour=5:15', 'dawn'], ['?tone=night&hour=5:15', 'day']]) {
    const { page, context } = await open(query);
    try {
      const seen = await page.evaluate(() => [...document.querySelectorAll('.hero')].map((el) => el.dataset.sky));
      assert.deepEqual(seen, [sky, sky], query);
    } finally { await context.close(); }
  }
});

test('suspend：暫停的橫幅收掉正在跑的車，不再排車、狗、火車、跑圈情境與導標；天色照常；另一個橫幅不受影響；解除後恢復', async () => {
  const { page, context, errors } = await open('?mock=1&car=1&dog=2&train=3&stop=drink', { install: true });
  try {
    await page.evaluate(async () => {
      const sky = await import('./js/sky.js');
      window.__sky = sky;
      const hero = document.querySelector('main .hero');
      const mini = document.querySelector('.mini-hero');
      window.__passed = { hero: new Set(), mini: new Set() };
      for (const [name, scene] of [['hero', hero], ['mini', mini]]) {
        for (const el of scene.querySelectorAll('.hero-car, .hero-dog, .hero-train')) {
          new MutationObserver(() => { if (el.classList.contains('passing')) window.__passed[name].add(el.classList[0]); })
            .observe(el, { attributes: true, attributeFilter: ['class'] });
        }
      }
      hero.querySelector('.hero-car').classList.add('passing'); // 已經在路上的車
    });
    const removed = await page.evaluate(() => {
      const hero = document.querySelector('main .hero');
      window.__sky.suspend(hero, true);
      window.__passed.hero.clear();
      return hero.querySelectorAll('.passing').length;
    });
    assert.equal(removed, 0, '正在跑的要收掉');

    await page.clock.runFor(200000);
    const during = await page.evaluate(() => ({ hero: [...window.__passed.hero], mini: [...window.__passed.mini].sort() }));
    assert.deepEqual(during.hero, [], '暫停中不可出現車、狗、火車');
    assert.ok(during.mini.includes('hero-car') && during.mini.includes('hero-dog'), `小橫幅照常：${during.mini}`);

    const frozen = await page.evaluate(() => {
      const hero = document.querySelector('main .hero');
      const runner = hero.querySelector('.hero-runner');
      const mine = runner.style.getPropertyValue('--stop-x');
      for (let i = 0; i < 5; i += 1) runner.dispatchEvent(new AnimationEvent('animationiteration', { bubbles: true }));
      return { mine, after: runner.style.getPropertyValue('--stop-x') };
    });
    assert.equal(frozen.after, frozen.mine, '暫停中跑完一圈不換情境');

    await page.clock.setSystemTime(new Date('2026-12-29T22:00:00+08:00'));
    await page.evaluate(() => {
      window.__sky.refreshSky();
      document.querySelectorAll('main .hero .hero-posts i').forEach((p) => p.classList.add('lit'));
    });
    await page.clock.runFor(1000);
    assert.equal(await page.locator('main .hero').getAttribute('data-sky'), 'night', '天色照常更新');
    assert.equal(await page.locator('main .hero .hero-posts i.lit').count(), 9, '暫停中不動反光導標');

    await page.evaluate(() => window.__sky.suspend(document.querySelector('main .hero'), false));
    assert.equal(await page.locator('main .hero .passing').count(), 0, '解除時不重播收掉的動畫');
    await page.clock.runFor(200000);
    const resumed = await page.evaluate(() => [...window.__passed.hero].sort());
    assert.ok(resumed.includes('hero-car') && resumed.includes('hero-dog'), `解除後恢復：${resumed}`);
    const changed = await page.evaluate(() => {
      const runner = document.querySelector('main .hero .hero-runner');
      const before = runner.style.getPropertyValue('--stop-x');
      for (let i = 0; i < 5; i += 1) runner.dispatchEvent(new AnimationEvent('animationiteration', { bubbles: true }));
      return before !== runner.style.getPropertyValue('--stop-x');
    });
    assert.equal(changed, true, '解除後跑圈情境恢復');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
