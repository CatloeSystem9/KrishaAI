/**
 * krishaVision.ts
 * ---------------------------------------------------------------------------
 * The VisionCall adapter — ONE call of the EXISTING model per step.
 *
 * There is no new client and no new model here: the call goes to the project's
 * own server route, which runs the same Gemini model waterfall
 * (`generateContentWithFallback`) that every other Krisha model call uses, and
 * the same Screen Privacy Firewall image-transfer gate + pixel inspection that
 * guards `/api/vision/analyze`. The route is registered in ENFORCED_ROUTES, so
 * it also carries the permission check, the emergency-stop block and a rate
 * limit.
 *
 * The adapter returns the model's RAW text; the strict decision parser in
 * visionDecider.ts turns it into exactly one act/done/blocked decision.
 * ---------------------------------------------------------------------------
 */
import type { VisionCall } from './visionDecider';
import { AbortedError, BudgetExhaustedError } from './computerUseTypes';

/** Base URL of the local server ('' = same origin, browser default). */
let SERVER_BASE_URL = '';

/** Allow non-browser hosts (Node real-machine checks) to target the server directly. */
export function setVisionServerBaseUrl(url: string): void {
  SERVER_BASE_URL = url.replace(/\/$/, '');
}

/**
 * One model call can be slow: the server walks a model waterfall and the link
 * decides how long that takes (a minute or more on a slow connection). The
 * client must outlast ONE step, otherwise a perfectly good decision is thrown
 * away as a timeout. The runner's own budget bounds the whole run.
 */
const REQUEST_TIMEOUT_MS = 150_000;

/** Strip the data-URL prefix — the server expects raw base64. */
function toBase64(image: unknown): string | null {
  if (typeof image !== 'string' || image.length < 32) return null;
  const comma = image.indexOf(',');
  const raw = comma >= 0 && image.slice(0, comma).includes('base64') ? image.slice(comma + 1) : image;
  return raw.length >= 32 ? raw : null;
}

/**
 * The adapter handed to `achieveGoal`. One call per `decide()` — the runner
 * counts these, so the model-call budget stays honest.
 */
export function createKrishaVisionCall(): VisionCall {
  return async ({ prompt, image, signal }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const base64 = toBase64(image);
      const response = await fetch(`${SERVER_BASE_URL}/api/computer/vision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, image: base64 ?? undefined }),
        signal: controller.signal,
      });
      if (!response.ok) {
        // 423 = the emergency stop is active — an abort, not a model failure.
        if (response.status === 423) throw new AbortedError('the emergency stop is active');
        throw new Error(`vision endpoint returned HTTP ${response.status}`);
      }
      const data: any = await response.json();
      if (!data?.success) {
        const reason = String(data?.reason ?? 'unknown reason');
        // The project's bounded cloud-vision budget is used up for this
        // minute: that is a budget, not a broken planner, and the run must say so.
        if (reason === 'rate_limited') {
          throw new BudgetExhaustedError('the cloud-vision call budget for this minute is used up');
        }
        throw new Error(`vision endpoint unavailable: ${reason}`);
      }
      if (typeof data.text !== 'string' || !data.text.trim()) {
        throw new Error('vision endpoint returned no text');
      }
      return data.text;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}
