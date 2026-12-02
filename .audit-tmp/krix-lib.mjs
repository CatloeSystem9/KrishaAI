import { CDP, sleep } from './cdp.mjs';

export { sleep };

export const LEARNING_KEY = 'krisha_learning_mechanism_v1';

export async function open() {
  const cdp = await CDP.connect(9222);
  await cdp.send('Runtime.enable');
  return cdp;
}

/** React-safe controlled-input value set + input event. */
export const TYPE_FN = `(text) => {
  const input = document.getElementById('main-chat-input') || document.querySelector('input[placeholder*="Type in English"]');
  if (!input) return { ok: false, reason: 'input not found' };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return { ok: true, disabled: input.disabled, value: input.value };
}`;

/** Wait until the chat input exists and is enabled (not speaking/loading). */
export async function waitInputReady(cdp, timeoutMs = 60000) {
  return waitFor(
    cdp,
    `(() => { const i = document.getElementById('main-chat-input'); return (i && !i.disabled) ? true : null; })()`,
    timeoutMs,
    400
  );
}

export async function type(cdp, text) {
  return cdp.evaluate(`(${TYPE_FN})(${JSON.stringify(text)})`);
}

export async function clickSend(cdp) {
  return cdp.evaluate(`(() => {
    const b = document.getElementById('btn-send-message');
    if (!b) return { ok: false };
    const before = b.disabled;
    b.click();
    return { ok: true, disabledBefore: before };
  })()`);
}

export async function send(cdp, text, { settleMs = 1500, waitReady = true } = {}) {
  if (waitReady) await waitInputReady(cdp);
  const t = await type(cdp, text);
  await sleep(250);
  const c = await clickSend(cdp);
  await sleep(settleMs);
  return { type: t, click: c };
}

/** Poll a page expression until it returns truthy. */
export async function waitFor(cdp, expr, timeoutMs = 60000, stepMs = 500) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    try {
      last = await cdp.evaluate(expr);
      if (last) return { ok: true, value: last };
    } catch (e) {
      last = String(e).slice(0, 120);
    }
    await sleep(stepMs);
  }
  return { ok: false, value: last };
}

export async function readLearning(cdp) {
  return cdp.evaluate(`(() => {
    const raw = localStorage.getItem(${JSON.stringify(LEARNING_KEY)});
    if (!raw) return { present: false };
    let s; try { s = JSON.parse(raw); } catch (e) { return { present: true, corrupt: true }; }
    const concepts = Object.values(s.concepts || {});
    const corrections = Object.values(s.corrections || {});
    return {
      present: true,
      schemaVersion: s.schemaVersion,
      counts: {
        concepts: concepts.length,
        relationships: Object.keys(s.relationships || {}).length,
        skills: Object.keys(s.skills || {}).length,
        corrections: corrections.length,
        experiences: Object.keys(s.experiences || {}).length,
        sessions: Object.keys(s.sessions || {}).length,
        queue: (s.queue || []).length,
        seenKeys: (s.seenKeys || []).length,
      },
      concepts: concepts.map(c => ({
        id: c.id, label: c.label, confidence: c.confidence,
        verificationStatus: c.verificationStatus,
        definition: String(c.definition || '').slice(0, 160),
        provenance: (c.provenance || []).map(p => ({ source: p.source, rawText: String(p.rawText || '').slice(0, 160), ts: p.timestamp })),
        relationships: (c.relationships || []).length,
      })),
      corrections: corrections.map(c => ({
        id: c.id, originalMistake: String(c.originalMistake || '').slice(0, 160),
        correctedKnowledge: String(c.correctedKnowledge || '').slice(0, 200),
        cause: c.cause, validatedAt: c.validatedAt, evidence: c.evidence, conceptIds: c.conceptIds,
      })),
      rawBytes: raw.length,
    };
  })()`);
}

export async function lsKeys(cdp) {
  return cdp.evaluate(`Object.keys(localStorage)`);
}

export async function bodyText(cdp, n = 1200) {
  return cdp.evaluate(`document.body.innerText.slice(0, ${n})`);
}
