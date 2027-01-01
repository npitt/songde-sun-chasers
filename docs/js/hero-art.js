// 首頁橫幅新場景的骨架與圖案：跑者、車、路燈、風景圖層都在這裡產生，樣式在 css/hero-banner.css。
// 只負責產生元素與填圖；時段、天氣、換場、播放與暫停由 hero-scene.js 控制。
// 類別與 id 一律加 sb- 前綴，不和舊橫幅、小橫幅的樣式相撞。
import { IMAGES, setFor, BUILD_83049187 } from './hero-images.js';
import { MOBILE_SPEED, BUILD_83049187 as PLAN_BUILD } from './hero-plan.js';

export { BUILD_83049187 };

const SVG_NS = 'http://www.w3.org/2000/svg';
export const isWest = (tone) => tone === 'sunset' || tone === 'dusk';

// ── 圖片 ──

/** 這個時段、視窗寬度、車款要用的全部圖檔網址。 */
export const setUrls = ({ tone, width, car }) => setFor(tone, width, car).map((name) => new URL(`../${IMAGES[name].file}`, import.meta.url).href);

/** 圖名（不含尺寸與日出版的字尾）換成這個時段、視窗寬度該用的網址；這一組沒有這張圖時回傳空字串。 */
export function imageUrl(name, { tone, width, car }) {
  const [base, hash] = name.split('#'); // dog#b 是同一個檔的第二格
  const file = setFor(tone, width, car).find((item) => item === base || (item.startsWith(`${base}-`) && /^(sunrise|desktop|mobile)$/.test(item.slice(base.length + 1))));
  return file ? new URL(`../${IMAGES[file].file}`, import.meta.url).href + (hash ? `#${hash}` : '') : '';
}

/** 填入（或換掉）底下所有圖。寬度跨過換圖的界線時再呼叫一次即可，不必重建。options：{ tone, width, car }，width 是視窗寬度。 */
export function fillImages(root, options) {
  for (const img of root.querySelectorAll('img[data-img]')) {
    const url = imageUrl(img.dataset.img, options);
    if (url && img.src !== url) img.src = url;
  }
}

/** 圖載入失敗就藏起來，不露出破圖框；之後載到了再顯示。田的壓暗色塊也要等田的圖載到才出現。 */
function guardImages(root) {
  const update = ({ target }) => {
    if (!(target instanceof HTMLImageElement)) return;
    target.style.visibility = target.naturalWidth ? '' : 'hidden';
    target.closest('.sb-fields')?.toggleAttribute('data-ready', !!target.naturalWidth);
  };
  root.addEventListener('error', update, true);
  root.addEventListener('load', update, true);
}

const img = (name, cls = '') => `<img${cls ? ` class="${cls}"` : ''} data-img="${name}" alt="" decoding="sync" draggable="false">`;
const build = (markup) => document.importNode(new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild, true);

// ── 跑者 ──

// 四肢：深色粗線加一道偏左上的亮線
const limb = (kind, dark, light, d) => `<path class="sb-${kind}-d" stroke-width="${dark}" d="${d}"/><path class="sb-${kind}" stroke-width="${light}" transform="translate(.55 -.45)" d="${d}"/>`;
const line = (cls, d) => `<path class="${cls}" d="${d}"/>`;
const hand = (d, r = 1.6) => { const [x, y] = d.split('L').pop().split(' '); return `<circle class="sb-skin-f" cx="${x}" cy="${y}" r="${r}"/>`; };
const arm = (d) => limb('skin', 2.9, 1.8, d);
const leg = ([d, reflect, short, shoe, sole]) => limb('skin', 3.5, 2.2, d) + line('sb-reflect', reflect) + limb('short', 5.2, 3.2, short) + line('sb-shoe', shoe) + line('sb-sole', sole);
const torso = ([shorts, vest, shade, stripe], sash) => line('sb-shorts', shorts) + line('sb-vest', vest) + line('sb-vest-d', shade) + line('sb-stripe', stripe) + line('sb-reflect sb-sash', sash);
const head = (neck, x, y, turn) => `<path class="sb-skin-d" stroke-width="2.8" d="${neck}"/><g transform="translate(${x} ${y}) rotate(${turn})"><circle class="sb-skin-f" r="4.3"/>`
  + `${line('sb-hair', 'M-4.4 -.6 Q-5 3.4 -2 3.6 Q-2.4 .8 -.6 -1.4Z')}${line('sb-cap', 'M-4.6 -.8 Q-4 -5.6 .6 -5 Q4 -4.4 4.2 -1.6Z')}${line('sb-brim', 'M3.4 -1.8 L7 -1.2')}<circle class="sb-eye" cx="2.2" cy=".5" r=".65"/></g>`;
const far = (part) => `<g class="sb-far">${part}</g>`;

