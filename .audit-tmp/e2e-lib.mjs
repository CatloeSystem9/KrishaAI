// e2e-lib.mjs — shared helpers for the §12 end-to-end scenarios.
import { open, send, readLearning, sleep, waitInputReady, bodyText } from './krix-lib.mjs';

export { open, send, readLearning, sleep, waitInputReady, bodyText };

/** Start a brand-new conversation (sidebar → new conversation). */
export async function newConversation(cdp) {
  await cdp.evaluate(`(() => { const b = document.getElementById('nav-previous-conversations'); if (b) b.click(); return !!b; })()`);
  await sleep(1000);
  await cdp.evaluate(`(() => { const b = document.getElementById('btn-new-conversation'); if (b) b.click(); return !!b; })()`);
  await sleep(1500);
  return cdp.evaluate(`localStorage.getItem('krisha_active_convo_id_v1')`);
}

/** Last model reply of the active conversation, straight from persisted state. */
export async function lastAssistantText(cdp) {
  return cdp.evaluate(`(() => {
    const raw = localStorage.getItem('krisha_conversations_v1');
    if (!raw) return null;
    const all = JSON.parse(raw);
    const id = localStorage.getItem('krisha_active_convo_id_v1');
    const c = all.find(x => x.id === id);
    if (!c) return null;
    const models = (c.messages || []).filter(m => m.role === 'model');
    return models.length ? models[models.length - 1].content : null;
  })()`);
}

/** Loading indicator visible in the DOM? */
export async function loadingState(cdp) {
  return cdp.evaluate(`(() => {
    const t = document.body.innerText;
    const thinking = /krisha is thinking/i.test(t);
    const input = document.getElementById('main-chat-input');
    return { thinkingText: thinking, inputDisabled: input ? !!input.disabled : null };
  })()`);
}

/** Send a chat message and wait until the reply lands (or timeout). */
export async function chat(cdp, text, { timeoutMs = 150000, quietMs = 6000 } = {}) {
  const reqs = [];
  const off = cdp.on((m) => {
    if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/chat')) {
      reqs.push(m.params.request.postData || '');
    }
  });
  await cdp.send('Network.enable');
  try {
    await waitInputReady(cdp, 60000);
    const before = await lastAssistantText(cdp);
    await send(cdp, text, { settleMs: 1200 });
    const end = Date.now() + timeoutMs;
    let reply = null;
    while (Date.now() < end) {
      await sleep(2000);
      const now = await lastAssistantText(cdp);
      if (now && now !== before) {
        // let the bubble settle
        await sleep(quietMs);
        reply = now;
        break;
      }
    }
    let parsed = null;
    const last = reqs[reqs.length - 1];
    if (last) { try { parsed = JSON.parse(last); } catch (e) { /* ignore */ } }
    return { reply, request: parsed, requestCount: reqs.length };
  } finally {
    off();
  }
}

/** Snapshot of the learning store, reduced to what the scenarios assert on. */
export async function store(cdp) {
  const s = await readLearning(cdp);
  return {
    counts: s.counts,
    concepts: (s.concepts || []).map((c) => ({
      label: c.label,
      definition: c.definition,
      confidence: c.confidence,
      verificationStatus: c.verificationStatus,
      provenance: (c.provenance || []).map((p) => ({ source: p.source, rawText: p.rawText })),
    })),
    corrections: (s.corrections || []).map((c) => ({
      originalMistake: c.originalMistake,
      correctedKnowledge: c.correctedKnowledge,
      cause: c.cause,
      validatedAt: c.validatedAt,
      evidence: c.evidence,
      conceptIds: c.conceptIds,
    })),
  };
}
