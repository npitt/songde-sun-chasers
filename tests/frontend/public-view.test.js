'use strict';
// 外人與隊員看到的畫面：身分 × 三個賽事階段 × 390／1280、選單不閃、公開進度的輪詢與降級、清快取、舊錨點、行前清單的鍵。
// 多半用示範模式；需要看請求內容、控制後端回應時用正式模式，Web App 端點由測試直接回答。
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startStatic, routeContext, chromium, ROOT } = require('../helpers/web');

const ROLES = ['none', 'pending', 'revoked', 'guest', 'member', 'admin'];
const OUTSIDERS = ['none', 'pending', 'revoked', 'guest'];
const PHASES = ['before', 'race', 'after'];
const VIEWPORTS = { 390: { width: 390, height: 844 }, 1280: { width: 1280, height: 800 } };
const VISITOR_NAV = ['首頁', '路線', '賽事'];
const MEMBER_NAV = ['首頁', '棒次', '地點', '準備', '須知', '相簿'];
const navOf = (role) => (role === 'admin' ? [...MEMBER_NAV, '管理'] : role === 'member' ? MEMBER_NAV : VISITOR_NAV);
const DOC = (file) => fs.readFileSync(path.join(ROOT, 'docs', file), 'utf8');

let site; let browser;
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });

async function using(options, run) {
  const { viewport = VIEWPORTS[390], mockPatch, init, ...rest } = options;
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...rest });
  const external = [];
  const errors = [];
  await routeContext(context, { external });
  if (mockPatch) await context.route('**/docs/js/mock.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `${DOC('js/mock.js')}\n${mockPatch}` }));
  if (init) await context.addInitScript(init.fn, init.arg);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  try {
    await run(page, { context, errors, external });
    assert.deepEqual(errors, [], '沒有未捕捉的錯誤');
  } finally { await context.close(); }
}
async function visit(page, url) {
  await page.goto(`${site.origin}/docs/${url}`);
  await page.locator('.site-header').waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => ![...document.querySelectorAll('.loading, [role=status], #h-public')]
    .some((e) => e.checkVisibility() && /載入中|確認登入狀態中|確認身分中|讀取進度中/.test(e.textContent)));
}
const navTexts = (page) => page.locator('.site-header nav a').allTextContents();
const visibleNav = (page) => page.locator('.site-header nav a').evaluateAll((list) => list.filter((a) => a.checkVisibility()).map((a) => a.textContent));
const noOverflow = async (page, label) => {
  const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(scroll <= width, `${label} 橫向溢出 ${scroll} > ${width}`);
};
/** 元素整個在目前畫面裡，而且沒有被分頁列、小幫手或頁首蓋住。 */
const reachable = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight || r.width === 0) return false;
  const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return top === el || el.contains(top);
});

// ── 身分 × 階段 × 寬度 ──
async function checkNav(page, role, width, label) {
  const want = navOf(role);
  assert.deepEqual(await navTexts(page), want, `${label} 選單`);
  assert.equal(await page.locator('a[href="./admin.html"]').count() > 0, role === 'admin', `${label} 管理連結（其他人連節點都沒有）`);
  const more = page.locator('.nav-more-btn');
  assert.equal(await more.count(), want.length > 3 ? 1 : 0, `${label} 更多`);
  if (width === 1280) {
    assert.deepEqual(await visibleNav(page), want, `${label} 桌機全部列出、同順序`);
  } else if (want.length > 3) {
    assert.deepEqual(await visibleNav(page), want.slice(0, 4), `${label} 手機底部`);
    await more.click();
    assert.deepEqual(await visibleNav(page), want, `${label} 打開更多`);
    await page.keyboard.press('Escape');
    assert.deepEqual(await visibleNav(page), want.slice(0, 4), `${label} 收起更多`);
  } else assert.deepEqual(await visibleNav(page), want, `${label} 手機底部`);
}

async function checkPublicHome(page, role, phase, label) {
  const main = await page.locator('main').innerText();
  const progress = page.locator('#public');
  if (phase === 'before') {
    assert.equal(await page.locator('#countdown .count-value').count(), 4, `${label} 倒數`);
    const card = await progress.innerText();
    assert.match(card, /起跑[\s\S]*04\/10 08:00/, `${label} 起跑時間`);
    assert.match(card, /起點[\s\S]*台東[\s\S]*終點[\s\S]*花蓮/, `${label} 路線`);
    assert.doesNotMatch(card, /棒進行中|完賽/, label);
  } else if (phase === 'race') {
    await progress.getByRole('heading', { name: '第 12／30 棒進行中' }).waitFor();
    const card = await progress.innerText();
    assert.match(card, /隊員二/, `${label} 暱稱`);
    assert.match(card, /已完成 11 棒/, label);
    assert.match(card, /最後更新 \d\d:\d\d/, label);
    assert.doesNotMatch(card, /截至/, label);
  } else {
    await progress.getByRole('heading', { name: '完賽！' }).waitFor();
    assert.match(await progress.innerText(), /總時間 26 小時 42 分/, label);
  }
  // 隊內的東西一個都不能有
  assert.equal(await page.locator('.track, .my-legs, .today, .quick-row, #chat-open').count(), 0, `${label} 外人看到隊內內容`);
  assert.equal(await page.getByRole('link', { name: /加入隊伍通話/ }).count(), 0, label);
  assert.equal(await page.locator('a[href*="maps.app.goo.gl"]').count(), 0, label);
  if (role === 'none') {
    const card = page.locator('main > #login:last-child .login-card');
    await card.getByRole('heading', { name: '隊員登入' }).waitFor();
    assert.match(await card.innerText(), /其他人不用/, label);
  }
  if (role === 'pending') assert.match(main, /等待隊長核准/, label);
  if (role === 'revoked') assert.match(main, /已被撤銷/, label);
}

async function checkMemberHome(page, phase, width, label) {
  assert.equal(await page.locator('#public > *').count(), 0, `${label} 隊員不需要公開進度卡`);
  assert.equal(await page.locator('#login .login-card').count(), 0, label);
  await page.locator('#login .track').waitFor();
  const gallery = page.locator('#login a[href="./gallery.html"]');
  const quick = page.locator('#login a[href="./info.html#race"]', { hasText: '比賽中速查' });
  assert.equal(await gallery.count(), 1, `${label} 相簿按鈕`);
  if (phase !== 'before' && width === 390) {
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.ok(await reachable(gallery), `${label} 相簿按鈕不捲動就按得到`);
  }
  assert.equal(await quick.count(), phase === 'race' ? 1 : 0, `${label} 比賽中速查`);
  if (phase === 'race' && width === 390) assert.ok(await reachable(quick), `${label} 速查不捲動就按得到`);
}