// 半個步態週期三格，座標由關節角度算出；另外半個週期左右手腳互換。sash 是胸前反光斜帶，兩邊各一
const STRIDE = [
  {
    arms: ['M21.5 16.9 L23.6 22.5 L29.3 21.2', 'M21.5 16.9 L18.7 22.2 L23.5 25.5'],
    legs: [['M18 26.3 L15.4 35.5 L6.4 32', 'M9.4 34.6 L10.5 31.6', 'M18 26.3 L16.3 32', 'M5.8 32.5 L7.8 35.7', 'M5.4 33.8 L8 37'],
      ['M18 26.3 L22.8 34.6 L25.4 43.8', 'M26.3 39.9 L23.2 40.7', 'M18 26.3 L21 31.5', 'M24.8 44.3 L29 43.6', 'M24.4 45.6 L29.2 44.9']],
    body: ['M14.5 26.9 L16.3 22.3 L21.9 24.5 L20.1 28.6Z', 'M16 23.2 L17.3 18.4 L19.1 15 L22.4 14.8 L24.4 16.8 L24.2 20.8 L21.5 25.3Z',
      'M16 23.2 L17.3 18.4 L19.1 15 L19.7 18.6 L18.9 22.3 L19.6 24.6Z', 'M17.1 19.6 L23.5 21.6'],
    sash: ['M18.7 15.9 L21.1 24', 'M19.5 15.6 L22 23.7'],
    head: ['M22.2 15.3 L24 10.7', 24, 10.7, 4],
  },
  {
    arms: ['M21.5 14.8 L20 20.6 L25.3 22.8', 'M21.5 14.8 L21.3 20.8 L27 21.8'],
    legs: [['M18 24.2 L21 33.3 L11.4 33.3', 'M15.2 34.7 L15.2 31.5', 'M18 24.2 L19.9 29.9', 'M10.8 33.8 L13.5 36.6', 'M10.4 35.1 L13.7 37.9'],
      ['M18 24.2 L19 33.7 L15.1 42.5', 'M18.3 39.8 L15.3 38.5', 'M18 24.2 L18.6 30.2', 'M14.5 43 L18.6 43.8', 'M14.1 44.3 L18.8 45.1']],
    body: ['M14.5 24.9 L16.3 20.3 L21.9 22.4 L20.1 26.5Z', 'M16 21.1 L17.3 16.3 L19.1 12.9 L22.4 12.7 L24.4 14.8 L24.2 18.7 L21.5 23.2Z',
      'M16 21.1 L17.3 16.3 L19.1 12.9 L19.7 16.5 L18.9 20.2 L19.6 22.5Z', 'M17.1 17.5 L23.5 19.5'],
    sash: ['M18.5 13.9 L23.3 20.6', 'M18.5 13.9 L23.3 20.6'],
    head: ['M22.2 13.2 L24 8.6', 24, 8.6, 4],
  },
  {
    arms: ['M21.5 15.6 L17.6 20.2 L21.5 24.5', 'M21.5 15.6 L24.6 20.7 L29.9 18.4'],
    legs: [['M18 25 L24.4 32.1 L24.1 41.7', 'M26.1 38.1 L22.9 38', 'M18 25 L22 29.5', 'M23.5 42.2 L27.7 42.2', 'M23.1 43.5 L27.9 43.5'],
      ['M18 25 L13.8 33.6 L6.7 40', 'M10.6 38.7 L8.5 36.3', 'M18 25 L15.4 30.4', 'M6.1 40.5 L9.8 42.2', 'M5.7 41.8 L10 43.5']],
    body: ['M14.5 25.7 L16.3 21.1 L21.9 23.2 L20.1 27.3Z', 'M16 21.9 L17.3 17.1 L19.1 13.7 L22.4 13.6 L24.4 15.6 L24.2 19.5 L21.5 24.1Z',
      'M16 21.9 L17.3 17.1 L19.1 13.7 L19.7 17.3 L18.9 21 L19.6 23.3Z', 'M17.1 18.4 L23.5 20.3'],
    sash: ['M19.5 14.3 L22 22.5', 'M19.5 14.3 L22 22.5'],
    head: ['M22.2 14 L24 9.4', 24, 9.4, 4],
  },
];
// sb-near 是靠鏡頭的手：下雨撐傘時換成傘圖裡的那隻
const near = (d, r) => `<g class="sb-near">${arm(d)}${hand(d, r)}</g>`;
const WIDE_POSES = [0, 1].map((side) => STRIDE.map((p, i) => {
  const other = 1 - side;
  return `<g class="sb-pose sb-p${side * 3 + i + 1}">${far(arm(p.arms[side]) + hand(p.arms[side]))}${far(leg(p.legs[side]))}${leg(p.legs[other])}${torso(p.body, p.sash[side])}${head(...p.head)}${near(p.arms[other])}</g>`;
}).join('')).join('');

// ── 手機版的小步慢跑：路面不動、人移動得慢，支撐腳每秒往後的距離要等於跑速，才不會原地踏步 ──
// 一個週期 12 格；每隻腳著地 5 格（兩腳之間騰空 1 格，看起來是跑不是走）。cycle 是週期秒數
const JOG = { cycle: 0.87 };
const UNIT = 0.95; // viewBox 一單位 = 0.95px
const STEP = (MOBILE_SPEED * JOG.cycle) / 12 / UNIT; // 著地時每格往後的距離
// 腳踝 [x, y, 腳掌角度]。0–4 著地（x 由 STEP 決定），5–11 往前擺（x 是相對中線的比例）
const STANCE = [[43.8, -4], [43.8, 0], [43.8, 0], [43.4, 9], [42.4, 28]];
const SWING = [[-2.75, 40, 48], [-2.85, 36.8, 62], [-2.1, 35.6, 48], [-0.5, 35.8, 24], [1.2, 37.3, 4], [2.25, 39.6, -10], [2.35, 42, -10]];
const HIP = [25.7, 26.3, 26.5, 26.1, 25.3, 24.7]; // 上下起伏：著地中段最低、騰空最高
const n = (value) => value.toFixed(1);
const pt = (x, y) => `${n(x)} ${n(y)}`;
function jogLeg(frame, hipY) {
  const [x, y, pitch] = frame < 5 ? [18.5 + STEP * (2 - frame), ...STANCE[frame]] : [18.5 + STEP * SWING[frame - 5][0], SWING[frame - 5][1], SWING[frame - 5][2]];
  // 兩節腿的反向運動學，膝蓋朝前
  const BONE = 9.65;
  const dx = x - 18;
  const dy = y - hipY;
  const far = Math.hypot(dx, dy);
  const reach = Math.min(far, 2 * BONE - 0.02);
  const bend = Math.sqrt(BONE * BONE - (reach / 2) ** 2);
  const ux = dx / far;
  const uy = dy / far;
  const [kx, ky] = [18 + (ux * reach) / 2 + uy * bend, hipY + (uy * reach) / 2 - ux * bend];
  const [sx, sy] = [(x - kx) / Math.hypot(x - kx, y - ky), (y - ky) / Math.hypot(x - kx, y - ky)];
  const cos = Math.cos((pitch * Math.PI) / 180);
  const sin = Math.sin((pitch * Math.PI) / 180);
  const toe = (px, py) => pt(x + px * cos - py * sin, y + px * sin + py * cos);
  return [`M${pt(18, hipY)} L${pt(kx, ky)} L${pt(x, y)}`,
    `M${pt(x - sx * 3.8 + sy * 1.5, y - sy * 3.8 - sx * 1.5)} L${pt(x - sx * 3.8 - sy * 1.5, y - sy * 3.8 + sx * 1.5)}`,
    `M${pt(18, hipY)} L${pt(18 + (kx - 18) * 0.62, hipY + (ky - hipY) * 0.62)}`,
    `M${toe(-0.6, 0.5)} L${toe(3.6, -0.1)}`, `M${toe(-1, 1.8)} L${toe(3.8, 1.2)}`];
}
/** swing 是 -1（最後）到 1（最前）；擺幅比桌機版小 */
function jogArm(swing) {
  const upper = ((-6 + 23 * swing) * Math.PI) / 180;
  const fore = upper + (84 * Math.PI) / 180;
  const [ex, ey] = [21.5 + 6 * Math.sin(upper), 15.6 + 6 * Math.cos(upper)];
  return `M21.5 15.6 L${pt(ex, ey)} L${pt(ex + 5.7 * Math.sin(fore), ey + 5.7 * Math.cos(fore))}`;
}
const JOG_POSES = Array.from({ length: 12 }, (_, i) => {
  const hipY = HIP[i % 6];
  const swing = Math.cos((2 * Math.PI * i) / 12); // 0 格時近側腳在前、近側手在後
  const p = STRIDE[2];
  const up = (part) => `<g transform="translate(0 ${n(hipY - 25)})">${part}</g>`;
  // 12 格橫向排成一長條，一格 40 單位
  return `<g class="sb-step" transform="translate(${40 * i} 0)">${up(far(arm(jogArm(swing)) + hand(jogArm(swing))))}${far(leg(jogLeg((i + 6) % 12, hipY)))}${leg(jogLeg(i, hipY))}`
    + up(`${torso(p.body, p.sash[i < 6 ? 0 : 1])}${head(...p.head)}${near(jogArm(-swing))}`) + '</g>';
}).join('');
/** 跑步圖每一格的關節位置（框座標），給停靠骨架在頭尾對上同一個姿勢。jog 是手機的 12 格，否則桌機的 6 格。 */
export function spriteFrames(jog) {
  const points = (d) => { const v = d.match(/-?\d*\.?\d+/g).map(Number); return Array.from({ length: v.length / 2 }, (_, i) => [v[2 * i], v[2 * i + 1]]); };
  const leg = (parts) => {
    const [a, b] = points(parts[3]); // 鞋面
    return [...points(parts[0]), (Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(-0.6, 4.2)) * (180 / Math.PI)];
  };
  if (jog) {
    return Array.from({ length: 12 }, (_, i) => {
      const up = HIP[i % 6] - 25;
      const swing = Math.cos((2 * Math.PI * i) / 12);
      const arm = (s) => points(jogArm(s)).map(([x, y]) => [x, y + up]);
      return { hip: [18, HIP[i % 6]], head: [STRIDE[2].head[1], STRIDE[2].head[2] + up], arms: [arm(swing), arm(-swing)], legs: [leg(jogLeg((i + 6) % 12, HIP[i % 6])), leg(jogLeg(i, HIP[i % 6]))] };
    });
  }
  return [0, 1].flatMap((side) => STRIDE.map((p) => {
    const legs = [leg(p.legs[side]), leg(p.legs[1 - side])];
    return { hip: legs[1][0], head: [p.head[1], p.head[2]], arms: [points(p.arms[side]), points(p.arms[1 - side])], legs };
  }));
}
// 兩套跑姿擇一顯示（見 hero-banner.css）
const RUNNING = `<g class="sb-running"><g class="sb-stride">${WIDE_POSES}</g></g>`;
// 小步慢跑是另一張長圖，用 transform 一格一格平移（合成器執行，不必每格重算樣式）
const STRIP = `<span class="sb-running sb-jog" style="--c: ${JOG.cycle}s"><span class="sb-strip"><svg viewBox="0 0 480 48" focusable="false">${JOG_POSES}</svg></span></span>`;
// ── 停靠時的骨架（喝水、拍照、補給）──
// 一個人物一張 SVG；每一節是一個原點在關節上的 <g>，沿 +y 往下畫，子節跟著父節轉。角度由 hero-plan.js 的 runnerPose、crewPose 算。
// 不把每節拆成各自的圖層：幾十個合成圖層會讓主執行緒每格多花一成在分層上
const svg = (art) => art;
const bone = (name, x, y, inner, cls = '') => `<g transform="translate(${x} ${y})"><g class="sb-b${cls}" data-b="${name}">${inner}</g></g>`;
const BOTTLE = svg('<rect x="-1.9" y="-3.4" width="3.8" height="7.6" rx="1.3" fill="#a8e6ff" stroke="#14507f" stroke-width=".8"/><rect x="-1.5" y="-.8" width="3" height="2.4" fill="#2a86d1"/><rect x="-1.1" y="-5.4" width="2.2" height="1.9" rx=".4" fill="#fff" stroke="#14507f" stroke-width=".7"/>');
const PHONE = svg('<rect x="-2.6" y="-4.1" width="5.2" height="8.2" rx="1.1" fill="#18223f" stroke="#f4f8ff" stroke-width=".9"/><circle cx="1" cy="-2.2" r=".9" fill="#8fd8ff"/>');
const HAIR = '<path class="sb-hair" style="fill:#3a2a22" d="M-3.4 -5.8 Q-9 -5 -7.8 1.2 Q-5.8 -1.4 -3 -2.4Z"/>'; // 隊友的馬尾
// 隊友轉身用的正面：頭（原點在脖子）與全身（人物框座標，一腳微抬像跨步），水瓶抱在胸前
const FRONT_FACE = (x, y) => `<circle class="sb-skin-f" cx="${x}" cy="${y}" r="4.3"/>${line('sb-cap', `M${x - 4.4} ${y - 0.8} Q${x - 4} ${y - 5.2} ${x} ${y - 5.2} Q${x + 4} ${y - 5.2} ${x + 4.4} ${y - 0.8}Z`)}`
  + `${line('sb-brim', `M${x - 3} ${y - 1.2} L${x + 3} ${y - 1.2}`)}<circle class="sb-eye" cx="${x - 1.6}" cy="${y + 0.9}" r=".65"/><circle class="sb-eye" cx="${x + 1.6}" cy="${y + 0.9}" r=".65"/>`;
