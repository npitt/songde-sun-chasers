'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createBackend } = require('../helpers/fake-google');

const KEY = 'sk-ant-test-SECRET-KEY-000';
const API = 'https://api.anthropic.com/v1/messages';
const code = (r) => (r.ok ? 'OK' : r.error.code);
const reply = (status, body) => ({
  getResponseCode: () => status, getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)),
  getAllHeaders: () => ({}), getHeaders: () => ({}),
});
const text = (t) => ({ type: 'text', text: t });
const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
const propose = (input) => ({ type: 'tool_use', id: 'toolu_1', name: 'propose_place', input });
const answer = (content, stop = 'end_turn') => reply(200, { type: 'message', role: 'assistant', content, stop_reason: stop });
const ask = (q) => ({ messages: [{ role: 'user', text: q }] });

/** claude: (送給 Claude 的請求內容) => 假回應。回傳的 sent 收集每一次請求。 */
function world(claude = () => answer([text('好喔')]), { key = KEY } = {}) {
  const b = createBackend();
  if (key) b.state.props.set('ANTHROPIC_API_KEY', key);
  const sent = [];
  b.state.fault = (url, options) => {
    if (url !== API) return undefined;
    sent.push({ options, body: JSON.parse(options.payload) });
    return claude(JSON.parse(options.payload));
  };
  return {
    b, sent, a: b.admin(),
    g: b.user('g@example.com', 'guest'),
    m: b.user('m@example.com', 'member', { nickname: '隊員甲', name: 'Real Name Person' }),
    m2: b.user('m2@example.com', 'member', { nickname: '隊員乙' }),
  };
}

