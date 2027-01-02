'use strict';
// 舊 iPhone（iOS 15.0–15.3）：開頁前拿掉這些系統沒有的 API，棒次功能要照常，畫面文字和新手機一樣。
// 同一套操作跑兩次（有／沒有這些 API）再比對；跨裝置的部分接真的後端程式 + 假 Google 服務。
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createBackend, ADMIN } = require('../helpers/fake-google');
const { startStatic, startShim, routeContext, chromium, ROOT } = require('../helpers/web');

/** 在頁面任何程式執行前刪掉 iOS 15.4 以後才有的 API。 */
function removeModernApis() {
  const lists = [Array.prototype, Object.getPrototypeOf(Int8Array.prototype)];
  for (const proto of lists) for (const k of ['at', 'findLast', 'findLastIndex', 'toSorted', 'toReversed', 'toSpliced', 'with']) delete proto[k];
  delete String.prototype.at;
  delete Object.hasOwn;
  delete Object.groupBy;
  delete Map.groupBy;
  delete Promise.withResolvers;
  delete window.structuredClone;
  delete Crypto.prototype.randomUUID;
  delete AbortSignal.timeout;
  delete HTMLFormElement.prototype.requestSubmit; // iOS 16
}

let site; let browser;
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });

/** 一支手機：old 時拿掉新 API。errors 收集頁面的未捕捉錯誤與 console.error。 */
async function phone({ old, shim, backend, who, errors = [] }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', timezoneId: 'Asia/Taipei' });
  await routeContext(context, { shim, backend, staticOrigin: site.origin, external: [] });
  if (old) await context.addInitScript(removeModernApis);
  if (who) await context.addInitScript((w) => localStorage.setItem('__who', w), JSON.stringify(who));
  const open = async (url, { page } = {}) => {
    if (!page) {
      page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(`${url}: ${m.text()}`); });
      page.on('dialog', (d) => d.accept());
    }
    await page.goto(`${site.origin}/docs/${url}`);
    if (who) {
      const button = page.getByText('FAKE-GOOGLE-LOGIN');
      const logout = page.getByRole('button', { name: '登出' }).first();
      await button.or(logout).first().waitFor();
      if (await button.isVisible()) await button.click();
      await logout.waitFor();
    }
    return page;
  };
  return { context, open, errors, close: () => context.close() };
}

/** 時刻、日期、倒數秒數每次跑都不同，比對前換成代號。 */
const normalize = (text) => text
  .replace(/\d\d:\d\d(:\d\d)?/g, 'HH:MM').replace(/\d{1,4}[/-]\d\d([/-]\d\d)?/g, 'DATE')
  .replace(/（\d+）/g, '（n）').replace(/(\d+ 天 )?(\d+ 小時 )?\d+ (分|秒)(鐘)?(?!\/)/g, 'SPAN')
  .replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();

/** 畫面不再變動後的文字（含表單欄位目前的值）。 */
async function snapshot(page, selector = 'main') {
  await page.waitForLoadState('networkidle');
  let last = null;
  for (let i = 0; i < 30; i += 1) {
    const now = await page.locator(selector).first().evaluate((root) => {
      const fields = [...root.querySelectorAll('input, select, textarea')]
        .map((e) => (e.type === 'checkbox' ? String(e.checked) : e.value));
      return `${root.innerText}\n[欄位] ${fields.join('｜')}`;
    });
    if (now === last) return normalize(now);
    last = now;
    await page.waitForTimeout(150);
  }
  return normalize(last);
}