const FRONT_HEAD = line('sb-skin-d', 'M0 0 L.4 -3') + '<path class="sb-hair" style="fill:#3a2a22" d="M3.6 -5.6 Q7.4 -3.4 5.6 1.6 Q4.6 -1.6 2.8 -2.4Z"/>' + FRONT_FACE(0.4, -4.8);
const FACE_ON = `<g class="sb-face-on">${limb('short', 4.4, 2.9, 'M18.2 26.6 L17.4 45.6')}${limb('short', 4.4, 2.9, 'M21.8 26.6 L23 44.4')}${line('sb-shoe', 'M16.4 46.4 L18 46.4')}${line('sb-shoe', 'M22.6 45.2 L24.2 45.2')}
  <path class="sb-shorts" d="M16.4 27 L16.6 23.6 L23.4 23.6 L23.6 27Z"/><path class="sb-vest" d="M16.4 24.4 L15.6 17.6 L17.6 15.4 L22.4 15.4 L24.4 17.6 L23.6 24.4Z"/>
  <path class="sb-hair" style="fill:#3a2a22" d="M23.6 9 Q27.4 11.2 25.6 16.2 Q24.6 13 22.8 12.2Z"/>${line('sb-skin-d', 'M20 15.4 L20 12')}${FRONT_FACE(20, 10.6)}
  ${limb('skin', 2.9, 1.8, 'M16.4 17.6 L15 22.4 L18.6 23')}${limb('skin', 2.9, 1.8, 'M23.6 17.6 L25 22.4 L21.4 23')}<g class="sb-held2" transform="translate(20 21.6)">${BOTTLE}</g><circle class="sb-skin-f" cx="18.6" cy="23" r="1.7"/><circle class="sb-skin-f" cx="21.4" cy="23" r="1.7"/></g>`;
