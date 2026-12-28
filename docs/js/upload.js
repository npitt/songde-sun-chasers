// 上傳流程：initUpload → 直接 PUT → 失敗改中繼 uploadChunk → completeUpload。
import { api, putDirect, cancelUploadOnExit, errorText, ApiError } from './api.js';
import { h, select, toast, formatBytes, LEG_OPTIONS } from './ui.js';

const EXT_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v',
  webm: 'video/webm', '3gp': 'video/3gpp',
};
const mimeOf = (file) => file.type || EXT_TYPES[file.name.split('.').pop().toLowerCase()] || '';
const DEFAULT_CHUNK = 5 * 1024 * 1024;

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('無法讀取檔案'));
    reader.readAsDataURL(blob);
  });
}

async function relay(job, onProgress) {
  let status = await api('uploadStatus', { uploadId: job.uploadId });
  let stalls = 0;
  while (!status.done) {
    checkCancelled(job);
    const offset = status.nextOffset;
    onProgress(offset / job.file.size);
    const dataBase64 = await toBase64(job.file.slice(offset, offset + job.chunkSize));
    checkCancelled(job);
    status = await api('uploadChunk', { uploadId: job.uploadId, offset, dataBase64 });
    stalls = !status.done && status.nextOffset <= offset ? stalls + 1 : 0;
    if (stalls >= 3) throw new ApiError('NETWORK');
  }
}

const NAME_LIMIT = 200;
/** 過長檔名截短主檔名、保留副檔名。 */
function shortName(name) {
  if (name.length <= NAME_LIMIT) return name;
  const ext = name.match(/\.[A-Za-z0-9]{1,10}$/)?.[0] || '';
  return name.slice(0, NAME_LIMIT - ext.length).replace(/[\ud800-\udbff]$/, '') + ext;
}
// 這些錯誤下一個檔案多半也會失敗（QUOTA_EXCEEDED 含同時上傳數已滿），暫停整個佇列
const HALT_CODES = ['NETWORK', 'UNAUTHENTICATED', 'QUOTA_EXCEEDED'];

/** 使用者已取消時中斷流程。 */
function checkCancelled(job) {
  if (job.cancelled) throw new Error('cancelled');
}

/** 釋放後端的上傳名額；失敗只記錄，不擋畫面。CONFLICT 表示其實已登記完成。 */
function cancelRemote(uploadId, onAlreadyDone) {
  api('cancelUpload', { uploadId }, { silent: true }).catch((error) => {
    if (error.code === 'CONFLICT' && onAlreadyDone) onAlreadyDone(error);
    else console.warn('cancelUpload failed', error.code);
  });
}

/** 可重入：重試時沿用同一個 uploadId 續傳。 */
async function attempt(job, setState) {
  if (job.uploadId && !job.uploaded) {
    const status = await api('uploadStatus', { uploadId: job.uploadId });
    if (!status.done) {
      setState('續傳中（中繼模式）', status.nextOffset / job.file.size);
      await relay(job, (p) => setState('續傳中（中繼模式）', p));
    }
    job.uploaded = true;
  }
  checkCancelled(job);
  if (!job.uploadId) {
    setState('準備中', 0);
    const init = await api('initUpload', {
      name: shortName(job.file.name), mimeType: job.mimeType, size: job.file.size, origin: location.origin,
    });
    // 等待回應期間被取消：名額已建立，要立刻釋放
    if (job.cancelled) cancelRemote(init.uploadId);
    checkCancelled(job);
    job.uploadId = init.uploadId;
    job.chunkSize = init.chunkSize > 0 ? init.chunkSize : DEFAULT_CHUNK;
    job.uploaded = false;
    try {
      setState('上傳中', 0);
      job.controller = new AbortController();
      await putDirect(init.sessionUrl, job.file, (p) => setState('上傳中', p), job.controller.signal);
    } catch {
      checkCancelled(job);
      setState('直接上傳失敗，改用中繼上傳', 0);
      await relay(job, (p) => setState('中繼上傳中', p));
    }
    job.uploaded = true;
  }
  checkCancelled(job);
  job.completing = true; // 登記中不可取消
  setState('處理中', 1);
  return api('completeUpload', {
    uploadId: job.uploadId, caption: job.caption.value.trim(), leg: job.leg.value ? Number(job.leg.value) : null,
  });
}

/** 後端的上傳 session 已不存在（過期或已取消）時，自動從頭再傳一次。 */
async function transfer(job, setState) {
  const reset = () => { job.uploadId = null; job.uploaded = false; job.completing = false; };
  try {
    return await attempt(job, setState);
  } catch (error) {
    if (error.code !== 'NOT_FOUND' || !job.uploadId || job.cancelled) throw error;
    reset();
    try {
      return await attempt(job, setState);
    } catch (again) {
      if (again.code === 'NOT_FOUND') reset();
      throw again;
    }
  }
}

