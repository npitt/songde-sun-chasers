// 首頁橫幅的新場景：載圖、換場、人車、暫停。只在 index.html 的 data-scene="sea" 時由 home.js 動態載入。
// 時間、月相、天氣跟著 sky.js 走；每圈演什麼由 hero-plan.js 排；元素與圖由 hero-art.js 產生。
// 圖全部備妥才蓋上新場景；還沒好、載不到或瀏覽器太舊時，畫面留在原本的橫幅。執行中出錯就整個拆掉，退回原本的橫幅。
//
// 對時：整個場景只有一個時鐘 now()，暫停時不走。每圈的動畫都從該圈開始算、長度都等於圈長；
// 換圈與換場由動畫自己的 finish 事件觸發，不用計時器，所以分頁隱藏或睡眠後不會補跑。
import { isMock } from './session.js';
import { onSky, refreshSky, suspend, CAR_CHEERS, AID_CHEERS, REPLIES, ANY_REPLY, DOG_LINES, DOG_REPLIES } from './sky.js';
import { sunRise, sunSet, dawnAt, moonHidden, msToNext } from './sky-clock.js';
import { moonPath } from './moon.js';
import { makeStage, makeScene, setCar, fillImages, setUrls, drawStars } from './hero-art.js';
import { TONES, CARS, BREAKS } from './hero-images.js';
import { drawLap, layoutLap, carryOver, sameTiming, dropPassing, initialState, parkedCarX, xAt, SIZE, SAY } from './hero-plan.js';

// 示範模式的網址參數；正式模式一律不讀
const params = isMock ? new URLSearchParams(location.search) : new URLSearchParams();
const SWAP = 1500; // 換場的長度（毫秒），同 hero-scene.css
const MORPH = 3000; // 日落→黃昏在同一片風景上漸暗的長度，同 hero-scene.css
const SUN_OUT = 250; // 第一次淡入前，原本的太陽／月亮先退掉的時間，才不會同時有兩顆
const PRELOAD = 5 * 60000; // 離下一段天色多久以內先載下一組圖
const LEAP = 150000; // sky.js 每分鐘通知一次；隔這麼久才來，表示裝置睡過
const WHEEL = 0.19333; // 車輪直徑 ÷ 車寬，同 hero-scene.css 的 --wheel-d
const oneOf = (list) => list[Math.floor(Math.random() * list.length)];
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// 示範參數：?stop=drink|photo|aid、?extra=buddy|chase|none、?event=car|aid|dog|train|none，?car=5 等指定幾秒後出現
const extra = params.get('extra');
const force = { stop: params.get('stop'), event: params.get('event'), ...(extra && { buddy: extra === 'buddy', chase: extra === 'chase' }) };
const firstTimes = Object.fromEntries(['car', 'dog', 'train'].filter((name) => params.has(name)).map((name) => [name, Number(params.get(name)) || 0]));
const frame = Number.parseFloat(params.get('frame')); // ?frame=秒：第一圈停在該秒
const frozen = frame >= 0;

function loadStyle() {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../css/hero-scene.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); reject(new Error('hero-scene.css')); };
    document.head.append(link);
  });
}

// ── 圖片：先在背景載好、解碼完，才交給畫面用 ──
const images = new Map(); // 網址 → { image, ready, done }；留著 image，換上去時才不必重新解碼
function loadImage(url) {
  let item = images.get(url);
  if (!item) {
    const image = new Image();
    image.fetchPriority = 'low';
    item = { image, done: false };
    item.ready = new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; })
      .then(() => image.decode().catch(() => {}))
      .then(() => { item.done = true; }, () => { images.delete(url); }); // 失敗的下次再試
    images.set(url, item);
    image.src = url;
  }
  return item.ready;
}

/** 第一次來時 Service Worker 還沒接手，圖沒經過它；接手後再要一次，下次離線才看得到。 */
function cacheLater() {
  const worker = navigator.serviceWorker;
  if (!worker || worker.controller) return;
  worker.addEventListener('controllerchange', () => { for (const url of images.keys()) fetch(url).catch(() => {}); }, { once: true });
}

