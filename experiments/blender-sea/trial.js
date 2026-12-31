// 只做倒數、時段切換、頁面可見性、網址參數；位置一律交給 CSS。
(() => {
  const hero = document.querySelector('.hero');
  const actors = hero.querySelector('.actors');
  const SEG = 9; // 展示模式每段秒數
  // 圖載入失敗就藏起來，不露出破圖框；之後換圖載到了再顯示
  const toggleBroken = ({ target }) => {
    if (!(target instanceof HTMLImageElement)) return;
    target.style.visibility = target.naturalWidth ? '' : 'hidden';
    // 水田的壓暗色塊要等田的圖載到才顯示（見 trial.css 的 .fields::after）
    target.closest('.layer.fields')?.toggleAttribute('data-ready', !!target.naturalWidth);
  };
  hero.addEventListener('error', toggleBroken, true);
  hero.addEventListener('load', toggleBroken, true);
  // 腳本執行前就已經失敗的
  for (const img of hero.querySelectorAll('img[src]')) if (img.complete) toggleBroken({ target: img });
  const query = new URLSearchParams(location.search);
  const TONES = ['day', 'sunrise', 'sunset', 'dusk', 'night'];
  const WEST = ['sunset', 'dusk'];
  const demo = query.get('demo') === '1';
  const tone = TONES.includes(query.get('tone')) ? query.get('tone') : 'day';
  const frame = Number.parseFloat(query.get('frame'));
  // ?at=：不是有限的非負數就當沒給；大得離譜的值取一輪 45 秒的餘數
  const asked = Number.parseFloat(query.get('at'));
  const at = asked >= 45000 ? asked % 45 : asked;
  const frozen = demo && Number.isFinite(at) && at >= 0;
  if (query.get('cloud') === 'cloudy') hero.dataset.cloud = 'cloudy';

  // ── 月亮：升落與月相同 docs/js/sky.js、moon.js（0 = 朔、0.5 = 望） ──
  const given = (name) => {
    const v = Number.parseFloat(query.get(name));
    return v >= 0 && v <= 1 ? v % 1 : null;
  };
  const realPhase = () => {
    const days = (Date.now() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
    return (((days / 29.530588853) % 1) + 1) % 1;
  };
  // 升起後 12 小時內在天上：0 = 剛升起，1 = 落下
  const progressAt = (hour, phase) => ((hour - ((6 + phase * 24) % 24) + 48) % 24) / 12;
  const hourParam = () => {
    const text = query.get('hour') || '';
    const clock = text.match(/^(\d{1,2}):(\d{2})$/);
    const value = clock ? Number(clock[1]) + Number(clock[2]) / 60 : Number.parseFloat(text);
    if (!(value >= 0 && value <= 30)) return null;
    return value < 12 ? value + 24 : value;
  };
  const taipeiHour = () => ((Date.now() / 3600000 + 8) % 24);
  const moonNow = () => {
    let phase = given('moon');
    let hour = hourParam();
    // 展示模式固定用看得清楚的月亮
    if (phase === null && demo && hour === null) phase = 0.4;
    if (hour === null && phase !== null) {
      // 只給月相：挑夜裡月亮在右側半空的時間
      let best = 99;
      for (let h = 18; h <= 30; h += 0.25) {
        const miss = Math.abs(progressAt(h, phase) - 0.35);
        if (miss < best) { best = miss; hour = h; }
      }
    }
    phase ??= realPhase();
    hour ??= taipeiHour();
    return { phase, progress: progressAt(hour, phase) };
  };

  const setMoon = (scene) => {
    const { phase, progress } = moonNow();
    const waxing = phase < 0.5;
    const half = waxing ? phase : 1 - phase;
    const rx = Math.abs(Math.cos(2 * Math.PI * half)) * 50;
    const outer = waxing ? 1 : 0;
    const inner = half < 0.25 ? 1 - outer : outer;
    scene.querySelector('.moon-lit').setAttribute('d', `M50 0 A50 50 0 0 ${outer} 50 100 A${rx.toFixed(2)} 50 0 0 ${inner} 50 0 Z`);
    const lit = (1 - Math.cos(2 * Math.PI * phase)) / 2; // 被照亮的比例
    // 還沒升起、已移出右上角、或新月附近：沒有月亮也沒有月光帶
    const none = lit < 0.02 || progress < 0.01 || progress > 0.97;
    scene.style.setProperty('--lit', lit.toFixed(3));
    scene.style.setProperty('--mp', none ? 0.5 : progress.toFixed(4));
    scene.toggleAttribute('data-no-moon', none);
    if (scene.dataset.tone === hero.dataset.tone) hero.toggleAttribute('data-no-moon', none);
  };

  // 固定種子的亂數撒星星，避開文字、倒數方塊與月亮
  const drawStars = (scene) => {
    const box = hero.getBoundingClientRect();
    const dusk = scene.dataset.tone === 'dusk';
    const rects = [];
    for (const el of hero.querySelectorAll('h1, .hero-text p')) {
      const range = document.createRange();
      range.selectNodeContents(el);
      rects.push(...range.getClientRects());
    }
    for (const el of hero.querySelectorAll('.count-unit')) rects.push(el.getBoundingClientRect());
    const moon = scene.querySelector('.moon')?.getBoundingClientRect();
    if (moon?.width) rects.push(new DOMRect(moon.x - 12, moon.y - 12, moon.width + 24, moon.height + 24));
    let seed = 20270410;
    const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const height = dusk ? box.height * 0.36 : box.height - (215 * box.height) / 720 - 8;
    const count = Math.round((box.width * height) / (dusk ? 7000 : 1700));
    const stars = [];
    for (let tries = 0; stars.length < count && tries < count * 40; tries += 1) {
      const x = 5 + random() * (box.width - 10);
      const y = 5 + random() ** 1.25 * (height - 5); // 上方較密
      const px = box.x + x, py = box.y + y;
      if (rects.some((r) => px > r.left - 6 && px < r.right + 6 && py > r.top - 4 && py < r.bottom + 4)) continue;
      if (stars.some((s) => Math.hypot(s.x - x, s.y - y) < 11)) continue;
      stars.push({ x, y, r: 0.45 + random() ** 3 * (dusk ? 0.8 : 1.15), o: 0.35 + random() * (dusk ? 0.45 : 0.65), c: random() });
    }
    scene.querySelector('.stars').replaceChildren(...stars.map((s, i) => {
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      const set = { cx: s.x.toFixed(1), cy: s.y.toFixed(1), r: s.r.toFixed(2), 'fill-opacity': s.o.toFixed(2), fill: s.c < 0.2 ? '#ffe9c4' : s.c < 0.4 ? '#c8d8ff' : '#fff' };
      for (const [k, v] of Object.entries(set)) dot.setAttribute(k, v);
      if (i % 7 === 3) dot.setAttribute('class', `twinkle t${i % 3}`);
      return dot;
    }));
  };

  // 朝西山景的橫長圖層：中間一份、左右各一份鏡射，漂移時也不露邊
  const fillTiles = (scene) => {
    for (const layer of scene.querySelectorAll('[data-tile]')) {
      layer.replaceChildren(...['before', 'main', 'after'].map((place) => {
        const picture = document.createElement('picture');
        picture.className = place;
        const source = document.createElement('source');
        // 山景提早用桌機套，手機套鋪不滿會看到鏡射接縫；路面要和海邊的 shore 對齊，跟著它在 592 切換
        source.media = `(min-width: ${layer.dataset.tile === 'road' ? 592 : 430}px)`;
        source.srcset = `layers-west/${layer.dataset.tile}-desktop.webp`;
        const img = document.createElement('img');
        img.alt = '';
        img.src = `layers-west/${layer.dataset.tile}-mobile.webp`;
        picture.append(source, img);
        return picture;
      }));
    }
    for (const img of scene.querySelectorAll('img[data-west]')) img.src = `layers-west/${img.dataset.west}.webp`;
  };

  // 建一個時段的風景。born 是它在展示模式裡出現的秒數（一般模式為 0）
  const makeScene = (name, born = 0) => {
    const id = WEST.includes(name) ? 'scene-west' : 'scene-sea';
    const scene = document.importNode(document.getElementById(id).content.firstElementChild, true);
    scene.dataset.tone = name;
    scene.dataset.born = born;
    // 火車與山的漂移跟著整個展示的時間走，不因換場重來
    scene.style.setProperty('--t0', `${-born}s`);
    if (WEST.includes(name)) fillTiles(scene);
    // 雲、消波塊：日出有專用圖，白天與夜晚共用白天那套
    for (const img of scene.querySelectorAll('img[data-layer]')) {
      img.src = `layers/${img.dataset.layer}${name === 'sunrise' ? '-sunrise' : ''}.webp`;
    }
    // ?sun=0–1 是太陽高度（日出）或下沉程度（日落）；auto 約 20 秒
    if (name === 'sunrise' || name === 'sunset') {
      const sun = Number.parseFloat(query.get('sun'));
      scene.style.setProperty('--s', !demo && sun >= 0 && sun <= 1 ? sun : 0.5);
      scene.toggleAttribute('data-rising', demo || query.get('sun') === 'auto');
    }
    return scene;
  };

  // 展示模式把風景拆成天空、中遠景、路面三層，換場時各走各的（見 trial.css 的 .part-*）
  const split = (scene) => {
    const parts = { sky: scene.cloneNode(false), far: scene, road: scene.cloneNode(false) };
    parts.sky.append(scene.querySelector('.sky'));
    parts.road.append(...scene.querySelectorAll('.layer.shore, .layer.road, .roadtint'));
    for (const [name, part] of Object.entries(parts)) part.classList.add(`part-${name}`);
    return parts;
  };
  const stages = {}; // 三層各自的容器，新舊風景在裡面依先後疊放

  // 展示模式的車多疊暖色、冷色兩份，時段的明暗用透明度漸變。輪子的轉動照整輪的時間走
  const addLooks = () => {
    const car = hero.querySelector('.car');
    const lamp = car.querySelector('.car-edge');
    const wheels = [...car.querySelectorAll('.car-wheel')];
    const make = (name, items) => {
      const look = document.createElement('span');
      look.className = `look ${name}`;
      look.append(...items.map((el) => {
        const copy = el.cloneNode();
        copy.dataset.born = 0;
        return copy;
      }));
      return look;
    };
    const body = [...car.querySelectorAll('.car-body, .car-gloss')];
    lamp.before(make('warm', body), make('cool', body));
    car.append(make('warm', wheels), make('cool', wheels));
  };

  // 展示模式的車燈、路燈：黃昏淡入、亮到夜晚結束，換到日出淡出。用動畫而不是 transition，?at= 才能定格在淡化途中
  const setLamps = (name, born) => {
    const lit = name === 'dusk' || name === 'night';
    const state = lit ? 'in' : name === 'sunrise' && born > SEG ? 'out' : '';
    if (state) hero.dataset.lamps = state;
    else delete hero.dataset.lamps;
    for (const el of hero.querySelectorAll('.lamp, .posts, .beam, .headlamp, .backlight, .reflect, .car-edge')) el.dataset.born = name === 'night' ? born - SEG : born;
    for (const el of hero.querySelectorAll('.look')) el.dataset.born = born;
  };

  // born：展示模式裡這個時段開始淡到一半的秒數（路面暮色的動畫從那時起算）
  const setActors = (name, born = 0) => {
    hero.dataset.tone = name;
    hero.querySelector('.evening').dataset.born = born;
    if (demo) setLamps(name, born);
    // 展示模式全程用同一張高光：換場時換圖，車身會有一格沒有高光
    const gloss = `layers/car-gloss${!demo && name === 'sunrise' ? '-sunrise' : ''}.webp`;
    for (const img of hero.querySelectorAll('.car-gloss')) if (img.getAttribute('src') !== gloss) img.src = gloss;
    hero.toggleAttribute('data-no-moon', !!hero.querySelector('.scene[data-tone="night"][data-no-moon]:not([hidden])'));
  };

  const show = (scene) => {
    scene.hidden = false;
    if (scene.dataset.tone === 'night') { setMoon(scene); drawStars(scene); }
    if (scene.dataset.tone === 'dusk') drawStars(scene);
  };

  const start = Date.parse('2027-04-10T08:00:00+08:00');
  const values = document.querySelectorAll('.count-value');
  const tick = () => {
    const s = Math.max(0, Math.floor((start - Date.now()) / 1000));
    [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
      .forEach((n, i) => { values[i].textContent = i ? String(n).padStart(2, '0') : String(n); });
  };
  tick();
  setInterval(tick, 1000);

  // ?frame=秒數（展示模式是 ?at=秒數）：所有動畫停在該秒
  const freeze = () => {
    const seconds = frozen ? at : frame;
    if (!Number.isFinite(seconds)) return;
    document.getAnimations().forEach((a) => {
      const host = a.effect.target.closest('[data-born]');
      a.pause();
      a.currentTime = (seconds - (host ? Number(host.dataset.born) : 0)) * 1000;
    });
  };

  // ── 展示模式：日出 → 白天 → 日落 → 黃昏 → 夜晚，每段 9 秒，換場 1.5 秒 ──
  const ORDER = ['sunrise', 'day', 'sunset', 'dusk', 'night'];
  const FADE = 1.5, HALF = 0.75, PRELOAD = 6;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const scenes = new Map(); // 第幾段 → 風景的三層
  const reveal = (parts) => {
    parts.sky.hidden = parts.road.hidden = false;
    show(parts.far);
  };
  const sceneFor = (n) => {
    if (!scenes.has(n)) {
      const parts = split(makeScene(ORDER[n % ORDER.length], n * SEG));
      // 疊放順序照段落先後：新的永遠在舊的上面
      const later = [...scenes.keys()].filter((key) => key > n).sort((x, y) => x - y)[0];
      for (const [name, part] of Object.entries(parts)) {
        part.hidden = true;
        if (later === undefined) stages[name].append(part);
        else scenes.get(later)[name].before(part);
      }
      scenes.set(n, parts);
    }
    return scenes.get(n);
  };
  const playAt = (t) => {
    const n = Math.floor(t / SEG);
    const into = t - n * SEG;
    // 減少動態效果：直接切換，不淡化
    const half = calm.matches ? 0 : HALF;
    const fade = calm.matches ? 0 : FADE;
    const scene = sceneFor(n);
    if (scene.far.hidden) {
      if (n > 0) for (const part of Object.values(scene)) part.classList.add('enter');
      reveal(scene);
    }
    const fading = n > 0 && into < fade;
    if (fading) { const last = sceneFor(n - 1); if (last.far.hidden) {
      if (n > 1) for (const part of Object.values(last)) part.classList.add('enter');
      reveal(last);
    } }
    const early = n > 0 && into < half;
    setActors(ORDER[(early ? n - 1 : n) % ORDER.length], (early ? n - 1 : n) * SEG + half);
    if (into >= PRELOAD) sceneFor(n + 1); // 下一段的圖先載好
    for (const [key, old] of scenes) {
      if (key < n - 1 || (key === n - 1 && !fading)) { for (const part of Object.values(old)) part.remove(); scenes.delete(key); }
    }
    const next = [HALF, FADE, PRELOAD, SEG].find((mark) => mark > into + 0.001);
    return n * SEG + next;
  };

  let played = 0; // 已播放秒數（分頁隱藏時不累加）
  let since = null;
  let demoTimer;
  const now = () => played + (since === null ? 0 : (performance.now() - since) / 1000);
  // 新出現（或因減少動態切換而重建）的動畫本來要到下一格才從頭起跑；全部對齊展示時鐘，
  // 換場先後才會和 ?at= 定格一致。文件時間軸和 performance.now() 同一個原點
  const align = () => {
    if (since === null) return;
    const origin = since - played * 1000;
    for (const a of document.getAnimations()) {
      const start = origin + Number(a.effect.target.closest('[data-born]')?.dataset.born || 0) * 1000;
      if (a.playState === 'running' && Math.abs((a.startTime ?? Infinity) - start) > 5) a.startTime = start;
    }
  };
  const run = () => {
    clearTimeout(demoTimer);
    if (since === null) return;
    const next = playAt(now());
    align();
    demoTimer = setTimeout(run, Math.max(10, (next - now()) * 1000 + 5));
  };

  const syncPause = () => {
    hero.classList.toggle('paused', document.hidden);
    if (!demo || frozen) return;
    if (document.hidden) {
      played = now();
      since = null;
      clearTimeout(demoTimer);
    } else if (since === null) {
      since = performance.now();
      run();
    }
  };

  if (demo) {
    hero.dataset.demo = '';
    hero.dataset.cycle = 'demo';
    for (const name of ['sky', 'far', 'road']) {
      stages[name] = document.createElement('div');
      stages[name].className = 'melt'; // 日落 → 黃昏在這個容器裡交叉淡化（見 trial.css 的 .melt）
      actors.before(stages[name]);
    }
    addLooks();
    if (frozen) {
      playAt(at);
    } else {
      playAt(0);
    }
  } else {
    if (WEST.includes(tone)) hero.dataset.cycle = 'west';
    const scene = makeScene(tone);
    actors.before(scene);
    // 不換場時人車直接併進風景容器，畫面與合成層次和單一容器時相同
    scene.append(...actors.children);
    actors.remove();
    setActors(tone);
    if (tone === 'sunset') {
      hero.style.setProperty('--s', scene.style.getPropertyValue('--s'));
      hero.toggleAttribute('data-dimming', scene.hasAttribute('data-rising'));
    }
    show(scene);
    // 沒指定時間與月相時，月亮跟著現在時間走
    if (tone === 'night' && !query.has('hour') && !query.has('moon')) setInterval(() => setMoon(scene), 60000);
  }
  // 切換減少動態效果時，樣式換掉的動畫會重建：同一格內重排一次時段並重新對齊
  if (demo && !frozen) calm.addEventListener('change', () => requestAnimationFrame(run));
  syncPause(); // 一開始就在背景分頁時也要暫停
  document.addEventListener('visibilitychange', syncPause);

  // 車輪轉角是依啟動當下的寬度算的：寬度改變後重啟車的動畫，再接回原本的時間點（車色、車燈從各自的 data-born 起算）
  const restartCar = () => {
    const car = hero.querySelector('.car');
    const time = car.getAnimations()[0]?.currentTime;
    car.classList.add('restart');
    void car.offsetWidth; // 讓樣式先生效
    car.classList.remove('restart');
    if (time != null) car.getAnimations({ subtree: true }).forEach((a) => {
      a.currentTime = time - Number(a.effect.target.closest('[data-born]')?.dataset.born || 0) * 1000;
    });
  };
  let width = hero.clientWidth;
  let timer;
  new ResizeObserver(() => {
    if (hero.clientWidth === width) return;
    width = hero.clientWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      restartCar();
      if (demo) align(); // 重啟的動畫下一格才起跑，補回差距
      for (const scene of hero.querySelectorAll('.scene[data-tone="night"], .scene[data-tone="dusk"]')) if (!scene.hidden && scene.querySelector('.stars')) drawStars(scene);
      freeze();
    }, 150);
  }).observe(hero);

  if (frozen || Number.isFinite(frame)) {
    freeze();
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => requestAnimationFrame(freeze));
  }
})();
