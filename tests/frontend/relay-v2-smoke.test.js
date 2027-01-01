'use strict';
// 棒次表 v2 的 Mock 模式煙霧測試：各身分 × 390×844／1280×800。
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startStatic, routeContext, chromium, ROOT } = require('../helpers/web');

const ROLES = ['guest', 'teammate', 'member', 'captainb', 'admin'];
const VIEWPORTS = { mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };

let site; let browser;
before(async () => { site = await startStatic(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await site?.close(); });

async function visit(url, viewport = VIEWPORTS.mobile, { mockPatch } = {}) {
  const context = await browser.newContext({ viewport });
  const external = [];
  await routeContext(context, { external });
  if (mockPatch) {
    const source = fs.readFileSync(path.join(ROOT, 'docs/js/mock.js'), 'utf8');
    await context.route('**/docs/js/mock.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `${source}\n${mockPatch}` }));
  }
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${site.origin}/docs/${url}`);
  await page.locator('.site-header').waitFor();
  await settle(page);
  return { page, context, errors, external };
}
async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => ![...document.querySelectorAll('.loading')].some((e) => e.checkVisibility()));
}
async function layout(page, label, { targets = true } = {}) {
  const r = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const small = [...document.querySelectorAll('button, select, textarea, summary, input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), a.btn, nav a, .checklist label, .check-row, .segmented label')]
      .filter((e) => e.checkVisibility() && !e.closest('.visually-hidden'))
      .map((e) => [e, e.getBoundingClientRect()])
      .filter(([, b]) => b.width > 0 && (b.height < 43.5 || b.width < 43.5))
      .map(([e, b]) => `${e.tagName}.${e.className}「${e.textContent.trim().slice(0, 12)}」${Math.round(b.width)}x${Math.round(b.height)}`);
    const big = [...document.querySelectorAll('.track-main')].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().height);
    return { scroll: document.documentElement.scrollWidth, width, small: [...new Set(small)], big };
  });
  assert.ok(r.scroll <= r.width, `${label} 橫向溢出 ${r.scroll} > ${r.width}`);
  if (targets) assert.deepEqual(r.small, [], `${label} 觸控目標`);
  assert.ok(r.big.every((h) => h >= 55.5), `${label} 交棒大按鈕 ${r.big}`);
}
const clean = ({ errors, external }) => {
  assert.deepEqual(errors, []);
  assert.deepEqual(external.filter((u) => !u.startsWith('data:')), []);
};
const openTabs = async (page, role, label) => {
  const tabs = ['legs', 'carA', 'carB', 'plan', ...(role === 'admin' ? ['settings'] : [])];
  assert.equal(await page.getByRole('tab').count(), tabs.length, `${label} 分頁數`);
  for (const tab of tabs) {
    await page.locator(`#tab-${tab}`).click();
    await page.evaluate(() => document.querySelectorAll('main details').forEach((d) => { d.open = true; }));
    await page.waitForTimeout(150);
    await layout(page, `${label} ${tab}`, { targets: true });
    const text = await page.locator('main').innerText();
    assert.doesNotMatch(text, /\[object |\bNaN\b|\bundefined\b|\bnull\b|Invalid Date/, `${label} ${tab}`);
    assert.equal(await page.locator('table.legs').count(), 1, '棒次表永遠只有一份');
  }
};

for (const [vp, viewport] of Object.entries(VIEWPORTS)) {
  describe(vp, () => {
    for (const role of ROLES) {
      test(`棒次頁各分頁（起跑前與比賽中）／${role}`, async () => {
        const v = await visit(`relay.html?mock=1&role=${role}`, viewport);
        try {
          // 舊資料的非隊員身分和沒登入一樣：沒有棒次表、分頁與打卡
          if (role === 'guest') {
            await v.page.getByRole('heading', { name: '僅限隊員' }).waitFor();
            assert.equal(await v.page.locator('table.legs, .track, .track-main').count(), 0);
            assert.equal(await v.page.getByRole('tab').count(), 0);
            await layout(v.page, '非隊員棒次頁');
            clean(v);
            return;
          }
          await openTabs(v.page, role, `${role} 起跑前`);
          const can = ['teammate', 'member', 'captainb', 'admin'].includes(role);
          assert.equal(await v.page.locator('.track-main').count(), can ? 1 : 0, `${role} 交棒按鈕`);
          if (can) {
            await v.page.locator('#tab-legs').click();
            await v.page.locator('.track-main').click();
            await v.page.locator('.track-undo').waitFor();
            await openTabs(v.page, role, `${role} 比賽中`);
          }
          clean(v);
        } finally { await v.context.close(); }
      });
      test(`首頁狀態卡／${role}`, async () => {
        const v = await visit(`index.html?mock=1&role=${role}`, viewport);
        try {
          if (role === 'guest') {
            await v.page.locator('#public .card:visible').first().waitFor();
            await v.page.getByRole('heading', { name: '僅限隊員' }).waitFor();
            assert.equal(await v.page.locator('.track, .track-main, .my-legs').count(), 0);
            await layout(v.page, '首頁 非隊員');
            clean(v);
            return;
          }
          await v.page.locator('#login .track .track-status').waitFor();
          assert.equal(await v.page.locator('#login .track-main').count(), ['teammate', 'member', 'captainb', 'admin'].includes(role) ? 1 : 0);
          await layout(v.page, `首頁 ${role}`);
          clean(v);
        } finally { await v.context.close(); }
      });
    }
    test('編輯頁的儲存列在任何捲動位置都點得到（不被分頁列或頁首蓋住）', async () => {
      const v = await visit('relay.html?mock=1&role=admin', viewport);
      try {
        await v.page.getByRole('button', { name: '編輯棒次表' }).click();
        for (const ratio of [0, 0.3, 0.6, 1]) {
          await v.page.evaluate((r) => window.scrollTo(0, document.documentElement.scrollHeight * r), ratio);
          const hit = await v.page.locator('.save-bar button').evaluateAll((list) => list.map((b) => {
            const r = b.getBoundingClientRect();
            return r.bottom <= window.innerHeight && [[0.5, 0.5], [0.5, 0.95], [0.5, 0.05]]
              .every(([x, y]) => { const at = document.elementFromPoint(r.x + r.width * x, r.y + r.height * y); return at === b || b.contains(at); });
          }));
          assert.deepEqual(hit, [true, true], `捲動 ${ratio}`);
        }
        clean(v);
      } finally { await v.context.close(); }
    });
    test('預演模式：紅色提示、假時間控制、可交棒，版面正常', async () => {
      const v = await visit('relay.html?mock=1&role=member&practice=1', viewport);
      try {
        await v.page.getByText('預演中，不會寫入', { exact: false }).first().waitFor();
        for (const name of ['準時起跑', '晚 15 分起跑', '跳到 23:50', '前進 10 分', '快轉 60 倍', '另一車回報差 3 分']) assert.equal(await v.page.getByRole('button', { name }).count(), 1, name);
        await v.page.getByRole('button', { name: '跳到 23:50' }).click();
        await v.page.locator('.track-main').click();
        await v.page.getByRole('button', { name: '另一車回報差 3 分' }).click();
        await v.page.getByText('兩車回報不同，待隊長確認', { exact: false }).waitFor();
        await v.page.getByText('頭燈、尾燈、反光背心', { exact: false }).first().waitFor();
        await layout(v.page, '預演');
        clean(v);
      } finally { await v.context.close(); }
    });
    test('行前準備的預演清單：兩車各一組，含五項，勾選保留', async () => {
      // 清單只給隊員；預演清單預設收合
      const outsider = await visit('prep.html?mock=1&role=none', viewport);
      try {
        assert.equal(await outsider.page.locator('input[data-key^="r-"]:visible').count(), 0);
      } finally { await outsider.context.close(); }
      const v = await visit('prep.html?mock=1&role=member', viewport);
      const open = () => v.page.locator('summary:has(#rehearse)').click();
      try {
        await v.page.locator('body[data-prep="team"]').waitFor();
        assert.equal(await v.page.locator('input[data-key="r-a-cross"]').isVisible(), false);
        await open();
        for (const car of ['a', 'b']) {
          for (const item of ['clock', 'cross', 'late', 'sub', 'offline', 'undo']) assert.equal(await v.page.locator(`input[data-key="r-${car}-${item}"]`).count(), 1, `${car} ${item}`);
        }
        await v.page.locator('input[data-key="r-a-cross"]').check();
        await v.page.reload();
        await settle(v.page);
        await v.page.locator('body[data-prep="team"]').waitFor();
        await open();
        assert.equal(await v.page.locator('input[data-key="r-a-cross"]').isChecked(), true);
        await layout(v.page, '行前準備');
        clean(v);
      } finally { await v.context.close(); }
    });
    test('離線棒次表：30 棒、座標、車別、跑者、不含 email，版面正常', async () => {
      const v = await visit('relay.html?mock=1&role=member', viewport);
      try {
        const [download] = await Promise.all([v.page.waitForEvent('download'), v.page.getByRole('button', { name: '下載離線棒次表' }).click()]);
        const html = fs.readFileSync(await download.path(), 'utf8');
        assert.doesNotMatch(html, /@example\.com|示範帳號|<script/i);
        assert.match(html, /22°43/); // 交接點座標（第 1 接力區）
        assert.match(html, /起點座標[^<]*22°45/, '第 1 棒起點座標');
        const sheet = await v.context.newPage();
        await sheet.setContent(html);
        assert.equal(await sheet.locator('tbody tr').count() >= 30, true);
        const size = await sheet.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        assert.ok(size[0] <= size[1], `離線棒次表橫向溢出 ${size}`);
        clean(v);
      } finally { await v.context.close(); }
    });
  });
}

describe('比賽模式流程（Mock）', () => {
  /** 以某個示範身分直接送出一筆事件（分鐘為幾分鐘前），再讓畫面更新。 */
  const inject = (page, list) => page.evaluate(async (items) => {
    const { mockCall } = await import('./js/mock.js');
    const { run } = await mockCall('getTrack', {});
    for (const [role, kind, count, min] of items) {
      const now = new Date().toISOString();
      const at = min === null ? null : new Date(Date.now() - min * 60000).toISOString();
      await mockCall('checkIn', { eventId: crypto.randomUUID(), run, kind, count, deviceAt: now, sentAt: now, at }, role);
    }
    window.dispatchEvent(new Event('online'));
  }, list);
  const local = (min) => new Date(Date.now() - min * 60000 + 8 * 3600e3).toISOString().slice(0, 16);

  test('車長：交棒、復原、補登漏報；復原後剩下的回報不合時有明確說明', async () => {
    const v = await visit('relay.html?mock=1&role=member');
    try {
      const card = v.page.locator('.track');
      await inject(v.page, [['member', 'handoff', 0, 90], ['member', 'handoff', 1, 60], ['member', 'handoff', 3, 20]]);
      await card.getByText('第 2 棒交接沒有紀錄', { exact: false }).waitFor();
      await card.locator('.track-main').click();
      await card.locator('.track-undo').click();
      await v.page.getByText('已復原，回到上一個狀態。').waitFor();
      await card.getByText('確認交棒（第 4 棒', { exact: false }).waitFor();
      await card.getByText('忘了按？補登實際時間').click();
      await card.locator('.track-late[open] select').selectOption('2');
      await card.locator('.track-late[open] input').fill(local(40));
      await card.getByRole('button', { name: '用這個時間補登' }).click();
      await card.getByText('第 2 棒交接沒有紀錄', { exact: false }).waitFor({ state: 'detached' });
      // 第 4 次交接：這一車剛按下，另一車回報 15 分鐘前；第 3 次作廢後改補登為 5 分鐘前
      await card.locator('.track-main').click();
      await card.locator('.track-undo').waitFor();
      await v.page.waitForTimeout(500);
      await inject(v.page, [['captainb', 'handoff', 4, 15], ['admin', 'fix', 3, null], ['captainb', 'handoff', 3, 5]]);
      await card.getByText('第 4 棒交接：兩車回報不同，待隊長確認').waitFor();
      await card.locator('.track-undo').click();
      await v.page.getByText('已復原，但第 4 次交接剩下的回報時間和前後的交接不合，因此沒有採用，已標示為待確認').waitFor();
      await card.getByText('第 4 棒交接：時間順序不合，待隊長確認').waitFor();
      await card.getByRole('heading', { name: /^第 4 棒/ }).waitFor();
      clean(v);
    } finally { await v.context.close(); }
  });

  test('admin：裁決衝突；更正造成後面失效時顯示警告；再更正回來即恢復', async () => {
    const v = await visit('relay.html?mock=1&role=admin');
    try {
      const card = v.page.locator('.track');
      await inject(v.page, [['member', 'handoff', 0, 90], ['member', 'handoff', 1, 60], ['member', 'handoff', 2, 30], ['captainb', 'handoff', 2, 20]]);
      const box = card.locator('.conflict');
      await box.getByText('第 2 棒交接：兩車回報不同，待隊長確認').waitFor();
      await box.getByRole('button', { name: /^採用 .*B 車/ }).click();
      await box.waitFor({ state: 'detached' });
      await v.page.locator('#tab-settings').click();
      await v.page.getByText('更正某一次的交接時間').click();
      const fix = v.page.locator('details[open]', { hasText: '更正某一次' });
      const correct = async (min) => {
        await fix.locator('select').selectOption('1');
        await fix.locator('input[type=datetime-local]').fill(local(min));
        await fix.getByRole('button', { name: '更正時間' }).click();
      };
      await correct(10);
      await v.page.getByText('這個時間晚於第 2 次交接，後面的交接已標示為待確認').waitFor();
      await box.getByText('第 2 棒交接：時間順序不合，待隊長確認').waitFor();
      await correct(55);
      await box.waitFor({ state: 'detached' });
      clean(v);
    } finally { await v.context.close(); }
  });

  test('地點：原本的連結不合規則時，勾選才會移除', async () => {
    const patch = "places[0].mapUrl = 'https://evil.example/secret';";
    const v = await visit('route.html?mock=1&role=admin', VIEWPORTS.mobile, { mockPatch: patch });
    try {
      const row = v.page.locator('.place', { hasText: '示範早餐店' });
      const edit = async (check) => {
        await row.getByRole('button', { name: '修改' }).click();
        const box = v.page.getByLabel('移除原本的連結');
        assert.equal(await box.isChecked(), false);
        await layout(v.page, '修改地點');
        if (check) await box.check();
        await v.page.getByRole('button', { name: '儲存修改' }).click();
        await v.page.getByRole('button', { name: '儲存修改' }).waitFor({ state: 'detached' });
      };
      await edit(false);
      await edit(true); // 沒勾選時選項仍在
      await row.getByRole('button', { name: '修改' }).click();
      assert.equal(await v.page.getByLabel('移除原本的連結').count(), 0);
      assert.equal((await v.page.content()).includes('evil.example'), false);
      clean(v);
    } finally { await v.context.close(); }
  });
});

describe('XSS 與連結白名單', () => {
  const XSS = '<img src=x onerror="window.__xss=1">';
  const s = JSON.stringify(XSS);
  const inject = `users.forEach((u) => { if (u.nickname) u.nickname = u.nickname + ${s}; });
    slots.forEach((x) => { x.runner = users.find((u) => u.email === 'runner1@example.com').nickname; });
    legs.forEach((l) => { l.note = ${s}; l.section = ${s}; l.runner = slots[0].runner; });
    cars = { A: ${s}, B: ${s} };
    const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
    const ev = (id, kind, count, at, extra) => addEvent({ id, run: 'r0', kind, count, at, by: ${s}, car: 'A', delayMin: null, reason: '', refId: '', field: '', value: false, manual: false, ...extra });
    ev('x0', 'handoff', 0, ago(90)); ev('x1', 'handoff', 1, ago(40), { delayMin: 5, reason: ${s} }); ev('x1b', 'handoff', 1, ago(20));
    ev('r1', 'ready', 2, ago(5), { field: 'arrived', value: true });
    ev('r2', 'ready', 2, ago(5), { field: 'ready', value: true });
    relayLog = [{ at: ago(1), by: ${s}, action: 'saveLegs', target: ${s}, field: ${s}, oldValue: ${s}, newValue: ${s} }];`;

  for (const url of ['relay.html?mock=1&role=admin', 'index.html?mock=1&role=admin']) {
    test(`備註／原因／暱稱含 HTML 只顯示為文字：${url.split('.')[0]}`, async () => {
      const v = await visit(url, VIEWPORTS.mobile, { mockPatch: inject });
      try {
        const safe = async (label) => {
          assert.equal(await v.page.evaluate(() => window.__xss), undefined, label);
          assert.equal(await v.page.locator('main img[src="x"], header img, dialog img').count(), 0, label);
        };
        await v.page.getByText('<img src=x', { exact: false }).first().waitFor({ state: 'attached' });
        await safe('初始');
        if (url.startsWith('relay')) {
          for (const tab of ['carA', 'carB', 'plan', 'settings', 'legs']) {
            await v.page.locator(`#tab-${tab}`).click();
            if (tab === 'settings') await v.page.getByRole('button', { name: '載入最近 100 筆' }).click();
            await v.page.waitForTimeout(250);
            await safe(tab);
            await layout(v.page, `XSS ${tab}`, { targets: false });
          }
          await v.page.getByRole('button', { name: '編輯棒次表' }).click();
          await safe('編輯');
          await v.page.getByRole('button', { name: '取消' }).click();
          const [download] = await Promise.all([v.page.waitForEvent('download'), v.page.getByRole('button', { name: '下載離線棒次表' }).click()]);
          const html = fs.readFileSync(await download.path(), 'utf8');
          assert.ok(!html.includes('<img src=x'), '離線棒次表需跳脫');
        }
        clean(v);
      } finally { await v.context.close(); }
    });
  }

  test('不合法的 mapUrl 與被竄改的座標不產生連結', async () => {
    const patch = `legs.forEach((l) => { l.mapUrl = 'javascript:window.__xss=1'; l.end = 'javascript:alert(1)'; l.start = '"><img>'; });
      legs[0].mapUrl = 'https://evil.example.com/a'; legs[1].mapUrl = 'https://maps.app.goo.gl.evil.com/x';`;
    const v = await visit('relay.html?mock=1&role=admin', VIEWPORTS.mobile, { mockPatch: patch });
    try {
      for (const tab of ['legs', 'carA', 'carB', 'plan']) {
        await v.page.locator(`#tab-${tab}`).click();
        const hrefs = await v.page.locator('main a[href]').evaluateAll((l) => l.map((a) => a.getAttribute('href')));
        const bad = hrefs.filter((h) => !/^(\.\/|#|https:\/\/www\.google\.com\/maps\/(dir|search)\/\?api=1&(destination|query)=-?[\d.]+,-?[\d.]+$|https:\/\/maps\.app\.goo\.gl\/DemoLink|https:\/\/meet\.google\.com\/abc-defg-hij$)/.test(h));
        assert.deepEqual(bad, [], tab);
      }
      clean(v);
    } finally { await v.context.close(); }
  });

  test('合法的 mapUrl 在 A 車檢視成為外部連結（rel=noopener）', async () => {
    const v = await visit('relay.html?mock=1&role=member#carA');
    try {
      const link = v.page.locator('.car-point a', { hasText: '路線' }).first();
      assert.match(await link.getAttribute('href'), /^https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9]+$/);
      assert.match(await link.getAttribute('rel'), /noopener/);
    } finally { await v.context.close(); }
  });
});
