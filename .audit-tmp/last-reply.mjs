// last-reply.mjs — read the newest assistant reply from the active conversation store.
import { open, sleep } from './krix-lib.mjs';

const cdp = await open();
const out = await cdp.evaluate(`(() => {
  const raw = localStorage.getItem('krisha_conversations_v1');
  if (!raw) return { error: 'no conversations key' };
  const convos = JSON.parse(raw);
  const id = localStorage.getItem('krisha_active_convo_id_v1');
  const c = convos.find(x => x.id === id);
  if (!c) return { error: 'active convo not found', id, ids: convos.map(x => x.id) };
  const last = c.messages[c.messages.length - 1];
  return {
    convoId: id,
    messageCount: c.messages.length,
    lastRole: last.role,
    lastText: String(last.content || '').slice(0, 700),
    mentionsSolventum: /solventum/i.test(String(last.content || '')),
    mentionsPort: /8443|8080/.test(String(last.content || '')),
  };
})()`);
console.log(JSON.stringify(out, null, 2));
cdp.close(); process.exit(0);
