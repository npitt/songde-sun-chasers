'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const code = (r) => (r.ok ? 'OK' : r.error.code);
function world() {
  const b = createBackend();
  return {
    b, a: b.admin(),
    g: b.user('g@example.com', 'guest'),
    m: b.user('m@example.com', 'member', { nickname: '隊員甲' }),
    m2: b.user('m2@example.com', 'member', { nickname: '隊員乙' }),
  };
}
const list = (b, t) => b.call('listPlaces', t).data.places;
const MAP = 'https://maps.app.goo.gl/AbCdEf12345';
const food = (extra = {}) => ({ category: 'food', name: '東河包子', mapUrl: MAP, note: '第 9 棒附近', ...extra });

describe('地點清單 listPlaces / savePlace / deletePlace', () => {
  test('一開始是空的；隊員新增後其他隊員看得到，回應不含信箱', () => {
    const { b, g, m, m2 } = world();
    assert.deepEqual(list(b, m2), []);
    const made = b.call('savePlace', m, food({ name: '  東河   包子 ' })).data;
    assert.equal(made.name, '東河 包子');
    assert.equal(made.addedBy, '隊員甲');
    assert.equal(made.mine, true);
    const seen = list(b, m2);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].mine, false);
    assert.equal(seen[0].mapUrl, MAP);
    assert.equal(code(b.call('listPlaces', g)), 'FORBIDDEN');
    for (const t of [m, m2]) assert.doesNotMatch(JSON.stringify(b.call('listPlaces', t)), /@example\.com/);
  });
  test('隊員看得到全部分類；guest 一個地點也看不到', () => {
    const { b, g, m } = world();
    for (const category of ['food', 'sight', 'stay', 'trip', 'other']) b.call('savePlace', m, food({ category, name: `地點-${category}` }));
    assert.deepEqual(list(b, m).map((p) => p.category).sort(), ['food', 'other', 'sight', 'stay', 'trip']);
    const r = b.call('listPlaces', g);
    assert.equal(code(r), 'FORBIDDEN');
    assert.doesNotMatch(JSON.stringify(r), /地點-|maps\.app\.goo\.gl/);
  });
  test('親友不可新增或刪除', () => {
    const { b, g, m } = world();
    const id = b.call('savePlace', m, food()).data.id;
    assert.equal(code(b.call('savePlace', g, food())), 'FORBIDDEN');
    assert.equal(code(b.call('deletePlace', g, { id })), 'FORBIDDEN');
    assert.equal(list(b, m).length, 1);
  });
  test('只能改、刪自己新增的；管理員可改可刪全部', () => {
    const { b, a, m, m2 } = world();
    const id = b.call('savePlace', m, food()).data.id;
    assert.equal(code(b.call('savePlace', m2, food({ id, name: '亂改' }))), 'FORBIDDEN');
    assert.equal(code(b.call('deletePlace', m2, { id })), 'FORBIDDEN');
    assert.equal(b.call('savePlace', m, food({ id, name: '改名', note: '' })).data.name, '改名');
    const byAdmin = b.call('savePlace', a, food({ id, category: 'stay', name: '管理員改' })).data;
    assert.equal(byAdmin.addedBy, '隊員甲'); // 新增者不變
    assert.equal(list(b, m)[0].category, 'stay');
    assert.equal(code(b.call('deletePlace', a, { id })), 'OK');
    assert.deepEqual(list(b, m), []);
    assert.equal(code(b.call('deletePlace', m, { id })), 'OK'); // 重複刪除不報錯
    assert.equal(code(b.call('savePlace', m, food({ id }))), 'NOT_FOUND');
  });
  test('連結可不填；只接受 Google 地圖網址', () => {
    const { b, m } = world();
    assert.equal(b.call('savePlace', m, food({ mapUrl: '' })).data.mapUrl, '');
    for (const mapUrl of ['https://www.google.com/maps/place/x/@23.1,121.3,17z', 'https://maps.google.com/?q=23.1,121.3', 'https://goo.gl/maps/abc123']) {
      assert.equal(code(b.call('savePlace', m, food({ mapUrl }))), 'OK', mapUrl);
    }
    const bad = ['http://maps.app.goo.gl/abc', 'https://evil.example.com/maps', 'https://www.google.com.evil.example.com/maps', 'javascript:alert(1)',
      'https://www.google.com/search?q=x', 'https://maps.app.goo.gl/a"onclick="x', 'https://maps.app.goo.gl/a b', 1, null];
    for (const mapUrl of bad) assert.equal(code(b.call('savePlace', m, food({ mapUrl }))), 'BAD_REQUEST', String(mapUrl));
    assert.equal(list(b, m).length, 4);
  });
  test('格式錯誤 → BAD_REQUEST，不寫入', () => {
    const { b, m } = world();
    const bad = [{}, food({ category: 'bar' }), food({ name: '' }), food({ name: '   ' }), food({ name: 'x'.repeat(61) }), food({ note: 'x'.repeat(201) }),
      food({ name: 5 }), food({ id: 'bad id!' })];
    for (const p of bad) assert.equal(code(b.call('savePlace', m, p)), 'BAD_REQUEST', JSON.stringify(p).slice(0, 60));
    assert.deepEqual(list(b, m), []);
  });
  test('公式開頭的名稱與備註原樣讀回', () => {
    const { b, m } = world();
    b.call('savePlace', m, food({ name: '=SUM(A1)', note: '+886 電話' }));
    assert.deepEqual([list(b, m)[0].name, list(b, m)[0].note], ['=SUM(A1)', '+886 電話']);
  });
  test('最多 200 筆；刪除後可再新增', () => {
    const { b, m } = world();
    let last;
    for (let i = 0; i < 200; i++) last = b.call('savePlace', m, food({ name: `店 ${i}` }));
    assert.equal(code(last), 'OK');
    assert.equal(code(b.call('savePlace', m, food({ name: '第 201 筆' }))), 'QUOTA_EXCEEDED');
    b.call('deletePlace', m, { id: last.data.id });
    assert.equal(code(b.call('savePlace', m, food({ name: '補上' }))), 'OK');
  });
  test('既有的試算表沒有 Places 工作表時自動建立，不必重跑 setup()', () => {
    const { b, m } = world();
    const ss = b.state.spreadsheets.get(b.state.props.get('SPREADSHEET_ID'));
    ss.sheets = ss.sheets.filter((s) => s.name !== 'Places');
    assert.deepEqual(list(b, m), []);
    assert.equal(code(b.call('savePlace', m, food())), 'OK');
    assert.equal(list(b, m).length, 1);
  });
  test('試算表裡被改成其他網址的連結不會回給前端', () => {
    const { b, m } = world();
    b.call('savePlace', m, food());
    const sheet = b.sheet('Places');
    sheet.rows[1][3] = 'javascript:alert(1)';
    assert.equal(list(b, m)[0].mapUrl, '');
  });
});

