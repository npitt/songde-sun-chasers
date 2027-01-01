// 須知（隊員）／賽事（外人）：三區依賽事階段決定先打開哪一區；帶錨點進來時打開對的區。
import { initPage, fetchMe } from './auth.js';
import { onAudience } from './audience.js';
import { reveal, currentHash, watchAnchors } from './anchors.js';
import { racePhase } from './phase.js';

const FIRST = { before: 'before', race: 'race', after: 'event' };
const first = FIRST[racePhase()];
const zones = [...document.querySelectorAll('details.zone')];
const membersOnly = document.getElementById('members-only');

// HTML 裡全部是打開的（沒有 JavaScript 也看得到）；各篇收起來，只留標題，比較好找
document.querySelectorAll('details.topic[data-fold]').forEach((topic) => { topic.open = false; });

/** #kb 是以前「過來人經驗談」整段的錨點，現在分在兩區：依階段帶到其中一區。 */
function go(id) {
  const found = reveal(id === 'kb' ? (first === 'race' ? 'race' : 'before') : id);
  // 外人點到隊員才有的段落：說清楚，不要停在原地沒反應
  const blocked = !found && (id === 'kb' || !!document.getElementById(id)?.closest('[data-for="member"]'));
  membersOnly.hidden = !blocked;
  if (blocked) membersOnly.scrollIntoView({ block: 'center' });
}

onAudience((level) => {
  const visitor = level === 'visitor';
  document.title = `${visitor ? '賽事' : '須知'}｜松德追日小隊`;
  zones.forEach((zone) => { zone.open = visitor || zone.id === first; });
  if (location.hash) go(currentHash());
});
watchAnchors(go);

initPage();
fetchMe().catch(() => {});