describe('AI 小幫手 chat', () => {
  test('隊員問問題：金鑰只放在標頭，回答原樣交回，並回報剩餘則數', () => {
    const { b, sent, m } = world(() => answer([thinking, text('第 3 棒是隊員乙。')]));
    const r = b.call('chat', m, ask('第 3 棒誰跑？'));
    assert.equal(code(r), 'OK');
    assert.deepEqual(r.data, { reply: '第 3 棒是隊員乙。', proposals: [], lookups: [], remaining: 29 });
    assert.equal(sent.length, 1);
    const { options, body } = sent[0];
    assert.equal(options.headers['x-api-key'], KEY);
    assert.ok(options.headers['anthropic-version']);
    assert.equal(options.muteHttpExceptions, true);
    assert.equal(body.model, 'claude-haiku-5-5');
    assert.deepEqual(body.messages, [{ role: 'user', content: '第 3 棒誰跑？' }]);
    assert.doesNotMatch(options.payload, new RegExp(KEY));
    assert.doesNotMatch(JSON.stringify(r), new RegExp(KEY));
    for (const banned of ['temperature', 'top_p', 'top_k', 'tool_choice']) assert.equal(banned in body, false);
  });
  test('交給模型的資料有棒次、車輛、看得到的地點，只有暱稱，沒有信箱、真實姓名與位置連結', () => {
    const { b, sent, a, m, m2 } = world();
    const legs = b.call('getLegs', a).data;
    legs.legs[2] = { ...legs.legs[2], runner: '隊員乙', section: '知本到小野柳', distanceKm: 7.5, car: 'A', note: '難中之難' };
    assert.equal(code(b.call('saveLegs', a, { version: legs.version, startTime: legs.startTime, cars: { A: '駕駛 隊員甲', B: '' }, legs: legs.legs })), 'OK');
    b.call('savePlace', m2, { category: 'food', name: '東河包子', note: '第 9 棒附近' });
    b.call('savePlace', m2, { category: 'stay', name: '花蓮某飯店' });
    b.call('setShareLink', m2, { url: 'https://maps.app.goo.gl/SecretLink123' });
    assert.equal(code(b.call('chat', m, ask('嗨'))), 'OK');
    const system = sent[0].body.system.map((s) => s.text).join('\n');
    for (const want of ['第3棒', '知本到小野柳', '7.5 km', '跑者：隊員乙', '難中之難', '駕駛 隊員甲', '東河包子', '花蓮某飯店', '提問者暱稱：隊員甲']) {
      assert.ok(system.includes(want), `缺少 ${want}`);
    }
    assert.doesNotMatch(sent[0].options.payload, /@example\.com|Real Name Person|SecretLink123|admin/i);
  });
  test('最長最短、合計、每人跑哪幾棒由程式先算好交給模型', () => {
    const { b, sent, a, m } = world();
    const legs = b.call('getLegs', a).data;
    const set = (n, patch) => { legs.legs[n - 1] = { ...legs.legs[n - 1], ...patch }; };
    set(3, { runner: '隊員乙', distanceKm: 7.5 });
    set(10, { runner: '隊員甲', distanceKm: 8.9 });
    set(13, { runner: '隊員乙', distanceKm: 8 });
    set(17, { runner: '隊員甲', distanceKm: 8.2 });
    set(20, { distanceKm: 3.1 });
    assert.equal(code(b.call('saveLegs', a, { version: legs.version, startTime: legs.startTime, cars: legs.cars, legs: legs.legs })), 'OK');
    b.call('chat', m, ask('哪一棒最長？'));
    const system = sent[0].body.system[0].text;
    for (const want of [
      '全程合計：35.7 km（只算有填距離的 5 棒）',
      '距離由長到短的前三名：第10棒（8.9 km）、第17棒（8.2 km）、第13棒（8 km）（只比較有填距離的 5 棒）',
      '距離由短到長的前三名：第20棒（3.1 km）、第3棒（7.5 km）、第13棒（8 km）（只比較有填距離的 5 棒）',
      '隊員乙：第 3、13 棒，共 15.5 km', '隊員甲：第 10、17 棒，共 17.1 km',
    ]) assert.ok(system.includes(want), `缺少 ${want}\n${system.slice(0, 900)}`);
    assert.match(system, /還沒排跑者的棒次：第 1、2、4、/);
    assert.doesNotMatch(system, /還沒填配速/); // 棒次表 v2：單棒沒填時由棒位的配速帶出
    assert.equal(sent[0].body.output_config.effort, 'medium');
  });
  test('有棒次沒填距離時，個人里程不把它當 0 公里', () => {
    const { b, sent, a, m } = world();
    const legs = b.call('getLegs', a).data;
    const set = (n, patch) => { legs.legs[n - 1] = { ...legs.legs[n - 1], ...patch }; };
    set(1, { runner: '隊員甲', distanceKm: 6 });
    set(2, { runner: '隊員甲', distanceKm: null });
    set(3, { runner: '隊員乙', distanceKm: null });
    set(4, { runner: '隊員乙', distanceKm: null });
    assert.equal(code(b.call('saveLegs', a, { version: legs.version, startTime: legs.startTime, cars: legs.cars, legs: legs.legs })), 'OK');
    b.call('chat', m, ask('我跑幾公里？'));
    const system = sent[0].body.system[0].text;
    assert.ok(system.includes('隊員甲：第 1、2 棒，已知共 6 km（另有 1 棒距離沒填）'), system.slice(0, 600));
    assert.ok(system.includes('隊員乙：第 3、4 棒，距離都還沒填'));
    assert.doesNotMatch(system, /共 0 km/);
  });
  test('不在後端另算各棒時間：提示請隊員看棒次表，資料裡也不附預計時間', () => {
    const { b, sent, a, m } = world();
    const legs = b.call('getLegs', a).data;
    legs.legs[0] = { ...legs.legs[0], distanceKm: 10, paceMinPerKm: 6 };
    assert.equal(code(b.call('saveLegs', a, { version: legs.version, startTime: '2027-04-10T06:00:00+08:00', cars: legs.cars, legs: legs.legs })), 'OK');
    b.call('chat', m, ask('第 2 棒幾點起跑？'));
    const system = sent[0].body.system[0].text;
    assert.match(system, /不要自己推算或說出任何一棒的起跑[\s\S]*呼叫 lookup_relay_time[\s\S]*回答裡不要寫任何時刻/);
    assert.doesNotMatch(system, /預計起跑 \d|預計交棒 \d/);
  });
  test('查某一棒的時間：只回「第幾棒、哪一種」，回答與提示都不帶任何時刻', () => {
    const lookup = (input, id = 't1') => ({ type: 'tool_use', id, name: 'lookup_relay_time', input });
    const { b, sent, a, m } = world(() => answer([text('第 10 棒 12:30 起跑喔！'), lookup({ which: 'number', leg: 10, what: 'start' })], 'tool_use'));
    const legs = b.call('getLegs', a).data;
    legs.legs.forEach((leg) => { leg.distanceKm = 5; leg.paceMinPerKm = 6; });
    assert.equal(code(b.call('saveLegs', a, { version: legs.version, startTime: '2027-04-10T08:00:00+08:00', cars: legs.cars, legs: legs.legs })), 'OK');
    const r = b.call('chat', m, ask('第十棒幾點起跑？')).data;
    assert.deepEqual(r.lookups, [{ leg: 10, what: 'start' }]);
    // 模型自己寫的時刻不採用：它看不到卡片，那只會是猜的
    assert.doesNotMatch(r.reply, /\d\d:\d\d|12:30/);
    assert.match(r.reply, /第 10 棒的時間在下面/);
    assert.deepEqual(r.proposals, []);
    const tool = sent[0].body.tools.find((t) => t.name === 'lookup_relay_time');
    assert.equal(tool.strict, true);
    assert.deepEqual(tool.input_schema.required, ['which', 'leg', 'what']);
    assert.doesNotMatch(sent[0].body.system[0].text, /12:30|13:00|12:10/, '提示裡不能有算好的時間');
  });
  test('查時間的參數一律重新檢查：棒號超出範圍、種類不對、被截斷的回應都丟掉，同一棒不重複，最多三棒', () => {
    const lookup = (input) => ({ type: 'tool_use', id: 't', name: 'lookup_relay_time', input });
    const bad = [
      [[lookup({ which: 'number', leg: 0, what: 'all' })], 'tool_use'],
      [[lookup({ which: 'number', leg: 31, what: 'start' })], 'tool_use'],
      [[lookup({ which: 'number', leg: 2.5, what: 'start' })], 'tool_use'],
      [[lookup({ which: 'number', leg: '3', what: 'start' })], 'tool_use'],
      [[lookup({ which: 'number', leg: 3, what: 'finish' })], 'tool_use'],
      [[lookup('3')], 'tool_use'],
      [[lookup({ leg: 3, what: 'start' })], 'tool_use'],
      [[lookup({ which: 'everyone', leg: 3, what: 'start' })], 'tool_use'],
    ];
    for (const [content, stop] of bad) {
      const { b, m } = world(() => answer(content, stop));
      const r = b.call('chat', m, ask('幾點')).data;
      assert.deepEqual(r.lookups, [], JSON.stringify(content));
      assert.match(r.reply, /只有第 1 到第 30 棒/);
    }
    const cut = world(() => answer([lookup({ which: 'number', leg: 3, what: 'start' })], 'max_tokens'));
    assert.deepEqual(cut.b.call('chat', cut.m, ask('幾點')).data.lookups, []);
    const many = world(() => answer([3, 3, 13, 23, 4].map((leg) => lookup({ which: 'number', leg, what: 'all' })), 'tool_use'));
    const r = many.b.call('chat', many.m, ask('我那幾棒幾點')).data;
    assert.deepEqual(r.lookups.map((x) => x.leg), [3, 13, 23]);
    assert.match(r.reply, /第 3 棒、第 13 棒、第 23 棒的時間在下面/);
  });
  test('回應被截斷時：不出卡片，模型猜的時刻也不能漏出來（dot 複驗第 1 點）', () => {
    const lookup = (input) => ({ type: 'tool_use', id: 't', name: 'lookup_relay_time', input });
    const { b, m } = world(() => answer([text('第 10 棒 12:30 起跑喔！'), lookup({ which: 'number', leg: 10, what: 'start' })], 'max_tokens'));
    const r = b.call('chat', m, ask('第十棒幾點起跑？')).data;
    assert.deepEqual(r.lookups, []);
    assert.doesNotMatch(r.reply, /12:30/);
    assert.match(r.reply, /沒有查成功.*棒次表/);
    // 工具輸入不合格時也一樣，不用模型的文字
    const bad = world(() => answer([text('第 31 棒大概 13:00。'), lookup({ which: 'number', leg: 31, what: 'start' })], 'tool_use'));
    assert.doesNotMatch(bad.b.call('chat', bad.m, ask('第 31 棒幾點')).data.reply, /13:00/);
  });
  test('模型沒呼叫工具卻自己寫出時刻：看回答也看隊員問的是什麼，整段換成請看棒次表', () => {
    const said = (question, t, stop = 'end_turn', history = []) => {
      const w = world(() => answer([text(t)], stop));
      return w.b.call('chat', w.m, { messages: [...history, { role: 'user', text: question }] }).data.reply;
    };
    const blocked = (reply, label) => {
      assert.match(reply, /沒辦法給你可靠的時間[\s\S]*「棒次表」頁/, label);
      assert.doesNotMatch(reply, /\d{1,2}\s*[:：]\s*\d{1,2}|點半|\d\s*點|十二點/, label);
    };
    // 回答自己提到棒次
    for (const guess of [
      '第 10 棒大約 12:30 起跑。', '第 3 棒應該是下午 2 點 15 分交棒', '第 5 棒 9：05 出發', '第 7 棒晚上 8 點半左右',
      '第十棒大概十二點半起跑', '你的下一棒大約 23:50 要到', '第二十一棒會跨午夜，凌晨三點左右交棒', '這一棒 00:15 起跑', '最後一棒早上 5 點多到',
      '第 1 棒 08:00 起跑，照配速第 2 棒 08:42 接。', '10 棒預計 12:30 起跑', '第十棒十二點起跑',
    ]) blocked(said('問', guess), guess);
    // 回答沒提棒次，但隊員問的是棒次時間（dot 複驗 46a4be9 第 1 點）
    blocked(said('第10棒幾點起跑', '預計 12:30 起跑。'), '問句有棒次');
    blocked(said('我下一次幾點跑', '你大約 12:30 出發。'), '下一次');
    blocked(said('第十棒何時交棒？', '大概十二點。'), '中文數字');
    blocked(said('我幾點要去待命', '晚上 11 點前到就好。'), '待命');
    blocked(said('那下一棒呢？', '預計 00:15。', 'end_turn', [{ role: 'user', text: '第 20 棒幾點起跑' }, { role: 'assistant', text: '第 20 棒的時間在下面，是網站照棒次表算的。' }]), '跨午夜的追問');
    blocked(said('那他呢', '大約 13:05 接棒。', 'end_turn', [{ role: 'user', text: '第 9 棒幾點交棒' }, { role: 'assistant', text: '第 9 棒的時間在下面。' }]), '上一則問句是棒次時間');
    // 被截斷：時刻可能寫到一半
    blocked(said('第10棒幾點起跑', '預計 12:3', 'max_tokens'), '截斷');
    blocked(said('問', '第 10 棒 12:3', 'max_tokens'), '截斷且回答有棒次');
    // 問的是棒次時間而沒有查詢：回答裡沒有時刻也不採用（dot 複驗 d996d6c 第 1 點）
    blocked(said('第10棒幾點起跑', '第十棒約兩小時後出發'), '相對時間');
    blocked(said('第10棒幾點起跑', '第10棒預計中午'), '時段');
    blocked(said('第10棒幾點起跑', '這個我查不到，請到棒次表看。'), '一律用固定句');
    blocked(said('我大概多久後要上場', '再一個多小時。'), '多久');
    // 不該擋的
    const fine = [
      ['問', '第 3 棒是隊員乙。'], ['東河包子幾點開', '東河包子早上 6:30 開。'], ['哪一棒最長', '第 10 棒最長，8.9 km。'],
      ['問', '起跑時間是 2027-04-10 08:00。'], ['第 13 棒要注意什麼', '第 13 棒有兩點要注意：連續上坡、交棒點腹地小。'],
      ['A 車誰開', 'A 車由馬克杯開，跑第 1 到 5 棒。'], ['我跑哪幾棒', '你跑第 3、13、23 棒，共 21.1 km。'],
    ];
    for (const [question, reply] of fine) assert.equal(said(question, reply), reply, question);
    // 問完時間換了話題：新問題只看它自己，不受上一則影響
    const history = [{ role: 'user', text: '第 9 棒幾點交棒' }, { role: 'assistant', text: '第 9 棒的時間在下面。' }];
    assert.equal(said('A 車誰開', 'A 車由馬克杯開。', 'end_turn', history), 'A 車由馬克杯開。');
    assert.equal(said('幫我看一下東河包子幾點開', '早上 6:30 開。', 'end_turn', history), '早上 6:30 開。');
  });
  test('問整隊的起跑時間：由程式照設定寫固定句子，不用模型寫的時刻；指名某一棒或問自己就不適用', () => {
    const setup = (t, startTime = '2027-04-10T08:00:00+08:00') => {
      const w = world(() => answer([text(t)]));
      const l = w.b.call('getLegs', w.a).data;
      assert.equal(code(w.b.call('saveLegs', w.a, { version: l.version, startTime, cars: l.cars, legs: l.legs })), 'OK');
      return (q) => w.b.call('chat', w.m, ask(q)).data.reply;
    };
    const line = /^隊伍的表定起跑時間是 04\/10 08:00（台灣時間）。/;
    // 模型寫錯日期、寫對、亂寫，結果都一樣
    assert.match(setup('隊伍預計 4/11 08:00 起跑')('隊伍幾點起跑'), line);
    assert.match(setup('我們 04/10 08:00 起跑。')('我們幾點起跑'), line);
    assert.match(setup('大概早上吧')('比賽幾點開跑？'), line);
    assert.match(setup('08:00')('幾點起跑？'), line);
    assert.match(setup('起跑時間是 2027-04-10 08:00。')('起跑時間是什麼時候'), line);
    assert.doesNotMatch(setup('隊伍預計 4/11 08:00 起跑')('隊伍幾點起跑'), /4\/11/);
    // 還沒設定就說還沒設定
    assert.match(setup('應該是 06:00', null)('我們幾點起跑'), /^隊伍的起跑時間還沒設定。/);
    // 問的是自己或某一棒：不是整隊起跑
    for (const q of ['我下一次幾點跑', '我幾點起跑', '第 1 棒幾點起跑', '那我們下一棒幾點起跑']) {
      const reply = setup('你 08:00 出發')(q);
      assert.match(reply, /沒辦法給你可靠的時間/, q);
      assert.doesNotMatch(reply, /08:00/, q);
    }
  });
  test('我的下一棒：只回 my_next，由畫面依進度決定是哪一棒', () => {
    const lookup = (input) => ({ type: 'tool_use', id: 't', name: 'lookup_relay_time', input });
    const { b, m, sent } = world(() => answer([lookup({ which: 'my_next', leg: 0, what: 'standby' })], 'tool_use'));
    const r = b.call('chat', m, ask('我的下一棒幾點要待命')).data;
    assert.deepEqual(r.lookups, [{ leg: 'my_next', what: 'standby' }]);
    assert.match(r.reply, /^你的下一棒的時間在下面/);
    assert.match(sent[0].body.system[0].text, /which 用 my_next、leg 給 0/);
    // 契約是 leg 給 0：帶了棒號就不收，免得被當成指定那一棒
    const odd = world(() => answer([lookup({ which: 'my_next', leg: 31, what: 'all' })], 'tool_use'));
    assert.deepEqual(odd.b.call('chat', odd.m, ask('我的下一棒')).data.lookups, []);
  });
  test('親友、未核准、未登入都不能用，而且不會呼叫 Claude', () => {
    const { b, sent, g } = world();
    assert.equal(code(b.call('chat', g, ask('嗨'))), 'FORBIDDEN');
    assert.equal(code(b.call('chat', b.token('new@example.com'), ask('嗨'))), 'PENDING');
    assert.equal(code(b.post({ action: 'chat', ...ask('嗨') })), 'UNAUTHENTICATED');
    assert.equal(sent.length, 0);
  });
  test('沒設金鑰：回報尚未開通，不扣次數也不對外連線', () => {
    const { b, sent, m } = world(undefined, { key: null });
    const r = b.call('chat', m, ask('嗨'));
    assert.equal(code(r), 'CHAT_UNAVAILABLE');
    assert.match(r.error.message, /還沒開通/);
    assert.equal(sent.length, 0);
    assert.equal(b.table('Settings').some((row) => row.key === 'chatUsage'), false);
  });
  test('模型提議新增地點：只回提議，不直接寫入；確認後才由 savePlace 寫入', () => {
    const { b, m } = world(() => answer([text('幫你整理好了。'), propose({ category: 'food', name: ' 東河  包子 ', note: '' })], 'tool_use'));
    const r = b.call('chat', m, ask('幫我加東河包子')).data;
    assert.deepEqual(r.proposals, [{ category: 'food', name: '東河 包子', note: '' }]);
    assert.equal(r.reply, '幫你整理好了。');
    assert.deepEqual(b.call('listPlaces', m).data.places, []);
    assert.equal(code(b.call('savePlace', m, r.proposals[0])), 'OK');
    assert.equal(b.call('listPlaces', m).data.places[0].name, '東河 包子');
  });
  test('只有工具呼叫、沒有文字時，補一句確認的話', () => {
    const { b, m } = world(() => answer([propose({ category: 'food', name: '東河包子', note: '早上 6 點開' })], 'tool_use'));
    const r = b.call('chat', m, ask('加東河包子')).data;
    assert.match(r.reply, /「東河包子」/);
    assert.equal(r.proposals[0].note, '早上 6 點開');
  });
  test('不合格的提議一律丟掉：分類不對、沒有名稱、被截斷的回應、別的工具、超過三筆', () => {
    const bad = [
      [[propose({ category: 'hack', name: 'x', note: '' })], 'tool_use'],
      [[propose({ category: 'food', name: '   ', note: '' })], 'tool_use'],
      [[propose({ category: 'food', name: 42, note: '' })], 'tool_use'],
      [[propose('food')], 'tool_use'],
      [[propose({ category: 'food', name: '東河包子', note: '' })], 'max_tokens'],
      [[{ type: 'tool_use', id: 't', name: 'delete_everything', input: { category: 'food', name: 'x', note: '' } }], 'tool_use'],
    ];
    for (const [content, stop] of bad) {
      const { b, m } = world(() => answer(content, stop));
      const r = b.call('chat', m, ask('加')).data;
      assert.deepEqual(r.proposals, [], JSON.stringify(content));
      assert.ok(r.reply);
    }
    const many = Array.from({ length: 5 }, (_, i) => propose({ category: 'food', name: `店${i}`, note: '' }));
    const { b, m } = world(() => answer(many, 'tool_use'));
    assert.equal(b.call('chat', m, ask('加')).data.proposals.length, 3);
  });
  test('提議的名稱與備註會截到上限，控制字元清掉', () => {
    const { b, m } = world(() => answer([propose({ category: 'other', name: `店\u0000名${'長'.repeat(100)}`, note: 'n'.repeat(500) })], 'tool_use'));
    const [p] = b.call('chat', m, ask('加')).data.proposals;
    assert.equal(p.name.length, 60);
    assert.equal(p.note.length, 200);
    assert.doesNotMatch(p.name, /\u0000/);
    assert.equal(code(b.call('savePlace', m, p)), 'OK');
  });
  test('每人每天有上限，換一天歸零；別人不受影響', () => {
    const { b, sent, m, m2 } = world();
    b.setSetting('chatPerUserDaily', 2);
    assert.equal(b.call('chat', m, ask('1')).data.remaining, 1);
    assert.equal(b.call('chat', m, ask('2')).data.remaining, 0);
    const blocked = b.call('chat', m, ask('3'));
    assert.equal(code(blocked), 'QUOTA_EXCEEDED');
    assert.match(blocked.error.message, /2 則/);
    assert.equal(sent.length, 2);
    assert.equal(code(b.call('chat', m2, ask('1'))), 'OK');
    b.advance(24 * 3600 * 1000);
    assert.equal(code(b.call('chat', b.token('m@example.com'), ask('隔天'))), 'OK');
  });
  test('全隊每天合計也有上限', () => {
    const { b, sent, m, m2 } = world();
    b.setSetting('chatTotalDaily', 1);
    assert.equal(code(b.call('chat', m, ask('1'))), 'OK');
    assert.equal(code(b.call('chat', m2, ask('1'))), 'QUOTA_EXCEEDED');
    assert.equal(sent.length, 1);
  });
  test('用量紀錄被改壞時當作今天還沒用過，不會整個壞掉', () => {
    const { b, m } = world();
    b.call('chat', m, ask('1'));
    b.setSetting('chatUsage', '{not json');
    assert.equal(b.call('chat', m, ask('2')).data.remaining, 29);
  });
  test('對話紀錄的檢查：格式、長度、則數、最後一則必須是使用者', () => {
    const { b, sent, m } = world();
    const cases = [
      undefined, [], 'x', [{ role: 'system', text: 'x' }], [{ role: 'user', text: '' }], [{ role: 'user', text: '   ' }],
      [{ role: 'user', text: 'x'.repeat(501) }], [{ role: 'user', text: 5 }], [{ role: 'user' }], [null],
      [{ role: 'assistant', text: '只有助理' }], [{ role: 'user', text: 'q' }, { role: 'assistant', text: 'a' }],
      Array.from({ length: 13 }, () => ({ role: 'user', text: 'q' })),
    ];
    for (const messages of cases) assert.equal(code(b.call('chat', m, { messages })), 'BAD_REQUEST', JSON.stringify(messages));
    assert.equal(sent.length, 0);
    const ok = b.call('chat', m, { messages: [{ role: 'assistant', text: '開頭的助理訊息會被略過' }, { role: 'user', text: '問一' }, { role: 'assistant', text: '答一' }, { role: 'user', text: '問二' }] });
    assert.equal(code(ok), 'OK');
    assert.deepEqual(sent[0].body.messages.map((x) => x.role), ['user', 'assistant', 'user']);
  });
  test('Claude 失敗時回報暫時無法使用；回應與記錄都不含金鑰與錯誤原文', () => {
    const failures = [
      () => reply(401, { type: 'error', error: { type: 'authentication_error', message: `bad key ${KEY}` } }),
      () => reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }),
      () => reply(500, 'oops'),
      () => reply(200, 'not json'),
      () => reply(200, { content: 'nope' }),
      () => { throw new Error(`network down ${KEY}`); },
    ];
    for (const fail of failures) {
      const { b, m } = world(fail);
      const r = b.call('chat', m, ask('嗨'));
      assert.equal(code(r), 'CHAT_UNAVAILABLE');
      assert.doesNotMatch(JSON.stringify(r) + b.state.logs.join('\n'), new RegExp(`${KEY}|credit balance|bad key`));
    }
    const { b, m } = world(() => reply(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }));
    assert.match(b.call('chat', m, ask('嗨')).error.message, /比較忙/);
  });
  test('模型拒答或沒有內容時，給一句看得懂的話', () => {
    let w = world(() => answer([], 'refusal'));
    assert.match(w.b.call('chat', w.m, ask('x')).data.reply, /沒辦法回答/);
    w = world(() => answer([thinking], 'max_tokens'));
    assert.match(w.b.call('chat', w.m, ask('x')).data.reply, /換個問法/);
  });
  test('模型名稱可用指令碼屬性更換；格式不對時用預設值', () => {
    let w = world();
    w.b.state.props.set('CHAT_MODEL', 'claude-sonnet-5-6');
    w.b.call('chat', w.m, ask('x'));
    assert.equal(w.sent[0].body.model, 'claude-sonnet-5-6');
    w = world();
    w.b.state.props.set('CHAT_MODEL', 'gpt-4; DROP');
    w.b.call('chat', w.m, ask('x'));
    assert.equal(w.sent[0].body.model, 'claude-haiku-5-5');
  });
});