async function checkOtherPages(page, role, phase, width, label) {
  const member = role === 'member' || role === 'admin';
  const to = async (name) => {
    await visit(page, `${name}.html?mock=1&phase=${phase}`);
    await checkNav(page, role, width, `${label} ${name}`);
    await noOverflow(page, `${label} ${name}`);
    assert.doesNotMatch(await page.locator('main').innerText(), /親友|\[object |^\s*(false|undefined|null)\s*$/m, `${label} ${name}`);
  };
  await to('info');
  assert.equal(await page.locator('h1').innerText(), member ? '須知' : '賽事', label);
  assert.equal(await page.locator('#race > summary').isVisible(), member, `${label} 比賽中區`);
  assert.equal(await page.locator('#before > summary').isVisible(), member, `${label} 出發前區`);
  if (member) assert.equal(await page.locator('#event > summary').isVisible(), true, `${label} 大會資料`);
  else { // 外人只有這一區，不需要可收合的標題，直接看內容
    assert.equal(await page.locator('#goods').isVisible(), true, `${label} 外人直接看得到大會資料`);
    assert.equal(await page.locator('details.topic:visible').count(), 0, `${label} 經驗談只給隊員`);
  }

  await to('route');
  assert.equal(await page.locator('h1').innerText(), member ? '地點' : '路線', label);
  const handoff = page.locator('section[aria-labelledby="h-handoff"]');
  assert.equal(await handoff.isVisible(), member, `${label} 交接點卡只給隊員`);
  if (member) {
    assert.equal(await handoff.getByRole('heading').innerText(), '交接點');
    assert.deepEqual(await handoff.locator('a.btn').evaluateAll((l) => l.map((a) => [a.textContent, a.getAttribute('href')])), [['A 車', './relay.html#carA'], ['B 車', './relay.html#carB']], label);
  }
  assert.equal(await page.locator('iframe[title="賽事路線地圖"]').count(), 1);
  assert.equal(await page.locator('#nearby a').count(), 5);
  if (member) {
    await page.locator('#places .place').first().waitFor();
    const order = await page.evaluate(() => {
      const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      const [near, places, map] = [document.querySelector('#nearby'), document.querySelector('#places'), document.querySelector('iframe')];
      return [after(near, places), after(places, map)];
    });
    assert.deepEqual(order, [true, true], `${label} 找附近 → 隊上地點 → 賽事路線地圖`);
    assert.equal(await page.locator('#places h2').first().innerText(), '美食', label);
    assert.match(await page.locator('main').innerText(), /待大會公布/, `${label} 沒座標`);
  } else {
    assert.equal(await page.locator('.place, .place-form').count(), 0, `${label} 外人看不到隊上地點`);
    assert.doesNotMatch(await page.locator('main').innerText(), /示範早餐店|示範麵店/, label);
  }

  await to('prep');
  if (member) {
    await page.locator('body[data-prep="team"]').waitFor();
    assert.equal(await page.locator('main h2:visible').first().getAttribute('id'), 'dates', `${label} 重要期限在最前`);
    assert.equal(await page.locator('main a[href="./info.html#goods"]').isVisible(), true, `${label} 大會郵寄物資`);
    assert.doesNotMatch(await page.locator('main').innerText(), /僅限隊員/, label);
  } else {
    assert.equal(await page.locator('input[data-key]:visible').count(), 0, `${label} 清單不給外人`);
    await page.locator('#prep-status').getByRole('heading').waitFor();
  }

  for (const [name, content] of [['relay', 'table.legs'], ['gallery', '.grid'], ['admin', '#h-users']]) {
    await to(name);
    const allowed = name === 'admin' ? role === 'admin' : member;
    if (allowed) await page.locator(content).first().waitFor({ state: 'attached' });
    assert.equal(await page.locator(content).count() > 0, allowed, `${label} ${name} 內容閘門`);
  }
}

describe('身分 × 階段 × 寬度', { concurrency: 3 }, () => {
  for (const width of [390, 1280]) {
    for (const phase of PHASES) {
      for (const role of ROLES) {
        test(`${role}／${phase}／${width}`, () => using({ viewport: VIEWPORTS[width] }, async (page, { external }) => {
          const label = `${role}/${phase}/${width}`;
          await visit(page, `index.html?mock=1&role=${role}&phase=${phase}`);
          const member = role === 'member' || role === 'admin';
          if (member) await checkMemberHome(page, phase, width, label);
          else {
            await page.locator('#public .card:visible').first().waitFor();
            await checkPublicHome(page, role, phase, label);
          }
          await checkNav(page, role, width, label);
          await noOverflow(page, label);
          await checkOtherPages(page, role, phase, width, label);
          assert.deepEqual(external.filter((u) => !u.startsWith('data:')), []);
        }));
      }
    }
  }
});

describe('隊員頁直接開網址：清楚的提示，不露出隊內內容', () => {
  const closed = async (page, label) => {
    assert.equal(await page.locator('table.legs, .track, .grid, .uploader, #h-users, input[data-key]:visible, .checked-by, #chat-open').count(), 0, `${label} 隊內內容`);
    // 提示文字裡的「聯絡隊長」「隊長核准」不是隊內資料，先拿掉再找暱稱
    const text = (await page.locator('main').innerText()).replace(/聯絡隊長|隊長核准/g, '');
    assert.doesNotMatch(text, /隊員[一二三四五六七八九]|隊長|@example\.com|示範(照片|影片|早餐店|麵店|備註|區段)/, `${label} 隊內資料`);
  };
  const cases = [
    ...['prep', 'relay', 'gallery', 'admin'].map((name) => ['none', name, name === 'prep' ? [/僅限隊員/] : [/請先登入/, /這一頁只給隊員看/]]),
    ...['prep', 'relay', 'gallery'].map((name) => ['guest', name, [/僅限隊員/]]),
    ['guest', 'admin', [/沒有權限/]],
  ];
  for (const [role, name, says] of cases) {
    test(`${role} 開 ${name}`, () => using({}, async (page) => {
      await visit(page, `${name}.html?mock=1&role=${role}`);
      const text = await page.locator('main').innerText();
      for (const words of says) assert.match(text, words);
      await closed(page, `${role} ${name}`);
    }));
  }
});

// ── 首頁外人的特殊情況 ──
describe('外人首頁的特殊情況', () => {
  const open = (query, run, options = {}) => using(options, async (page, extra) => {
    await visit(page, `index.html?mock=1&role=none${query}`);
    await page.locator('#public .card:visible').first().waitFor();
    await run(page, await page.locator('#public').innerText(), extra);
  });
  test('沒有暱稱寫「第 N 棒跑者」', () => open('&phase=race&progress=noname', (page, card) => assert.match(card, /第 12 棒跑者/)));
  test('很久沒更新寫「截至 HH:mm」', () => open('&phase=race&progress=stale', (page, card) => {
    assert.match(card, /截至 \d\d:\d\d/);
    assert.doesNotMatch(card, /最後更新/);
  }));
  for (const phase of PHASES) {
    test(`連不上（${phase}）：不寫「還沒起跑」，仍可登入`, () => open(`&phase=${phase}&progress=fail`, async (page, card) => {
      assert.doesNotMatch(await page.locator('main').innerText(), /還沒起跑|還沒有出發|尚未起跑|總時間/);
      if (phase !== 'before') assert.match(card, /暫時看不到|看不到/);
      await page.locator('#login .login-card').waitFor();
    }));
  }
  test('已過起跑時間、後端沒有出發紀錄：照實說沒有出發紀錄', () => open('&phase=race&progress=before', (page, card) => {
    assert.match(card, /出發紀錄/);
    assert.doesNotMatch(card, /棒進行中/);
  }));
  test('完賽但沒有總時間：不寫總時間', () => open('&phase=after&progress=notime', (page, card) => {
    assert.match(card, /完賽/);
    assert.doesNotMatch(card, /總時間|NaN|null/);
  }));
  test('時間是台灣時間（裝置在別的時區）', () => open('&phase=before', (page, card) => assert.match(card, /04\/10 08:00/), { timezoneId: 'America/New_York' }));
  test('暱稱含 HTML 只當文字', () => {
    const xss = '<img src=x onerror="window.__xss=1">';
    const mockPatch = `const original = mockPublic; mockPublic = async (a, p) => ({ ...(await original(a, p)), runner: ${JSON.stringify(xss)} });`;
    return open('&phase=race', async (page) => {
      await page.locator('#public').getByText(xss, { exact: true }).waitFor();
      assert.equal(await page.locator('main img[src="x"]').count(), 0);
      assert.equal(await page.evaluate(() => window.__xss), undefined);
    }, { mockPatch });
  });
  test('index.html#login 捲到隊員登入', () => using({}, async (page) => {
    await visit(page, 'index.html?mock=1&role=none&phase=race#login');
    const heading = page.locator('#h-login');
    await heading.waitFor();
    await page.waitForFunction(() => { const r = document.querySelector('#h-login').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  }));
});

// ── 正式模式：Web App 端點由測試回答 ──
const EXEC = 'http://127.0.0.1:9/exec';
const EMAIL = 'someone@example.com';
const HOUR = 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const token = `s1.${Buffer.from(JSON.stringify({ e: EMAIL })).toString('base64url')}.sig`;
const progress = (extra) => ({ status: 'race', leg: 12, runner: '隊員二', done: 11, total: 30, updatedAt: null, now: null, startAt: '2027-04-10T06:00:00+08:00', totalMs: null, ...extra });
const person = (extra) => ({ email: EMAIL, nickname: '某某', name: '示範帳號', role: 'member', status: 'approved', ...extra });
const ok = (data) => ({ ok: true, data });
const err = (code) => ({ ok: false, error: { code, message: '' } });

/** 記下頁面每次查公開進度的時間與內容，以及每一刻的選單。 */
function probe({ seed }) {
  // 只在第一次載入時放資料，之後的重新整理沿用頁面自己留下的
  if (seed && !sessionStorage.getItem('__seeded')) {
    sessionStorage.setItem('__seeded', '1');
    for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v);
  }
  window.__asked = []; window.__inflight = 0; window.__navs = [];
  const real = window.fetch;
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (body?.action === 'publicProgress') window.__asked.push({ at: Date.now(), body });
    window.__inflight += 1;
    try { return await real(url, options); } finally { window.__inflight -= 1; }
  };
  new MutationObserver(() => {
    const now = JSON.stringify([...document.querySelectorAll('.site-header nav a')].map((a) => a.textContent));
    if (window.__navs[window.__navs.length - 1] !== now) window.__navs.push(now);
  }).observe(document, { childList: true, subtree: true });
}

/** answers(action) 回傳要回應的物件、'drop'（斷線）或 'hang'（不回應）。 */
async function real({ answers, seed, clock, url = 'index.html' }, run) {
  await using({ init: { fn: probe, arg: { seed } } }, async (page, extra) => {
    const requests = [];
    await extra.context.route('**/docs/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `export const APPS_SCRIPT_URL = '${EXEC}';\nexport const GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';\n` }));
    await extra.context.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.google={accounts:{id:{initialize(){},renderButton(){},disableAutoSelect(){}}}};' }));
    // 橫幅場景和這裡無關，關掉比較快
    await extra.context.route('**/docs/index.html*', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: DOC('index.html').replace('data-scene="sea"', 'data-scene="off"') }));
    await extra.context.route(EXEC, async (route) => {
      const body = JSON.parse(route.request().postData());
      requests.push(body);
      const answer = await answers(body.action);
      if (answer === 'hang') return undefined;
      if (answer === 'drop') return route.abort();
      return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(answer) });
    });
    if (clock) {
      await page.clock.install({ time: new Date(Date.parse(clock) - 1000) });
      await page.clock.pauseAt(new Date(clock));
    }
    await page.goto(`${site.origin}/docs/${url}`);
    await page.locator('.site-header').waitFor();
    await run(page, { ...extra, requests });
  });
}
const seeded = (extra = {}) => ({ session: JSON.stringify({ token, expiresAt: iso(Date.parse('2028-01-01T00:00:00Z')) }), ...extra });
const asked = (page) => page.evaluate(() => window.__asked.map((a) => a.at));
/** 讓假時間往前走；每一步等請求回來，下一次的計時才排得上。 */
// 用 fastForward：到期的計時器各跑一次就好，不必把天空動畫的每一格畫面都跑完
async function advance(page, ms, step = 1000) {
  for (let left = ms; left > 0; left -= step) {
    await page.clock.fastForward(Math.min(step, left));
    await page.waitForTimeout(5);
  }
}
const setHidden = (page, hidden) => page.evaluate((value) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const settled = async (page, count) => {
  await page.waitForFunction((n) => window.__asked.length >= n && window.__inflight === 0, count, { polling: 50 });
  await page.waitForTimeout(30);
};
const RACE_TIME = '2027-04-10T10:00:00+08:00';
const raceAnswers = (next) => (action) => (action === 'publicProgress' ? next() : ok(person()));

describe('公開進度的查詢', () => {
  test('請求只帶 action，不帶 sessionToken／idToken（即使這台裝置有登入憑證）', () => real({
    seed: seeded(), clock: RACE_TIME, answers: (a) => (a === 'me' ? ok(person({ status: 'pending', role: 'guest' })) : ok(progress())),
  }, async (page, { requests }) => {
    await page.getByRole('heading', { name: '第 12／30 棒進行中' }).waitFor();
    const sent = requests.filter((r) => r.action === 'publicProgress');
    assert.ok(sent.length >= 1);
    for (const body of sent) assert.deepEqual(Object.keys(body), ['action']);
  }));

  test('比賽中每 60–75 秒查一次；分頁隱藏時停、回來立刻更新', () => real({
    clock: RACE_TIME, answers: raceAnswers(() => ok(progress())),
  }, async (page) => {
    await settled(page, 1);
    await advance(page, 59000);
    assert.equal((await asked(page)).length, 1, '不到 60 秒不再查');
    await advance(page, 10 * 60000);
    const times = await asked(page);
    assert.ok(times.length >= 9 && times.length <= 12, `約 11 分鐘查了 ${times.length} 次`);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    assert.ok(gaps.every((g) => g >= 60000 && g <= 76000), `間隔 ${gaps}`);
    await setHidden(page, true);
    await advance(page, 10 * 60000, 5000);
    assert.equal((await asked(page)).length, times.length, '隱藏時不查');
    await setHidden(page, false);
    await settled(page, times.length + 1);
    assert.equal((await asked(page)).length, times.length + 1, '回來只多一次');
    await advance(page, 76000);
    assert.equal((await asked(page)).length, times.length + 2, '回來後繼續定時查');
  }));

  test('離起跑超過 1 小時：只在開頁與回到分頁時查；進入 1 小時內開始定時查', () => real({
    clock: '2027-04-10T03:00:00+08:00', answers: raceAnswers(() => ok(progress({ status: 'before', leg: null, done: 0, runner: '' }))),
  }, async (page) => {
    await settled(page, 1);
    await advance(page, 100 * 60000, 60000); // 04:40
    assert.equal((await asked(page)).length, 1);
    await setHidden(page, true);
    await setHidden(page, false);
    await settled(page, 2);
    assert.equal((await asked(page)).length, 2);
    await advance(page, 19 * 60000, 60000); // 04:59
    assert.equal((await asked(page)).length, 2, '起跑前 61 分鐘還不定時查');
    await advance(page, 4 * 60000); // 05:03
    assert.ok((await asked(page)).length >= 3, '起跑前一小時內開始定時查');
  }));

  test('完賽後停：不定時查，回到分頁也不查', () => real({
    clock: '2027-04-11T11:00:00+08:00', answers: raceAnswers(() => ok(progress({ status: 'done', leg: null, done: 30, totalMs: 96120000 }))),
  }, async (page) => {
    await page.getByRole('heading', { name: '完賽！' }).waitFor();
    await advance(page, 10 * 60000, 5000);
    await setHidden(page, true);
    await setHidden(page, false);
    await advance(page, 5000);
    assert.equal((await asked(page)).length, 1);
  }));

  const FAILURES = { 斷線: () => 'drop', '舊後端 BAD_REQUEST': () => err('BAD_REQUEST'), 看不懂的內容: () => ok({ hello: 1 }), UNAUTHENTICATED: () => err('UNAUTHENTICATED'), 不回應: () => 'hang' };
  for (const [name, failure] of Object.entries(FAILURES)) {
    test(`查詢失敗（${name}）：保留上次畫面、不動登入狀態`, () => {
      let broken = false;
      return real({
        seed: seeded(), clock: RACE_TIME,
        answers: (a) => (a === 'me' ? ok(person({ status: 'pending', role: 'guest' })) : broken ? failure() : ok(progress())),
      }, async (page) => {
        const card = page.locator('#public .public-progress');
        await card.getByRole('heading', { name: '第 12／30 棒進行中' }).waitFor();
        const session = await page.evaluate(() => localStorage.getItem('session'));
        broken = true;
        await advance(page, 76000);
        await advance(page, 30000); // 不回應時靠逾時收掉
        await card.getByText(/暫時連不上/).waitFor();
        assert.equal(await card.getByRole('heading').innerText(), '第 12／30 棒進行中');
        assert.match(await card.innerText(), /隊員二/);
        assert.doesNotMatch(await page.locator('main').innerText(), /還沒起跑|還沒有出發|尚未起跑/);
        assert.equal(await page.evaluate(() => localStorage.getItem('session')), session);
        assert.equal(await page.locator('#relogin').count(), 0);
        const count = (await asked(page)).length;
        broken = false;
        await advance(page, 90000);
        assert.ok((await asked(page)).length > count, '之後繼續再試');
        await card.getByText(/暫時連不上/).waitFor({ state: 'detached' });
      });
    });

    if (name === '不回應') continue;
    test(`第一次就查詢失敗（${name}）：安靜降級`, () => real({
      clock: RACE_TIME, answers: raceAnswers(failure),
    }, async (page) => {
      await page.getByText('進度暫時看不到，稍後會自動再試。').waitFor();
      assert.doesNotMatch(await page.locator('main').innerText(), /還沒起跑|還沒有出發|尚未起跑|BAD_REQUEST|錯誤/);
      assert.equal(await page.locator('dialog, .toast').count(), 0);
    }));
  }

  test('第一次查詢不回應：逾時後改說暫時看不到', () => real({ clock: RACE_TIME, answers: raceAnswers(() => 'hang') }, async (page) => {
    await page.waitForFunction(() => window.__asked.length === 1, null, { polling: 50 });
    await advance(page, 60000);
    await page.getByText('進度暫時看不到，稍後會自動再試。').waitFor();
  }));
});

// ── 選單不閃 ──
describe('載入中不閃出錯的選單', () => {
  const EMPTY = '[]';
  const ONLY_HOME = JSON.stringify(['首頁']);
  const onlyEver = async (page, final, label) => {
    const seen = await page.evaluate(() => window.__navs);
    const bad = seen.filter((s) => ![EMPTY, ONLY_HOME, JSON.stringify(final)].includes(s));
    assert.deepEqual(bad, [], `${label} 出現過的選單：${seen.join(' ')}`);
    assert.equal(seen[seen.length - 1], JSON.stringify(final), label);
  };
  for (const role of ROLES) {
    test(`示範模式 ${role}：各頁`, () => using({ init: { fn: probe, arg: {} } }, async (page) => {
      for (const name of ['index', 'info', 'route', 'prep', 'relay']) {
        await visit(page, `${name}.html?mock=1&role=${role}`);
        await onlyEver(page, navOf(role), `${role} ${name}`);
      }
    }));
  }
  const slow = (me) => async (a) => {
    if (a !== 'me') return err('BAD_REQUEST');
    await new Promise((r) => setTimeout(r, 700));
    return ok(me);
  };
  for (const role of ['member', 'admin']) {
    test(`正式模式：第一次在這台裝置確認身分的 ${role}，等後端時只有首頁`, () => real({
      seed: seeded(), url: 'info.html', answers: slow(person({ role })),
    }, async (page) => {
      await page.locator('.site-header nav a', { hasText: '須知' }).waitFor({ state: 'attached' });
      await onlyEver(page, navOf(role), role);
    }));
  }
  test('正式模式：沒登入一開始就是外人選單', () => real({ url: 'info.html', answers: () => err('BAD_REQUEST') }, async (page, { requests }) => {
    await page.waitForLoadState('networkidle');
    await onlyEver(page, VISITOR_NAV, '沒登入');
    assert.equal(requests.filter((r) => r.action === 'me').length, 0);
  }));
  const cache = () => ({ meCache: JSON.stringify({ at: Date.now(), me: { email: EMAIL, nickname: '某某', role: 'member' } }) });
  for (const [name, seed] of [['有登入憑證、沒網路', () => seeded(cache())], ['登入過期', cache]]) {
    test(`隊員用快取身分仍是隊員選單（${name}）`, () => real({ seed: seed(), url: 'index.html', answers: () => 'drop' }, async (page) => {
      await page.waitForLoadState('networkidle');
      for (const file of ['index', 'info', 'route', 'prep']) {
        await page.goto(`${site.origin}/docs/${file}.html`);
        await page.locator('.site-header nav a', { hasText: '須知' }).waitFor({ state: 'attached' });
        await page.waitForLoadState('networkidle');
        await onlyEver(page, MEMBER_NAV, `${name} ${file}`);
      }
    }));
  }
});

// ── 清快取 ──
describe('本機的隊內快取', () => {
  const PRIVATE = ['legsCache', 'trackCache', 'meCache'];
  const queueKey = 'relayQueue:pending-1';
  const device = () => seeded({
    meCache: JSON.stringify({ at: Date.now(), me: { email: EMAIL, nickname: '某某', role: 'member' } }),
    legsCache: JSON.stringify({ for: EMAIL, data: { legs: [] } }),
    trackCache: JSON.stringify({ for: EMAIL, at: Date.now(), data: { log: [] } }),
    [queueKey]: JSON.stringify({ email: EMAIL, createdAt: 1, sequence: 1, event: { eventId: 'pending-1', run: 'r1', kind: 'handoff', count: 0 } }),
  });
  const kept = (page) => page.evaluate((keys) => keys.filter((k) => localStorage.getItem(k) !== null), [...PRIVATE, queueKey]);
  for (const [name, me] of [['guest', { role: 'guest', status: 'approved' }], ['待核准', { role: 'guest', status: 'pending' }], ['已撤銷', { role: 'member', status: 'revoked' }]]) {
    for (const file of ['index', 'info', 'route', 'prep']) {
      test(`後端確認為${name}（${file}）：清掉棒次、進度、身分快取，待送的打卡保留`, () => real({
        seed: device(), url: `${file}.html`, answers: (a) => (a === 'me' ? ok(person(me)) : a === 'publicProgress' ? ok(progress()) : err('FORBIDDEN')),
      }, async (page) => {
        await page.waitForFunction(() => localStorage.getItem('meCache') === null);
        await page.waitForLoadState('networkidle');
        assert.deepEqual(await kept(page), [queueKey]);
        await page.locator('.site-header nav a', { hasText: '賽事' }).waitFor({ state: 'attached' });
        assert.deepEqual(await navTexts(page), VISITOR_NAV);
      }));
    }
  }
  for (const [name, answer] of [['離線', () => 'drop'], ['後端暫時錯誤', () => err('INTERNAL')]]) {
    test(`${name}不清快取`, () => real({ seed: device(), url: 'info.html', answers: answer }, async (page, { requests }) => {
      await page.waitForLoadState('networkidle');
      assert.ok(requests.some((r) => r.action === 'me'));
      assert.deepEqual(await kept(page), [...PRIVATE, queueKey]);
    }));
  }
});

// ── 須知／賽事 ──
const TOPICS = ['stay', 'order', 'rhythm', 'supply', 'meals', 'wash', 'night', 'teamwork'];
const inView = (page, id) => page.waitForFunction((name) => {
  const el = document.getElementById(name);
  const r = el.getBoundingClientRect();
  return el.checkVisibility() && r.top >= -1 && r.top < innerHeight - 40;
}, id);
const openState = (page, id) => page.evaluate((name) => {
  const chain = [];
  for (let el = document.getElementById(name).closest('details'); el; el = el.parentElement.closest('details')) chain.push(el.open);
  return chain.every(Boolean);
}, id);

describe('須知與賽事（info.html）', () => {
  test('比賽期間預設只開「比賽中」；三區各有標題，每塊標來源', () => using({}, async (page) => {
    await visit(page, 'info.html?mock=1&role=member&phase=race');
    assert.deepEqual(await page.locator('details.zone > summary h2').allTextContents(), ['比賽中', '出發前', '大會資料']);
    assert.deepEqual(await page.locator('details.zone').evaluateAll((l) => l.map((d) => [d.id, d.open])), [['race', true], ['before', false], ['event', false]]);
    const tags = await page.locator('details.topic > summary, #event section.card h3').evaluateAll((l) => l.map((el) => [el.textContent.trim(), [...el.querySelectorAll('.tag')].map((t) => t.textContent.trim())]));
    assert.ok(tags.length >= 14);
    for (const [name, list] of tags) {
      assert.equal(list.length, 1, name);
      assert.ok(['大會規定', '過來人經驗'].includes(list[0]), `${name}：${list}`);
    }
  }));
  for (const width of [390, 1280]) {
    test(`帶錨點開對區並捲到位（${width}）`, () => using({ viewport: VIEWPORTS[width] }, async (page) => {
      await visit(page, 'index.html?mock=1&role=member&phase=race');
      for (const id of [...TOPICS, 'race', 'before', 'event', 'goods', 'rules']) {
        await visit(page, `info.html?mock=1&phase=race#${id}`);
        await inView(page, id);
        assert.equal(await openState(page, id), true, id);
      }
      // 已在頁面上時點錨點
      await page.locator('nav.jump a[href="#before"]').click();
      await inView(page, 'before');
      assert.equal(await page.locator('#before').evaluate((d) => d.open), true);
    }));
  }
  test('外人只看得到大會資料；大會資料的錨點照樣可用', () => using({}, async (page) => {
    await visit(page, 'info.html?mock=1&role=none&phase=race#goods');
    await inView(page, 'goods');
    assert.equal(await page.locator('h1').innerText(), '賽事');
    assert.equal(await page.locator('#night').isVisible(), false);
    assert.doesNotMatch(await page.locator('main').innerText(), /跑者補給|團隊默契|棒次怎麼排/);
  }));
  test('沒有 JavaScript 內容也看得到', () => using({ javaScriptEnabled: false }, async (page) => {
    await page.goto(`${site.origin}/docs/info.html`);
    for (const id of [...TOPICS, 'rules', 'goods']) assert.equal(await page.locator(`#${id}`).isVisible(), true, id);
    const text = await page.locator('main').innerText();
    assert.match(text, /拍拍尺/);
    assert.match(text, /住宿和租車最搶手/);
    assert.match(text, /大會郵寄物資/);
  }));
  test('經驗談只有 info.html 一份', () => {
    for (const id of TOPICS) assert.equal(DOC('info.html').split(`id="${id}"`).length, 2, id);
    for (const sentence of ['住宿和租車最搶手', '下去跑之前先跟同車隊友講好', '半夜可以陪跑', '10 個人相處兩天']) {
      const where = fs.readdirSync(path.join(ROOT, 'docs'), { recursive: true }).filter((f) => /\.(html|js)$/.test(f) && DOC(f).includes(sentence));
      assert.deepEqual(where, ['info.html'], sentence);
    }
  });
});

