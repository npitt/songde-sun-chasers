// 後端 API 層：真實模式打 Apps Script，Mock 模式走記憶體假資料。
import { APPS_SCRIPT_URL } from './config.js';
import { isMock, getToken, clearToken, setSession } from './session.js';

export class ApiError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
    this.serverMessage = typeof message === 'string' ? message.trim() : '';
  }
}

const MESSAGES = {
  UNAUTHENTICATED: '登入已過期，請重新登入。',
  PENDING: '帳號尚在等待隊長核准。',
  REVOKED: '帳號權限已被撤銷。',
  FORBIDDEN: '你的身分沒有權限執行這個動作。',
  BAD_REQUEST: '送出的資料有誤。',
  NOT_FOUND: '找不到資料，可能已被刪除。',
  QUOTA_EXCEEDED: '已達系統上限，請稍後再試或聯絡隊長。',
  TOO_LARGE: '檔案超過大小上限。',
  UNSUPPORTED_TYPE: '只支援照片與影片。',
  CONFLICT: '資料已被其他人更新。',
  INTERNAL: '伺服器發生錯誤，請稍後再試。',
  NETWORK: '網路連線失敗，請檢查網路後再試。',
};

/** 優先顯示後端訊息（保證為可直接顯示的繁體中文），沒有時才用對照表。 */
export function errorText(error) {
  if (error instanceof ApiError) return error.serverMessage || MESSAGES[error.code] || '發生未預期的錯誤。';
  return '發生未預期的錯誤。';
}

let mockModule = null;
function loadMock() {
  mockModule ??= import('./mock.js');
  return mockModule;
}

async function post(payload) {
  let body;
  try {
    const response = await fetch(APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
    });
    body = await response.json();
  } catch {
    throw new ApiError('NETWORK');
  }
  if (!body || body.ok !== true) {
    throw new ApiError(body?.error?.code || 'INTERNAL', body?.error?.message);
  }
  return body.data;
}

async function callReal(action, params) {
  const sessionToken = getToken();
  if (!sessionToken) throw new ApiError('UNAUTHENTICATED');
  const data = await post({ ...params, action, sessionToken });
  // 開站時後端可能順便換發憑證（時效重新起算）；存起來，不往外傳
  if (action === 'me' && data?.session) {
    setSession(data.session);
    delete data.session;
  }
  return data;
}

/** 用 Google 登入拿到的 ID token 換網站自己的登入憑證。 */
export async function signIn(idToken) {
  const data = await post({ action: 'signIn', idToken });
  setSession(data);
}

/** silent: 不廣播登入過期事件（頁面初次載入時自行顯示登入區塊）。 */
export async function api(action, params = {}, { silent = false } = {}) {
  try {
    if (isMock) return await (await loadMock()).mockCall(action, params);
    return await callReal(action, params);
  } catch (error) {
    if (error.code === 'UNAUTHENTICATED') {
      clearToken();
      if (!silent) window.dispatchEvent(new CustomEvent('auth:expired'));
    }
    throw error;
  }
}

/** 離開頁面時盡力取消未完成的上傳；失敗不處理。 */
export function cancelUploadOnExit(uploadId) {
  if (isMock) {
    api('cancelUpload', { uploadId }, { silent: true }).catch(() => {});
    return;
  }
  const sessionToken = getToken();
  if (!sessionToken) return;
  fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'cancelUpload', uploadId, sessionToken }),
    keepalive: true,
  }).catch(() => {});
}

/** 直接 PUT 到 Drive 續傳 session。失敗（含 CORS）或被 signal 中止時 reject。 */
export async function putDirect(sessionUrl, file, onProgress, signal) {
  if (isMock) return (await loadMock()).mockPut(sessionUrl, file, onProgress, signal);
  return new Promise((resolve, reject) => {
    if (!/^https:\/\/www\.googleapis\.com\//.test(sessionUrl)) {
      reject(new Error('unexpected upload url'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', sessionUrl);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status === 200 || xhr.status === 201
      ? resolve()
      : reject(new Error(`PUT ${xhr.status}`)));
    xhr.onerror = () => reject(new Error('PUT failed'));
    xhr.onabort = () => reject(new Error('PUT aborted'));
    if (signal?.aborted) {
      reject(new Error('PUT aborted'));
      return;
    }
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

const FILE_ID = /^[A-Za-z0-9_-]+$/;

/** 回傳媒體各種網址；fileId 格式不符時回傳 null。 */
export async function mediaUrls(item) {
  const id = String(item.fileId ?? '');
  if (!FILE_ID.test(id)) return null;
  if (isMock) return (await loadMock()).mockMediaUrls(item);
  return {
    thumb: `https://drive.google.com/thumbnail?id=${id}&sz=w600`,
    large: `https://drive.google.com/thumbnail?id=${id}&sz=w2000`,
    preview: `https://drive.google.com/file/d/${id}/preview`,
    download: `https://drive.google.com/uc?export=download&id=${id}`,
  };
}