function rig(cls, who) {
  const crew = who === 'crew';
  const sleeve = crew ? '<path class="sb-sleeve-d" stroke-width="4" d="M0 0 L0 3.4"/><path class="sb-sleeve" stroke-width="2.6" transform="translate(.55 -.45)" d="M0 0 L0 3.4"/>' : '';
  const arm = (side, far) => bone(`u${side}`, far ? 0.2 : 0.8, -9.4, svg(arm0(ARM_UP) + sleeve)
    + bone(`f${side}`, 0, 6.4, svg(arm0(ARM_LOW)) + (far ? '' : bone('item', 0, 6.6, `<g class="sb-held">${BOTTLE}</g>${crew ? '' : `<g class="sb-phone">${PHONE}</g>`}`)) + `<circle class="sb-skin-f" cx="0" cy="6.6" r="1.7"/>`), far ? ' sb-far' : '');
  // 隊友穿長褲，大腿小腿都是褲子
  const shin = crew ? limb('short', 4.2, 2.7, 'M0 0 L0 9.9') : limb('skin', 3.5, 2.2, 'M0 0 L0 9.9') + line('sb-reflect', 'M-1.5 6.1 L1.5 6.1'); // 腳踝反光帶，和跑步圖一樣
  const legs = (side, far) => bone(`t${side}`, 0, 0, svg(limb('skin', 3.5, 2.2, 'M0 0 L0 9.9') + limb('short', 5.2, 3.2, crew ? 'M0 0 L0 9.9' : 'M0 0 L0 6'))
    + bone(`k${side}`, 0, 9.9, svg(shin) + bone(`s${side}`, 0, 9.9, svg(line('sb-shoe', 'M-.6 0 L3.6 0') + line('sb-sole', 'M-1 1.3 L3.8 1.3')))), far ? ' sb-far' : '');
  const chest = line('sb-shorts', 'M-3.1 1.9 L-2.9 -2.8 L3.1 -2.6 L2.8 1.6Z') + line('sb-vest', 'M-2.9 -1.9 L-3.3 -6.6 L-2.6 -10.3 L.4 -11.4 L3 -10.2 L4 -6.6 L3 -1.7Z')
    + line('sb-vest-d', 'M-2.9 -1.9 L-3.3 -6.6 L-2.6 -10.3 L-.9 -7.2 L-.5 -3.6 L1 -1.8Z') + (crew ? '' : line('sb-stripe', 'M-3 -5.5 L3.7 -5.7') + line('sb-reflect sb-sash', 'M-2.2 -9.7 L3.5 -3.3'));
  const waist = crew ? '' : bone('waist', -2.6, -2.4, `<g class="sb-stowed">${BOTTLE}</g>`);
  return `<span class="${cls} sb-rig sb-rig-${who}"><svg viewBox="0 0 40 48" focusable="false">${crew ? '<g class="sb-walk"><g class="sb-side-on"><g class="sb-flip-crew">' : ''}${bone('hip', 18, 26.4, legs('F', true) + legs('N', false)
    + bone('torso', 0, 0, arm('F', true) + waist + svg(chest) + bone('head', 0.4, -11, crew ? `<g class="sb-head-side">${head('M0 0 L.4 -4.8', 0.4, -4.8, 0)}${HAIR}</g><g class="sb-head-front">${FRONT_HEAD}</g>` : head('M0 0 L.4 -4.8', 0.4, -4.8, 0)) + arm('N', false)))}${crew ? `</g></g>${FACE_ON}</g>` : ''}</svg></span>`;
}
const ARM_UP = 'M0 0 L0 6.4';
const ARM_LOW = 'M0 0 L0 6.6';
function arm0(d) { return limb('skin', 2.9, 1.8, d); }

// 人物的框是 38×46，頭燈、背後紅燈、光束的位置都以這個框計算
const figure = (art, more = '') => `<span class="sb-fig" aria-hidden="true"><span class="sb-shadow"></span><span class="sb-beam-fade"><span class="sb-beam"></span></span>`
  + `<svg viewBox="0 0 40 48" focusable="false">${art}</svg>${STRIP}${more}${img('umbrella', 'sb-umbrella')}<i class="sb-headlamp"></i><i class="sb-backlight"></i></span>`;

// ── 車、路燈與其他角色 ──

const LAMP = `<div class="sb-post"><i class="sb-cone"></i><i class="sb-pool"></i><svg viewBox="0 0 30 84" focusable="false">
  <path class="sb-edge" d="M5.5 82 L6.6 16 Q7 6 18 6 L22 6.4"/><path class="sb-pole" d="M5.5 82 L6.6 16 Q7 6 18 6 L22 6.4"/><path class="sb-rim-light" d="M6.9 80 L7.9 17 Q8.4 8.4 16 7.4"/>
  <path class="sb-base" d="M2.6 83 L3.6 74 L7.6 74 L8.6 83 Z"/><path class="sb-bulb" d="M20.4 8.6 Q24 13 27.6 8.6 Z"/><path class="sb-shade" d="M19 9 Q19.6 3.6 24 3.6 Q28.4 3.6 29 9 Z"/>
</svg><i class="sb-halo"></i></div>`;
// 夜裡車頂與窗沿的一線冷光，兩台車的輪廓不同
const EDGES = {
  suv: '0 0 300 113"><path d="M21 20 Q25 13.5 36 12 Q108 4.5 172 10.5 L186 16 L216 40"/><path d="M19 49.8 L213 48.8"/>',
  white: '0 0 300 127"><path d="M9 26 Q12 8 30 5 Q108 1.8 176 5 L192 9 L228 41"/><path d="M15 53 L212 52"/>',
};
const carArt = (car) => {
  const name = car === 'white' ? 'white' : 'car';
  return `<div class="sb-car" data-car="${car}"><span class="sb-shadow"></span><span class="sb-beam-fade"><span class="sb-beam"></span></span>
  <div class="sb-car-lean">${img(`${name}-body`, 'sb-car-body')}${img(`${name}-gloss`, 'sb-car-gloss')}<svg class="sb-car-edge" focusable="false" viewBox="${EDGES[car]}</svg><i class="sb-lamp sb-tail"></i><i class="sb-lamp sb-head"></i></div>
  ${img('car-wheel', 'sb-car-wheel sb-rear')}${img('car-wheel', 'sb-car-wheel sb-front-wheel')}<span class="sb-say"></span></div>`;
};

/** 換一台車（換時段時，車在畫面外）；圖由呼叫的人再用 fillImages 填。 */
export function setCar(root, car) {
  const old = root.querySelector('.sb-car');
  if (old.dataset.car !== car) old.replaceWith(build(carArt(car)));
}

// 雙色調：把圖依明暗換色。table 是由暗到亮的 R、G、B
const duotone = (id, r, g, b) => `<filter id="${id}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values=".21 .72 .07 0 0 .21 .72 .07 0 0 .21 .72 .07 0 0 0 0 0 1 0"/>
  <feComponentTransfer>${[['R', r], ['G', g], ['B', b]].map(([c, table]) => `<feFunc${c} type="table" tableValues="${table}"/>`).join('')}</feComponentTransfer></filter>`;
const FILTERS = `<svg class="sb-tones" aria-hidden="true" focusable="false" width="0" height="0">
  ${duotone('sb-dawn-land', '.11 .2 .35 .57 .84', '.12 .2 .32 .46 .63', '.29 .43 .6 .7 .72')}
  ${duotone('sb-dawn-cloud', '.12 .16 .22 .34 .56 .93', '.11 .14 .19 .27 .4 .66', '.28 .34 .42 .52 .6 .68')}
  ${duotone('sb-night-cloud', '.05 .07 .09 .12 .2 .44', '.07 .1 .13 .18 .28 .54', '.15 .2 .26 .34 .46 .72')}
  ${duotone('sb-night-land', '.02 .04 .07 .13 .2', '.04 .07 .12 .2 .3', '.1 .16 .24 .36 .48')}
</svg>`;

