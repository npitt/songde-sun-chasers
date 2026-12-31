'use strict';
// Mock 模式煙霧測試：7 頁 × 6 身分 × 2 視窗，加上版面、XSS 與 fileId 檢查。
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startStatic, routeContext, chromium, ROOT } = require('../helpers/web');

const PAGES = ['index', 'info', 'route', 'prep', 'relay', 'gallery', 'admin'];
const ROLES = ['none', 'pending', 'revoked', 'guest', 'member', 'admin'];
const VIEWPORTS = { mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };
const MIN_ROLE = { relay: ['guest', 'member', 'admin'], gallery: ['guest', 'member', 'admin'], admin: ['admin'] };

let site; let browser;
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });

async function visit(name, role, viewport, { mockPatch } = {}) {
  const context = await browser.newContext({ viewport });
  const external = [];
  await routeContext(context, { external });
  if (mockPatch) {
    const source = fs.readFileSync(path.join(ROOT, 'docs/js/mock.js'), 'utf8');
    await context.route('**/docs/js/mock.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `${source}\n${mockPatch}` }));
  }
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${site.origin}/docs/${name}.html?mock=1&role=${role}`);
  await page.locator('.site-header').waitFor();
  await settle(page);
  return { page, context, errors, external };
}
async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => ![...document.querySelectorAll('.loading, [role=status]')].some((e) => /載入中|確認登入狀態中/.test(e.textContent)));
}
const noOverflow = async (page, label) => {
  const r = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const over = [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > width + 1)
      .slice(0, 5).map((e) => `${e.tagName}.${e.className}`);
    return { scroll: document.documentElement.scrollWidth, width, over };
  });
  assert.ok(r.scroll <= r.width, `${label} 橫向溢出 ${r.scroll} > ${r.width}：${r.over.join(', ')}`);
};
const smallTargets = (page) => page.evaluate(() => [...document.querySelectorAll(
  'button, select, textarea, summary, input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), a.btn, label.btn, nav a, .checklist label')]
  .filter((e) => e.checkVisibility() && !e.closest('.visually-hidden'))
  .map((e) => ({ e, r: e.getBoundingClientRect() }))
  .filter(({ r }) => r.width > 0 && (r.height < 43.5 || r.width < 43.5))
  .map(({ e, r }) => `${e.tagName}.${e.className}「${e.textContent.trim().slice(0, 12)}」${Math.round(r.width)}x${Math.round(r.height)}`));

async function checkGate(page, name, role) {
  const text = await page.locator('main').innerText();
  // 節點或布林值被當成文字印出來的痕跡
  assert.doesNotMatch(text, /\[object |^\s*(false|undefined|null)\s*$/m, `${name}/${role} 畫面出現未轉換的值`);
  const allowed = MIN_ROLE[name];
  if (allowed) {
    const content = { relay: 'table.legs', gallery: '.grid', admin: '#h-users' }[name];
    assert.equal(await page.locator(content).count(), allowed.includes(role) ? 1 : 0, `${name}/${role} 內容閘門`);
    if (role === 'none') assert.match(text, /請先登入/);
    else if (role === 'pending') assert.match(text, /等待隊長核准/);
    else if (role === 'revoked') assert.match(text, /已被撤銷/);
    else if (!allowed.includes(role)) assert.match(text, /沒有權限/);
  }
  const canWrite = ['member', 'admin'].includes(role);
  if (name === 'relay') assert.equal(await page.getByRole('button', { name: '編輯棒次表' }).count(), canWrite ? 1 : 0);
  if (name === 'gallery') assert.equal(await page.locator('.uploader').count(), canWrite ? 1 : 0);
  if (name === 'index') {
    // 登入並核准的人，首頁最上面就是即時進度；只有隊員以上有打卡按鈕與「我的棒次」
    const approved = ['guest', 'member', 'admin'].includes(role);
    assert.equal(await page.locator('#login .track').count(), approved ? 1 : 0, `index/${role} 進度卡片`);
    assert.equal(await page.locator('#login .track-main').count(), canWrite ? 1 : 0, `index/${role} 打卡按鈕`);
    assert.equal(await page.locator('#login .my-legs, #login .today .muted').count() > 0, canWrite, `index/${role} 我的棒次`);
    if (role === 'pending') assert.match(text, /等待隊長核准/);
    if (role === 'revoked') assert.match(text, /已被撤銷/);
    if (role === 'none') assert.match(text, /隊員與親友登入/);
  }
  // 管理連結只給管理員；手機版收在「更多」裡，所以看的是選單項目有沒有被隱藏
  assert.equal(await page.locator('nav li:has(> a[href="./admin.html"])').evaluate((li) => !li.hidden), role === 'admin' || name === 'admin', `${name}/${role} 管理連結`);
  // AI 小幫手只給核准的隊員；其他身分連按鈕都沒有
  if (canWrite) await page.locator('#chat-open').waitFor();
  else assert.equal(await page.locator('#chat-open').count(), 0, `${name}/${role} 小幫手按鈕`);
}

for (const [vp, viewport] of Object.entries(VIEWPORTS)) {
  describe(`${vp} ${viewport.width}x${viewport.height}`, () => {
    for (const name of PAGES) {
      for (const role of ROLES) {
        test(`${name} / ${role}`, async () => {
          const { page, context, errors, external } = await visit(name, role, viewport);
          try {
            await checkGate(page, name, role);
            await noOverflow(page, name);
            assert.deepEqual(errors, []);
            assert.deepEqual(external.filter((u) => !u.startsWith('data:')), []);
          } finally { await context.close(); }
        });
      }
    }
  });
}

describe('互動狀態（390px）', () => {
  test('觸控目標 ≥ 44px（各頁、編輯模式、燈箱、上傳清單）', async () => {
    const found = new Set();
    for (const name of PAGES) {
      const { page, context } = await visit(name, 'admin', VIEWPORTS.mobile);
      if (name === 'relay') { await page.getByRole('button', { name: '編輯棒次表' }).click(); await page.locator('details summary').first().click(); }
      if (name === 'gallery') {
        await page.locator('#files').setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(10) });
      }
      (await smallTargets(page)).forEach((s) => found.add(`${name}: ${s}`));
      if (name === 'gallery') {
        await page.locator('.grid button').first().click();
        await page.getByRole('button', { name: '編輯', exact: true }).click();
        (await smallTargets(page)).forEach((s) => found.add(`lightbox: ${s}`));
      }
      await context.close();
    }
    assert.deepEqual([...found], []);
  });

  const XSS = '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>';
  const inject = (v) => `media.forEach((m) => { m.caption = ${v.caption}; });
    users.forEach((u) => { u.nickname = ${v.name}; u.name = ${v.name}; });
    legs.forEach((l) => { l.note = ${v.note}; l.section = ${v.note}; l.runner = ${v.name}; });`;

  for (const name of ['index', 'relay', 'gallery', 'admin']) {
    test(`XSS：${name} 的說明／暱稱／備註只顯示為文字`, async () => {
      const s = JSON.stringify(XSS);
      const { page, context, errors } = await visit(name, 'admin', VIEWPORTS.mobile, { mockPatch: inject({ caption: s, name: s, note: s }) });
      try {
        const clean = async () => {
          assert.equal(await page.evaluate(() => window.__xss), undefined);
          assert.equal(await page.locator('main img[src="x"], main script, header img, header script').count(), 0);
        };
        await page.getByText('<img src=x', { exact: false }).first().waitFor({ state: 'attached' });
        await clean();
        if (name === 'relay') { await page.getByRole('button', { name: '編輯棒次表' }).click(); await clean(); }
        if (name === 'gallery') {
          await page.locator('.grid button').first().click();
          assert.equal(await page.locator('.box-caption').textContent(), XSS);
          await page.getByRole('button', { name: '編輯', exact: true }).click();
          await clean();
        }
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test(`超長無空白字串不造成橫向溢出：${name}`, async () => {
      const w = (n) => JSON.stringify('W'.repeat(n));
      const { page, context } = await visit(name, 'admin', VIEWPORTS.mobile, { mockPatch: inject({ caption: w(500), name: w(30), note: w(200) }) });
      try {
        await noOverflow(page, name);
        if (name === 'relay') { await page.getByRole('button', { name: '編輯棒次表' }).click(); await page.locator('details summary').first().click(); await noOverflow(page, 'relay 編輯'); }
        if (name === 'gallery') {
          await page.locator('.grid button').first().click();
          const box = await page.locator('.lightbox').evaluate((e) => [e.scrollWidth, e.clientWidth]);
          assert.ok(box[0] <= box[1], `燈箱橫向溢出 ${box}`);
        }
      } finally { await context.close(); }
    });
  }

  // 需求 11／設計 5.3：按鈕文案改為「確認交棒（第 N 棒 → 下一位）」，按下後 30 秒內換成復原列
  test('即時進度：打卡、推估位置連結、復原、分享連結', async () => {
    const { page, context, errors } = await visit('relay', 'member', VIEWPORTS.mobile);
    try {
      await page.clock.install();
      const card = page.locator('.track');
      await card.getByText('尚未起跑').waitFor();
      await card.getByRole('button', { name: '第 1 棒出發', exact: true }).click();
      await card.getByRole('heading', { name: /^第 1 棒・/ }).waitFor();
      // 這一棒與下一棒的天氣（示範模式用假資料，不連外）
      await card.locator('.track-weather', { hasText: /天氣預報｜第 1 棒 24°C、濕度 78%、降雨機率 20%｜第 2 棒 23°C、濕度 79%/ }).waitFor();
      const hrefs = await card.locator('.track-status a').evaluateAll((links) => links.map((a) => a.href));
      assert.equal(hrefs.length, 2);
      assert.match(hrefs[0], /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=2[2-4]\.\d{5},121\.\d{5}$/);
      assert.match(hrefs[1], /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=2[2-4]\.\d{5},121\.\d{5}$/);
      // 已打卡的棒次，棒次表顯示實際時間（今天），不是示範資料的 2027 出發時間
      const today = await page.evaluate(() => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit' }).format(new Date()));
      assert.ok((await page.locator('table.legs tbody tr').first().innerText()).includes(today));
      // 復原列出現期間沒有下一顆交棒按鈕（避免連按跳棒），30 秒後換回大按鈕
      await card.locator('.track-undo').waitFor();
      assert.equal(await card.locator('.track-main').count(), 0);
      await page.clock.fastForward(31000);
      await card.locator('.track-undo').waitFor({ state: 'detached' });
      await card.getByRole('button', { name: /^確認交棒（第 1 棒 → .+）$/ }).click();
      await card.getByRole('heading', { name: /^第 2 棒・/ }).waitFor();
      await card.locator('.track-undo').click();
      await card.getByRole('heading', { name: /^第 1 棒・/ }).waitFor();
      await card.getByRole('button', { name: /^確認交棒（第 1 棒 → .+）$/ }).waitFor();
      await noOverflow(page, 'relay 進度');
      assert.deepEqual(await smallTargets(page), []);

      // 分享連結：別人的連結做成按鈕；自己的連結只接受 Google 地圖網址
      assert.equal(await card.locator('.track-links a').first().getAttribute('href'), 'https://maps.app.goo.gl/DemoLink12345');
      await card.locator('.track-mine summary').click();
      await card.locator('.track-mine input').fill('https://evil.example.com/x');
      await card.getByRole('button', { name: '儲存連結' }).click();
      await page.getByText('請貼上 Google 地圖 App 產生的連結').waitFor();
      assert.equal(await card.locator('.track-links a').count(), 1);
      await card.locator('.track-mine input').fill('https://maps.app.goo.gl/MyOwnLink999');
      await card.getByRole('button', { name: '儲存連結' }).click();
      await page.getByText('已儲存分享連結。').waitFor();
      await card.locator('.track-links a[href="https://maps.app.goo.gl/MyOwnLink999"]').waitFor();
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('首頁跑者：點一下會加油；下雨時撐傘、沒下雨時不撐', async () => {
    const { page, context, errors, external } = await visit('index', 'none', VIEWPORTS.mobile);
    try {
      assert.equal(await page.locator('main .hero').getAttribute('data-rain'), null);
      assert.equal(await page.locator('#runner .umbrella').isVisible(), false);
      await page.locator('#runner').dispatchEvent('click'); // 跑者一直在移動，剛載入時還在畫面外，所以直接送出點擊事件
      assert.match(await page.locator('#cheer').textContent(), /！$/);
      await page.goto(`${site.origin}/docs/index.html?mock=1&rain=1`);
      await page.locator('main .hero[data-rain]').waitFor();
      assert.equal(await page.locator('#runner .umbrella').isVisible(), true);
      await noOverflow(page, 'index 下雨');
      assert.deepEqual(errors, []);
      assert.deepEqual(external.filter((u) => !u.startsWith('data:')), []);
    } finally { await context.close(); }
  });

  test('首頁月亮：月相與已知的朔望日相符；晚上顯示淡黃色月亮並依月相畫圓缺，白天不顯示', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await routeContext(context, { external: [] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      // 農曆廿一的月亮晚上十點半過後才升起，所以看半夜
      await page.clock.install({ time: new Date('2026-12-30T01:30:00+08:00') });
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=none`);
      await page.locator('#sun .moon-lit').waitFor();
      const facts = await page.evaluate(async () => {
        const { moonPhase, moonPath, lunarDay } = await import('./js/moon.js');
        const at = (iso) => moonPhase(new Date(iso));
        return {
          newMoon: at('2024-04-08T18:21:00Z'), fullMoon: at('2025-09-07T18:09:00Z'), today: lunarDay(at('2026-12-29T13:30:00Z')),
          paths: [0.1, 0.4, 0.6, 0.9].map(moonPath),
        };
      });
      assert.ok(facts.newMoon > 0.98 || facts.newMoon < 0.02, `朔 ${facts.newMoon}`);
      assert.ok(Math.abs(facts.fullMoon - 0.5) < 0.02, `望 ${facts.fullMoon}`);
      assert.equal(facts.today, 21);
      // 上半月亮在右邊（外緣順時針），下半月亮在左邊；眉月與凸月的交界線方向相反
      assert.deepEqual(facts.paths.map((d) => d.match(/ (\d) 50 100 A[\d.]+ 50 0 0 (\d) /).slice(1).join('')), ['10', '11', '00', '01']);
      const night = await page.evaluate(() => ({
        body: document.querySelector('main .hero').dataset.body, day: document.querySelector('main .hero').dataset.lunarDay,
        lit: getComputedStyle(document.querySelector('#sun .moon-lit')).fill, shown: document.querySelector('#sun .moon').checkVisibility(),
        d: document.querySelector('#sun .moon-lit').getAttribute('d'),
      }));
      assert.deepEqual([night.body, night.day, night.lit, night.shown], ['moon', '21', 'rgb(255, 238, 176)', true]);
      assert.match(night.d, /^M50 0 A50 50 0 0 0 50 100 /); // 農曆廿一：亮在左邊
      await page.clock.setFixedTime(new Date('2026-12-30T12:00:00+08:00'));
      await page.reload();
      await page.locator('#sun .moon-lit').waitFor({ state: 'attached' });
      assert.equal(await page.evaluate(() => document.querySelector('main .hero').dataset.body), 'sun');
      assert.equal(await page.locator('#sun .moon').isVisible(), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('首頁天色：一天分六段；晴朗的夜晚有星星，多雲飄雲，陰天有雲遮住日月且看不到星星', async () => {
    const open = async (time, query) => {
      const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
      await routeContext(context, { external: [] });
      const page = await context.newPage();
      await page.clock.install({ time: new Date(time) });
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=none${query || ''}`);
      await page.locator('main .hero[data-cloud]').waitFor();
      await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' }); // 星星是淡入的，直接看最後的樣子
      const state = await page.evaluate(() => {
        const hero = document.querySelector('main .hero');
        return {
          sky: hero.dataset.sky, body: hero.dataset.body, cloud: hero.dataset.cloud,
          stars: Number(getComputedStyle(hero, '::before').opacity > 0 ? 1 : 0),
          clouds: [...hero.querySelectorAll('.cloud')].filter((c) => getComputedStyle(c).display !== 'none').length,
          cover: getComputedStyle(hero.querySelector('.cloud-cover')).display !== 'none',
          bg: getComputedStyle(hero).backgroundImage,
        };
      });
      await context.close();
      return state;
    };
    // 滿月（moon=0.5）整晚都在天上
    const stages = [['03:00', 'night', 'moon'], ['05:00', 'dawn', 'moon'], ['06:30', 'sunrise', 'sun'], ['12:00', 'day', 'sun'], ['17:00', 'sunset', 'sun'], ['18:30', 'dusk', 'moon'], ['22:00', 'night', 'moon']];
    const seen = new Set();
    for (const [clock, sky, body] of stages) {
      const s = await open(`2027-04-10T${clock}:00+08:00`, '&moon=0.5');
      assert.deepEqual([s.sky, s.body], [sky, body], clock);
      seen.add(s.bg);
    }
    assert.equal(seen.size, 6, '六段天色的背景各不相同');
    // 月亮幾點在天上跟著月相走：下弦半夜才升起，上弦半夜就落下，初一整晚看不到，白天一律只有太陽
    for (const [clock, moon, body] of [['19:00', 0.75, 'none'], ['03:00', 0.75, 'moon'], ['20:00', 0.25, 'moon'], ['03:00', 0.25, 'none'],
      ['22:00', 0.02, 'none'], ['12:00', 0.75, 'sun']]) {
      const s = await open(`2027-04-10T${clock}:00+08:00`, `&moon=${moon}&cloud=90`);
      assert.equal(s.body, body, `${clock} 月相 ${moon}`);
      if (body === 'none') assert.equal(s.cover, false, '沒有日月時不放遮住它的雲');
    }
    const night = '2027-04-10T22:00:00+08:00'; // 指定滿月，月亮才在天上，陰天才有東西可遮
    const clear = await open(night, '&cloud=5&moon=0.5');
    assert.deepEqual([clear.cloud, clear.stars, clear.clouds, clear.cover], ['clear', 1, 0, false]);
    const partly = await open(night, '&cloud=50&moon=0.5');
    assert.deepEqual([partly.cloud, partly.stars, partly.clouds, partly.cover], ['partly', 1, 2, false]);
    const cloudy = await open(night, '&cloud=90&moon=0.5');
    assert.deepEqual([cloudy.cloud, cloudy.stars, cloudy.clouds, cloudy.cover], ['cloudy', 0, 5, true]);
    const noon = await open('2027-04-10T12:00:00+08:00', '&cloud=5');
    assert.equal(noon.stars, 0, '白天沒有星星');
  });
  test('首頁頁首小橫幅：捲過大橫幅後出現，天色、月相、雲、雨、跑者裝備都和大橫幅一致；捲回去就收起', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await routeContext(context, { external: [] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.clock.install({ time: new Date('2026-12-29T21:30:00+08:00') });
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&rain=1&moon=0.5`);
      await page.locator('.mini-hero[data-rain]').waitFor({ state: 'attached' });
      const mini = page.locator('.mini-hero');
      assert.equal(await mini.isVisible(), false);
      assert.equal(await mini.getAttribute('aria-hidden'), 'true');
      await page.locator('#login .my-legs, #login .today .muted').first().waitFor(); // 內容載入後頁面才夠長，捲得過大橫幅
      await page.evaluate(() => window.scrollTo(0, document.querySelector('main .hero').offsetHeight + 400));
      await page.locator('.mini-hero.shown').waitFor();
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.mini-hero')).opacity === '1');
      const same = await page.evaluate(() => {
        const big = document.querySelector('main .hero'); const small = document.querySelector('.mini-hero');
        const gear = (root, sel) => getComputedStyle(root.querySelector(sel)).display;
        const box = small.getBoundingClientRect(); const head = document.querySelector('.site-header').getBoundingClientRect();
        return {
          data: JSON.stringify({ ...small.dataset }) === JSON.stringify({ ...big.dataset }),
          sky: small.dataset.sky, cloud: small.dataset.cloud, rain: small.dataset.rain,
          moon: small.querySelector('.moon-lit').getAttribute('d') === big.querySelector('.moon-lit').getAttribute('d'),
          moonShown: small.querySelector('.moon').checkVisibility(),
          night: gear(small, '.hero-runner .night-gear'), umbrella: gear(small, '.hero-runner .umbrella'),
          running: getComputedStyle(small.querySelector('.hero-runner')).animationName,
          ids: small.querySelectorAll('[id]').length, buttons: small.querySelectorAll('button').length,
          inHeader: box.top >= head.top && box.bottom <= head.bottom && head.top === 0, width: box.width,
        };
      });
      assert.deepEqual(same, {
        data: true, sky: 'night', cloud: 'cloudy', rain: '1', moon: true, moonShown: true, night: 'inline', umbrella: 'inline',
        running: 'runner-cross', ids: 0, buttons: 0, inHeader: true, width: same.width,
      });
      assert.ok(same.width > 60, `小橫幅太窄：${same.width}`);
      await noOverflow(page, '頁首小橫幅');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(() => !document.querySelector('.mini-hero').classList.contains('shown'));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('首頁以外的每一頁：頁首小橫幅一打開就在，天色、雨、跑者都有，不會撐出橫向捲動', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await routeContext(context, { external: [] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.clock.install({ time: new Date('2026-12-29T21:30:00+08:00') });
      for (const name of ['relay', 'prep', 'route', 'info', 'gallery', 'admin', 'privacy']) {
        await page.goto(`${site.origin}/docs/${name}.html?mock=1&role=admin&rain=1&road=palm&car=0&extra=buddy&stop=aid&moon=0.5`);
        await page.locator('.mini-hero.shown[data-rain]').waitFor();
        await page.locator('.mini-hero .hero-car.passing').waitFor({ state: 'attached' }); // 補給車開過去
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.mini-hero')).opacity === '1');
        const seen = await page.evaluate(() => {
          const small = document.querySelector('.mini-hero');
          const gear = (sel) => getComputedStyle(small.querySelector(sel)).display;
          const box = small.getBoundingClientRect(); const head = document.querySelector('.site-header').getBoundingClientRect();
          return {
            count: document.querySelectorAll('.mini-hero').length, sky: small.dataset.sky, rain: small.dataset.rain,
            moon: Boolean(small.querySelector('.moon-lit').getAttribute('d')), moonShown: small.querySelector('.moon').checkVisibility(),
            night: gear('.hero-runner .night-gear'), umbrella: gear('.hero-runner .umbrella'),
            running: getComputedStyle(small.querySelector('.hero-runner')).animationName,
            stop: /^\d+(\.\d)?%$/.test(small.querySelector('.hero-runner').style.getPropertyValue('--stop-x')),
            hidden: small.getAttribute('aria-hidden'), buttons: small.querySelectorAll('button, a, [id]').length,
            inHeader: box.top >= head.top && box.bottom <= head.bottom, wide: box.width > 60, low: box.height <= 40,
            // 晚上：路燈亮著，小橫幅就不放路邊風景；補給車開大燈
            road: small.dataset.road, lamp: small.querySelector('.lamp:last-child').checkVisibility(), scenery: gear('.hero-road'),
            beam: gear('.hero-car .car-beam'), buddy: gear('.hero-runner .buddy'), aid: gear('.hero-aid'), // 晚上有人陪跑；這幾頁帶 rain=1，下雨時補給車不停靠
            buddyGear: ['.beam', '.headlamp', '.taillight', '.reflect'].map((sel) => small.querySelector(`.hero-runner .buddy ${sel}`)?.checkVisibility() === true).join(), // 陪跑的人也是全套裝備
            carIn: small.querySelector('.hero-car').getBoundingClientRect().height <= box.height,
          };
        });
        assert.deepEqual(seen, {
          road: 'palm', lamp: true, scenery: 'none', beam: 'inline', buddy: 'inline', buddyGear: 'true,true,true,true', aid: 'none', carIn: true,
          count: 1, sky: 'night', rain: '1', moon: true, moonShown: true, night: 'inline', umbrella: 'inline',
          running: 'runner-cross', stop: true, hidden: 'true', buttons: 0, inHeader: true, wide: true, low: true,
        }, name);
        await noOverflow(page, `${name} 頁首小橫幅`);
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('橫幅的路邊風景與小驚喜：白天三組風景擇一、沒有路燈；停下來喝水／拍照／補給車遞水；補給車和狗經過會喊話、跑者回話；夜間導標、日出追到太陽、火車與海鳥', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await routeContext(context, { external: [] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.clock.install({ time: new Date('2026-12-29T12:00:00+08:00') });
      for (const road of ['palm', 'rail', 'sea']) {
        await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&road=${road}`);
        await page.locator(`main .hero[data-road="${road}"]`).waitFor();
        await page.waitForFunction((name) => getComputedStyle(document.querySelector(`main .hero .road-${name}`)).opacity === '0.9', road);
        const seen = await page.evaluate(() => {
          const hero = document.querySelector('main .hero');
          return {
            shown: [...hero.querySelectorAll('.road-set')].filter((el) => getComputedStyle(el).opacity !== '0').length,
            lamps: getComputedStyle(hero.querySelector('.hero-lamps')).display, beam: getComputedStyle(hero.querySelector('.car-beam')).display,
            same: hero.dataset.road === document.querySelector('.mini-hero').dataset.road,
            carOut: hero.querySelector('.hero-car').getBoundingClientRect().right <= hero.getBoundingClientRect().left,
            behind: getComputedStyle(hero.querySelector('.hero-runner')).zIndex,
          };
        });
        assert.deepEqual(seen, { shown: 1, lamps: 'none', beam: 'none', same: true, carOut: true, behind: '1' }, road);
        await noOverflow(page, `風景 ${road}`);
      }
      // 停下來做的事每圈不同：喝水、拍照、補給車停靠遞水（路邊站著揮手加油的人已拿掉，fan 應為 0）
      const stopAt = async (query) => {
        await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&road=palm&${query}`);
        await page.locator('main .hero[data-road] .hero-runner[data-stop]').waitFor();
        return page.evaluate(() => {
          const hero = document.querySelector('main .hero'); const mini = document.querySelector('.mini-hero');
          const anim = (root, sel) => getComputedStyle(root.querySelector(sel)).animationName;
          const aid = hero.querySelector('.hero-aid');
          return {
            stop: hero.querySelector('.hero-runner').dataset.stop, drinking: anim(hero, '.hero-runner .drinking'), photo: anim(hero, '.hero-runner .photo'),
            flash: anim(hero, '.hero-runner .flash'), aid: getComputedStyle(aid).display, aidMove: getComputedStyle(aid).animationName, crew: anim(hero, '.aid-crew'),
            say: aid.querySelector('.car-say').textContent.length > 0, miniSay: mini.querySelector('.hero-aid .car-say').textContent.length <= 5,
            sameStop: mini.querySelector('.hero-runner').dataset.stop === hero.querySelector('.hero-runner').dataset.stop,
            fan: hero.querySelectorAll('.hero-fan').length, buddy: getComputedStyle(hero.querySelector('.hero-runner .buddy')).display,
            oneRunnerArt: hero.querySelectorAll('.hero-runner svg').length,
          };
        });
      };
      const common = { say: true, miniSay: true, sameStop: true, buddy: 'none', oneRunnerArt: 1 };
      assert.deepEqual(await stopAt('stop=drink&extra=none'), { ...common, stop: 'drink', drinking: 'runner-show-at-stop', photo: 'none', flash: 'none', aid: 'none', aidMove: 'none', crew: 'none', fan: 0 });
      assert.deepEqual(await stopAt('stop=photo&extra=none'), { ...common, stop: 'photo', drinking: 'none', photo: 'runner-show-at-stop', flash: 'photo-flash', aid: 'none', aidMove: 'none', crew: 'none', fan: 0 });
      assert.deepEqual(await stopAt('stop=aid&extra=buddy'), { ...common, stop: 'aid', drinking: 'runner-show-at-stop', photo: 'none', flash: 'none', aid: 'flex', aidMove: 'aid-visit', crew: 'aid-crew', fan: 0 });
      await noOverflow(page, '補給車停靠');
      // 晚上平常不停，補給車停靠的那一圈才停：車開大燈，停下來喝水的姿勢一樣有頭燈、尾燈、反光條
      await page.clock.setFixedTime(new Date('2026-12-29T22:00:00+08:00'));
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=aid&extra=none&cloud=5`);
      await page.locator('main .hero[data-sky="night"] .hero-aid[data-on]').waitFor();
      const night = await page.evaluate(() => {
        const hero = document.querySelector('main .hero'); const css = (sel) => getComputedStyle(hero.querySelector(sel));
        return {
          cross: css('.hero-runner').animationName, drinking: css('.hero-runner .drinking').animationName, aid: css('.hero-aid').display,
          beam: css('.hero-aid .car-beam').display, gear: css('.hero-runner .drinking .night-gear').display, photoGear: css('.hero-runner .photo .night-gear').display,
          buddy: hero.querySelector('.hero-runner').hasAttribute('data-buddy'),
        };
      });
      assert.deepEqual(night, { cross: 'runner-cross-day', drinking: 'runner-show-at-stop', aid: 'flex', beam: 'inline', gear: 'inline', photoGear: 'inline', buddy: false });
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=drink&extra=none&cloud=5`);
      await page.locator('main .hero[data-sky="night"] .hero-runner[data-stop="drink"]').waitFor();
      assert.equal(await page.locator('main .hero .hero-runner').evaluate((el) => getComputedStyle(el).animationName), 'runner-cross', '晚上沒有補給車的那一圈不停');
      await page.clock.setFixedTime(new Date('2026-12-29T12:00:00+08:00'));
      // 晚上路邊有反光導標，頭燈照到的才亮
      await page.clock.setFixedTime(new Date('2026-12-29T22:00:00+08:00'));
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=drink&extra=none&cloud=5`);
      await page.locator('main .hero[data-sky="night"] .hero-posts i.lit').first().waitFor({ timeout: 20000 });
      const posts = await page.evaluate(() => {
        const hero = document.querySelector('main .hero'); const all = [...hero.querySelectorAll('.hero-posts i')];
        return { all: all.length, lit: all.filter((el) => el.classList.contains('lit')).length, mini: document.querySelectorAll('.mini-hero .hero-posts i').length };
      });
      assert.equal(posts.all, 9);
      assert.equal(posts.mini, 9);
      assert.ok(posts.lit >= 1 && posts.lit <= 3, `亮著的導標數：${posts.lit}`);
      // 日出時跑到太陽下面：喊「追到了！」，太陽閃一下；這一圈只演一次
      await page.clock.setFixedTime(new Date('2026-12-29T06:40:00+08:00'));
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=drink&extra=chase&cloud=5`);
      await page.locator('main .hero[data-sky="sunrise"] .hero-sun.caught').waitFor({ timeout: 20000 });
      assert.equal(await page.locator('main .hero .runner-say.saying').textContent(), '追到了！');
      await page.clock.setFixedTime(new Date('2026-12-29T12:00:00+08:00'));
      // 補給車開過跑者身邊時喊一句話，跑者回一句
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=drink&extra=none&car=5`);
      const said = page.locator('main .hero .hero-car .car-say.saying');
      await said.waitFor({ state: 'attached', timeout: 20000 });
      assert.ok((await said.textContent()).length >= 2);
      const reply = page.locator('main .hero .runner-say.saying');
      await reply.waitFor({ state: 'attached', timeout: 10000 });
      assert.ok((await reply.textContent()).length >= 2);
      assert.equal(await page.locator('main .hero .hero-runner .runner-say').getAttribute('aria-hidden'), 'true');
      // 狗追過去：邊跑邊叫，跑者回一句；跑完回到畫面外
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=drink&extra=none&dog=5`);
      const bark = page.locator('main .hero .hero-dog .car-say.saying');
      await bark.waitFor({ state: 'attached', timeout: 20000 });
      assert.match(await bark.textContent(), /^汪/);
      await page.locator('main .hero .runner-say.saying').waitFor({ state: 'attached', timeout: 10000 });
      // 遠處的火車和海鳥只在大橫幅；火車開過去後回到畫面外
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&road=sea&train=0`);
      await page.locator('main .hero .hero-train.passing').waitFor({ state: 'attached' });
      const far = await page.evaluate(() => {
        const css = (sel) => getComputedStyle(document.querySelector(sel));
        return { birds: css('main .hero .hero-birds').animationName, miniBirds: css('.mini-hero .hero-birds').display, miniTrain: css('.mini-hero .hero-train').display };
      });
      assert.deepEqual(far, { birds: 'birds-fly', miniBirds: 'none', miniTrain: 'none' });
      // 翅膀要真的上下拍，不能只是整群平移
      const wings = await page.locator('main .hero .hero-birds path').evaluateAll((paths) => paths.map((el) => {
        const flap = el.getAnimations()[0];
        if (!flap) return null;
        flap.pause();
        return [0, 0.12].map((part) => { const { delay, duration } = flap.effect.getTiming(); flap.currentTime = delay + duration * (1 + part); return new DOMMatrix(getComputedStyle(el).transform).d > 0; });
      }));
      assert.equal(wings.length, 3);
      wings.forEach((wing) => assert.deepEqual(wing, [true, false]));
      await noOverflow(page, '火車與海鳥');
      // 海鳥只有白天和日出才飛：日落、黃昏、晚上都不飛
      for (const [clock, flying] of [['06:40', 'block'], ['17:00', 'none'], ['18:30', 'none'], ['22:00', 'none']]) {
        await page.clock.setFixedTime(new Date(`2026-12-29T${clock}:00+08:00`));
        await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&road=sea`);
        await page.locator('main .hero[data-road="sea"][data-sky]').waitFor();
        assert.equal(await page.locator('main .hero .hero-birds').evaluate((el) => getComputedStyle(el).display), flying, clock);
      }
      await page.clock.setFixedTime(new Date('2026-12-29T12:00:00+08:00'));
      // 兩台車外型不同：白色車與深藍色休旅車，一次只顯示一台
      for (const ride of ['white', 'suv']) {
        await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=aid&extra=none&ride=${ride}`);
        await page.locator(`main .hero .hero-aid[data-car="${ride}"]`).waitFor({ state: 'attached' });
        const shown = await page.evaluate(() => ['white', 'suv'].filter((c) => getComputedStyle(document.querySelector(`main .hero .aid-car .car-${c}`)).display !== 'none'));
        assert.deepEqual(shown, [ride]);
      }
      // 補給車停在路邊時，另一台不會同時經過（兩台疊在一起會像有一台消失）；那一圈結束後才來
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&car=0&stop=aid&extra=none`);
      await page.locator('main .hero .hero-aid[data-on]').waitFor({ state: 'attached' });
      await page.waitForTimeout(2500);
      assert.equal(await page.locator('main .hero .hero-car.passing').count(), 0);
      await page.evaluate(() => document.querySelector('main .hero .hero-aid').removeAttribute('data-on'));
      await page.locator('main .hero .hero-car.passing').waitFor({ state: 'attached' });
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&car=0&stop=drink`);
      await page.locator('main .hero .hero-car.passing').waitFor({ state: 'attached' });
      assert.ok(['palm', 'rail', 'sea'].includes(await page.locator('main .hero').getAttribute('data-road')));
      await page.clock.fastForward(1000);
      await page.waitForFunction(() => !document.querySelector('main .hero .hero-car').classList.contains('passing'), null, { timeout: 15000 });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('補給車和狗的喊話泡泡動畫播完時還留在路上，自己的動畫跑完才收起', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await routeContext(context, { external: [] });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.clock.setFixedTime(new Date('2026-12-29T12:00:00+08:00'));
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&stop=drink&extra=none&car=5&dog=5`);
      const movers = ['.hero-car', '.hero-dog'];
      // 泡泡一冒出來就把它和車（狗）的動畫都暫停，之後由測試決定誰先播完
      await Promise.all(movers.map((mover) => page.waitForFunction((selector) => {
        const el = document.querySelector(`main .hero ${selector}`);
        const say = el?.querySelector('.car-say.saying');
        if (!say) return false;
        [say, el].forEach((node) => node.getAnimations().forEach((animation) => animation.pause()));
        return true;
      }, mover, { timeout: 20000 })));
      // finish() 讓瀏覽器送出真正的 animationend，回傳車（狗）身上聽到的是哪一個動畫、之後還在不在路上
      const finish = (mover, part) => page.evaluate(async ([selector, childSelector]) => {
        const el = document.querySelector(`main .hero ${selector}`);
        const source = childSelector ? el.querySelector(childSelector) : el;
        const heard = new Promise((resolve) => {
          el.addEventListener('animationend', (event) => resolve(event.target === source ? event.animationName : '別的元素'), { once: true });
          setTimeout(() => resolve('沒有收到'), 3000);
        });
        source.getAnimations()[0]?.finish();
        return { heard: await heard, passing: el.classList.contains('passing') };
      }, [mover, part]);
      const bubble = [];
      for (const mover of movers) bubble.push(await finish(mover, '.car-say'));
      assert.deepEqual(bubble, [{ heard: 'cheer-pop', passing: true }, { heard: 'cheer-pop', passing: true }], '泡泡播完（補給車、狗）');
      const own = [];
      for (const mover of movers) own.push(await finish(mover));
      assert.deepEqual(own, [{ heard: 'car-pass', passing: false }, { heard: 'dog-run', passing: false }], '自己的動畫播完（補給車、狗）');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('路線與地點：找附近、新增／修改／刪除地點、導航連結、XSS 字串只顯示為文字', async () => {
    const { page, context, errors } = await visit('route', 'member', VIEWPORTS.mobile);
    try {
      const nearby = await page.locator('#nearby a').evaluateAll((links) => links.map((a) => [a.textContent, a.href]));
      assert.deepEqual(nearby.map(([text]) => text), ['加油站', '便利商店', '公共廁所', '停車場', '藥局']);
      assert.equal(nearby[0][1], `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('加油站')}`);
      // 有連結的用連結，沒有的用名稱搜尋
      const links = await page.locator('.place a.btn').evaluateAll((list) => list.map((a) => a.href));
      assert.deepEqual(links, ['https://maps.app.goo.gl/DemoFood12345', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('示範麵店')}`]);
      assert.match(await page.locator('#places').innerText(), /住宿[\s\S]*還沒填/);

      const xss = '<img src=x onerror="window.__xss=1">';
      await page.locator('.place-form summary').click();
      await page.locator('.place-form select').selectOption('stay');
      await page.locator('.place-form input').nth(1).fill(xss);
      await page.locator('.place-form input').nth(0).fill('https://evil.example.com/maps');
      await page.getByRole('button', { name: '新增', exact: true }).click();
      await page.getByText('地圖連結請貼上 Google 地圖的分享連結').waitFor();
      await page.locator('.place-form input').nth(0).fill('');
      await page.getByRole('button', { name: '新增', exact: true }).click();
      await page.getByText('已新增。').waitFor();
      const added = page.locator('.place', { hasText: '<img src=x' });
      assert.equal(await added.locator('strong').textContent(), xss);
      assert.equal(await page.evaluate(() => window.__xss), undefined);
      assert.equal(await page.locator('main img').count(), 0);
      await noOverflow(page, 'route 地點');
      assert.deepEqual(await smallTargets(page), []);

      await added.getByRole('button', { name: '修改' }).click();
      await page.locator('.place-form input').nth(1).fill('台東的飯店');
      await page.getByRole('button', { name: '儲存修改' }).click();
      await page.locator('.place', { hasText: '台東的飯店' }).waitFor();
      // 別人新增的不能改
      assert.equal(await page.locator('.place', { hasText: '示範麵店' }).getByRole('button').count(), 0);
      await page.locator('.place', { hasText: '台東的飯店' }).getByRole('button', { name: '刪除' }).click();
      await page.getByText('已刪除。').waitFor();
      assert.equal(await page.locator('.place', { hasText: '台東的飯店' }).count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('AI 小幫手問棒次時間：答案卡的時間取自棒次表同一份推算，換頁會重算，預演會標示', async () => {
    const { page, context, errors } = await visit('route', 'member', VIEWPORTS.mobile);
    const fromStore = () => page.evaluate(async () => {
      const [{ currentRaceStore }, { dateClock }] = await Promise.all([import('./js/race-store.js'), import('./js/relay-calc.js')]);
      const store = currentRaceStore();
      const row = store.view().main.rows[9];
      return { start: row.start === null ? '無法預估' : dateClock(row.start), end: row.end === null ? '無法預估' : dateClock(row.end), practice: store.practice };
    });
    try {
      await page.locator('#chat-open').click();
      const chat = page.locator('#chat');
      await chat.locator('textarea').fill('第 10 棒幾點起跑？');
      await chat.getByRole('button', { name: '送出' }).click();
      const card = chat.locator('.chat-time[data-leg="10"]');
      await card.waitFor();
      // 沒有棒次資料的頁面：小幫手自己讀，格式固定是「月/日 時:分」或明講無法預估
      const start = card.locator('dd[data-key="start"] .chat-time-value');
      assert.match(await start.textContent(), /^(\d\d\/\d\d \d\d:\d\d|無法預估)$/);
      assert.match(await card.locator('dd[data-key="start"]').getAttribute('class'), /asked/);
      assert.doesNotMatch(await card.locator('dd[data-key="end"]').getAttribute('class'), /asked/);
      assert.match(await card.innerText(), /最晚待命固定用試算表算法[\s\S]*\d\d:\d\d 計算/);
      assert.doesNotMatch(await chat.locator('.chat-assistant').last().textContent(), /\d\d:\d\d/, '小幫手的文字不帶時刻');
      // 我的下一棒：由畫面決定是哪一棒
      await chat.locator('textarea').fill('我的下一棒幾點要到？');
      await chat.getByRole('button', { name: '送出' }).click();
      const mine = chat.locator('.chat-time').nth(1);
      await mine.getByText(/你的下一棒|找不到你接下來要跑的棒次/).first().waitFor();
      // 棒號不存在：不出卡片
      await chat.locator('textarea').fill('第 31 棒幾點交棒？');
      await chat.getByRole('button', { name: '送出' }).click();
      await chat.locator('.chat-assistant', { hasText: '只有第 1 到第 30 棒' }).waitFor();
      assert.equal(await chat.locator('.chat-time').count(), 2);
      assert.doesNotMatch(await chat.innerText(), /\[object |^\s*(false|undefined|null)\s*$/m);

      // 換到棒次表：對話還在，卡片用這一頁的資料重算，數字和這一頁的推算相同
      await page.goto(`${site.origin}/docs/relay.html?mock=1&role=member`);
      await page.locator('.site-header').waitFor();
      await settle(page);
      await page.locator('#chat-open').click();
      await card.waitFor();
      const live = await fromStore();
      assert.equal(live.practice, false);
      assert.equal(await start.textContent(), live.start);
      assert.equal(await card.locator('dd[data-key="end"] .chat-time-value').textContent(), live.end);
      assert.equal(await card.getByText('預演資料').count(), 0);

      // 預演模式：卡片用預演的資料，並且寫明不是真實進度；離開預演後不沿用
      await page.goto(`${site.origin}/docs/relay.html?mock=1&role=member&practice=1`);
      await page.locator('.site-header').waitFor();
      await settle(page);
      await page.locator('#chat-open').click();
      await card.waitFor();
      await card.getByText('這是預演資料，不是真實進度。').waitFor();
      const rehearsal = await fromStore();
      assert.equal(rehearsal.practice, true);
      assert.equal(await start.textContent(), rehearsal.start);
      await page.goto(`${site.origin}/docs/relay.html?mock=1&role=member`);
      await page.locator('.site-header').waitFor();
      await settle(page);
      await page.locator('#chat-open').click();
      await card.waitFor();
      assert.equal(await card.getByText('預演資料').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('進度讀不到時，棒次表讀成功也不能顯示成已同步；小幫手的時間卡要講明（dot 複驗第 2 點）', async () => {
    const { page, context } = await visit('relay', 'member', VIEWPORTS.mobile, { mockPatch: "actions.getTrack = () => fail('NETWORK', '連不上');" });
    try {
      const status = page.locator('.sync-dot').locator('xpath=..');
      await status.waitFor();
      assert.doesNotMatch(await status.innerText(), /已同步/);
      assert.equal(await page.locator('.sync-dot.sync-ok').count(), 0);
      await page.locator('#chat-open').click();
      const chat = page.locator('#chat');
      await chat.locator('textarea').fill('第 2 棒幾點起跑？');
      await chat.getByRole('button', { name: '送出' }).click();
      const card = chat.locator('.chat-time[data-leg="2"]');
      await card.waitFor();
      assert.match(await card.locator('.chat-note').first().innerText(), /還沒取得交棒進度|不一定是最新/);
      // 提醒排在數字前面
      assert.ok(await card.evaluate((el) => el.querySelector('.chat-note').compareDocumentPosition(el.querySelector('.chat-times')) & Node.DOCUMENT_POSITION_FOLLOWING));
    } finally { await context.close(); }
  });

  test('正式起跑時間還沒設定：預演仍算得出時間並寫明是假設的，跳到 23:50 會跨午夜；正式畫面與首頁不假裝已確定', async () => {
    const patch = "startTime = '';";
    const { page, context, errors } = await visit('relay', 'member', VIEWPORTS.mobile, { mockPatch: patch });
    try {
      assert.match(await page.locator('main').innerText(), /出發時間：尚未設定/);
      await page.goto(`${site.origin}/docs/relay.html?mock=1&role=member&practice=1`);
      await page.locator('.practice').waitFor();
      await page.locator('.practice').getByText('正式的起跑時間還沒設定，預演先假設 04/10 08:00 起跑。').waitFor();
      await page.locator('.practice').getByRole('button', { name: '跳到 23:50' }).click();
      const state = await page.evaluate(async () => {
        const { currentRaceStore } = await import('./js/race-store.js');
        const { dateClock } = await import('./js/relay-calc.js');
        const store = currentRaceStore();
        const view = store.view();
        const row = view.main.rows[view.main.current - 1];
        return { current: view.main.current, handoffs: view.track.handoffs.length, now: dateClock(store.now()), end: row && dateClock(row.end), assumed: store.data.startAssumed };
      });
      assert.ok(state.current > 1 && state.handoffs > 1, JSON.stringify(state));
      assert.match(state.now, /^04\/10 23:5/);
      assert.match(state.end, /^04\/1[01] \d\d:\d\d$/);
      assert.equal(state.assumed, true);
      await page.locator('#chat-open').click();
      const chat = page.locator('#chat');
      await chat.locator('textarea').fill(`第 ${state.current} 棒幾點交棒？`);
      await chat.getByRole('button', { name: '送出' }).click();
      const card = chat.locator(`.chat-time[data-leg="${state.current}"]`);
      await card.getByText(/預演先假設 04\/10 08:00 起跑/).waitFor();
      assert.match(await card.locator('dd[data-key="end"] .chat-time-value').textContent(), /^04\/1[01] \d\d:\d\d$/);
      // 離開預演：正式畫面仍是尚未設定，卡片回到無法預估
      await page.goto(`${site.origin}/docs/relay.html?mock=1&role=member`);
      await page.locator('.site-header').waitFor();
      await settle(page);
      assert.match(await page.locator('main').innerText(), /出發時間：尚未設定/);
      await page.locator('#chat-open').click();
      await card.locator('dd[data-key="end"][data-source="unknown"]').waitFor();
      // 首頁倒數用的是預設時間，要寫明暫定
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member`);
      await page.locator('.count-label', { hasText: '暫定，隊伍起跑時間還沒設定' }).waitFor();
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('時間卡跟著進度更新：預演中開著聊天按交棒，卡片從預估變成實際', async () => {
    const { page, context, errors } = await visit('relay', 'member', VIEWPORTS.mobile);
    try {
      await page.goto(`${site.origin}/docs/relay.html?mock=1&role=member&practice=1`);
      await page.locator('.site-header').waitFor();
      await settle(page);
      await page.locator('#chat-open').click();
      const chat = page.locator('#chat');
      await chat.locator('textarea').fill('第 1 棒幾點起跑？');
      await chat.getByRole('button', { name: '送出' }).click();
      const start = chat.locator('.chat-time[data-leg="1"] dd[data-key="start"]');
      await start.waitFor();
      assert.notEqual(await start.getAttribute('data-source'), 'actual');
      // 不關聊天視窗，直接讓預演往前走一棒
      await page.evaluate(async () => {
        const { currentRaceStore } = await import('./js/race-store.js');
        const store = currentRaceStore();
        store.resetPractice(Date.parse(store.data.startTime));
      });
      await chat.locator('.chat-time[data-leg="1"] dd[data-key="start"][data-source="actual"]').waitFor();
      assert.equal(await chat.locator('.chat-time[data-leg="1"] dd[data-key="standby"]').count(), 0, '已起跑就不列待命');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('手機鍵盤打開時，小幫手貼齊看得到的範圍，不會被推出畫面', async () => {
    const { page, context, errors } = await visit('index', 'member', VIEWPORTS.mobile);
    try {
      // 模擬 iPhone：鍵盤打開後版面高度不變，看得到的範圍變矮、而且往下移
      await page.evaluate(() => {
        const fake = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, height: innerHeight, width: innerWidth });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: fake });
      });
      // 視窗在載入時就取用 visualViewport，所以重新掛一次
      await page.evaluate(async () => {
        document.querySelector('#chat-open').remove();
        document.querySelector('#chat').remove();
        (await import('./js/chat.js')).mountChat({ nickname: '測試' });
      });
      await page.locator('#chat-open').click();
      const box = () => page.locator('#chat').evaluate((e) => { const r = e.getBoundingClientRect(); return [r.top, r.height].map(Math.round); });
      assert.deepEqual(await box(), [0, 844]);
      const move = (offsetTop, height, scale = 1) => page.evaluate((v) => {
        Object.assign(window.visualViewport, v);
        window.visualViewport.dispatchEvent(new Event('resize'));
      }, { offsetTop, height, scale });
      await move(300, 430);
      assert.deepEqual(await box(), [300, 430]);
      for (const part of ['.chat-head', '.chat-form', '.chat-foot']) {
        const r = await page.locator(`#chat ${part}`).evaluate((e) => { const b = e.getBoundingClientRect(); return [b.top, b.bottom]; });
        assert.ok(r[0] >= 299 && r[1] <= 731, `${part} 要在看得到的範圍內：${r}`);
      }
      assert.ok(await page.getByRole('button', { name: '哪一棒最長？' }).evaluate((e) => e.getBoundingClientRect().top >= 300));
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      // 提示文字一行放得下，不會被切掉半行
      assert.ok(await page.locator('#chat textarea').evaluate((e) => e.scrollHeight <= e.clientHeight + 1));
      // 鍵盤收起後 iOS 可能留下幾十像素的偏移，仍要回到滿版
      await move(24, 844);
      assert.deepEqual(await box(), [0, 844]);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('AI 小幫手：提問、提議地點要按加入才寫入、換頁保留對話、XSS 字串只顯示為文字', async () => {
    const { page, context, errors } = await visit('route', 'member', VIEWPORTS.mobile);
    try {
      await page.locator('#chat-open').click();
      const chat = page.locator('#chat');
      // 等回答時有跳動的點點，回答出來後消失。點點只出現一下子，所以在頁面裡當場記下來，
      // 不要等測試這一端回頭去問（電腦慢的時候回答已經出來、點點已經不在了）
      await page.evaluate(() => {
        const look = () => {
          const dots = document.querySelectorAll('#chat .chat-wait .chat-dots i');
          if (!dots.length || window.__dots) return;
          window.__dots = { count: dots.length, animation: getComputedStyle(dots[0]).animationName };
        };
        new MutationObserver(look).observe(document.querySelector('#chat'), { childList: true, subtree: true });
        look();
      });
      await chat.getByRole('button', { name: '哪一棒最長？' }).click();
      const dots = await (await page.waitForFunction(() => window.__dots)).jsonValue();
      assert.equal(dots.count, 3);
      assert.match(dots.animation, /^chat-dot/);
      await chat.locator('.chat-assistant', { hasText: '示範回答' }).waitFor();
      assert.equal(await chat.locator('.chat-user').textContent(), '哪一棒最長？');
      assert.equal(await chat.locator('.chat-wait').count(), 0);

      const xss = '<img src=x onerror="window.__xss=1">';
      await chat.locator('textarea').fill(`幫我加 ${xss}`);
      await chat.getByRole('button', { name: '送出' }).click();
      const card = chat.locator('.chat-card');
      await card.waitFor();
      assert.equal(await card.locator('strong').textContent(), xss);
      assert.doesNotMatch(await chat.innerText(), /\[object |^\s*(false|undefined|null)\s*$/m, '小幫手畫面出現未轉換的值');
      assert.equal(await page.locator('#chat img').count(), 0);
      assert.equal(await page.evaluate(() => window.__xss), undefined);
      // 還沒按加入之前，清單不會多出這一筆
      assert.equal(await page.locator('.place', { hasText: '<img src=x' }).count(), 0);
      await noOverflow(page, '小幫手');
      assert.deepEqual(await smallTargets(page), []);
      await card.getByRole('button', { name: '加入' }).click();
      await card.getByText('已加入美食').waitFor();
      await chat.getByRole('button', { name: '關閉' }).click();
      await page.locator('.place', { hasText: '<img src=x' }).waitFor();
      assert.equal(await page.locator('main img').count(), 0);

      // 換到別頁，對話還在；清除後回到範例問題
      await page.goto(`${site.origin}/docs/prep.html?mock=1&role=member`);
      await page.locator('#chat-open').click();
      assert.equal(await page.locator('#chat .chat-user').count(), 2);
      await page.locator('#chat').getByRole('button', { name: '清除對話' }).click();
      assert.equal(await page.locator('#chat .chat-msg').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('AI 小幫手：按「不用」會記進對話讓小幫手知道，但畫面不顯示這則紀錄；每次回答後顯示今天剩幾則', async () => {
    const { page, context, errors } = await visit('index', 'member', VIEWPORTS.mobile);
    try {
      await page.locator('#chat-open').click();
      const chat = page.locator('#chat');
      await chat.locator('textarea').fill('幫我加 7-11');
      await chat.getByRole('button', { name: '送出' }).click();
      await chat.locator('.chat-card').getByRole('button', { name: '不用' }).click();
      await chat.getByText('好，沒有加入。').waitFor();
      assert.match(await chat.locator('.chat-left').textContent(), /^今天還能問 29 則。$/);
      await chat.locator('textarea').fill('下一題');
      await chat.getByRole('button', { name: '送出' }).click();
      await chat.locator('.chat-assistant', { hasText: '已知不加入 1 筆' }).waitFor();
      assert.equal(await chat.getByText('我按了「不用」').count(), 0);
      // 關掉再打開，那則紀錄仍然不顯示
      await chat.getByRole('button', { name: '關閉' }).click();
      await page.locator('#chat-open').click();
      assert.equal(await chat.locator('.chat-user').count(), 2);
      assert.equal(await chat.getByText('我按了「不用」').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('AI 小幫手：等太久沒回應時不會一直卡住，顯示訊息並把問題留在輸入框', async () => {
    const context = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await routeContext(context, { external: [] });
    // 把等待上限改成比示範模式的回應時間還短，模擬後端遲遲不回
    const source = fs.readFileSync(path.join(ROOT, 'docs/js/chat.js'), 'utf8');
    assert.match(source, /CHAT_TIMEOUT_MS = 90000;/);
    await context.route('**/docs/js/chat.js', (r) => r.fulfill({ contentType: 'text/javascript', body: source.replace('CHAT_TIMEOUT_MS = 90000;', 'CHAT_TIMEOUT_MS = 5;') }));
    const page = await context.newPage();
    try {
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member`);
      await page.locator('#chat-open').click();
      await page.locator('#chat textarea').fill('哈囉');
      await page.locator('#chat').getByRole('button', { name: '送出' }).click();
      await page.locator('#chat .chat-error', { hasText: '回應太久了' }).waitFor();
      assert.equal(await page.locator('#chat .chat-wait').count(), 0);
      assert.equal(await page.locator('#chat textarea').inputValue(), '哈囉');
      assert.equal(await page.locator('#chat').getByRole('button', { name: '送出' }).isEnabled(), true);
    } finally { await context.close(); }
  });
  test('AI 小幫手：後端回錯誤時顯示訊息、問題留在輸入框、不留在對話紀錄', async () => {
    const mockPatch = "actions.chat = () => fail('QUOTA_EXCEEDED', '你今天問小幫手的次數已達上限（30 則），明天再來');";
    const { page, context, errors } = await visit('index', 'member', VIEWPORTS.desktop, { mockPatch });
    try {
      await page.locator('#chat-open').click();
      await page.locator('#chat textarea').fill('第 3 棒誰跑？');
      await page.locator('#chat textarea').press('Enter');
      await page.locator('#chat .chat-error', { hasText: '已達上限' }).waitFor();
      assert.equal(await page.locator('#chat textarea').inputValue(), '第 3 棒誰跑？');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('chatLog')), '[]');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('新增地點：貼上地圖連結自動帶出店名與分類，可修改；自己填過的名稱不會被蓋掉；讀不到時提示自己填', async () => {
    const { page, context, errors } = await visit('route', 'member', VIEWPORTS.mobile);
    try {
      const form = page.locator('.place-form');
      const [link, name] = [form.locator('input').nth(0), form.locator('input').nth(1)];
      await form.locator('summary').click();
      await link.fill(`https://www.google.com/maps/place/${encodeURIComponent('花蓮海景民宿')}/@23.9,121.6,17z`);
      await link.dispatchEvent('change');
      await form.getByText('已帶入店名與分類').waitFor();
      assert.equal(await name.inputValue(), '花蓮海景民宿');
      assert.equal(await form.locator('select').inputValue(), 'stay');
      // 帶入的名稱沒改過時，換連結會跟著換
      await link.fill('https://maps.app.goo.gl/Another12345');
      await link.dispatchEvent('change');
      await page.waitForFunction(() => document.querySelectorAll('.place-form input')[1].value === '示範店家');
      assert.equal(await form.locator('select').inputValue(), 'food');
      // 自己改過名稱後，再換連結也不會被蓋掉
      await name.fill('我取的名字');
      await link.fill('https://maps.app.goo.gl/Third123456');
      await link.dispatchEvent('change');
      await page.waitForFunction(() => document.querySelector('.place-lookup').textContent === '');
      assert.equal(await name.inputValue(), '我取的名字');
      await form.getByRole('button', { name: '新增', exact: true }).click();
      await page.getByText('已新增。').waitFor();
      assert.equal(await page.locator('.place', { hasText: '我取的名字' }).locator('a.btn').getAttribute('href'), 'https://maps.app.goo.gl/Third123456');
      // 讀不到店名
      await page.locator('.place-form summary').click();
      await page.locator('.place-form input').nth(0).fill('https://maps.app.goo.gl/NoName12345');
      await page.locator('.place-form input').nth(0).dispatchEvent('change');
      await page.getByText('這個連結讀不到店名，請自己填名稱。').waitFor();
      await noOverflow(page, '新增地點');
      assert.deepEqual(await smallTargets(page), []);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('補登打卡時間：起跑前不顯示，比賽期間與賽後才出現；階段以整天切換', async () => {
    const before = await visit('index', 'member', VIEWPORTS.mobile);
    await before.page.locator('#login .track-main').waitFor();
    assert.equal(await before.page.locator('.track-late').count(), 0);
    const phases = await before.page.evaluate(async () => {
      const { racePhase } = await import('./js/phase.js');
      return ['2027-04-08T23:59:59+08:00', '2027-04-09T00:00:00+08:00', '2027-04-11T23:59:59+08:00', '2027-04-12T00:00:00+08:00'].map((t) => racePhase(Date.parse(t)));
    });
    assert.deepEqual(phases, ['before', 'race', 'race', 'after']);
    await before.context.close();
    for (const phase of ['race', 'after']) {
      const { page, context, errors } = await visit('index', 'member', VIEWPORTS.mobile);
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&phase=${phase}`);
      await page.locator('#login .track-late').waitFor();
      assert.deepEqual(errors, []);
      await context.close();
    }
  });

  test('分頁列依賽事階段切換：手機只放四個常用的，其餘收進「更多」；電腦版全部列出；首頁入口跟著排序', async () => {
    const want = {
      before: [['首頁', '準備', '棒次', '地點'], ['賽事資訊', '相簿'], '行前準備'],
      race: [['首頁', '棒次', '地點', '相簿'], ['賽事資訊', '行前準備'], '棒次表'],
      after: [['首頁', '相簿', '棒次', '地點'], ['賽事資訊', '行前準備'], '相簿'],
    };
    for (const [phase, [bar, extra, firstEntry]] of Object.entries(want)) {
      const { page, context, errors } = await visit('index', 'member', VIEWPORTS.mobile);
      await page.goto(`${site.origin}/docs/index.html?mock=1&role=member&phase=${phase}`);
      await page.locator('.nav-more-btn').waitFor();
      await page.locator('#chat-open').waitFor(); // 小幫手是另外載入的，先等它出現，下面「讓開」的檢查才有意義
      const shown = await page.locator('nav > ul > li > a').evaluateAll((list) => list.filter((a) => a.checkVisibility()).map((a) => a.querySelector('.nav-short').textContent));
      assert.deepEqual(shown, bar, phase);
      assert.equal(await page.locator('.nav-more-list a').first().isVisible(), false);
      await page.locator('.nav-more-btn').click();
      assert.equal(await page.locator('.nav-more-btn').getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('#chat-open').isVisible(), false, '選單打開時小幫手按鈕要讓開');
      const menu = await page.locator('.nav-more-list li:not([hidden]) a').evaluateAll((list) => list.filter((a) => a.checkVisibility()).map((a) => a.querySelector('.nav-full').textContent));
      assert.deepEqual(menu, extra, phase);
      assert.deepEqual(await smallTargets(page), []);
      await noOverflow(page, `分頁列 ${phase}`);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.nav-more-list a').first().isVisible(), false);
      assert.equal(await page.locator('#chat-open').isVisible(), true);
      assert.equal(await page.locator('.entries strong').first().textContent(), firstEntry);
      assert.deepEqual(errors, []);
      await context.close();
    }
    // 管理員的「更多」多一項管理；目前頁面在「更多」裡時按鈕會亮起來
    const admin = await visit('admin', 'admin', VIEWPORTS.mobile);
    assert.equal(await admin.page.locator('.nav-more-btn').getAttribute('data-current'), '');
    await admin.page.locator('.nav-more-btn').click();
    assert.equal(await admin.page.locator('.nav-more-list a[href="./admin.html"]').isVisible(), true);
    await admin.context.close();
    // 電腦版：沒有「更多」按鈕，全部攤開，只是順序跟著階段
    const desk = await visit('index', 'member', VIEWPORTS.desktop);
    await desk.page.goto(`${site.origin}/docs/index.html?mock=1&role=member&phase=race`);
    await desk.page.locator('.site-header nav').waitFor();
    assert.equal(await desk.page.locator('.nav-more-btn').isVisible(), false);
    const all = await desk.page.locator('nav a').evaluateAll((list) => list.filter((a) => a.checkVisibility()).map((a) => a.querySelector('.nav-full').textContent));
    assert.deepEqual(all, ['首頁', '棒次表', '路線與地點', '相簿', '賽事資訊', '行前準備']);
    await desk.context.close();
  });

  test('路線與地點：親友只能看美食，不能新增；未登入只看到找附近', async () => {
    const guest = await visit('route', 'guest', VIEWPORTS.mobile);
    assert.equal(await guest.page.locator('.place').count(), 2);
    assert.equal(await guest.page.locator('.place-form').count(), 0);
    assert.equal(await guest.page.locator('.place button').count(), 0);
    assert.doesNotMatch(await guest.page.locator('#places').innerText(), /住宿|去回程/);
    await guest.context.close();
    const anon = await visit('route', 'none', VIEWPORTS.mobile);
    assert.equal(await anon.page.locator('#nearby a').count(), 5);
    assert.equal(await anon.page.locator('.place').count(), 0);
    assert.match(await anon.page.locator('#places').innerText(), /登入並經核准後/);
    await anon.context.close();
  });

  test('即時進度：親友只能看進度，沒有打卡按鈕與分享連結', async () => {
    const { page, context } = await visit('relay', 'guest', VIEWPORTS.mobile);
    try {
      const card = page.locator('.track');
      await card.getByText('尚未起跑').waitFor();
      assert.equal(await card.locator('button').count(), 0);
      assert.equal(await card.locator('.track-share').innerText(), '');
      assert.equal(await page.locator('a[href*="maps.app.goo.gl"]').count(), 0);
    } finally { await context.close(); }
  });

  test('路線與地點：有「景點」分類，排在美食後面；新增的景點出現在該區，親友也看得到', async () => {
    const { page, context } = await visit('route', 'member', VIEWPORTS.mobile);
    try {
      const titles = await page.locator('#places section.card h2').allTextContents();
      assert.deepEqual(titles.slice(0, 3), ['美食', '景點', '住宿']);
      await page.locator('.place-form summary').click();
      await page.locator('.place-form select').selectOption({ label: '景點' });
      await page.locator('.place-form input').nth(1).fill('活水湖');
      await page.getByRole('button', { name: '新增', exact: true }).click();
      await page.getByText('已新增。').waitFor();
      await page.locator('#places section[aria-label="景點"] .place', { hasText: '活水湖' }).waitFor();
      const seen = await page.evaluate(async () => (await (await import('./js/api.js')).mockAs('guest', 'listPlaces', {})).places.map((p) => p.name));
      assert.ok(seen.includes('活水湖'), `親友看到的地點 ${seen}`);
    } finally { await context.close(); }
  });
  test('隊伍通話：隊員在首頁與棒次表都有按鈕，親友沒有', async () => {
    for (const [name, role, count] of [['relay', 'teammate', 1], ['index', 'teammate', 1], ['relay', 'guest', 0], ['index', 'guest', 0]]) {
      const { page, context } = await visit(name, role, VIEWPORTS.mobile);
      try {
        await page.locator('.track').getByText('尚未起跑').first().waitFor();
        const meet = page.getByRole('link', { name: '加入隊伍通話（Google Meet）' });
        if (count) {
          await meet.waitFor();
          assert.equal(await meet.getAttribute('href'), 'https://meet.google.com/abc-defg-hij');
          assert.equal(await meet.getAttribute('rel'), 'noopener noreferrer');
        } else assert.equal(await meet.count(), 0, `${name} ${role}`);
      } finally { await context.close(); }
    }
  });
  test('即時進度：不是車長的隊員也有交棒按鈕，按下去會起跑', async () => {
    const { page, context } = await visit('relay', 'teammate', VIEWPORTS.mobile);
    try {
      const card = page.locator('.track');
      await card.getByText('尚未起跑').waitFor();
      await card.locator('.track-main').filter({ hasText: '第 1 棒出發' }).click();
      await card.getByText('尚未起跑').waitFor({ state: 'detached' });
      await card.locator('.track-undo').waitFor();
    } finally { await context.close(); }
  });
  test('電腦版分頁列：「更多」裡的項目和前面的項目排在同一列，中間不留大空隙', async () => {
    const { page, context } = await visit('index', 'admin', VIEWPORTS.desktop);
    try {
      const boxes = await page.evaluate(() => [...document.querySelectorAll('.site-header nav a')]
        .filter((a) => a.checkVisibility()).map((a) => { const b = a.getBoundingClientRect(); return [b.left, b.right, b.top]; }));
      assert.ok(boxes.length >= 6, `看得到的分頁 ${boxes.length}`);
      for (let i = 1; i < boxes.length; i += 1) {
        assert.equal(boxes[i][2], boxes[0][2], '同一列');
        assert.ok(boxes[i][0] - boxes[i - 1][1] <= 4, `第 ${i} 與第 ${i + 1} 個分頁間距 ${boxes[i][0] - boxes[i - 1][1]}`);
      }
    } finally { await context.close(); }
  });
  test('即時進度：被竄改的分享連結不會變成超連結', async () => {
    const patch = "shareLinks['runner2@example.com'] = 'javascript:window.__xss=1'; shareLinks['runner3@example.com'] = 'https://evil.example.com/a';";
    const { page, context } = await visit('relay', 'member', VIEWPORTS.mobile, { mockPatch: patch });
    try {
      await page.locator('.track').getByText('還沒有人貼上位置分享連結。').waitFor();
      assert.equal(await page.locator('.track-links a').count(), 0);
    } finally { await context.close(); }
  });

  test('不合法 fileId：縮圖與燈箱不產生 URL', async () => {
    const patch = 'media[0].fileId = \'bad/../id"?x=1\'; media[0].type = "image";';
    const { page, context } = await visit('gallery', 'admin', VIEWPORTS.mobile, { mockPatch: patch });
    try {
      const first = page.locator('.grid > li').first();
      await first.getByText('無法載入縮圖').waitFor();
      assert.equal(await first.locator('img').count(), 0);
      await first.locator('button').click();
      await page.getByText('無法顯示這個檔案。').waitFor();
      assert.equal(await page.locator('.stage img, .stage iframe').count(), 0);
    } finally { await context.close(); }
  });

  test('真實模式 mediaUrls：不合法回 null，合法組出規格網址', async () => {
    const context = await browser.newContext();
    await context.route('**/docs/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "export const APPS_SCRIPT_URL='http://127.0.0.1:1/x';export const GOOGLE_CLIENT_ID='c';" }));
    const page = await context.newPage();
    await page.goto(`${site.origin}/docs/info.html`);
    const out = await page.evaluate(async () => {
      const { mediaUrls } = await import('./js/api.js');
      const ids = ['', 'a b', 'a/b', 'a?b', 'a&b', '"><img>', '../x', undefined, null, 'ok_ID-1'];
      return Promise.all(ids.map((fileId) => mediaUrls({ fileId })));
    });
    await context.close();
    assert.ok(out.slice(0, -1).every((v) => v === null), JSON.stringify(out));
    assert.deepEqual(out.at(-1), {
      thumb: 'https://drive.google.com/thumbnail?id=ok_ID-1&sz=w600',
      large: 'https://drive.google.com/thumbnail?id=ok_ID-1&sz=w2000',
      preview: 'https://drive.google.com/file/d/ok_ID-1/preview',
      download: 'https://drive.google.com/uc?export=download&id=ok_ID-1',
    });
  });

  test('行前清單：隊員的補給車清單是全隊共用（顯示誰勾的、不存本機），個人裝備只存本機；清除只清自己的', async () => {
    const { page, context, errors } = await visit('prep', 'member', VIEWPORTS.mobile);
    try {
      await page.locator('body[data-prep="team"]').waitFor();
      const item = (key) => page.locator(`label:has(input[data-key="${key}"])`);
      // 別人已經勾的看得到
      await item('a-nav').locator('.checked-by').waitFor();
      assert.equal(await item('a-nav').locator('input').isChecked(), true);
      assert.equal(await item('a-nav').locator('.checked-by').textContent(), '隊員二 已確認');
      await item('a-lamp').locator('input').check();
      await item('a-lamp').locator('.checked-by').waitFor();
      await item('p-id').locator('input').check();
      assert.match(await page.locator('[data-count="list-a"]').textContent(), /^2 \/ 13$/);
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('songde-prep-checks'))), ['p-id']);
      await noOverflow(page, 'prep 共用清單');
      assert.deepEqual(await smallTargets(page), []);
      await page.getByRole('button', { name: '清除我的勾選' }).click();
      assert.equal(await item('p-id').locator('input').isChecked(), false);
      assert.equal(await item('a-lamp').locator('input').isChecked(), true);
      await item('a-nav').locator('input').uncheck();
      await page.waitForFunction(() => !document.querySelector('label:has(input[data-key="a-nav"]) .checked-by'));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  test('行前清單：後端存不成功時勾選退回原狀；親友與未登入的人勾共用清單只存本機', async () => {
    const mockPatch = "actions.setPrepCheck = () => fail('INTERNAL', '系統發生錯誤，請稍後再試');";
    const broken = await visit('prep', 'member', VIEWPORTS.mobile, { mockPatch });
    await broken.page.locator('body[data-prep="team"]').waitFor();
    await broken.page.locator('input[data-key="b-vest"]').click();
    await broken.page.getByText('系統發生錯誤').waitFor();
    assert.equal(await broken.page.locator('input[data-key="b-vest"]').isChecked(), false);
    await broken.context.close();
    const guest = await visit('prep', 'guest', VIEWPORTS.mobile);
    await guest.page.locator('input[data-key="b-vest"]').check();
    assert.deepEqual(await guest.page.evaluate(() => JSON.parse(localStorage.getItem('songde-prep-checks'))), ['b-vest']);
    assert.equal(await guest.page.locator('.checked-by').count(), 0);
    assert.deepEqual(guest.errors, []);
    await guest.context.close();
  });
  test('行前清單勾選存 localStorage，重新整理後保留', async () => {
    const { page, context } = await visit('prep', 'none', VIEWPORTS.mobile);
    await page.locator('input[data-key="p-id"]').check();
    await page.reload();
    await settle(page);
    assert.equal(await page.locator('input[data-key="p-id"]').isChecked(), true);
    await context.close();
  });

  test('Mock：取消他人上傳回 FORBIDDEN，admin 例外', async () => {
    const { page, context } = await visit('gallery', 'member', VIEWPORTS.mobile);
    const out = await page.evaluate(async () => {
      const { api } = await import('./js/api.js');
      const { store } = await import('./js/session.js');
      const as = (role) => store.set('mockRole', role);
      const init = async () => (await api('initUpload', { name: 'a.jpg', mimeType: 'image/jpeg', size: 10 })).uploadId;
      const cancel = (uploadId) => api('cancelUpload', { uploadId }).then(() => 'OK', (e) => e.code);
      as('admin'); const adminUpload = await init();
      as('member'); const others = await cancel(adminUpload); const mine = await init();
      as('admin'); return { others, byAdmin: await cancel(mine) };
    });
    assert.deepEqual(out, { others: 'FORBIDDEN', byAdmin: 'OK' });
    await context.close();
  });

  test('Mock 模式流程：上傳（直傳失敗改中繼）、重試、棒次衝突', async () => {
    const { page, context, errors } = await visit('gallery', 'member', VIEWPORTS.mobile);
    await page.locator('#files').setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(600 * 1024) });
    await page.getByRole('button', { name: /開始上傳/ }).click();
    await page.locator('.upload-status', { hasText: '上傳完成' }).waitFor();
    await page.goto(`${site.origin}/docs/relay.html`);
    await page.getByRole('button', { name: '編輯棒次表' }).click();
    await page.getByRole('button', { name: '示範：模擬他人同時修改' }).click();
    await page.getByText('示範：已模擬另一人儲存').waitFor();
    await page.getByRole('button', { name: '儲存', exact: true }).click();
    await page.getByText('其他人已經更新棒次表').waitFor();
    assert.deepEqual(errors, []);
    await context.close();
  });
});
