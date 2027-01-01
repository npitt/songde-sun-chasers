// 公開靜態頁（隱私權政策）共用入口。
import { initPage, fetchMe } from './auth.js';

initPage();
fetchMe().catch(() => {});