// ── 準備頁 ──
// 上一版（改版前）prep.html 的全部勾選鍵：勾選狀態靠它們保留，一個都不能改
const KEYS = ('p-id p-nhi p-vest p-head p-tail p-bottle p-phone p-power p-towel p-clothes p-snack a-lamp a-vest a-torch a-sticker a-nav a-phone a-power a-radio a-charger a-spray a-wipes a-cooler a-glow '
  + 'b-lamp b-vest b-torch b-sticker b-nav b-phone b-power b-radio b-charger b-spray b-wipes b-cooler b-glow t-stay t-car t-meet t-hill t-brief t-food '
  + 'r-a-line r-a-clock r-a-cross r-a-late r-a-sub r-a-offline r-a-undo r-b-line r-b-clock r-b-cross r-b-late r-b-sub r-b-offline r-b-undo d-swap d-address d-gather d-vote').split(' ');

describe('準備頁（prep.html）', () => {
  test('勾選鍵和上一版完全相同', () => {
    assert.deepEqual([...DOC('prep.html').matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]).sort(), [...KEYS].sort());
  });
  test('以前勾過的仍是勾著；以外人身分路過不會清掉', () => {
    const saved = ['p-id', 'p-vest', 'r-a-cross'];
    return using({ init: { fn: (list) => { if (!localStorage.getItem('songde-prep-checks')) localStorage.setItem('songde-prep-checks', JSON.stringify(list)); }, arg: saved } }, async (page) => {
      const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('songde-prep-checks')));
      await visit(page, 'prep.html?mock=1&role=none');
      assert.deepEqual(await stored(), saved);
      // 換成隊員（同一台裝置）
      await page.evaluate(() => sessionStorage.setItem('mockRole', 'member'));
      await visit(page, 'prep.html?mock=1');
      await page.locator('body[data-prep="team"]').waitFor();
      assert.equal(await page.locator('input[data-key="p-id"]').isChecked(), true);
      assert.equal(await page.locator('input[data-key="p-vest"]').isChecked(), true);
      assert.equal(await page.locator('input[data-key="p-nhi"]').isChecked(), false);
      await page.locator('input[data-key="p-nhi"]').check();
      assert.deepEqual((await stored()).filter((k) => k.startsWith('p-')), ['p-id', 'p-nhi', 'p-vest']);
    });
  });
  // #kb 是上一版的經驗談整段；其餘是各篇的 id，現在在 info.html
  for (const id of ['kb', ...TOPICS]) {
    test(`舊錨點 prep.html#${id} 帶到新位置`, () => using({}, async (page) => {
      await visit(page, 'index.html?mock=1&role=member&phase=race');
      await page.goto(`${site.origin}/docs/prep.html?mock=1&phase=race#${id}`);
      await page.waitForURL((url) => url.pathname.endsWith('/info.html'));
      if (id === 'kb') {
        await page.waitForFunction(() => document.querySelector('#race')?.open && document.querySelector('#race').getBoundingClientRect().top < innerHeight - 40);
      } else {
        await inView(page, id);
        assert.equal(await openState(page, id), true);
      }
    }));
  }
  test('本頁原有的錨點仍有效', () => using({}, async (page) => {
    await visit(page, 'index.html?mock=1&role=member');
    for (const id of ['personal', 'car-a', 'car-b', 'todo', 'rehearse', 'dates']) {
      await visit(page, `prep.html?mock=1#${id}`);
      await inView(page, id);
    }
  }));
});