export function createUploader(onUploaded, onStale) {
  const jobs = [];
  let running = false;
  const list = h('ul', { class: 'upload-list' });
  const input = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*', class: 'visually-hidden', id: 'files' });
  const startButton = h('button', { type: 'button', class: 'btn', hidden: true }, '開始上傳');

  const retryAll = h('button', { type: 'button', class: 'btn btn-ghost', hidden: true }, '全部重試');

  const pending = () => jobs.filter((j) => j.state === 'ready');
  const failed = () => jobs.filter((j) => j.state === 'failed');
  const refresh = () => {
    // 只有一個檔案要處理時，該檔案自己的「重試」就夠了
    retryAll.hidden = running || !failed().length || failed().length + pending().length < 2;
    startButton.hidden = !pending().length;
    startButton.textContent = `開始上傳（${pending().length}）`;
  };

  // 先前的完成回應遺失：檔案已在相簿，要讓使用者知道並重新載入清單
  function alreadyDone(error) {
    toast(error.serverMessage || '這個檔案其實已上傳完成，如要移除請到相簿刪除', 'error');
    onStale();
  }

  function addJob(file) {
    const mimeType = mimeOf(file);
    const job = {
      file, mimeType, state: 'ready', uploadId: null,
      caption: h('input', { type: 'text', maxlength: 500, placeholder: '說明（可不填）' }),
      leg: select({}, [['', '不指定'], ...LEG_OPTIONS], ''),
    };
    const bar = h('progress', { max: 1, value: 0, 'aria-label': `${file.name} 上傳進度` });
    const status = h('p', { class: 'upload-status', role: 'status' }, '等待上傳');
    const retry = h('button', { type: 'button', class: 'btn btn-small', hidden: true }, '重試');
    const remove = h('button', { type: 'button', class: 'btn btn-ghost btn-small' }, '移除');
    let lastLabel = '';
    const setState = (label, progress) => {
      bar.value = progress;
      const text = `${label} ${Math.round(progress * 100)}%`;
      if (label !== lastLabel || status.textContent !== text) status.textContent = text;
      lastLabel = label;
      remove.disabled = !!job.completing;
    };
    const item = h('li', { class: 'upload-item' },
      h('p', { class: 'upload-name' }, `${file.name}（${formatBytes(file.size)}）`),
      h('label', { class: 'field' }, '說明', job.caption),
      h('label', { class: 'field' }, '棒次', job.leg),
      bar, status, h('div', { class: 'btn-row' }, retry, remove));
    job.run = async () => {
      job.state = 'uploading';
      retry.hidden = true;
      remove.textContent = '取消';
      item.classList.remove('failed');
      job.caption.disabled = job.leg.disabled = true;
      try {
        const media = await transfer(job, setState);
        job.state = 'done';
        remove.disabled = false;
        bar.value = 1;
        status.textContent = media.type === 'video' ? '上傳完成。Google 轉檔中，幾分鐘後才能播放。' : '上傳完成。';
        if (media.type === 'video') toast('影片已上傳：Google 轉檔中，幾分鐘後才能播放。', 'success');
        remove.textContent = '關閉';
        onUploaded(media);
        return null;
      } catch (error) {
        if (job.cancelled) return null; // 已從清單移除
        job.completing = false;
        remove.disabled = false;
        remove.textContent = '移除';
        job.state = 'failed';
        item.classList.add('failed');
        job.caption.disabled = job.leg.disabled = false;
        status.textContent = `上傳失敗：${errorText(error)}`;
        retry.hidden = false;
        return error;
      }
    };
    job.requeue = () => {
      job.state = 'ready';
      item.classList.remove('failed');
      retry.hidden = true;
      remove.textContent = '移除';
      status.textContent = '等待重試';
    };
    retry.addEventListener('click', () => { job.requeue(); drain(); });
    remove.addEventListener('click', () => {
      if (job.state !== 'done') {
        job.cancelled = true;
        job.controller?.abort();
        if (job.uploadId) cancelRemote(job.uploadId, alreadyDone);
      }
      jobs.splice(jobs.indexOf(job), 1);
      item.remove();
      refresh();
    });
    if (!/^(image|video)\//.test(mimeType)) {
      job.state = 'rejected';
      item.classList.add('failed');
      status.textContent = '只支援照片與影片。';
    } else if (!file.size) {
      job.state = 'rejected';
      item.classList.add('failed');
      status.textContent = '檔案是空的。';
    }
    jobs.push(job);
    list.append(item);
  }

  // 一次傳一個，避免手機記憶體與網路負擔
  async function drain() {
    if (running) return;
    running = true;
    startButton.disabled = true;
    let job;
    while ((job = pending()[0])) {
      refresh();
      const error = await job.run();
      if (error && HALT_CODES.includes(error.code)) {
        if (pending().length) toast('上傳已暫停，其餘檔案仍在等待。排除問題後按「全部重試」。', 'error');
        break;
      }
    }
    running = false;
    startButton.disabled = false;
    refresh();
  }

  input.addEventListener('change', () => {
    [...input.files].forEach(addJob);
    input.value = '';
    refresh();
  });
  startButton.addEventListener('click', drain);
  retryAll.addEventListener('click', () => {
    failed().forEach((j) => j.requeue());
    drain();
  });
  window.addEventListener('pagehide', () => {
    jobs.filter((j) => j.uploadId && j.state !== 'done' && !j.completing)
      .forEach((j) => cancelUploadOnExit(j.uploadId));
  });
  window.addEventListener('beforeunload', (event) => {
    if (running) { event.preventDefault(); event.returnValue = ''; }
  });

  return h('section', { class: 'card uploader', 'aria-labelledby': 'upload-title' },
    h('h2', { id: 'upload-title' }, '上傳照片／影片'),
    h('p', { class: 'muted' }, '照片 20MB、影片 200MB 以內。上傳期間請保持本頁開啟。'),
    h('div', { class: 'btn-row' },
      h('label', { class: 'btn btn-file', for: 'files' }, '選擇檔案'),
      startButton, retryAll),
    input, list);
}