describe('貼上地圖連結自動帶出店名 lookupPlace', () => {
  const redirect = (to) => ({ getResponseCode: () => 302, getContentText: () => '', getAllHeaders: () => ({ location: to }), getHeaders: () => ({}) });
  const page = (status) => ({ getResponseCode: () => status, getContentText: () => '<html>', getAllHeaders: () => ({}), getHeaders: () => ({}) });
  /** hops: { 短連結: 轉址目的地 | 狀態碼 }；回傳實際連過的網址。 */
  function withHops(b, hops) {
    const asked = [];
    b.state.fault = (url, options) => {
      if (!url.includes('goo.gl')) return undefined;
      asked.push(url);
      assert.equal(options.followRedirects, false);
      const to = hops[url];
      return typeof to === 'string' ? redirect(to) : page(to || 404);
    };
    return asked;
  }
  const LONG = 'https://www.google.com/maps/place/%E6%9D%B1%E6%B2%B3%E5%8C%85%E5%AD%90/@22.97,121.30,17z/data=!3m1!4b1?entry=ttu';

  test('短連結：跟著轉址拿到完整網址，取出店名並猜分類', () => {
    const { b, m } = world();
    const asked = withHops(b, { [MAP]: LONG });
    const r = b.call('lookupPlace', m, { mapUrl: ` ${MAP} ` });
    assert.deepEqual(r.data, { mapUrl: MAP, name: '東河包子', category: 'food' });
    assert.deepEqual(asked, [MAP]);
  });
  test('完整網址不必連線；加號當空白；依名稱猜住宿、去回程與景點', () => {
    const { b, m } = world();
    const asked = withHops(b, {});
    const at = (name) => b.call('lookupPlace', m, { mapUrl: `https://www.google.com/maps/place/${name}/@23,121,17z` }).data;
    assert.deepEqual([at('The+Gaya+Hotel').name, at('The+Gaya+Hotel').category], ['The Gaya Hotel', 'stay']);
    assert.equal(at(encodeURIComponent('花蓮某某民宿')).category, 'stay');
    assert.equal(at(encodeURIComponent('蘇澳服務區')).category, 'trip');
    assert.equal(at(encodeURIComponent('池上飯包')).category, 'food');
    assert.equal(at(encodeURIComponent('活水湖')).category, 'sight');
    assert.equal(at(encodeURIComponent('安通溫泉飯店')).category, 'stay', '住宿優先於景點');
    assert.equal(at(encodeURIComponent('南濱公園停車場')).category, 'trip', '去回程優先於景點');
    assert.equal(b.call('lookupPlace', m, { mapUrl: 'https://maps.google.com/?q=%E9%B9%BF%E9%87%8E%E9%AB%98%E5%8F%B0' }).data.name, '鹿野高台');
    assert.deepEqual(asked, []);
  });
  test('取不到店名時回空字串，不報錯：只有座標、轉址失敗、連不上、編碼壞掉', () => {
    const { b, m } = world();
    const other = 'https://maps.app.goo.gl/Other99999';
    withHops(b, { [MAP]: 404, [other]: 'https://www.google.com/maps/place/22.7636,121.0395/@22.76,121.03,17z' });
    assert.equal(b.call('lookupPlace', m, { mapUrl: MAP }).data.name, '');
    assert.equal(b.call('lookupPlace', m, { mapUrl: other }).data.name, '');
    // 編碼壞掉的網址在 v2 的連結檢查就會被擋下
    assert.equal(code(b.call('lookupPlace', m, { mapUrl: 'https://www.google.com/maps/place/%E6%9D%B1%ZZ/@1,2' })), 'BAD_REQUEST');
    b.state.fault = (url) => { if (url.includes('goo.gl')) throw new Error('network'); return undefined; };
    assert.deepEqual(b.call('lookupPlace', m, { mapUrl: MAP }).data, { mapUrl: MAP, name: '', category: 'food' });
  });
  test('轉址只跟到 Google 地圖：轉到別的網站就停，最多跟三次', () => {
    const { b, m } = world();
    const evil = 'https://evil.example.com/maps/place/Hacked/';
    let asked = withHops(b, { [MAP]: evil });
    assert.equal(b.call('lookupPlace', m, { mapUrl: MAP }).data.name, '');
    assert.deepEqual(asked, [MAP]);
    const loop = 'https://maps.app.goo.gl/Loop000001';
    asked = withHops(b, { [MAP]: loop, [loop]: MAP });
    assert.equal(b.call('lookupPlace', m, { mapUrl: MAP }).data.name, '');
    assert.equal(asked.length, 3);
  });
  test('名稱過長會截短、控制字元清掉；不是 Google 地圖的連結與空白一律拒絕；親友不能用', () => {
    const { b, g, m } = world();
    const asked = withHops(b, {});
    const long = b.call('lookupPlace', m, { mapUrl: `https://www.google.com/maps/place/${`Shop${'x'.repeat(90)}`}/@1,2` }).data.name;
    assert.equal(long.length, 60);
    // 含控制字元的網址在連結檢查就會被擋下
    assert.equal(code(b.call('lookupPlace', m, { mapUrl: 'https://www.google.com/maps/place/%E5%BA%97%01/@1,2' })), 'BAD_REQUEST');
    for (const mapUrl of ['', '   ', 'https://evil.example.com/maps', 'http://maps.app.goo.gl/abcde', undefined, 5]) {
      assert.equal(code(b.call('lookupPlace', m, { mapUrl })), 'BAD_REQUEST', String(mapUrl));
    }
    assert.equal(code(b.call('lookupPlace', g, { mapUrl: MAP })), 'FORBIDDEN');
    assert.deepEqual(asked, []);
  });
});