// ── 其他 ──
describe('管理頁與隱私權政策', () => {
  test('試算表舊的 guest 列仍顯示，可改成隊員', () => using({}, async (page) => {
    await visit(page, 'admin.html?mock=1&role=admin');
    const row = page.locator('li[data-email="friend1@example.com"]');
    await row.waitFor();
    const role = row.getByLabel('身分');
    assert.equal(await role.inputValue(), 'guest');
    await role.selectOption('member');
    await row.getByRole('button', { name: '儲存' }).click();
    await page.getByText('已儲存。').first().waitFor();
    await page.waitForFunction(() => document.querySelector('li[data-email="friend1@example.com"] select')?.value === 'member');
    assert.equal(await row.locator('option[value="guest"]').count(), 0);
    // 一般人沒有「非隊員」可選，待核准也不能核准成非隊員
    assert.equal(await page.locator('li[data-email="runner1@example.com"] option[value="guest"]').count(), 0);
    assert.deepEqual(await page.locator('li[data-email="newbie1@example.com"] button').allTextContents(), ['核准為隊員', '拒絕']);
  }));
  test('隱私權政策寫明公開哪些項目、賽後仍看得到', () => {
    // 含「公開」的那些段落或項目
    const said = [...DOC('privacy.html').matchAll(/<(li|p)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]).filter((t) => t.includes('公開')).join('\n');
    for (const item of [/暱稱/, /棒次/, /完成棒數/, /起跑/, /最後(一次)?交棒/, /總時間/, /賽後/]) assert.match(said, item);
  });
});

