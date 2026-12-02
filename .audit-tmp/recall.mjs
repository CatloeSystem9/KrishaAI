// recall.mjs — verify learned knowledge is retrieved + applied in a fresh turn.
// usage: node recall.mjs [--new-convo] [--label "phase"]
import { open, send, readLearning, bodyText, sleep, waitInputReady } from './krix-lib.mjs';

const args = process.argv.slice(2);
const wantNewConvo = args.includes('--new-convo');
const labelIdx = args.indexOf('--label');
const label = labelIdx >= 0 ? args[labelIdx + 1] : 'run';

const cdp = await open();
const chatReqs = [];
const chatResps = [];
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat')) {
    chatReqs.push(m.params.request.postData || '');
  }
});
await cdp.send('Network.enable');
await waitInputReady(cdp);

const before = await readLearning(cdp);

if (wantNewConvo) {
  await cdp.evaluate(`(() => { const b = document.getElementById('nav-previous-conversations'); if (b) b.click(); return !!b; })()`);
  await sleep(1200);
  await cdp.evaluate(`(() => { const b = document.getElementById('btn-new-conversation'); if (b) b.click(); return !!b; })()`);
  await sleep(1500);
}

const convoId = await cdp.evaluate(`localStorage.getItem('krisha_active_convo_id_v1')`);
const msgCount = await cdp.evaluate(`(() => {
  const raw = localStorage.getItem('krisha_conversations_v1');
  if (!raw) return -1;
  const c = JSON.parse(raw);
  const a = c.find(x => x.id === localStorage.getItem('krisha_active_convo_id_v1'));
  return a ? a.messages.length : -1;
})()`);

const QUERY = 'Which library do I use for pressure sensor calibration?';
await send(cdp, QUERY, { settleMs: 2000 });
await sleep(16000);

const last = chatReqs[chatReqs.length - 1];
let parsed = null;
if (last) { try { parsed = JSON.parse(last); } catch (e) { /* ignore */ } }

const out = {
  label,
  learningPresentBefore: before.present,
  conceptCount: before.counts?.concepts,
  conceptLabels: (before.concepts || []).map((c) => c.label),
  activeConvoId: convoId,
  messagesInActiveConvo: msgCount,
  chatRequestHadLearnedContext: parsed ? 'learnedContext' in parsed : null,
  learnedContext: parsed ? parsed.learnedContext : null,
  learnedContextLen: parsed && parsed.learnedContext ? parsed.learnedContext.length : 0,
  reply: null,
};
const ui = await bodyText(cdp, 700);
const m = ui.match(/"([^"]{10,600})"/);
out.reply = m ? m[1] : ui.slice(0, 300);
out.replyMentionsSolventum = /solventum/i.test(ui);
console.log(JSON.stringify(out, null, 2));
cdp.close(); process.exit(0);
