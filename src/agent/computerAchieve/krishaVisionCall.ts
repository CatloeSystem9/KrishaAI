/**
 * krishaVisionCall.ts
 * ---------------------------------------------------------------------------
 * `VisionCall` adapter for the goal runner: ONE call of the EXISTING vision
 * waterfall (/api/vision/analyze) per decision step. The server route uses
 * the same Gemini model waterfall, the same server-side rate limit and the
 * same SPF image-transfer + visual-inspection gates as structured screen
 * analysis; `responseFormat: "text"` only changes the reply shape (raw text
 * for the runner's strict JSON decision parser).
 *
 * No new client, model or dependency is introduced.
 * ---------------------------------------------------------------------------
 */
import type { VisionCall } from './visionDecider';
import { spfFirewall, spfScreenItem } from '../spf/index';

function stripDataUrlPrefix(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export function createKrishaVisionCall(): VisionCall {
  return async ({ prompt, image, signal }) => {
    if (typeof image !== 'string' || !image) {
      throw new Error('the runner supplied no screenshot for the vision decision');
    }

    // Defense in depth: the server re-runs the same gate, but a blocked
    // transfer never leaves the tab when the client gate refuses first.
    const verdict = spfFirewall.inspectImageTransfer(
      { question: prompt },
      { destination: 'gemini:vision-analyze', payloadKind: 'image', transport: 'prompt' }
    );
    if (verdict.decision === 'block') {
      throw new Error(`Screen Privacy Firewall blocked the vision decision: ${verdict.reason}`);
    }
    const question = verdict.decision === 'redact' && verdict.redactedText ? verdict.redactedText : prompt;

    let response: Response;
    try {
      response = await fetch('/api/vision/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image: stripDataUrlPrefix(image),
          question,
          responseFormat: 'text',
        }),
        signal,
      });
    } catch (err: any) {
      if (signal?.aborted) throw err;
      throw new Error(`Vision endpoint unreachable: ${String(err?.message || err)}`);
    }

    if (!response.ok) {
      throw new Error(`Vision endpoint returned HTTP ${response.status}`);
    }

    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new Error('Vision endpoint returned malformed JSON');
    }
    if (data?.spfBlocked) {
      throw new Error(`Screen Privacy Firewall blocked the vision decision: ${String(data.reason ?? 'policy')}`);
    }
    if (data?.fallback) {
      throw new Error(`Vision planner unavailable: ${String(data.reason ?? 'unknown reason')}`);
    }
    if (typeof data?.text !== 'string' || !data.text.trim()) {
      throw new Error('Vision planner returned an empty decision');
    }
    return spfScreenItem(data.text, 'computer-achieve:decision', undefined, 'prompt').text;
  };
}