/**
 * 整個場景的外框，由後到前：三個風景插槽、陰天遮罩、路燈與車、暮色、跑者那一排、雨。
 * 人車一開始都在畫面外，位置由呼叫的人用 transform 給（跑者的 x 是 38px 人物框的左緣）。
 * options：{ tone, width, car }，car 是 'white' 或 'suv'，width 是視窗寬度。回傳 { root, slots: { sky, far, road } }。
 */
export function buildStage({ tone, width, car }) {
  const root = build(`<div class="sb">${FILTERS}
    ${['sky', 'far', 'road'].map((part) => `<div class="sb-slot-${part}" aria-hidden="true"></div>`).join('')}
    <div class="sb-overcast" aria-hidden="true"></div>
    <div class="sb-scenery sb-mid" aria-hidden="true"><div class="sb-posts">${LAMP}${LAMP}</div>${carArt(car)}</div>
    <div class="sb-evening" aria-hidden="true"></div>
    <div class="sb-scenery sb-front">
      <div class="sb-walker sb-crew" aria-hidden="true" data-off><span class="sb-shadow"></span>${rig('sb-crew-rig', 'crew')}</div>
      <div class="sb-walker sb-buddy" aria-hidden="true">${figure(RUNNING)}</div>
      <button type="button" class="sb-runner" data-cheer="sb-cheered" data-act="run" aria-label="幫跑者加油"><span class="sb-cheer" aria-live="polite"></span><span class="sb-say" aria-hidden="true"></span>${figure(RUNNING, `${rig('sb-drinking', 'me')}${rig('sb-photo', 'me')}<i class="sb-flash"></i>`)}</button>
      <div class="sb-dog" aria-hidden="true"><span class="sb-shadow"></span>${img('dog')}${img('dog#b')}<span class="sb-say"></span></div>
    </div>
    <div class="sb-rain" aria-hidden="true"><i></i><i></i></div>
  </div>`);
  guardImages(root);
  root.dataset.tone = tone;
  fillImages(root, { tone, width, car });
  const [sky, farSlot, road] = root.querySelectorAll('[class^="sb-slot-"]');
  return { root, slots: { sky, far: farSlot, road } };
}

// ── 風景 ──

