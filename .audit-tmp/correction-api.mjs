// correction-api.mjs
//  1) show the reply that applied the correction
//  2) exercise the REAL LearningOrchestrator correction API (Academy contract)
//  3) prove the [KRIX CORRECTIONS] retrieval path works when a correction record exists
import { open, send, sleep, waitInputReady, readLearning } from './krix-lib.mjs';

const cdp = await open();
const chatReqs = [];
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat')) {
    chatReqs.push(m.params.request.postData || '');
  }
});
await cdp.send('Network.enable');

console.log('=== 1) UI bubbles containing 8443 ===');
const bubbles = await cdp.evaluate(`(() => {
  const t = document.body.innerText;
  const q = [...t.matchAll(/"([^"]{5,1200})"/g)].map(m => m[1]);
  const idx = t.indexOf('8443');
  return { bubblesWith8443: q.filter(x => x.includes('8443')), rawAround: idx >= 0 ? t.slice(Math.max(0, idx - 260), idx + 260) : null };
})()`);
console.log(JSON.stringify(bubbles, null, 2));

console.log('\n=== 2) REAL orchestrator correction API (Academy contract) ===');
const academy = await cdp.evaluate(`(async () => {
  const orchMod = await import('/src/agent/learning/learningOrchestrator.ts');
  const tsMod = await import('/src/agent/taskState.ts');
  const store = new orchMod.LearningOrchestrator({ storage: tsMod.localStorageAdapter });
  const academy = store.getAcademyService();
  const rec = await academy.submitCorrection({
    originalText: 'The Krisha gateway listens on port 8080.',
    correctionText: 'The Krisha gateway listens on port 8443 in production.',
    context: 'Krisha gateway configuration',
  });
  return {
    correctionId: rec.id,
    originalMistake: rec.originalMistake,
    correctedKnowledge: rec.correctedKnowledge,
    cause: rec.cause,
    evidence: rec.evidence,
    validatedAt: rec.validatedAt,
    appliedCount: rec.appliedCount,
    conceptIds: rec.conceptIds,
    provenanceOnConcept: (store.store.getAllConcepts() || []).slice(-1).map(c => ({
      label: c.label,
      provenance: (c.provenance || []).map(p => ({ source: p.source, sourceId: p.sourceId, ts: p.timestamp, rawText: String(p.rawText||'').slice(0,120) })),
    })),
  };
})()`);
console.log(JSON.stringify(academy, null, 2));

console.log('\n=== 3) reload app so its live orchestrator picks up the record ===');
await cdp.send('Page.enable');
await cdp.send('Page.reload', { ignoreCache: false });
await sleep(12000);
await waitInputReady(cdp);
const st = await readLearning(cdp);
console.log('store after reload:', JSON.stringify({ counts: st.counts, correctionCount: (st.corrections || []).length }, null, 2));

console.log('\n=== 4) query that must surface the CORRECTIONS block ===');
await send(cdp, 'Remind me which port the Krisha gateway uses.', { settleMs: 2000 });
await sleep(16000);
const last = chatReqs[chatReqs.length - 1];
if (last) {
  const p = JSON.parse(last);
  console.log('learnedContext:\n---\n' + (p.learnedContext || '(empty)') + '\n---');
  console.log('has [KRIX CORRECTIONS]:', /\[KRIX CORRECTIONS\]/.test(p.learnedContext || ''));
  console.log('mentions 8443:', /8443/.test(p.learnedContext || ''));
  console.log('mentions 8080:', /8080/.test(p.learnedContext || ''));
}
const ui = await cdp.evaluate(`(() => { const t=document.body.innerText; const q=[...t.matchAll(/"([^"]{5,1200})"/g)].map(m=>m[1]); return { last: q[q.length-1], bubblesWith8443: q.filter(x=>x.includes('8443')) }; })()`);
console.log('UI:', JSON.stringify(ui));
cdp.close(); process.exit(0);
