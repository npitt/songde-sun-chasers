// 管理頁：核准使用者、身分與暱稱、用量、媒體管理。
import { api, errorText } from './api.js';
import { initPage, gate, fetchMe } from './auth.js';
import { h, select, toast, withBusy, formatBytes, formatDateTime } from './ui.js';
import { thumbnail, describe } from './media.js';

initPage();

const ROLE_OPTIONS = [['guest', '親友'], ['member', '隊員'], ['admin', '管理員']];
const STATUS_NAMES = { approved: '已核准', pending: '待核准', revoked: '已撤銷' };

gate(document.getElementById('app'), 'admin', async (me, root) => {
  const statsBox = h('div');
  const pendingBox = h('div');
  const usersBox = h('div');
  const mediaList = h('ul', { class: 'admin-list' });
  const mediaStatus = h('p', { class: 'muted', role: 'status' });
  const moreMedia = h('button', { type: 'button', class: 'btn btn-ghost', hidden: true }, '載入更多');
  let cursor = null;

  const section = (id, title, ...body) => h('section', { class: 'card', 'aria-labelledby': id },
    h('h2', { id }, title), ...body);

  root.append(
    section('h-pending', '待核准', pendingBox),
    section('h-stats', '用量', statsBox),
    section('h-users', '所有使用者', usersBox),
    section('h-media', '媒體管理', mediaStatus, mediaList, moreMedia));

  const retryBox = (box, error, task) => box.replaceChildren(
    h('p', { role: 'alert' }, errorText(error)),
    h('button', { type: 'button', class: 'btn btn-small', onclick: task }, '重試'));

  async function loadStats() {
    try {
      const s = await api('adminStats');
      const ratio = s.limitBytes > 0 ? s.totalBytes / s.limitBytes : 0;
      statsBox.replaceChildren(
        h('progress', { class: 'usage', max: 1, value: Math.min(ratio, 1), 'aria-label': '雲端用量' }),
        h('p', {}, `已用 ${formatBytes(s.totalBytes)} / 上限 ${formatBytes(s.limitBytes)}（${Math.round(ratio * 100)}%）`),
        h('p', { class: 'muted' }, `媒體 ${s.mediaCount} 個・使用者 ${s.userCount} 人・待核准 ${s.pendingCount} 人`));
    } catch (error) { retryBox(statsBox, error, loadStats); }
  }

  async function setUser(button, payload, message) {
    await withBusy(button, async () => {
      try {
        await api('setUser', payload);
      } catch (error) {
        toast(errorText(error), 'error');
        return;
      }
      toast(message, 'success');
      if (payload.email === me.email) await fetchMe().catch(() => {}); // 更新頁首暱稱
      await Promise.all([loadUsers(), loadStats()]);
    });
  }

  const NICKNAME_MAX = 30;
  /** 暱稱欄：回傳整理後的值；不合格時在欄位旁顯示訊息並回傳 null。 */
  function nicknameField(value, label) {
    const input = h('input', { type: 'text', value, placeholder: '例如：阿明', autocomplete: 'off' });
    const message = h('span', { class: 'field-error', role: 'alert', hidden: true });
    const field = h('label', { class: 'field' }, label, input, message);
    const show = (text) => {
      message.textContent = text;
      message.hidden = !text;
      if (text) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    };
    input.addEventListener('input', () => show(''));
    const read = (required) => {
      const nickname = input.value.replace(/\s+/g, ' ').trim();
      const problem = (required && !nickname && '請填寫暱稱。')
        || (nickname.length > NICKNAME_MAX && `暱稱最多 ${NICKNAME_MAX} 字。`) || '';
      show(problem);
      if (problem) { input.focus(); return null; }
      return nickname;
    };
    return { field, read };
  }

  // Google 名稱僅供管理員辨識，不作為對外暱稱
  const who = (user, title) => [
    h('p', { class: 'user-name' }, title),
    h('p', { class: 'muted break' }, `Google 名稱：${user.name || '（未提供）'}`),
    h('p', { class: 'muted break' }, user.email),
  ];

  function pendingCard(user) {
    const nickname = nicknameField(user.nickname || '', '暱稱（必填）');
    const approve = (role, message) => (event) => {
      const value = nickname.read(true);
      if (value === null) return;
      setUser(event.currentTarget, { email: user.email, status: 'approved', role, nickname: value }, message);
    };
    return h('li', { 'data-email': user.email },
      ...who(user, '新申請'),
      h('p', { class: 'muted' }, `申請時間：${formatDateTime(user.requestedAt)}`),
      nickname.field,
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-small', onclick: approve('member', '已核准為隊員。') }, '核准為隊員'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: approve('guest', '已核准為親友。') }, '核准為親友'),
        h('button', {
          type: 'button', class: 'btn btn-small btn-danger', onclick: (event) => {
            if (confirm('拒絕這個申請？')) setUser(event.currentTarget, { email: user.email, status: 'revoked', role: 'guest' }, '已拒絕。');
          },
        }, '拒絕')));
  }

  function userCard(user) {
    const self = user.email === me.email;
    const fixed = user.fixedAdmin === true;
    const locked = self || fixed;
    const nickname = nicknameField(user.nickname || '', '暱稱');
    const role = select({ disabled: locked }, ROLE_OPTIONS, fixed ? 'admin' : user.role || 'guest');
    const save = (status, message = '已儲存。') => (event) => {
      const value = nickname.read(status === 'approved');
      if (value === null) return;
      setUser(event.currentTarget, { email: user.email, status, role: role.value, nickname: value }, message);
    };
    return h('li', { 'data-email': user.email },
      ...who(user, user.nickname || '（未設定暱稱）'),
      h('p', {},
        h('span', { class: `tag tag-${STATUS_NAMES[user.status] ? user.status : 'pending'}` }, STATUS_NAMES[user.status] || user.status),
        ' ', fixed && h('span', { class: 'tag' }, '固定管理員'), self ? '（你）' : ''),
      h('div', { class: 'field-grid' },
        h('label', { class: 'field' }, '身分', role),
        nickname.field),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-small', onclick: save(user.status) }, '儲存'),
        !locked && user.status === 'approved' && h('button', {
          type: 'button', class: 'btn btn-small btn-danger',
          // 撤銷不帶暱稱，保留原值
          onclick: (event) => {
            if (confirm('撤銷這位使用者的權限？')) {
              setUser(event.currentTarget, { email: user.email, status: 'revoked', role: role.value }, '已撤銷。');
            }
          },
        }, '撤銷'),
        !locked && user.status !== 'approved' && h('button', { type: 'button', class: 'btn btn-small btn-ghost', onclick: save('approved', '已核准。') }, '核准')));
  }

  async function loadUsers() {
    try {
      const { users } = await api('listUsers');
      const pending = users.filter((u) => u.status === 'pending');
      const others = users.filter((u) => u.status !== 'pending');
      pendingBox.replaceChildren(pending.length
        ? h('ul', { class: 'admin-list' }, pending.map(pendingCard))
        : h('p', { class: 'muted' }, '目前沒有待核准的申請。'));
      usersBox.replaceChildren(h('ul', { class: 'admin-list' }, others.map(userCard)));
    } catch (error) {
      retryBox(pendingBox, error, loadUsers);
      retryBox(usersBox, error, loadUsers);
    }
  }

  function mediaRow(item) {
    const row = h('li', { class: 'media-row', 'data-id': item.id },
      thumbnail(item),
      h('div', { class: 'media-text' },
        h('p', { class: 'break' }, describe(item)),
        h('p', { class: 'muted' }, [item.uploaderNickname, item.leg ? `第 ${item.leg} 棒` : null, formatBytes(item.size)].filter(Boolean).join('・'))),
      h('div', { class: 'btn-row' },
        h('button', {
          type: 'button', class: 'btn btn-small btn-ghost', onclick: (e) => withBusy(e.currentTarget, async () => {
            try {
              row.replaceWith(mediaRow(await api('setMediaHidden', { id: item.id, hidden: !item.hidden })));
              toast(item.hidden ? '已取消隱藏。' : '已隱藏。', 'success');
            } catch (error) { toast(errorText(error), 'error'); }
          }),
        }, item.hidden ? '取消隱藏' : '隱藏'),
        h('button', {
          type: 'button', class: 'btn btn-small btn-danger', onclick: (e) => withBusy(e.currentTarget, async () => {
            if (!confirm('確定刪除這個檔案？')) return;
            try {
              await api('deleteMedia', { id: item.id });
            } catch (error) { toast(errorText(error), 'error'); return; }
            row.remove();
            toast('已刪除。', 'success');
            loadStats();
          }),
        }, '刪除')));
    return row;
  }

  async function loadMedia() {
    moreMedia.disabled = true;
    mediaStatus.textContent = '載入中…';
    try {
      const data = await api('listMedia', cursor ? { cursor } : {});
      cursor = data.nextCursor;
      mediaList.append(...data.items.map(mediaRow));
      mediaStatus.textContent = mediaList.children.length ? '' : '目前沒有媒體。';
      moreMedia.textContent = '載入更多';
      moreMedia.hidden = !cursor;
    } catch (error) {
      mediaStatus.textContent = errorText(error);
      moreMedia.textContent = '重試';
      moreMedia.hidden = false;
    }
    moreMedia.disabled = false;
  }
  moreMedia.addEventListener('click', loadMedia);

  await Promise.all([loadUsers(), loadStats(), loadMedia()]);
});
