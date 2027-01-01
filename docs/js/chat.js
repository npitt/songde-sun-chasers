// AI 小幫手：右下角的聊天視窗，只有核准的隊員會載入。
// 回答來自後端（後端再去問 Claude）；所有文字一律以文字節點顯示。
// 小幫手不能直接改資料：它提議的地點要按「加入」才會寫入。
import { api, errorText, ApiError } from './api.js';
import { h, toast, withBusy } from './ui.js';
import { createRaceStore, currentRaceStore } from './race-store.js';
import { checkLookup, resolveLookup, timeAnswer } from './relay-answer.js';
import { clock } from './relay-calc.js';

const MAX_QUESTION = 500; // 與後端相同
const MAX_TURNS = 12; // 一次帶給後端的對話則數，與後端相同
const STORE_KEY = 'chatLog';
const CHAT_TIMEOUT_MS = 90000; // 等超過這麼久就當作沒回應，不讓畫面一直卡在「想一下」
const CATEGORY = { food: '美食', sight: '景點', stay: '住宿', trip: '去回程路線與休息點', other: '其他' };
const EXAMPLES = ['我跑哪幾棒？', '哪一棒最長？', '幫我加東河包子'];
const FRESH_MS = 30000; // 沒有棒次頁的 store 可用時，資料超過這麼久就重新讀一次

/** 對話留在這個分頁，換頁還在，關掉分頁就清掉。 */
function readLog() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY));
    if (!Array.isArray(saved)) return [];
    return saved.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
      .map((m) => ({
        role: m.role, text: m.text, ...(m.note ? { note: true } : {}),
        // 只存「問的是哪一棒」，時間每次顯示時重新向棒次表取，不留舊答案
        ...(Array.isArray(m.lookups) ? { lookups: m.lookups.map(checkLookup).filter(Boolean).slice(0, 3) } : {}),
      })).slice(-40);
  } catch {
    return [];
  }
}
function writeLog(log) {
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify(log.slice(-40))); } catch { /* 存不了就只留在記憶體 */ }
}

