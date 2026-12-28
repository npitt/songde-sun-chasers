// 公開靜態頁（賽事資訊、路線）共用入口。
import { initPage, fetchMe } from './auth.js';

initPage();
fetchMe().catch(() => {});