// ── 身分與進度的交界 ──
describe('身分更正、等待身分、跨過起跑、回到分頁', () => {
  test('本機紀錄是外人、後端回已核准隊員：首頁只有隊員內容，也不再查公開進度', () => real({
    seed: seeded({ audience: 'visitor' }), clock: RACE_TIME, answers: async (a) => {
      if (a === 'publicProgress') return ok(progress());
      if (a !== 'me') return err('BAD_REQUEST');
      await new Promise((r) => setTimeout(r, 600));
      return ok(person());
    },
  }, async (page) => {
    await page.locator('#login .today').waitFor();
    await page.locator('.site-header nav a', { hasText: '須知' }).waitFor({ state: 'attached' });
    await page.waitForTimeout(200);
    assert.deepEqual(await navTexts(page), MEMBER_NAV);
    assert.equal(await page.locator('#public .card:visible').count(), 0, '外人進度卡要收掉');
    assert.equal(await page.locator('#login .login-card').count(), 0);
    const count = (await asked(page)).length;
    await advance(page, 4 * 60000, 5000);
    await setHidden(page, true);
    await setHidden(page, false);
    await advance(page, 2000);
    assert.equal((await asked(page)).length, count, '確認是隊員之後不再送 publicProgress');
    assert.equal(await page.locator('#public .card:visible').count(), 0);
  }));

  for (const file of ['index', 'info']) {
    test(`有登入憑證、沒有身分紀錄、me 很慢（${file}）：顯示「確認身分中」，約 20 秒內不當外人`, () => {
      let release;
      const held = new Promise((r) => { release = r; });
      return real({
        seed: seeded(), clock: RACE_TIME, url: `${file}.html`,
        answers: async (a) => {
          if (a === 'publicProgress') return ok(progress());
          if (a !== 'me') return err('BAD_REQUEST');
          await held;
          return ok(person());
        },
      }, async (page) => {
        for (const seconds of [2, 6, 11]) { // 累計 2、8、19 秒
          await advance(page, seconds * 1000);
          assert.deepEqual(await page.locator('.site-header nav li').allTextContents(), ['首頁', '確認身分中…']);
          if (file === 'index') assert.match(await page.locator('#login').innerText(), /確認身分中…/);
          assert.equal(await page.locator('#login .login-card').count(), 0);
        }
        release();
        await page.locator('.site-header nav a', { hasText: '須知' }).waitFor({ state: 'attached' });
        assert.deepEqual(await navTexts(page), MEMBER_NAV);
        assert.doesNotMatch(await page.locator('body').innerText(), /確認身分中/);
        const seen = await page.evaluate(() => window.__navs);
        assert.ok(!seen.includes(JSON.stringify(VISITOR_NAV)), `出現過外人選單：${seen.join(' ')}`);
      });
    });
  }

  test('開著頁面跨過起跑時間：橫幅「準備起跑」、卡片「還沒有出發紀錄」同時換、只換一次', () => {
    let status = { status: 'before', leg: null, done: 0, runner: '' };
    return real({ clock: '2027-04-10T05:58:00+08:00', answers: raceAnswers(() => ok(progress(status))) }, async (page) => {
      await page.locator('#public .card:visible').first().waitFor();
      await settled(page, 1);
      await page.evaluate(() => {
        const read = () => {
          const banner = document.querySelector('#countdown .count-done')?.textContent ?? '倒數中';
          const card = [...document.querySelectorAll('#public .card')].find((c) => !c.hidden)?.querySelector('h2').textContent;
          return `${banner}｜${card}`;
        };
        window.__states = [read()];
        new MutationObserver(() => {
          const now = read();
          if (window.__states[window.__states.length - 1] !== now) window.__states.push(now);
        }).observe(document.querySelector('main'), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
      });
      await advance(page, 5 * 60000); // 跨過起跑時間，期間又查了好幾次
      assert.deepEqual(await page.evaluate(() => window.__states), ['倒數中｜比賽時間', '準備起跑｜還沒有出發紀錄']);
      status = {};
      await advance(page, 80000);
      await page.getByRole('heading', { name: '第 12／30 棒進行中' }).waitFor();
      assert.match(await page.locator('#countdown').innerText(), /進行中/);
    });
  });

  test('回到分頁時，距上次查詢不到 60 秒不查', () => real({ clock: RACE_TIME, answers: raceAnswers(() => ok(progress())) }, async (page) => {
    await settled(page, 1);
    for (let i = 0; i < 5; i += 1) {
      await advance(page, 8000);
      await setHidden(page, true);
      await setHidden(page, false);
      await page.waitForTimeout(30);
    }
    assert.equal((await asked(page)).length, 1, '40 秒內切換 5 次');
    await advance(page, 40000); // 80 秒：定時查詢照常
    const times = await asked(page);
    assert.equal(times.length, 2, '之後仍會定時查');
    assert.ok(times[1] - times[0] >= 60000 && times[1] - times[0] <= 76000, `間隔 ${times[1] - times[0]}`);
  }));

  test('登入過期、沒有棒次快取的隊員：登入框在最上面並寫明已過期', () => real({
    seed: {
      session: JSON.stringify({ token, expiresAt: iso(Date.parse('2020-01-01T00:00:00Z')) }), audience: 'member',
      meCache: JSON.stringify({ at: Date.now(), me: { email: EMAIL, nickname: '某某', role: 'member' } }),
    },
    answers: (a) => (a === 'publicProgress' ? ok(progress()) : err('UNAUTHENTICATED')),
  }, async (page) => {
    await page.locator('#login').getByText(/過期/).waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.evaluate(() => document.querySelector('main > .hero').nextElementSibling?.id), 'login', '橫幅下面第一個就是登入框');
    assert.equal(await page.locator('#login .login').count(), 1, '有登入按鈕');
  }));
});

