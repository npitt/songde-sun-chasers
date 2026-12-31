// 只做倒數、頁面可見性、網址參數；位置一律交給 CSS。
(() => {
  const hero = document.querySelector('.hero');
  const query = new URLSearchParams(location.search);
  if (query.get('tone') === 'dusk') hero.dataset.tone = 'dusk';
  if (query.get('cloud') === 'cloudy') hero.dataset.cloud = 'cloudy';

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
  if (Number.isFinite(frame)) {
    const freeze = () => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = frame * 1000; });
    freeze();
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => requestAnimationFrame(freeze));
  }
})();