/** 新舊手機各跑一次同一套操作；舊手機不可有任何錯誤，各步驟的畫面文字要相同。 */
async function compare(scenario) {
  const run = async (old) => {
    const seen = [];
    const errors = [];
    const phones = [];
    const make = async (options) => { const p = await phone({ old, errors, ...options }); phones.push(p); return p; };
    try {
      await scenario({ make, record: async (label, page, selector) => seen.push([label, await snapshot(page, selector)]) });
    } catch (error) {
      error.message = `${old ? '舊 iOS' : '新手機'}：${error.message}\n頁面錯誤：${errors.join('\n') || '無'}\n已完成：${seen.map(([l]) => l).join('、')}`;
      throw error;
    } finally { await Promise.all(phones.map((p) => p.close())); }
    assert.deepEqual(errors, [], `${old ? '舊 iOS' : '新手機'}的頁面錯誤`);
    return seen;
  };
  const [modern, old] = await Promise.all([run(false), run(true)]);
  assert.deepEqual(old.map(([l]) => l), modern.map(([l]) => l));
  modern.forEach(([label, text], i) => assert.equal(old[i][1], text, `「${label}」舊 iOS 的畫面和新手機不同`));
}

const card = (page) => page.locator('.track');
const heading = (page, n) => card(page).getByRole('heading', { name: new RegExp(`^第 ${n} 棒・`) }).waitFor();
const myLegs = async (page) => {
  await page.locator('#login .my-legs li').first().waitFor();
  assert.doesNotMatch(await page.locator('#login').innerText(), /暫時無法載入棒次/);
};
async function until(check, label) {
  const end = Date.now() + 8000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `等待逾時：${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** 一套獨立的後端：隊長 + 三名隊員各有棒位；起跑時間固定在明天。 */
async function team() {
  const backend = createBackend();
  const shim = await startShim(backend);
  backend.setSetting('allowedOrigins', site.origin);
  const api = (email, action, params = {}) => {
    const r = backend.call(action, email === ADMIN ? backend.admin() : backend.token(email), params);
    assert.ok(r.ok, `${action}: ${JSON.stringify(r.error)}`);
    return r.data;
  };
  backend.admin();
  api(ADMIN, 'me');
  api(ADMIN, 'setUser', { email: ADMIN, status: 'approved', role: 'admin', nickname: '隊長' });
  [1, 2, 3].forEach((i) => backend.user(`r${i}@example.com`, 'member', { nickname: `隊員${'一二三'[i - 1]}` }));
  api(ADMIN, 'saveLegs', {
    version: api(ADMIN, 'getLegs').version, startTime: new Date(Date.now() + 8 * 3600e3).toISOString(),
    slots: [{ slot: 'A', runner: '隊員一' }, { slot: 'B', runner: '隊員二' }, { slot: 'C', runner: '隊員三' }],
  });
  const member = (i) => ({ shim, backend, who: { email: `r${i}@example.com`, name: `R${i}` } });
  const admin = { shim, backend, who: { email: ADMIN, name: 'Boss' } };
  const log = () => api(ADMIN, 'getTrack').handoffs;
  /** 清掉紀錄後補滿 31 次交接（已完賽）。 */
  const finish = () => {
    api(ADMIN, 'resetTrack', { confirm: '清除' });
    const { run } = api(ADMIN, 'getTrack');
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    for (let count = 0; count <= 30; count += 1) {
      api('r1@example.com', 'checkIn', { eventId: `f${count}`, run, kind: 'handoff', count, at: ago((31 - count) * 40), deviceAt: ago(0), sentAt: ago(0) });
    }
  };
  return { api, member, admin, log, finish, close: () => shim.close() };
}

describe('舊 iOS 15.0–15.3', { concurrency: true }, () => {
  test('模擬本身有效：舊手機確實沒有那些 API', async () => {
    const p = await phone({ old: true });
    try {
      const page = await p.open('privacy.html');
      assert.deepEqual(await page.evaluate(() => [typeof [].at, typeof ''.at, typeof Object.hasOwn, typeof window.structuredClone,
        typeof [].findLast, typeof [].findLastIndex, typeof crypto.randomUUID]), Array(7).fill('undefined'));
    } finally { await p.close(); }
  });

  test('首頁與棒次頁：賽前、出發、復原、交棒、離線補送、已完賽，畫面和新手機相同', async () => {
    await compare(async ({ make, record }) => {
      const t = await team();
      try {
        const one = await make(t.member(1));
        const relay = await one.open('relay.html');
        await card(relay).getByText('尚未起跑').waitFor();
        await record('賽前棒次頁', relay);
        const home = await one.open('index.html');
        await myLegs(home);
        await record('賽前首頁', home, '#login');
        await home.reload(); // 有上次資料時走另一條顯示路徑
        await myLegs(home);
        await record('首頁重新整理', home, '#login');

        await card(relay).getByRole('button', { name: '第 1 棒出發', exact: true }).click();
        await heading(relay, 1);
        await card(relay).locator('.track-undo').waitFor();
        await until(() => t.log().length === 1, '出發');
        await record('出發後（可復原）', relay);
        await card(relay).locator('.track-undo').click();
        await card(relay).getByText('尚未起跑').waitFor();
        await until(() => t.log().length === 0, '復原');
        await record('復原後', relay);
        await card(relay).getByRole('button', { name: '第 1 棒出發', exact: true }).click();
        await until(() => t.log().length === 1, '重新出發');
        await relay.reload(); // 30 秒內重新開頁仍可復原
        await card(relay).locator('.track-undo').waitFor();
        await record('重新開頁後仍可復原', relay);

        const two = await make(t.member(2));
        const second = await two.open('relay.html');
        await card(second).getByRole('button', { name: /^確認交棒（第 1 棒 → 隊員二）$/ }).click();
        await heading(second, 2);
        await until(() => t.log().length === 2, '交棒');
        await record('進行中（剛交棒）', second);
        const running = await two.open('index.html');
        await myLegs(running);
        await record('進行中首頁', running, '#login');

        const three = await make(t.member(3));
        const offline = await three.open('relay.html');
        await heading(offline, 2);
        await record('進行中（其他隊員）', offline);
        await three.context.setOffline(true);
        await card(offline).getByRole('button', { name: /^確認交棒（第 2 棒 → 隊員三）$/ }).click();
        await card(offline).getByText(/離線・尚未同步 1 筆/).waitFor();
        await heading(offline, 3);
        assert.equal(t.log().length, 2);
        await record('離線待送', offline, '.track');
        await three.context.setOffline(false);
        await until(() => t.log().length === 3, '離線補送');
        await card(offline).getByText(/^已同步/).waitFor();
        await record('補送完成', offline, '.track');

        t.finish();
        const done = await make(t.member(1));
        const end = await done.open('relay.html');
        await card(end).locator('.track-status').getByText(/完賽|抵達終點/).first().waitFor();
        await record('已完賽棒次頁', end);
        await end.getByRole('tab', { name: 'A 車' }).click();
        await record('已完賽 A 車分頁', end, '#panel-side');
        const endHome = await done.open('index.html');
        await myLegs(endHome);
        await record('已完賽首頁', endHome, '#login');
      } finally { await t.close(); }
    });
  });

  test('隊長的編輯與設定：沒有打卡紀錄、有紀錄、補登與更正', async () => {
    await compare(async ({ make, record }) => {
      const t = await team();
      try {
        const boss = await make(t.admin);
        const page = await boss.open('relay.html');
        await card(page).getByText('尚未起跑').waitFor();
        await page.getByRole('button', { name: '編輯棒次表' }).click();
        await page.locator('.editor').waitFor();
        await record('編輯棒次表（預設值）', page, '.editor');
        await page.getByRole('button', { name: '取消' }).click();
        await page.locator('#tab-settings').click();
        await page.locator('#h-records').waitFor();
        await page.getByText('目前沒有交棒紀錄。').waitFor();
        await record('設定（沒有紀錄）', page, '#panel-side');

        t.finish();
        await page.reload();
        await page.locator('#tab-settings').click();
        const fix = page.locator('details', { hasText: '更正某一次的交接時間' });
        await fix.locator('summary').click();
        assert.equal(await fix.locator('select').inputValue(), '30', '預設選最後一次交接');
        assert.match(await fix.locator('input').inputValue(), /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/, '預設填它的時間');
        await record('設定（有紀錄）', page, '#panel-side');
        // 把第 5 棒交接改到前一次之前：要先警告，再送出
        await fix.locator('select').selectOption('5');
        const local = await fix.locator('input').inputValue();
        await fix.locator('input').fill(`${Number(local.slice(0, 4)) - 1}${local.slice(4)}`);
        await fix.getByRole('button', { name: '更正時間' }).click();
        await page.getByText('已更正交接時間，原紀錄保留在試算表。').waitFor();
        await page.locator('#tab-legs').click();
        await card(page).locator('.conflict').waitFor();
        await record('更正後出現待確認', page, '.track');
      } finally { await t.close(); }
    });
  });

  // 示範模式的後端在瀏覽器裡執行（mock.js），也要能在舊手機跑完這些分支
  test('示範模式：另一車回報、隊長更正、補登、舊格式打卡', async () => {
    await compare(async ({ make, record }) => {
      const boss = await make({});
      const page = await boss.open('relay.html?mock=1&role=admin');
      await card(page).getByText('尚未起跑').waitFor();
      await record('示範賽前', page);
      await page.clock.install();
      await card(page).getByRole('button', { name: '第 1 棒出發', exact: true }).click();
      await heading(page, 1);
      await page.clock.fastForward(31000);
      await card(page).getByRole('button', { name: /^確認交棒（第 1 棒/ }).click();
      await heading(page, 2);
      await page.clock.fastForward(31000);
      await card(page).locator('details', { hasText: '補記延誤' }).locator('summary').click();
      await card(page).getByRole('button', { name: '5 分', exact: true }).click();
      await page.getByText('已記錄延誤 5 分。').waitFor();
      await page.locator('#tab-settings').click();
      await page.getByRole('button', { name: '示範：另一車回報早 3 分鐘' }).click();
      await page.locator('#tab-legs').click();
      await card(page).locator('.conflict').waitFor();
      await record('示範兩車衝突', page, '.track');

      await page.locator('#tab-settings').click();
      const fix = page.locator('details', { hasText: '更正某一次的交接時間' });
      await fix.locator('summary').click();
      await fix.locator('select').selectOption({ index: 1 });
      const local = await fix.locator('input').inputValue();
      await fix.locator('input').fill(`${Number(local.slice(0, 4)) - 1}${local.slice(4)}`);
      await fix.getByRole('button', { name: '更正時間' }).click();
      await page.getByText(/因此沒有採用/).first().waitFor();

      // 舊版前端的打卡格式與補登（直接呼叫示範後端）
      const result = await page.evaluate(async () => {
        const { api } = await import('./js/api.js');
        await api('resetTrack', { confirm: '清除' });
        const { run } = await api('getTrack');
        await api('checkIn', { count: 0, at: new Date(Date.now() - 3600000).toISOString() });
        await api('checkIn', { count: 1 });
        const now = new Date().toISOString();
        await api('checkIn', { eventId: 'late-3', run, kind: 'handoff', count: 3, at: now, deviceAt: now, sentAt: now });
        await api('checkIn', { eventId: 'late-2', run, kind: 'handoff', count: 2, at: now, deviceAt: now, sentAt: now });
        return (await api('getTrack')).handoffs.map((x) => x.count);
      });
      assert.deepEqual(result, [0, 1, 2, 3]);
    });
  });

  test('預演模式：出發、交棒、另一車回報', async () => {
    await compare(async ({ make, record }) => {
      const p = await make({});
      const page = await p.open('relay.html?mock=1&role=member&practice=1');
      await card(page).getByRole('button', { name: '第 1 棒出發', exact: true }).click();
      await heading(page, 1);
      await page.getByRole('button', { name: '另一車回報差 3 分' }).click();
      await card(page).locator('.conflict').waitFor();
      // 時鐘在走，只比衝突框，不比整張卡
      await record('預演兩車衝突', page, '.track .conflict');
    });
  });

  for (const role of ['admin', 'member']) {
    test(`示範模式首頁：${role} 的登入區`, async () => {
      await compare(async ({ make, record }) => {
        const p = await make({});
        const page = await p.open(`index.html?mock=1&role=${role}`);
        await page.locator('#login .track-status .track-now').filter({ hasNotText: '進度載入中' }).waitFor();
        await myLegs(page);
        await record(role, page, '#login');
      });
    });
  }

  test('小幫手：接鍵盤按 Enter 送出（requestSubmit 要 iOS 16）', async () => {
    const p = await phone({ old: true });
    try {
      const page = await p.open('index.html?mock=1&role=member');
      await page.locator('#chat-open').click();
      await page.locator('#chat textarea').fill('我跑哪一棒？');
      await page.locator('#chat textarea').press('Enter');
      await page.locator('#chat .chat-msg.chat-user', { hasText: '我跑哪一棒？' }).waitFor();
      await page.waitForLoadState('networkidle');
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });

  const PAGES = fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.html'));
  const CONTENT = {
    'index.html': '#login .track', 'relay.html': 'table.legs tbody tr', 'gallery.html': '.grid button', 'admin.html': '#h-users',
    'route.html': '#places > *', 'prep.html': '#list-personal input', 'info.html': '#basic', 'privacy.html': '#collect',
  };
  test('每一頁（隊長、隊員、未登入、待核准、已撤銷、非隊員）開得起來、主要內容出現、沒有錯誤', async () => {
    const errors = [];
    for (const role of ['admin', 'member', 'none', 'pending', 'revoked', 'guest']) {
      const p = await phone({ old: true, errors });
      try {
        for (const name of PAGES) {
          const page = await p.open(`${name}?mock=1&role=${role}`);
          await page.locator('.site-header').waitFor();
          let selector = CONTENT[name] || 'main h1';
          const outsider = !['admin', 'member'].includes(role);
          if (outsider && ['index.html', 'relay.html', 'gallery.html', 'admin.html'].includes(name)) selector = 'main .card';
          if (role === 'member' && name === 'admin.html') selector = 'main .card';
          if (role === 'member' && name === 'index.html') selector = '#login .track';
          if (outsider && name === 'route.html') selector = '#nearby a';
          await page.locator(selector).first().waitFor({ state: 'attached' }).catch(() => assert.fail(`${name}（${role}）沒有出現 ${selector}；錯誤：${errors.join('\n')}`));
          await page.waitForLoadState('networkidle');
          await page.close();
        }
      } finally { await p.close(); }
    }
    assert.deepEqual(errors, []);
  });

  test('開了新版橫幅（hero=new）：缺這些 API 但認得容器單位的手機照常換上新橫幅', async () => {
    const p = await phone({ old: true });
    try {
      const page = await p.open('index.html?mock=1&role=member&hero=new');
      await page.locator('main .hero[data-scene-on]').waitFor({ timeout: 15000 });
      await myLegs(page);
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('main .hero .sb-runner').isVisible(), true);
      assert.equal(await page.locator('#runner').isVisible(), false);
      await page.locator('main .hero .sb-runner').dispatchEvent('click');
      assert.match(await page.locator('main .hero .sb-cheer').textContent(), /！$/);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });

  test('開了新版橫幅（hero=new）：舊手機不認得容器單位時留在原本的橫幅，首頁照常', async () => {
    const p = await phone({ old: true });
    try {
      // iOS 15 不認得容器單位
      await p.context.addInitScript(() => {
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (...a) => (a.join(':').includes('cqw') ? false : supports(...a));
      });
      const page = await p.open('index.html?mock=1&role=member&hero=new');
      await myLegs(page);
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('#runner').isVisible(), true);
      assert.equal(await page.locator('main .hero .sb').count(), 0);
      // 不認得容器單位就根本不裝場景：不可有任何錯誤
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
});