export function mountChat(me) {
  if (document.getElementById('chat-open')) return;
  let log = readLog();
  let busy = false;

  const list = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite', 'aria-label': '對話' });
  const input = h('textarea', { rows: 1, maxlength: MAX_QUESTION, placeholder: '問棒次、車輛或地點', 'aria-label': '訊息' });
  const send = h('button', { type: 'submit', class: 'btn' }, '送出');
  const left = h('span', { class: 'muted chat-left' });
  const form = h('form', { class: 'chat-form' }, input, send);
  const dialog = h('dialog', { id: 'chat', class: 'chat', 'aria-labelledby': 'chat-title' },
    h('div', { class: 'chat-head' },
      h('h2', { id: 'chat-title' }, '小幫手'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => { if (!busy) clear(); } }, '清除對話'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-small', onclick: () => dialog.close() }, '關閉')),
    list, form,
    h('p', { class: 'muted chat-foot' }, 'AI 的回答可能有錯，賽事規定以大會公告為準。對話會送到 Anthropic 處理，請不要輸入個人資料。 ', left));
  const opener = h('button', { type: 'button', id: 'chat-open', class: 'chat-open', 'aria-haspopup': 'dialog', onclick: open }, '問小幫手');
  document.body.append(opener, dialog);

  function bubble(role, text) {
    return h('div', { class: `chat-msg chat-${role}` }, text);
  }
  function scrollDown() { list.scrollTop = list.scrollHeight; }

  /** 把隊員對確認卡的選擇記進對話（畫面上不顯示），小幫手下一題才知道結果。 */
  function remember(text) {
    log.push({ role: 'user', text, note: true });
    writeLog(log);
  }

  function proposalCard(proposal) {
    const card = h('div', { class: 'chat-card' });
    const add = h('button', {
      type: 'button', class: 'btn', onclick: (event) => withBusy(event.currentTarget, async () => {
        try {
          await api('savePlace', { category: proposal.category, name: proposal.name, mapUrl: '', note: proposal.note });
          card.replaceChildren(h('p', {}, `已加入${CATEGORY[proposal.category]}：${proposal.name}。 `, h('a', { href: './route.html' }, '到地點頁看看')));
          window.dispatchEvent(new CustomEvent('places:changed'));
          remember(`（我按了「加入」，「${proposal.name}」已經加進地點清單）`);
        } catch (error) {
          toast(errorText(error), 'error');
        }
      }),
    }, '加入');
    // 原生的 append 會把 null 印成文字，所以先濾掉
    card.append(...[
      h('p', {}, h('strong', {}, proposal.name), h('span', { class: 'muted' }, `　${CATEGORY[proposal.category] || '其他'}`)),
      proposal.note ? h('p', { class: 'muted' }, proposal.note) : null,
      h('div', { class: 'btn-row' }, add,
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => {
            card.replaceChildren(h('p', { class: 'muted' }, '好，沒有加入。'));
            remember(`（我按了「不用」，沒有把「${proposal.name}」加進地點清單）`);
          },
        }, '不用')),
    ].filter(Boolean));
    return card;
  }

  // ---- 時間答案卡：小幫手只說「問的是第幾棒」，時間由棒次表的計算提供 ----
  let ownStore = null;
  let ownLoaded = 0;
  /** 這一頁有棒次資料就用同一份（答案和畫面一致）；沒有才自己讀。讀不到回傳 null。 */
  async function raceData() {
    const page = currentRaceStore();
    if (page) {
      if (!page.data) await page.loadLegs({ silent: true }).catch(() => {});
      return page.data ? page : null;
    }
    ownStore ??= createRaceStore(me, { page: false });
    if (!ownStore.data) ownStore.restore();
    if (Date.now() - ownLoaded > FRESH_MS) {
      await Promise.all([ownStore.loadLegs({ silent: true }).catch(() => {}), ownStore.loadTrack()]);
      ownLoaded = Date.now();
    }
    return ownStore.data ? ownStore : null;
  }
  const relayLink = () => h('a', { href: './relay.html' }, '到棒次表看');

  const liveCards = new Set(); // 畫面上的時間卡：進度更新時重畫，開著聊天等交棒也不會停在舊答案
  let watched = null;
  function watch(store) {
    if (watched === store) return;
    watched = store;
    store.subscribe(() => { if (dialog.open) liveCards.forEach((render) => render(store)); });
  }

  function timeCard(lookup) {
    const label = lookup.leg === 'my_next' ? '你的下一棒' : `第 ${lookup.leg} 棒`;
    const card = h('div', { class: 'chat-card chat-time' }, h('p', { class: 'muted' }, `正在向棒次表查${label}…`));
    const render = (store) => {
      const view = store.view();
      const found = resolveLookup(lookup, { view, data: store.data, nickname: me?.nickname || '' });
      if (!found) {
        card.replaceChildren(h('p', {}, '找不到你接下來要跑的棒次：可能還沒排你的棒次，或你的棒次都跑完了。 ', relayLink()));
        return;
      }
      const sync = store.sync;
      const answer = timeAnswer(found, {
        view, data: store.data, pending: store.pendingEvents(),
        status: { practice: store.practice, problem: sync.problem, lastSync: sync.lastSync, legsBehind: sync.legsBehind, hasTrack: sync.hasTrack },
      });
      card.dataset.leg = String(answer.leg);
      card.replaceChildren(...[
        h('p', {}, h('strong', {}, answer.title), lookup.leg === 'my_next' ? h('span', { class: 'muted' }, '　你的下一棒') : null),
        // 資料可能不是最新的、或建立在還沒確認的紀錄上：先講，再給數字
        ...answer.notes.map((note) => h('p', { class: 'chat-note' }, note)),
        h('dl', { class: 'chat-times' }, answer.rows.flatMap((row) => [
          h('dt', { class: row.asked ? 'asked' : '' }, row.label),
          h('dd', { class: row.asked ? 'asked' : '', 'data-key': row.key, 'data-source': row.source },
            h('span', { class: 'chat-time-value' }, row.text), h('span', { class: 'muted' }, `　${row.sourceText}`)),
        ])),
        answer.plan ? h('p', { class: 'muted chat-plan' }, `原計畫：${answer.plan.text}`) : null,
        h('p', { class: 'muted' }, `${answer.scenarioNote}台灣時間，${clock(answer.at)} 計算。 `, relayLink()),
      ].filter(Boolean));
    };
    liveCards.add(render);
    raceData().then((store) => {
      if (!store) {
        liveCards.delete(render);
        card.replaceChildren(h('p', {}, `現在讀不到棒次資料，沒辦法顯示${label}的時間。 `, relayLink()));
        return;
      }
      render(store);
      watch(store);
      scrollDown();
    }).catch(() => {
      liveCards.delete(render);
      card.replaceChildren(h('p', {}, '時間卡顯示失敗。 ', relayLink()));
    });
    return card;
  }

  function draw() {
    list.replaceChildren();
    liveCards.clear();
    if (!log.some((message) => !message.note)) {
      list.append(
        h('p', { class: 'muted' }, '我知道棒次表、車輛分配和地點清單。可以這樣問：'),
        h('div', { class: 'btn-row' }, EXAMPLES.map((text) => h('button', {
          type: 'button', class: 'btn btn-ghost btn-small', onclick: () => ask(text),
        }, text))));
      return;
    }
    for (const message of log) {
      if (message.note) continue;
      list.append(bubble(message.role, message.text), ...(message.lookups || []).map(timeCard));
    }
    scrollDown();
  }

  function clear() {
    log = [];
    writeLog(log);
    draw();
    input.focus();
  }

  async function ask(question) {
    const text = String(question).trim();
    if (!text || busy) return;
    if (!log.some((message) => !message.note)) list.replaceChildren();
    busy = true;
    send.disabled = true;
    log.push({ role: 'user', text });
    list.append(bubble('user', text));
    // 等回答時三個點輪流跳動；朗讀軟體只念「想一下」
    const waiting = h('div', { class: 'chat-msg chat-assistant chat-wait', role: 'status' }, '想一下',
      h('span', { class: 'chat-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')));
    list.append(waiting);
    scrollDown();
    try {
      // 最後一則一定是剛問的問題；太舊的對話不帶
      const result = await Promise.race([
        api('chat', { messages: log.slice(-MAX_TURNS + 1).map(({ role, text: body }) => ({ role, text: body })) }),
        new Promise((_, reject) => { setTimeout(() => reject(new ApiError('TIMEOUT', '小幫手回應太久了，請再問一次。')), CHAT_TIMEOUT_MS); }),
      ]);
      const lookups = (result.lookups || []).map(checkLookup).filter(Boolean).slice(0, 3);
      log.push({ role: 'assistant', text: result.reply, ...(lookups.length ? { lookups } : {}) });
      waiting.replaceWith(bubble('assistant', result.reply), ...lookups.map(timeCard), ...(result.proposals || []).map(proposalCard));
      left.textContent = Number.isInteger(result.remaining) ? `今天還能問 ${result.remaining} 則。` : '';
    } catch (error) {
      log.pop(); // 沒問成功的不留在紀錄裡，免得下一次帶著沒有回答的問題
      // 離線時小幫手不能用，但棒次表離線也看得到
      waiting.replaceWith(h('div', { class: 'chat-msg chat-error', role: 'alert' }, errorText(error),
        ...(error.code === 'NETWORK' ? [' 棒次時間可以直接', relayLink(), '，離線也看得到。'] : [])));
      if (!input.value) input.value = text;
    } finally {
      busy = false;
      send.disabled = false;
      writeLog(log);
      scrollDown();
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value;
    if (!text.trim() || busy) return;
    input.value = '';
    ask(text);
  });
  // 電腦上 Enter 送出、Shift+Enter 換行；手機鍵盤的換行鍵維持換行
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) {
      event.preventDefault();
      send.click(); // requestSubmit() 要 iOS 16
    }
  });
  // iPhone 打開鍵盤時，視窗的高度不會跟著變，整個聊天視窗會被往上推出畫面、下面露出底頁。
  // 所以鍵盤打開的期間，改用「真正看得到的範圍」決定位置和高度（只有手機的滿版樣式會用到）。
  const seen = window.visualViewport;
  function fit() {
    if (!dialog.open || !seen || seen.scale > 1.05) return; // 使用者自己放大畫面時不動
    const keyboard = document.documentElement.clientHeight - seen.height > 120;
    const wasDown = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    dialog.classList.toggle('with-keyboard', keyboard);
    dialog.style.setProperty('--seen-top', `${Math.max(0, seen.offsetTop)}px`);
    dialog.style.setProperty('--seen-height', `${seen.height}px`);
    if (wasDown && log.length) scrollDown();
  }
  seen?.addEventListener('resize', fit);
  seen?.addEventListener('scroll', fit);
  dialog.addEventListener('close', () => { dialog.classList.remove('with-keyboard'); opener.focus(); });
  // 點視窗外面的暗色區域也能關
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });

  function open() {
    draw();
    dialog.showModal();
    input.focus();
    fit();
  }
}