describe('身分確認的上限、過期與登出', () => {
  test('me 一直沒回應：滿 20 秒才當外人', () => real({
    seed: seeded(), clock: RACE_TIME, url: 'info.html', answers: (a) => (a === 'me' ? 'hang' : err('BAD_REQUEST')),
  }, async (page) => {
    const items = () => page.locator('.site-header nav li').allTextContents();
    await page.locator('.nav-wait').waitFor({ state: 'attached' });
    await advance(page, 19000);
    assert.deepEqual(await items(), ['首頁', '確認身分中…'], '19 秒');
    await advance(page, 2000);
    assert.deepEqual(await items(), VISITOR_NAV, '超過 20 秒');
  }));

  test('已有身分紀錄：登入區寫「確認登入狀態中…」', () => real({
    seed: seeded({ audience: 'member' }), clock: RACE_TIME, answers: (a) => (a === 'publicProgress' ? ok(progress()) : 'hang'),
  }, async (page) => {
    await page.locator('#login').getByText('確認登入狀態中…').waitFor();
    assert.deepEqual(await navTexts(page), MEMBER_NAV);
    assert.doesNotMatch(await page.locator('body').innerText(), /確認身分中/);
  }));

  test('隊員自己登出：回到外人畫面，「隊員登入」在最下面', () => real({
    seed: seeded(), answers: (a) => (a === 'me' ? ok(person()) : a === 'publicProgress' ? ok(progress()) : err('INTERNAL')),
  }, async (page) => {
    await page.getByRole('button', { name: '登出' }).first().click();
    await page.locator('main > #login:last-child .login-card').waitFor();
    assert.equal(await page.locator('#h-login').innerText(), '隊員登入');
    assert.deepEqual(await navTexts(page), VISITOR_NAV);
    assert.equal(await page.evaluate(() => ['session', 'meCache', 'audience'].filter((k) => localStorage.getItem(k) !== null).length), 0);
  }));
});

