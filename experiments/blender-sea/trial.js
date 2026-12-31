// 只做倒數、頁面可見性、網址參數；位置一律交給 CSS。
(() => {
  const hero = document.querySelector('.hero');
  const query = new URLSearchParams(location.search);
  const asked = query.get('tone');
  const tone = ['sunrise', 'night'].includes(asked) ? asked : 'day';
  hero.dataset.tone = tone;
  if (query.get('cloud') === 'cloudy') hero.dataset.cloud = 'cloudy';

  // 雲、消波塊、車身高光：日出有專用圖，白天與夜晚共用白天那套
  for (const img of hero.querySelectorAll('img[data-layer]')) {
    img.src = `layers/${img.dataset.layer}${tone === 'sunrise' ? '-sunrise' : ''}.webp`;
  }

  // ?sun=0–1 是日出太陽的高度；auto 約 20 秒緩升
  if (tone === 'sunrise') {
    const sun = Number.parseFloat(query.get('sun'));
    hero.style.setProperty('--s', sun >= 0 && sun <= 1 ? sun : 0.5);
    hero.toggleAttribute('data-rising', query.get('sun') === 'auto');
  }

  const start = Date.parse('2027-04-10T08:00:00+08:00');
  const values = document.querySelectorAll('.count-value');
  const tick = () => {
    const s = Math.max(0, Math.floor((start - Date.now()) / 1000));
    [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60]
      .forEach((n, i) => { values[i].textContent = i ? String(n).padStart(2, '0') : String(n); });
  };
  tick();
  setInterval(tick, 1000);

  const syncPause = () => hero.classList.toggle('paused', document.hidden);
  syncPause(); // 一開始就在背景分頁時也要暫停
  document.addEventListener('visibilitychange', syncPause);

  // ?frame=秒數：所有動畫停在該秒
  const frame = Number.parseFloat(query.get('frame'));
  const freeze = () => {
    if (Number.isFinite(frame)) document.getAnimations().forEach((a) => { a.pause(); a.currentTime = frame * 1000; });
  };

  // 月相畫法同 docs/js/moon.js：0 = 朔、0.25 = 上弦、0.5 = 望
  const drawMoon = () => {
    const value = Number.parseFloat(query.get('moon'));
    const phase = value >= 0 && value <= 1 ? value % 1 : 0.4;
    const waxing = phase < 0.5;
    const half = waxing ? phase : 1 - phase;
    const rx = Math.abs(Math.cos(2 * Math.PI * half)) * 50;
    const outer = waxing ? 1 : 0;
    const inner = half < 0.25 ? 1 - outer : outer;
    hero.querySelector('.moon-lit').setAttribute('d', `M50 0 A50 50 0 0 ${outer} 50 100 A${rx.toFixed(2)} 50 0 0 ${inner} 50 0 Z`);
    const lit = (1 - Math.cos(2 * Math.PI * phase)) / 2; // 被照亮的比例
    hero.style.setProperty('--lit', lit.toFixed(3));
    hero.toggleAttribute('data-new-moon', lit < 0.02);
  };

  // 固定種子的亂數撒星星，避開文字、倒數方塊與月亮
  const drawStars = () => {
    const box = hero.getBoundingClientRect();
    const rects = [];
    for (const el of hero.querySelectorAll('h1, .hero-text p')) {
      const range = document.createRange();
      range.selectNodeContents(el);
      rects.push(...range.getClientRects());
    }
    for (const el of hero.querySelectorAll('.count-unit')) rects.push(el.getBoundingClientRect());
    const moon = hero.querySelector('.moon').getBoundingClientRect();
    rects.push(new DOMRect(moon.x - 12, moon.y - 12, moon.width + 24, moon.height + 24));
    let seed = 20270410;
    const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const height = box.height - (215 * box.height) / 720 - 8;
    const count = Math.round((box.width * height) / 1700);
    const stars = [];
    for (let tries = 0; stars.length < count && tries < count * 40; tries += 1) {
      const x = 5 + random() * (box.width - 10);
      const y = 5 + random() ** 1.25 * (height - 5); // 上方較密
      const px = box.x + x, py = box.y + y;
      if (rects.some((r) => px > r.left - 6 && px < r.right + 6 && py > r.top - 4 && py < r.bottom + 4)) continue;
      if (stars.some((s) => Math.hypot(s.x - x, s.y - y) < 11)) continue;
      stars.push({ x, y, r: 0.45 + random() ** 3 * 1.15, o: 0.35 + random() * 0.65, c: random() });
    }
    hero.querySelector('.stars').replaceChildren(...stars.map((s, i) => {
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      const set = { cx: s.x.toFixed(1), cy: s.y.toFixed(1), r: s.r.toFixed(2), 'fill-opacity': s.o.toFixed(2), fill: s.c < 0.2 ? '#ffe9c4' : s.c < 0.4 ? '#c8d8ff' : '#fff' };
      for (const [k, v] of Object.entries(set)) dot.setAttribute(k, v);
      if (i % 7 === 3) dot.setAttribute('class', `twinkle t${i % 3}`);
      return dot;
    }));
  };

  if (tone === 'night') {
    drawMoon();
    drawStars();
  }

  // 車輪轉角是依啟動當下的寬度算的：寬度改變後重啟車的動畫，再接回原本的時間點
  const restartCar = () => {
    const car = hero.querySelector('.car');
    const time = car.getAnimations()[0]?.currentTime;
    car.classList.add('restart');
    void car.offsetWidth; // 讓樣式先生效
    car.classList.remove('restart');
    if (time != null) car.getAnimations({ subtree: true }).forEach((a) => { a.currentTime = time; });
  };
  let width = hero.clientWidth;
  let timer;
  new ResizeObserver(() => {
    if (hero.clientWidth === width) return;
    width = hero.clientWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      restartCar();
      if (tone === 'night') drawStars();
      freeze();
    }, 150);
  }).observe(hero);

  if (Number.isFinite(frame)) {
    freeze();
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => requestAnimationFrame(freeze));
  }
})();