/** 在首頁的橫幅裝上新場景；hero 是 .hero，舊橫幅要先由 sky.js 的 mountHero 畫好。 */
export async function mountScene(hero) {
  if (!CSS.supports('width', '1cqw') || !Element.prototype.animate || !document.timeline || navigator.connection?.saveData) return;
  try { await loadStyle(); } catch {
    window.addEventListener('online', () => mountScene(hero), { once: true });
    return;
  }

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const cars = {}; // 每次開頁、每個時段各抽一台，只載那一台的圖；日落與黃昏是同一景，用同一台
  const ride = CARS.includes(params.get('ride')) ? params.get('ride') : null; // 示範時指定的車不替換
  const slot = (name) => (name === 'dusk' ? 'sunset' : name);
  const carFor = (name) => (cars[slot(name)] ??= ride ?? oneOf(CARS));
  const options = (name) => ({ tone: name, width: innerWidth, car: carFor(name) });
  const loaded = (name) => setUrls(options(name)).every((url) => images.get(url)?.done);

  let sky = null; // sky.js 給的最新快照
  let lastSky = 0;
  let late = false; // 裝置睡過：不等這一圈結束就換場
  let root = null; // 整個場景的外框
  let slots;
  let scene; // 目前風景的三層
  let tone; // 目前風景的時段；和 sky.sky 不同時表示等著換場
  let drawn = ''; // 畫面上用的是哪一組圖
  let shown = false;
  let inView = true;
  const $ = (selector) => root.querySelector(selector);

  // ── 出錯就退場：拆掉新場景、還原舊橫幅，這次開頁不再嘗試 ──
  let dead = false;
  let stop = () => {}; // 取消訂閱與觀察
  /** 包住每個進入點（事件、動畫結束、下一格畫面、圖載好）；裡面任何一步丟錯都走 fail。 */
  const safe = (run) => (...args) => {
    if (dead) return;
    try { run(...args); } catch (error) { fail(error); }
  };
  function fail(error) {
    if (dead) return;
    dead = true;
    console.error(error);
    cancelAnimationFrame(resuming);
    restore();
    root?.remove();
    for (const a of [...(lap?.moves ?? []), ...(change?.marks ?? [])]) a.cancel();
    stop();
  }

  // ── 時鐘（秒）。用動畫的時間軸計時，和動畫永遠對得上 ──
  let played = 0;
  let since = null; // 暫停時是 null
  const timeline = () => Number(document.timeline.currentTime);
  const now = () => played + (since === null ? 0 : (timeline() - since) / 1000);
  /** 時鐘上的某一刻，換成動畫的 startTime。 */
  const startOf = (seconds) => since - played * 1000 + seconds * 1000;

  // ── 時段的樣子 ──

  /** 太陽、月亮、天光依現在時間移動。不看 sky.sky，所以等換場時停在該時段的結尾。 */
  function paintLight() {
    const { hour, phase, moon } = sky;
    const set = (name, value) => { for (const part of Object.values(scene)) part.style.setProperty(name, value); };
    if (tone === 'sunrise') set('--s', sunRise(hour).toFixed(4));
    if (tone === 'sunset') {
      set('--s', sunSet(hour).toFixed(4));
      root.style.setProperty('--sink', sunSet(hour).toFixed(4));
    }
    if (tone === 'dawn') set('--dawn', dawnAt(hour).toFixed(4));
    if (tone !== 'night' && tone !== 'dawn') return;
    const hidden = moonHidden(moon, phase);
    scene.far.querySelector('.sb-moon-lit').setAttribute('d', moonPath(phase));
    set('--mp', hidden ? 0.5 : moon.toFixed(4));
    set('--lit', ((1 - Math.cos(2 * Math.PI * phase)) / 2).toFixed(3));
    scene.far.toggleAttribute('data-no-moon', hidden);
    hideBehindMoon();
  }

  const moonBox = (box) => {
    const m = scene.far.querySelector('.sb-moon')?.getBoundingClientRect();
    return m?.width ? { left: m.left - box.left, right: m.right - box.left, top: m.top - box.top, bottom: m.bottom - box.top } : null;
  };
  /** 月亮移到星星前面時把星星收起來；不重撒，其他星星才不會跳位置。 */
  function hideBehindMoon() {
    const m = moonBox(hero.getBoundingClientRect());
    for (const star of scene.far.querySelectorAll('.sb-stars circle')) {
      const [x, y] = [Number(star.getAttribute('cx')), Number(star.getAttribute('cy'))];
      star.style.visibility = m && x > m.left - 6 && x < m.right + 6 && y > m.top - 6 && y < m.bottom + 6 ? 'hidden' : '';
    }
  }
  function paintStars() {
    if (!['night', 'dusk', 'dawn'].includes(tone) || !shown) return;
    const box = hero.getBoundingClientRect();
    const avoid = [];
    const add = (r) => avoid.push({ left: r.left - box.left, right: r.right - box.left, top: r.top - box.top, bottom: r.bottom - box.top });
    for (const el of hero.querySelectorAll('h1, .hero-text p')) {
      const range = document.createRange();
      range.selectNodeContents(el);
      for (const r of range.getClientRects()) add(r);
    }
    for (const el of hero.querySelectorAll('.count-unit')) add(el.getBoundingClientRect());
    const m = moonBox(box);
    if (m) avoid.push({ left: m.left - 12, right: m.right + 12, top: m.top - 12, bottom: m.bottom + 12 });
    for (const svg of slots.far.querySelectorAll('[data-tone="dusk"], [data-tone="night"], [data-tone="dawn"]')) drawStars(svg.querySelector('.sb-stars'), box, { dusk: tone === 'dusk', avoid });
  }

  /** 換場與山的漂移對到同一個時鐘。動畫是樣式產生的，重建（例如切換減少動態效果）後要再對一次。 */
  function align() {
    if (since === null || !root) return;
    for (const a of root.getAnimations({ subtree: true })) {
      const host = a.animationName && a.effect.target.closest('[data-born]');
      if (!host || a.playState !== 'running') continue;
      const start = startOf(a.animationName === 'sb-out' ? change?.at ?? 0 : Number(host.dataset.born));
      if (Math.abs((a.startTime ?? Infinity) - start) > 5) a.startTime = start;
    }
  }

  // ── 換場 ──
  let change = null; // 淡化中：{ at, old, marks }；old 是結束時要移除的三層
  function dress() { // 人車與燈光換成目前時段
    root.dataset.tone = tone;
    root.style.setProperty('--sink', sunSet(sky.hour).toFixed(4));
  }
  function endChange() {
    if (!change) return;
    for (const mark of change.marks) mark.cancel();
    for (const part of Object.values(change.old)) part.remove();
    for (const part of Object.values(scene)) part.classList.remove('sb-enter');
    const { morph } = change;
    change = null;
    if (morph) retone();
    dress();
    // 用不到的圖放掉
    const keep = new Set([tone, sky.sky, nextTone()].flatMap((name) => setUrls(options(name))));
    for (const url of images.keys()) if (!keep.has(url)) images.delete(url);
  }
  const mark = (time, run) => { const a = root.animate([], { duration: time }); a.onfinish = safe(run); change.marks.push(a); };

  // 日落→黃昏是同一片山、田、鐵道與路：不退景，原來的節點全程留著，火車、雲、山的漂移都不中斷。
  // 另放一份黃昏的樣子，和原來那份等速對調、相加混色（見 hero-scene.css 的 .sb-over），霞光、雲與邊緣等半透明處才不會變成兩份；
  // 對調完把原來的節點改成黃昏、收掉另一份
  const sameView = () => tone === 'sunset' && sky.sky === 'dusk';
  function retone() {
    for (const part of Object.values(scene)) part.dataset.tone = tone;
    root.removeAttribute('data-morph');
    paintStars();
  }
  function morph(fade) {
    endChange();
    tone = sky.sky;
    late = false;
    if (!fade) { retone(); dress(); return; }
    const over = makeScene(tone, { ...options(tone), born: Number(scene.far.dataset.born) });
    change = { at: now(), old: over, morph: true, marks: [] };
    for (const [name, part] of Object.entries(over)) {
      part.classList.add('sb-over');
      slots[name].append(part);
      change.marks.push(part.animate({ opacity: [0, 1] }, { duration: MORPH, fill: 'both' }), scene[name].animate({ opacity: [1, 0] }, { duration: MORPH, fill: 'both' }));
      // 雲、山的漂移照原來那份的進度走
      const from = scene[name].getAnimations({ subtree: true }).filter((a) => a.animationName);
      const to = part.getAnimations({ subtree: true }).filter((a) => a.animationName);
      if (from.length === to.length) to.forEach((a, i) => { a.startTime = from[i].startTime; });
    }
    paintStars();
    root.dataset.morph = '';
    dress();
    mark(MORPH, endChange);
  }

  function swap(fade) {
    endChange();
    const old = scene;
    const at = now();
    tone = sky.sky;
    late = false;
    scene = makeScene(tone, { ...options(tone), born: at });
    for (const [name, part] of Object.entries(scene)) {
      if (fade) { part.classList.add('sb-enter'); old[name].classList.add('sb-leave'); }
      slots[name].append(part);
    }
    setCar(root, carFor(tone));
    refill();
    change = { at, old, marks: [] };
    if (fade) {
      mark(SWAP / 2, dress);
      mark(SWAP, endChange);
    } else endChange();
    paintLight();
    paintStars();
    align();
  }
  function refill() {
    fillImages(root, options(tone));
    drawn = setUrls(options(tone)).join();
  }

  // ── 一圈 ──
  let lap = null; // { draw, start, words, plan, moves }
  let plans; // 各種事件下次到期的時間
  const geometry = () => {
    const geo = { width: hero.clientWidth, height: hero.clientHeight, desktop: innerWidth >= BREAKS.wide };
    if (tone === 'sunrise') geo.sunX = scene.far.querySelector('.sb-sun').getBoundingClientRect().left - hero.getBoundingClientRect().left;
    return geo;
  };

  function startLap(start = now()) {
    plans ??= initialState(start, Math.random, firstTimes);
    const { draw, state } = drawLap({ ...geometry(), now: start, tone, rain: sky.rain, reduced: calm.matches, force, state: plans });
    plans = state;
    playLap(draw, start);
  }
  function playLap(draw, start) {
    const car = oneOf(CAR_CHEERS);
    const words = { aid: oneOf(AID_CHEERS), car, carReply: REPLIES[car] ?? oneOf(ANY_REPLY), dog: oneOf(DOG_LINES), dogReply: oneOf(DOG_REPLIES), caught: '追到了！' };
    const old = lap;
    lap = { draw, start, words, moves: [] };
    layout();
    for (const move of old?.moves ?? []) move.cancel();
  }
  function nextLap() {
    if (sky.sky !== tone && loaded(sky.sky)) (sameView() ? morph : swap)(true);
    startLap();
  }

  /** 依目前尺寸排出這一圈的全部動畫；改寬度時重排，時間接著走。 */
  function layout() {
    const geo = geometry();
    let plan = layoutLap(lap.draw, geo);
    // 重排時圈長或停靠時刻變了（手機轉向）：取消路過的事件，挪動這一圈的起點接在跑者的同一個進度上
    if (lap.plan && !sameTiming(lap.plan, plan)) {
      lap.draw = dropPassing(lap.draw);
      plan = layoutLap(lap.draw, geo);
      lap.start = now() - carryOver(lap.plan, plan, now() - lap.start);
    }
    const { duration, tracks, stop, says } = plan;
    const old = lap.moves;
    lap.plan = plan;
    lap.moves = [];
    // frames 的 t 是這一圈的第幾秒；每支動畫都涵蓋整圈，頭尾補上
    const play = (el, frames) => {
      const list = frames.map(({ t, ...rest }) => ({ offset: clamp(t / duration, 0, 1), ...rest }));
      if (list[0].offset > 0) list.unshift({ ...list[0], offset: 0, easing: 'linear' });
      const end = list[list.length - 1]; // Array.at 要 iOS 15.4
      if (end.offset < 1) list.push({ ...end, offset: 1 });
      const move = el.animate(list, { duration: duration * 1000, fill: 'both' });
      lap.moves.push(move);
      return move;
    };
    const travel = (el, track, style = (x) => ({ transform: `translateX(${x.toFixed(2)}px)` })) => play(el, track.map(({ t, x, ease }) => ({ t, easing: ease, ...style(x) })));
    // steps：[秒, 透明度]，各用 fade 秒變過去
    const appear = (el, steps, fade = 0) => play(el, steps.flatMap(([t, opacity], i) => (i ? [{ t, opacity: steps[i - 1][1], easing: fade ? 'linear' : 'step-end' }, { t: t + fade, opacity }] : [{ t, opacity }])));

    travel($('.sb-runner'), tracks.runner).onfinish = safe(nextLap);
    if (tracks.buddy) travel($('.sb-buddy'), tracks.buddy);
    // 這一圈沒出場的陪跑與狗停掉小循環（在畫面外也照樣耗效能）
    $('.sb-buddy').toggleAttribute('data-off', !tracks.buddy);
    $('.sb-dog').toggleAttribute('data-off', !tracks.dog);
    // 頭燈的光束伸在人前面，進場時淡入才不會突然冒出來
    for (const beam of root.querySelectorAll('.sb-fig .sb-beam-fade')) appear(beam, [[0, 0], [0.1, 1]], 1);
    if (stop) {
      for (const el of root.querySelectorAll('.sb-runner :is(.sb-running, .sb-umbrella)')) appear(el, [[0, 1], [stop.from, 0], [stop.to, 1]]);
      appear($(stop.kind === 'photo' ? '.sb-photo' : '.sb-drinking'), [[0, 0], [stop.from, 1], [stop.to, 0]]);
      if (stop.flashes.length) play($('.sb-flash'), stop.flashes.flatMap((t) => [{ t: t - 0.05, opacity: 0 }, { t, opacity: 1 }, { t: t + 0.3, opacity: 0 }]));
    }

    const car = $('.sb-car');
    const carTrack = tracks.car ?? tracks.aidCar;
    car.style.transform = calm.matches ? `translateX(${parkedCarX(geo)}px)` : ''; // 減少動態時停在路邊
    if (carTrack) {
      const radius = (car.offsetWidth * WHEEL) / 2;
      travel(car, carTrack);
      for (const wheel of car.querySelectorAll('.sb-car-wheel')) travel(wheel, carTrack, (x) => ({ transform: `rotate(${((x - carTrack[0].x) / radius).toFixed(3)}rad)` }));
      appear(car.querySelector('.sb-beam-fade'), [[carTrack[0].t, 0], [carTrack[0].t + 0.1, 1]], 1.2);
    }
    if (tracks.aidCar) {
      // 煞車與起步時車身點一下頭
      const [, , parked, go] = tracks.aidCar.map((key) => key.t);
      const nod = [[parked - 0.5, 0], [parked - 0.15, 1.4], [parked + 0.15, -0.6], [parked + 0.4, 0], [go, 0], [go + 0.25, -0.9], [go + 0.65, 0]];
      play(car.querySelector('.sb-car-lean'), nod.map(([t, turn]) => ({ t, transform: `rotate(${turn}deg)` })));
      const crew = $('.sb-crew');
      travel(crew, tracks.crew);
      appear(crew, plan.opacity.crew.map((key) => [key.t, key.opacity]).slice(0, 3), 0.25);
    }
    if (tracks.dog) travel($('.sb-dog'), tracks.dog);
    if (tracks.train) for (const train of slots.far.querySelectorAll('.sb-train')) travel(train, tracks.train);

    const speakers = { runner: ['.sb-runner', SIZE.runner], car: ['.sb-car', car.offsetWidth], aidCar: ['.sb-car', car.offsetWidth], dog: ['.sb-dog', SIZE.dog] };
    for (const { who, at, kind } of says) {
      const [selector, size] = speakers[who];
      const el = $(`${selector} .sb-say`);
      el.textContent = lap.words[kind];
      const half = el.offsetWidth / 2;
      if (2 * half > geo.width - 12) continue; // 放不下就不說
      const long = who === 'aidCar' ? SAY.aid : SAY.other;
      // 說話的人在移動：泡泡夾在橫幅內，左右各留 6px
      play(el, [0, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85, 1].map((share, i, all) => {
        const t = at + share * long;
        const x = xAt(tracks[who], t) + size / 2;
        const shift = clamp(x, 6 + half, geo.width - 6 - half) - x;
        return { t, opacity: i === 0 || i === all.length - 1 ? 0 : 1, transform: `translateX(calc(-50% + ${shift.toFixed(1)}px)) scale(${i ? 1 : 0.7})` };
      }));
    }
    if (plan.chase) {
      const flash = (t, size) => ({ t: plan.chase.at + t, transform: `translate(-50%, -50%) scale(${size})` });
      play(scene.far.querySelector('.sb-sun i'), [flash(0, 1), flash(0.36, 1.22), flash(1.2, 1)]);
    }

    for (const move of lap.moves) sync(move);
    for (const move of old) move.cancel();
  }
  /** 把一支這一圈的動畫接到時鐘上。 */
  function sync(move) {
    if (since === null) { move.pause(); move.currentTime = (now() - lap.start) * 1000; } else { move.play(); move.startTime = startOf(lap.start); }
  }

  // ── 顯示、收起、暫停 ──
  let fadeIn = null;
  let sunOut = null; // 舊橫幅的太陽／月亮先退掉
  let resuming = 0;
  const still = () => since === null || calm.matches; // 沒有人看得到動畫：直接換，不淡化

  function moveFocus(from, to) { if (from && document.activeElement === from) to?.focus({ preventScroll: true }); }
  function show() {
    if (shown) return;
    shown = true;
    root.hidden = false;
    const done = () => {
      fadeIn = null;
      hero.dataset.sceneOn = '';
      sunOut?.cancel(); // 舊的已經收起來，不必再壓著
      sunOut = null;
      suspend(hero, true);
      moveFocus(hero.querySelector('#runner'), $('.sb-runner'));
    };
    updatePause();
    paintLight();
    paintStars();
    if (document.hidden || !inView || calm.matches || frozen) { done(); return; }
    sunOut = hero.querySelector('.hero-sun')?.animate({ opacity: 0 }, { duration: SUN_OUT, fill: 'forwards' });
    fadeIn = root.animate({ opacity: [0, 1] }, { duration: 800, delay: SUN_OUT, fill: 'backwards' });
    fadeIn.onfinish = safe(done);
  }
  /** 還原舊橫幅。 */
  function restore() {
    fadeIn?.cancel();
    sunOut?.cancel();
    fadeIn = sunOut = null;
    delete hero.dataset.sceneOn;
    suspend(hero, false);
    moveFocus(root?.querySelector('.sb-runner'), hero.querySelector('#runner'));
  }
  /** 退回原本的橫幅。 */
  function hide() {
    if (!shown) return;
    shown = false;
    restore();
    root.hidden = true;
    updatePause();
  }

  function updatePause() {
    if (!root) return;
    const pause = document.hidden || !inView || !shown || frozen;
    cancelAnimationFrame(resuming);
    if (pause) {
      if (since !== null) { played = now(); since = null; }
      root.dataset.paused = '';
      endChange();
      for (const move of lap?.moves ?? []) sync(move);
      apply();
    } else if (since === null) {
      // 時間軸在分頁隱藏後要等下一格畫面才更新，太早讀會把隱藏的時間算進去
      resuming = requestAnimationFrame(safe(() => {
        since = timeline();
        delete root.dataset.paused;
        for (const move of lap.moves) sync(move);
        align();
      }));
    }
  }

  // ── 什麼時候載圖、什麼時候換 ──
  const nextTone = () => TONES[(TONES.indexOf(sky.sky) + 1) % TONES.length];
  const loading = new Set();
  async function load(name) {
    const want = options(name);
    const urls = setUrls(want);
    const key = urls.join();
    if (loaded(name) || loading.has(key)) return;
    loading.add(key);
    await Promise.all(urls.map(loadImage));
    const missing = urls.filter((url) => !images.get(url)?.done);
    if (missing.length && !ride && !dead) {
      // 只缺車的圖（例如離線時只快取了另一台）：改用另一台，只試這一次；也載不到就照舊等下一次
      const car = CARS.find((other) => other !== want.car);
      const spare = setUrls({ ...want, car });
      if (missing.every((url) => !spare.includes(url))) {
        await Promise.all(spare.map(loadImage));
        if (spare.every((url) => images.get(url)?.done) && carFor(name) === want.car) cars[slot(name)] = car;
      }
    }
    loading.delete(key);
    safe(apply)();
    if (!dead && carFor(name) !== want.car) load(name); // 載圖途中換了車又轉向：補齊現在寬度的那一套（已齊就不做事）
  }
  /** 現在時段的圖備妥了就用上；還沒好就維持現狀，等圖到或下一分鐘再試。 */
  function apply() {
    if (!sky || !loaded(sky.sky)) return;
    if (root) root.hidden = false; // 量尺寸要先顯示
    if (!root) {
      build();
    } else if (sky.sky !== tone) {
      const wait = shown && !still() && !late;
      if (sameView()) {
        // 不退景，不必等這一圈跑完；只有車在路上時等它離場，車色才不會突然變
        if (wait && (lap.plan.tracks.car || lap.plan.tracks.aidCar)) return;
        if (setUrls(options(tone)).join() !== drawn) refill();
        morph(wait);
        layout();
        show();
        return;
      }
      if (wait) return; // 等這一圈跑完，人車都在畫面外才換
      swap(false);
      if (calm.matches && lap) layout(); else startLap(); // 減少動態時跑者接著跑，不從頭來
    } else if (setUrls(options(tone)).join() !== drawn) {
      refill();
      layout();
    }
    late = false; // 畫面已是現在的時段，下次換場照樣等這一圈跑完
    show();
  }
  function build() {
    tone = sky.sky;
    ({ root, slots } = makeStage(options(tone)));
    root.dataset.paused = '';
    played = frozen ? frame : 0;
    scene = makeScene(tone, options(tone));
    for (const [name, part] of Object.entries(scene)) slots[name].append(part);
    hero.append(root); // 放最後，淡入時才蓋得過原本的跑者；文字的 z-index 較高
    refill();
    dress();
    paintLight();
    // 點跑者的文字由 home.js 放進去，這裡只負責不讓泡泡超出橫幅
    $('.sb-runner').addEventListener('click', () => requestAnimationFrame(safe(() => {
      const cheer = $('.sb-cheer');
      const half = cheer.offsetWidth / 2;
      const at = (later) => xAt(lap.plan.tracks.runner, now() - lap.start + later) + SIZE.runner / 2;
      const over = Math.min(0, hero.clientWidth - 6 - half - at(1.4));
      cheer.style.setProperty('--nudge', `${(over || Math.max(0, 6 + half - at(0))).toFixed(1)}px`);
    })));
    startLap(0);
    if (frozen) for (const a of root.getAnimations({ subtree: true })) if (a.animationName) { a.pause(); a.currentTime = frame * 1000; }
  }

  cacheLater();
  const unsubscribe = onSky(safe((value) => {
    late ||= !!sky && Date.now() - lastSky > LEAP;
    lastSky = Date.now();
    sky = value;
    if (root) paintLight();
    apply();
    load(sky.sky);
    if (msToNext(sky.hour) < PRELOAD) load(nextTone());
  }));

  // 重新看得到時先更新天色（還在暫停，直接換場），再繼續播放
  const wake = safe(() => { if (!document.hidden) refreshSky(); updatePause(); });
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', (event) => { if (event.persisted) wake(); });
  window.addEventListener('online', safe(() => refreshSky()));
  const seen = new IntersectionObserver(safe((entries) => {
    inView = entries[entries.length - 1].isIntersecting;
    if (inView) refreshSky();
    updatePause();
  }));
  seen.observe(hero);

  // 切換減少動態效果：跑者從原地接著跑；樣式重建的動畫下一格再對時
  calm.addEventListener('change', safe(() => {
    if (!root) return;
    endChange();
    const { runner } = lap.plan.tracks;
    const x = xAt(runner, now() - lap.start);
    const draw = { ...lap.draw, reduced: calm.matches, event: 'none', stopKind: null, buddy: false, chase: false };
    const track = layoutLap(draw, geometry()).tracks.runner;
    const [a, b] = [track[0], track[track.length - 1]];
    playLap(draw, now() - clamp((x - a.x) / (b.x - a.x), 0, 0.999) * b.t);
    apply();
    requestAnimationFrame(safe(align));
  }));

  // 寬度改變：先看要不要換一套圖；另一套還沒載好就先退回原本的橫幅，不用錯比例的圖
  let size = '';
  let restar = 0;
  const watcher = new ResizeObserver(safe(() => {
    if (!root) { load(sky.sky); return; } // 還在載圖就轉向：馬上改載新寬度那一套
    const next = `${hero.clientWidth}x${hero.clientHeight}`;
    if (next !== size) {
      size = next;
      if (setUrls(options(tone)).join() !== drawn) {
        endChange();
        if (loaded(tone)) refill(); else { hide(); load(sky.sky); }
      }
      if (!shown && setUrls(options(tone)).join() === drawn) show();
      if (shown) layout();
    }
    clearTimeout(restar);
    restar = setTimeout(safe(() => { if (shown) { paintStars(); hideBehindMoon(); } }), 150);
  }));
  watcher.observe(hero);
  watcher.observe(hero.querySelector('.hero-text')); // 登入後文字可能變兩行，星星要重新避開
  stop = () => { unsubscribe(); seen.disconnect(); watcher.disconnect(); };
}