describe('準備頁的捷徑', () => {
  test('390 寬：出發前／夜間／補給在任何捲動位置都不被「問小幫手」蓋住', () => using({}, async (page) => {
    await visit(page, 'prep.html?mock=1&role=member');
    await page.locator('body[data-prep="team"]').waitFor();
    await page.locator('#chat-open').waitFor();
    assert.deepEqual(await page.locator('#kb a').evaluateAll((l) => l.map((a) => [a.textContent, a.getAttribute('href')])),
      [['出發前', './info.html#before'], ['夜間', './info.html#night'], ['補給', './info.html#supply']]);
    const covered = await page.evaluate(() => {
      const bad = [];
      const max = document.documentElement.scrollHeight - innerHeight;
      for (let y = 0; y <= max + 8; y += 8) {
        window.scrollTo(0, Math.min(y, max));
        const chat = document.querySelector('#chat-open').getBoundingClientRect();
        for (const a of document.querySelectorAll('#kb a')) {
          const r = a.getBoundingClientRect();
          if (r.left < chat.right && r.right > chat.left && r.top < chat.bottom && r.bottom > chat.top) bad.push(`${a.textContent}@${y}`);
        }
      }
      return bad;
    });
    assert.deepEqual(covered, []);
  }));
});

// ?phase=race|after 加 &demo=live 才有假打卡
describe('示範用的打卡紀錄（demo=live）', () => {
  const open = (query, run) => using({}, async (page) => {
    await visit(page, `relay.html?mock=1&role=member${query}`);
    await page.locator('.track').waitFor();
    await run(page);
  });
  const handoffs = (page) => page.evaluate(async () => (await (await import('./js/api.js')).api('getTrack')).handoffs.length);
  test('phase=race&demo=live：第 12 棒進行中', () => open('&phase=race&demo=live', async (page) => {
    await page.locator('.track').getByRole('heading', { name: /^第 12 棒/ }).waitFor();
    assert.equal(await handoffs(page), 12);
  }));
  test('phase=after&demo=live：已完賽', () => open('&phase=after&demo=live', async (page) => {
    assert.equal(await handoffs(page), 31);
  }));
  for (const [name, query] of [['沒加 demo', '&phase=race'], ['沒帶 phase', '&demo=live'], ['phase=before', '&phase=before&demo=live']]) {
    test(`${name}：一開始沒有打卡`, () => open(query, async (page) => {
      await page.locator('.track').getByText('尚未起跑').waitFor();
      assert.equal(await handoffs(page), 0);
    }));
  }
  test('practice=1 不受影響', () => open('&phase=race&demo=live&practice=1', async (page) => {
    await page.locator('.practice').waitFor();
    await page.locator('.track').getByText('尚未起跑').waitFor();
    await page.getByRole('button', { name: '第 1 棒出發', exact: true }).click();
    await page.locator('.track').getByRole('heading', { name: /^第 1 棒・/ }).waitFor();
    assert.equal(await handoffs(page), 0, '預演不寫入，正式紀錄仍是空的');
  }));
});