// 海面往鏡頭來的倒影：200×147 裡的碎光，由窄到寬。每筆是 x y 寬 高 圓角，* 開頭是亮的
const GOLD = `*98.1 0.6 4.3 0.8 0.5,95.3 0.2 5.1 0.6 0.3,94.6 0.4 3.4 0.6 0.3,*97.7 1.9 4.7 0.7 0.5,100.5 2.5 5.5 0.7 0.3,93.8 2.3 3.8 0.7 0.3,*97.3 4.4 5.8 0.9 0.5,100.5 4.2 4 0.7 0.3,
  92.6 3.8 3.5 0.7 0.3,*96.1 5.8 6.3 1.1 0.5,92.2 5.4 3.3 0.7 0.3,101 5.7 3.4 0.7 0.3,*97.8 7.7 4.6 1 0.5,92.2 7.5 5.4 0.7 0.4,94.6 8.5 4.8 0.7 0.4,*97.1 10.1 5.5 1 0.5,93.9 9.1 3.2 0.7 0.4,
  104.6 9.4 6.7 0.7 0.4,*97 11.7 5.9 0.8 0.5,87.4 10.8 7.2 0.7 0.4,89.4 11 3.8 0.7 0.4,*96.1 13.9 7.5 1 0.5,90.7 12.9 3.5 0.8 0.4,102.4 14.2 6.8 0.8 0.4,*95.3 15.2 6.3 1 0.6,
  102.9 16.5 6.3 0.8 0.4,90.1 15.4 7 0.8 0.4,*95.6 17.4 6.9 1.2 0.6,87.1 18.6 6.6 0.8 0.4,107.7 18.7 5.6 0.8 0.4,*94.2 20.1 8.2 0.9 0.6,*104.8 20 1.2 1.2 0.6,104.6 20 7.5 0.8 0.4,
  109.4 18.4 8.2 0.8 0.4,*96.1 21.3 6.9 0.9 0.6,*104.3 21.6 1.2 1 0.6,106.3 22.6 7.1 0.8 0.4,89.6 20.6 3.5 0.8 0.4,*91.2 23.8 11.1 1.3 0.6,*104.3 24 2.8 1.1 0.6,108.7 23.2 5.1 0.9 0.4,
  105.4 23.7 5.5 0.9 0.4,*92.9 26 11.3 0.9 0.6,81.4 27.4 8.3 0.9 0.4,89.8 26.1 4.7 0.9 0.4,*91.1 28.8 12.5 1.3 0.6,87 28.8 5.1 0.9 0.5,110.2 28 7.4 0.9 0.5,*93 31.3 8.3 1.1 0.7,
  *102.7 31.1 4.9 1.2 0.7,116.2 31.5 7.4 0.9 0.5,108.7 31.6 4.3 0.9 0.5,*89.9 33.5 14.8 1.5 0.7,81.5 34.3 9.9 0.9 0.5,81.5 34.6 9.3 0.9 0.5,*90.3 36 8.9 1.3 0.7,*101.8 35.7 8.8 1.2 0.7,
  86.3 37.1 3.7 1 0.5,111.5 36.8 10 1 0.5,*90.2 38.3 10 1.3 0.7,*103.7 37.9 4.9 1.5 0.7,78 39 8.9 1 0.5,106.7 38.4 9.8 1 0.5,*89.2 41.5 14.5 1.1 0.7,*105.4 40.8 6.7 1.4 0.7,111.5 40.7 7 1 0.5,
  80.4 39.9 9.4 1 0.5,*90.8 43.2 11.2 1.3 0.7,*104.9 44.1 5.1 1.4 0.7,75.4 42.3 4 1 0.5,123 44.7 7.2 1 0.5,*90.4 46.8 19.6 1.6 0.8,120.6 47.8 3.9 1.1 0.5,86.2 45.3 4 1.1 0.5,
  *90.9 49 16.7 1.5 0.8,70.5 50.3 8.2 1.1 0.5,126.3 49.4 3.2 1.1 0.5,74.2 50.2 7.5 1.1 0.5,*84.1 52.3 21.3 1.3 0.8,*107.6 51.6 6.1 1.8 0.8,82.8 50.5 4.2 1.1 0.6,126.4 51.6 6.3 1.1 0.6,
  78.6 52.3 9.8 1.1 0.6,*90.3 54.8 21.5 1.6 0.8,66.3 54.9 6 1.2 0.6,114.7 53.8 3.2 1.2 0.6,62.8 56.4 4.8 1.2 0.6,*92.4 57.6 20.7 1.5 0.8,110.6 58.5 6.9 1.2 0.6,71.5 57.2 10.7 1.2 0.6,
  69.1 56.3 6.4 1.2 0.6,*84.5 61.3 25.4 1.9 0.9,*113.3 61 3.3 1.4 0.9,64.6 61.9 5.6 1.2 0.6,112.5 60.3 10.6 1.2 0.6,129.1 61.9 8.1 1.2 0.6,*80.6 63.5 20.4 1.5 0.9,*104.7 63.7 8.9 1.9 0.9,
  126.7 64.1 6.3 1.2 0.6,128.3 64.7 6.8 1.2 0.6,76.6 62.5 10.4 1.2 0.6,*85.1 66.6 24.1 1.5 0.9,*111.4 67.1 6.1 1.6 0.9,61.2 68.2 11.4 1.3 0.6,71.8 68.7 3.8 1.3 0.6,57.7 67.2 6.8 1.3 0.6,
  *84.5 70.2 20.9 1.7 0.9,*108.5 70.8 5.7 1.8 0.9,65.1 70.9 3.3 1.3 0.7,114.7 69.6 7.2 1.3 0.7,115.4 72 7.1 1.3 0.7,*87.1 74.1 24 1.9 1,57.9 72.1 13.3 1.3 0.7,116.4 75.1 9.6 1.3 0.7,
  75.3 73.4 6.8 1.3 0.7,*80.9 77.5 23.1 1.8 1,*109.7 77.4 8.6 1.6 1,120.7 77.6 12.7 1.4 0.7,56.5 78.2 10.8 1.4 0.7,63.4 77.8 5.1 1.4 0.7,*81.1 80 20.9 1.4 1,*104.1 80.8 9.4 2.1 1,
  132.2 79.9 5.6 1.4 0.7,140 81.9 6.8 1.4 0.7,64.3 81.9 3.8 1.4 0.7,*77.8 83.9 24.5 1.6 1,*107.4 84.1 14.1 2.1 1,137.4 84.1 5.1 1.4 0.7,61.7 84.6 6.7 1.4 0.7,124.3 85.5 12.3 1.4 0.7,
  *84.8 87.9 23.6 2 1,*110.8 87.5 4.6 2.1 1,139.1 89.5 4.4 1.5 0.7,129.6 89 14 1.5 0.7,125.7 89.7 6.6 1.5 0.7,*75.2 91.8 18.3 2 1.1,*98.6 91.4 25.4 1.8 1.1,66.2 92.7 10.2 1.5 0.8,
  145.3 90.3 13.7 1.5 0.8,55 93.7 3.7 1.5 0.8,*70.8 95.1 36.7 1.6 1.1,*112.4 95.1 9.4 2.1 1.1,126.5 94.2 12.3 1.5 0.8,146.5 95 12.5 1.5 0.8,145.5 95.5 7.2 1.5 0.8,*77.6 99.8 29.1 2.2 1.1,
  *112.2 99.8 14.7 2.4 1.1,147.2 100.9 11.2 1.6 0.8,156.9 98.3 8.4 1.6 0.8,149.2 98.6 5.1 1.6 0.8,131.3 101.3 8 1.6 0.8,*72.1 103.9 43 2.3 1.2,*116.3 103.8 2.5 1.9 1.2,45.7 103.3 7.7 1.6 0.8,
  128.2 102.4 9.7 1.6 0.8,149 105.6 5.3 1.6 0.8,140.5 103 10.2 1.6 0.8,*77.4 107.8 41.3 1.9 1.2,154.1 105.7 13.8 1.7 0.8,27.4 109.9 15.5 1.7 0.8,37.7 108.4 9.1 1.7 0.8,37.1 106.2 5.1 1.7 0.8,
  *66.8 112.5 38.5 1.8 1.2,*109.6 112.1 18.2 2.6 1.2,137.6 113.5 4.8 1.7 0.9,157.3 110.3 4.4 1.7 0.9,121.7 110.9 13.4 1.7 0.9,33.6 112.1 5.7 1.7 0.9,*75.7 116.2 49.7 2.1 1.2,
  *129.7 116.5 1.8 1.8 1.2,158.4 117.7 5 1.7 0.9,33.1 113.9 14.2 1.7 0.9,135.8 116.7 8.4 1.7 0.9,25.7 118.2 9.5 1.7 0.9,*63.5 121.2 50.9 2.8 1.3,*120 120.6 8.1 2 1.3,174.6 121.3 4.6 1.8 0.9,
  145.3 120.4 13.6 1.8 0.9,61.4 121.7 4.5 1.8 0.9,47.3 122.8 5.6 1.8 0.9,*74.9 125.5 27.6 1.9 1.3,*109.2 125.6 13.1 2.5 1.3,148.4 127.9 15.4 1.8 0.9,156.6 124.6 12.4 1.8 0.9,
  27.3 126.2 14.9 1.8 0.9,139.2 124.5 3.3 1.8 0.9,*66.8 129.8 34 2.6 1.3,*103.5 129.9 22.1 2.1 1.3,9.1 130.2 11 1.9 0.9,30.1 127.5 14.1 1.9 0.9,53.7 130 13.2 1.9 0.9,145.3 132.5 9.5 1.9 0.9,
  *66 135.2 29.9 2.5 1.4,*100.6 134.5 35.5 2.9 1.4,51.6 136.6 16 1.9 1,143.2 135.2 7.6 1.9 1,24.9 136.5 16.2 1.9 1,138.5 137.5 10.2 1.9 1,*64.6 139.9 52.1 2.6 1.4,*123.2 139.7 9.4 2.5 1.4,
  140.5 140.1 9.3 2 1,134.4 141.7 7.3 2 1,34.1 140 14.8 2 1,156.6 140.7 4.7 2 1,*69.1 145.5 61.5 3 1.4,3.5 145.3 10.3 2 1,156 142.3 11.8 2 1,171.3 147.5 18.3 2 1,174.3 144 15.3 2 1`;
