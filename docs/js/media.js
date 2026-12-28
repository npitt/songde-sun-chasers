// 相簿與管理頁共用的媒體縮圖。
import { mediaUrls } from './api.js';
import { h } from './ui.js';

export const describe = (item) => item.caption
  || `${item.uploaderNickname || '隊員'}上傳的${item.type === 'video' ? '影片' : '照片'}`;

export function thumbnail(item) {
  const box = h('span', { class: 'thumb' });
  const fallback = () => box.prepend(h('span', { class: 'thumb-fallback' },
    item.type === 'video' ? '影片處理中或無法預覽' : '無法載入縮圖'));
  mediaUrls(item).then((urls) => {
    if (!urls) { fallback(); return; }
    const img = h('img', { alt: describe(item), loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.onerror = () => { img.remove(); fallback(); };
    img.src = urls.thumb;
    box.prepend(img);
  });
  if (item.type === 'video') box.append(h('span', { class: 'play', 'aria-hidden': 'true' }, '▶'));
  if (item.hidden) box.append(h('span', { class: 'badge' }, '已隱藏'));
  return box;
}