describe('時鐘往回調與身分確認不了', () => {
  test('手機時鐘往回調 1 小時再切換分頁：進度仍照常查', () => real({ clock: RACE_TIME, answers: raceAnswers(() => ok(progress())) }, async (page) => {
    await settled(page, 1);
    await advance(page, 10000);
    await page.clock.setSystemTime(new Date(Date.parse(RACE_TIME) - HOUR));
    await setHidden(page, true);
    await setHidden(page, false);
    await page.waitForTimeout(50);
    await advance(page, 80000);
    const first = (await asked(page)).length;
    assert.ok(first >= 2, `調回時鐘後 80 秒內沒有再查（共 ${first} 次）`);
    await advance(page, 160000);
    assert.ok((await asked(page)).length >= first + 2, '之後照常定時查');
  }));

  const STUCK = '暫時確認不了身分';
  /** 頁面上外人進度卡出現過沒有（從呼叫時起算）。 */
  const watchPublic = (page) => page.evaluate(() => {
    window.__publicShown = 0;
    const look = () => { if ([...document.querySelectorAll('#public .card')].some((c) => c.checkVisibility())) window.__publicShown += 1; };
    new MutationObserver(look).observe(document.querySelector('main'), { childList: true, subtree: true, attributes: true });
  });
  const becomesMember = async (page) => {
    await page.locator('#login .today').waitFor();
    await page.locator('.site-header nav a', { hasText: '須知' }).waitFor({ state: 'attached' });
    assert.deepEqual(await navTexts(page), MEMBER_NAV);
    assert.equal(await page.getByText(STUCK).count(), 0);
    assert.equal(await page.locator('#public .card:visible, #login .login-card').count(), 0);
    await watchPublic(page);
    const count = (await asked(page)).length;
    await advance(page, 3 * 60000, 5000);
    await setHidden(page, true);
    await setHidden(page, false);
    await advance(page, 2000);
    assert.equal(await page.evaluate(() => window.__publicShown), 0, '不再出現外人卡');
    assert.equal((await asked(page)).length, count, '不再查公開進度');
  };
  const waitStuck = async (page) => {
    await page.locator('.nav-wait').waitFor({ state: 'attached' });
    await advance(page, 19000);
    assert.equal(await page.getByText(STUCK).count(), 0, '19 秒還在等');
    await advance(page, 2000);
    await page.getByText(STUCK).first().waitFor();
    assert.equal(await page.getByRole('button', { name: '重試' }).isVisible(), true);
    assert.equal(await page.locator('.track, .today').count(), 0);
  };

  test('me 滿 20 秒沒回應後才回來：換成隊員畫面，不再出現外人卡', () => {
    let release;
    const held = new Promise((r) => { release = r; });
    return real({
      seed: seeded(), clock: RACE_TIME, answers: async (a) => {
        if (a === 'publicProgress') return ok(progress());
        if (a !== 'me') return err('BAD_REQUEST');
        await held;
        return ok(person());
      },
    }, async (page) => {
      await waitStuck(page);
      await advance(page, 5000);
      release();
      await becomesMember(page);
    });
  });

  test('me 沒回應、按「重試」成功：換成隊員畫面，不再出現外人卡', () => {
    let mes = 0;
    let retried = false;
    return real({
      seed: seeded(), clock: RACE_TIME, answers: (a) => {
        if (a === 'publicProgress') return ok(progress());
        if (a !== 'me') return err('BAD_REQUEST');
        mes += 1;
        return retried ? ok(person()) : 'hang';
      },
    }, async (page) => {
      await waitStuck(page);
      const before = mes;
      retried = true;
      await page.getByRole('button', { name: '重試' }).click();
      await becomesMember(page);
      assert.ok(mes > before, '重試有再問一次身分');
    });
  });
});