const gold = () => GOLD.split(',').map((item) => {
  const bright = item.trim().startsWith('*');
  const [x, y, w, h, r] = item.trim().replace('*', '').split(' ');
  return `<rect${bright ? ' class="sb-hi"' : ''} x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
}).join('');

// 夜晚月光的倒影：斷開、長短粗細不一的碎光，遠（上）窄近（下）寬，中間露出深色海水。固定種子，每次一樣
function glade() {
  let seed = 9137;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const out = [];
  for (let y = 1; y < 144; y += 1.8 + (y / 147) * 2.6 + random() * 2.2) {
    const depth = y / 147;
    const half = 7 + depth * 84; // 這一排散開的半寬
    const pieces = 2 + Math.floor(random() * (2.2 + depth * 3.5));
    for (let i = 0; i < pieces; i += 1) {
      // 每排一兩段碎浪，長短差很多；其餘是小光點
      const w = i < 2 ? 4 + random() ** 2.2 * (18 + depth * 40) : 3 + random() ** 2 * 5;
      const h = Math.min(w * 0.32, 0.9 + random() ** 1.7 * (2.6 + depth * 4.2)); // 一定扁扁的，不出現直立細片或圓點
      const spread = (random() + random() - 1) * (i ? 1 : 0.4); // 第一段靠中線，其餘往外散
      const x = clampTo(100 + spread * half - w / 2, 0, 200 - w);
      const shade = (0.35 + random() * 0.65) * (1 - 0.4 * Math.abs(spread)) * (1 - 0.25 * depth);
      // 兩端收尖、肚子偏一邊的水紋，不用等寬的圓角條
      const lean = 0.25 + random() * 0.5;
      const tilt = (random() - 0.5) * Math.min(1.4, h * 0.6);
      out.push(`<path d="M${n(x)} ${n(y + (random() - 0.5) * 4)}q${n(w * lean)} ${n(-h)} ${n(w)} ${n(tilt)}q${n(-w * (1 - lean))} ${n(h * (0.5 + random() * 0.8))} ${n(-w)} ${n(-tilt)}z" opacity="${shade.toFixed(2)}"/>`);
    }
  }
  return out.join('');
}
const clampTo = (value, low, high) => Math.min(high, Math.max(low, value));

// 海鷗：每隻是一排 10 個姿勢的長條，翅膀動作靠平移換格（見 hero-scene.js）；頭朝右，往左飛時整隻鏡射。
// 姿勢是 [內翼角, 外翼角, 外翼伸展]（度，往上為正）：0 滑翔，1 最高、2–4 下拍伸直、5–9 收腕上舉
const POSES = [[17, -9, 1], [50, 40, 1], [24, 30, 1], [-3, 8, 1], [-27, -30, 1], [-20, -46, 0.82], [-1, -40, 0.74], [17, -24, 0.74], [33, -2, 0.82], [45, 22, 0.93]];
const n1 = (v) => Math.round(v * 10) / 10;
/** 一片翅膀：肩、腕、翼尖三點，前緣微拱、後緣收尖；回傳 [翅面, 深色翼尖]。side 是 ±1，k 是遠側的縮短比例。 */
function wing(cx, [a1, a2, reach], side, k) {
  const rad = Math.PI / 180;
  const s = [cx + side * 1.5, 18];
  const w = [s[0] + side * 9.2 * k * Math.cos(a1 * rad), s[1] - 9.2 * k * Math.sin(a1 * rad)];
  const t = [w[0] + side * 13.1 * k * reach * Math.cos(a2 * rad), w[1] - 13.1 * k * reach * Math.sin(a2 * rad)];
  const p = (x, y) => `${n1(x)} ${n1(y)}`;
  const mix = (a, b, u, down = 0) => p(a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u + down);
  return [
    `M${p(s[0], s[1] - 1.4)}Q${mix(s, w, 0.55, -2.6)} ${p(w[0], w[1] - 1.5)}Q${mix(w, t, 0.5, -1.6)} ${p(...t)}Q${mix(w, t, 0.45, 1.9)} ${p(w[0], w[1] + 2.4)}Q${mix(s, w, 0.5, 3.4)} ${p(s[0], s[1] + 2.6)}Z`,
    `M${mix(w, t, 0.55, -1.1)}Q${mix(w, t, 0.8, -0.9)} ${p(...t)}Q${mix(w, t, 0.75, 1)} ${mix(w, t, 0.55, 1.2)}Z`,
  ];
}
const pose = (angles, i) => {
  const cx = 24 + i * 48;
  const far = wing(cx, angles, 1, 0.9);
  const near = wing(cx, angles, -1, 1);
  // 身體：細長紡錘形、圓頭短喙、扇形尾。和近翼併成一條路徑（繞向相同），描邊才不會在身上畫出接縫
  const body = `M${cx - 10} 17.2L${cx - 10.5} 19.6L${cx - 6} 19.2Q${cx - 4} 20.4 ${cx - 1} 20.8Q${cx + 4} 21.2 ${cx + 7.4} 18.4Q${cx + 8.6} 16.9 ${cx + 7.3} 16Q${cx + 5} 14.9 ${cx + 3} 16.4Q${cx - 1} 15.6 ${cx - 5} 17.4Z`;
  const beak = `M${cx + 8} 16.4Q${cx + 9.8} 16.6 ${cx + 11} 17.9L${cx + 8} 18Z`;
  return `<path class="sb-wfar" d="${far[0]}"/><path class="sb-wtip" d="${far[1]}"/><path class="sb-wnear" d="${near[0]}${body}"/><path class="sb-wtip" d="${near[1]}"/><path class="sb-wbeak" d="${beak}"/><circle class="sb-wtip" cx="${cx + 6.2}" cy="16.9" r="0.6"/>`;
};
const BIRD = `<div class="sb-bird" data-off><div class="sb-flip"><svg class="sb-wings" viewBox="0 0 ${48 * POSES.length} 36" focusable="false">${POSES.map(pose).join('')}</svg></div></div>`;
const BIRDS = `<div class="sb-birds">${BIRD.repeat(5)}</div>`;

const layer = (name, content) => `<div class="sb-layer sb-${name}">${content}</div>`;
// 循環圖層各三份並排，寬橫幅也不露空隙
const track = (name) => `<div class="sb-track">${img(name).repeat(3)}</div>`;
// 山景的橫長圖層：中間一份、左右各一份鏡射，漂移時也不露邊
const tiles = (name, cls = name) => `<div class="sb-layer sb-tiles sb-${cls}">${img(name, 'sb-before')}${img(name, 'sb-main')}${img(name, 'sb-after')}</div>`;
// 浪花：一道一組「碎浪推近 → 打上岸濺起 → 泡沫攤開退去」，位置、大小、時刻由 hero-scene.js 依 hero-plan.js 的抽籤填入（placeSurf），填好前不顯示。
// 後排在消波塊後面（前兩道專打消波塊，其餘在岸邊），前排是撞上之後才從縫隙擠過來的小水花，和後排前兩道成對
const surf = (rock, front) => `<div class="sb-surf${rock ? ' sb-rock' : ''}" data-off>${front ? '' : img('surf-wave-a', 'sb-wave')}${img('surf-wash-a', 'sb-wash')}<div class="sb-spray sb-${rock && !front ? 'burst' : 'slap'}">${img(`surf-${rock && !front ? 'burst' : 'slap'}`)}</div></div>`;
const foamBack = layer('foam sb-foam-back', surf(true).repeat(2) + surf(false).repeat(6));
const foamFront = layer('foam sb-foam-front', surf(true, true).repeat(2));

/**
 * 把一道浪放進元素。只在這一組完全看不見時呼叫。
 * wave 見 hero-plan.js；時刻都是場景時鐘的秒數：now 是現在，寫進 data-born 供暫停後對時。
 */
export function placeSurf(el, wave, now, options) {
  if (!el.hasAttribute('data-off')) { // 樣式的動畫要先拿掉再加回來才會重播
    el.setAttribute('data-off', '');
    void getComputedStyle(el).display;
  }
  const set = { x: wave.x.toFixed(1), y: wave.y.toFixed(1), t: `${wave.t.toFixed(3)}s`, d: `${(wave.at - now).toFixed(3)}s`, sx: (wave.size * wave.flip).toFixed(3), sy: (wave.size * wave.tall).toFixed(3), dx: wave.drift.toFixed(1), hx: wave.power[0].toFixed(3), hy: wave.power[1].toFixed(3) };
  for (const [name, value] of Object.entries(set)) el.style.setProperty(`--${name}`, value);
  el.dataset.born = now;
  for (const part of ['wave', 'wash']) {
    const image = el.querySelector(`.sb-${part}`);
    if (!image || !wave[part]) continue;
    image.dataset.img = `surf-${part}-${wave[part]}`;
    const url = imageUrl(image.dataset.img, options);
    if (url && image.src !== url) image.src = url;
  }
  el.querySelector('.sb-spray').toggleAttribute('data-off', !wave.hit);
  el.removeAttribute('data-off');
}
const cloud = (name, cls) => `<div class="sb-cloud sb-${cls}">${img(name)}</div>`;

// 農舍窗燈的位置（母圖像素）：桌機圖、手機圖
const WINDOWS = { d: [[244, 533], [257, 533], [897, 524], [908, 524], [1740, 548], [1757, 548]], m: [[119, 535], [132, 536], [355, 524], [364, 524]] };
const windows = Object.entries(WINDOWS).flatMap(([size, list]) => list.map(([x, y]) => `<i class="sb-win sb-win-${size}" style="--x: ${x}; --y: ${y}"></i>`)).join('');

// 遠景的疊放順序很重要：太陽要在海平線（稜線）後面，反光在海面上、浪花下
const SEA = {
  sky: '<div class="sb-sky"></div>',
  far: (tone) => `<div class="sb-glow"></div><svg class="sb-stars" focusable="false"></svg>
    <div class="sb-sunbox"><div class="sb-sun"><i></i><svg class="sb-moon" viewBox="-2 -2 104 104" focusable="false"><circle class="sb-moon-dark" cx="50" cy="50" r="50"/><path class="sb-moon-lit"/></svg></div></div>
    ${cloud('cloud-a', 'cloud-a')}${cloud('cloud-b', 'cloud-b')}${cloud('cloud-c', 'cloud-c')}
    ${layer('headland', img('headland'))}<div class="sb-mist"></div>
    ${layer('sea', track('sea'))}<div class="sb-tint"></div>${layer('ripple', `<div class="sb-pulse">${track('ripple')}</div>`)}
    <svg class="sb-path" viewBox="0 0 200 147" preserveAspectRatio="none" focusable="false">${glade()}</svg><svg class="sb-gold" viewBox="0 0 200 147" preserveAspectRatio="none" focusable="false">${gold()}</svg><div class="sb-sunglint">${tone === 'sunrise' || tone === 'day' ? img('sunglint') : ''}</div>
    ${foamBack}<div class="sb-blocks">${img('blocks')}</div>${foamFront}
    ${BIRDS}`,
  // 左邊鏡射的那份只在橫幅比圖寬時用來補滿
  road: layer('shore', img('shore', 'sb-mirror') + img('shore', 'sb-main')),
};
const WEST = {
  sky: '<div class="sb-sky"></div>',
  // -dim 是日落到黃昏漸暗用的第二份；太陽由 ridge-far 的稜線遮住
  far: () => `<svg class="sb-stars" focusable="false"></svg><div class="sb-glow"></div><div class="sb-sunbox"><div class="sb-sun"><i></i></div></div>
    ${cloud('west-cloud-a', 'w-a')}${cloud('west-cloud-b', 'w-b')}
    <div class="sb-ridges">${['far', 'mid', 'near'].map((name) => tiles(`ridge-${name}`) + tiles(`ridge-${name}`, `ridge-${name} sb-dim`)).join('')}${tiles('fields')}${tiles('rim')}</div>
    <div class="sb-glint"></div>${tiles('rail')}<div class="sb-veil"></div><div class="sb-windows">${windows}</div>
    <div class="sb-train">${img('train')}${img('train', 'sb-dim')}${img('train-glow', 'sb-lit')}</div>`,
  road: `${tiles('road')}<div class="sb-roadtint"></div>`,
};

/**
 * 一個時段的風景，拆成天空、中遠景、路面三層，換場時各走各的（見 hero-banner.css 的 .sb-enter、.sb-leave）。
 * options：{ width, car?, born? }。born 是這一景開始出現的時刻（秒），寫在 data-born，供呼叫的人把淡入與漂移的動畫對到同一個時鐘。
 * 要顯示的狀態由呼叫的人設在各層的 style：--s（日出高度或日落下沉 0–1）、--dawn（破曉 0–1）、--mp 與 --lit（月亮進度與亮度）、data-no-moon。
 */
export function makeScene(tone, { width, car = 'suv', born = 0 }) {
  const art = isWest(tone) ? WEST : SEA;
  const part = (name, markup) => {
    const el = build(`<div class="sb-scenery sb-scene sb-part-${name}${isWest(tone) ? ' sb-west' : ''}" data-tone="${tone}" data-born="${born}">${markup}</div>`);
    el.style.setProperty('--t0', `${-born}s`); // 山的漂移跟著整體時間走，不因換場重來
    guardImages(el);
    fillImages(el, { tone, width, car });
    return el;
  };
  return { sky: part('sky', art.sky), far: part('far', art.far(tone)), road: part('road', art.road) };
}

/**
 * 撒星星，填進 far 那層的 .sb-stars。位置由固定種子決定，每次都一樣。
 * box：{ width, height } 橫幅的尺寸；avoid：要避開的方框 [{ left, right, top, bottom }]，相對於橫幅左上角（文字、倒數方塊、月亮）。
 */
export function drawStars(svg, box, { dusk = false, avoid = [] } = {}) {
  let seed = 20270410;
  const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const height = dusk ? box.height * 0.36 : box.height - (215 * box.height) / 720 - 8;
  const count = Math.round((box.width * height) / (dusk ? 7000 : 1700));
  const stars = [];
  for (let tries = 0; stars.length < count && tries < count * 40; tries += 1) {
    const x = 5 + random() * (box.width - 10);
    const y = 5 + random() ** 1.25 * (height - 5); // 上方較密
    if (avoid.some((r) => x > r.left - 6 && x < r.right + 6 && y > r.top - 4 && y < r.bottom + 4)) continue;
    if (stars.some((s) => Math.hypot(s.x - x, s.y - y) < 11)) continue;
    stars.push({ x, y, r: 0.45 + random() ** 3 * (dusk ? 0.8 : 1.15), o: 0.35 + random() * (dusk ? 0.45 : 0.65), c: random() });
  }
  svg.replaceChildren(...stars.map((s, i) => {
    const dot = document.createElementNS(SVG_NS, 'circle');
    const set = { cx: s.x.toFixed(1), cy: s.y.toFixed(1), r: s.r.toFixed(2), 'fill-opacity': s.o.toFixed(2), fill: s.c < 0.2 ? '#ffe9c4' : s.c < 0.4 ? '#c8d8ff' : '#fff' };
    for (const [key, value] of Object.entries(set)) dot.setAttribute(key, value);
    if (i % 7 === 3) dot.setAttribute('class', `sb-twinkle sb-t${i % 3}`);
    return dot;
  }));
}
