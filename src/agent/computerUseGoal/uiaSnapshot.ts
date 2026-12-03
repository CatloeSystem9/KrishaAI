/**
 * uiaSnapshot.ts
 * ---------------------------------------------------------------------------
 * Client for the FOREGROUND window's UI Automation tree.
 *
 * The local server runs the fixed internal script `uia-snapshot.ps1` through the
 * SAME PowerShell worker the mouse/keyboard routes use (the route is registered
 * in ENFORCED_ROUTES, so it carries the permission check, the emergency-stop
 * block and the rate limit like every other side-effecting route). The script
 * only READS: it never clicks, never types, never launches anything.
 *
 * This is what makes deterministic verification possible without any model
 * call: Windows Calculator exposes its result as an element named
 * "Display is 2" (automation id "CalculatorResults"), so Krisha can read the
 * display and compare it with the locally computed answer.
 *
 * Verified live on Windows 11 (Calculator 11.2607.0.0):
 *   {"title":"Calculator","app":"ApplicationFrameHost",
 *    "elements":[{"id":"CalculatorResults","name":"Display is 2"}, ...]}
 * ---------------------------------------------------------------------------
 */

import { AbortedError } from './computerUseTypes';

export interface UiaElement {
  /** UI Automation id (may be empty). */
  id: string;
  /** Accessible name — what the user would read on screen. */
  name: string;
}

export interface UiaSnapshot {
  title: string;
  app: string;
  elements: UiaElement[];
}

/** Thrown when the server refuses the route because the emergency stop is active. */
export class EmergencyStopActiveError extends Error {
  constructor(message = 'the emergency stop is active') {
    super(message);
    this.name = 'EmergencyStopActiveError';
  }
}

/**
 * Thrown when the OBSERVATION itself was refused (rate limit, missing
 * permission, server error). This is NOT the same as "the snapshot ran and
 * found nothing": degrading a refused read into an empty observation is how
 * a run ends up believing the window is "unknown" instead of reporting that
 * it could not look. The runner turns this into an honest failure.
 */
export class ObservationUnavailableError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ObservationUnavailableError';
    this.status = status;
  }
}

/** True when an error means "the emergency stop is active" (abort, not failure). */
export function isStopError(err: unknown): boolean {
  return err instanceof EmergencyStopActiveError || (err as any)?.name === 'AbortedError';
}

/** Base URL of the local server ('' = same origin, browser default). */
let SERVER_BASE_URL = '';

/** Allow non-browser hosts (Node real-machine checks) to target the server directly. */
export function setUiaServerBaseUrl(url: string): void {
  SERVER_BASE_URL = url.replace(/\/$/, '');
}

const REQUEST_TIMEOUT_MS = 20_000;

function normalizeElement(raw: unknown): UiaElement | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  const name = typeof r.name === 'string' ? r.name : '';
  if (!id && !name) return null;
  return { id, name };
}

/**
 * Read the foreground window's UI Automation tree.
 *
 * Returns null when the snapshot RAN but produced no tree (the script itself
 * failed on this machine) — the caller then degrades to screenshot-only
 * observation instead of failing the whole run.
 *
 * THROWS when the observation was REFUSED (rate limit, missing permission,
 * server error): that is not an empty screen, it is a failure to look, and it
 * must be reported. It also throws when the emergency stop is active.
 */
export async function readUiaSnapshot(signal?: AbortSignal): Promise<UiaSnapshot | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetch(`${SERVER_BASE_URL}/api/computer/uia-snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      signal: controller.signal,
    });
    if (!response.ok) {
      // 423 = the emergency stop is active (the server refuses side-effecting
      // and screen-reading routes while it holds). This is an ABORT, not a
      // failure: the task must stop at once and say so.
      if (response.status === 423) throw new EmergencyStopActiveError();
      let detail = '';
      try {
        const body: any = await response.json();
        detail = String(body?.error ?? body?.reason ?? '');
      } catch {
        /* the body is not JSON — the status alone is the reason */
      }
      throw new ObservationUnavailableError(
        `the screen observation was refused (HTTP ${response.status}${detail ? `: ${detail}` : ''})`,
        response.status
      );
    }
    const data: any = await response.json();
    if (!data?.success) return null;
    const elements = Array.isArray(data.elements)
      ? (data.elements as unknown[]).map(normalizeElement).filter((e): e is UiaElement => e !== null)
      : [];
    return {
      title: typeof data.title === 'string' ? data.title : '',
      app: typeof data.app === 'string' ? data.app : '',
      elements,
    };
  } catch (err: any) {
    // Never swallow these: an abort or a refused observation must reach the
    // runner, which reports it honestly.
    if (err instanceof EmergencyStopActiveError || err instanceof ObservationUnavailableError) throw err;
    if (err?.name === 'AbortError') {
      if (signal?.aborted) throw new AbortedError('the screen observation was cancelled');
      throw new ObservationUnavailableError('the screen observation timed out');
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** All accessible names on screen, one per line (the runner's "visible text"). */
export function visibleTextOf(snapshot: UiaSnapshot | null): string | undefined {
  if (!snapshot) return undefined;
  const names = snapshot.elements.map((e) => e.name).filter((n) => n && n.trim().length > 0);
  return names.length > 0 ? names.join('\n') : '';
}

/** Read one element by UI Automation id (the most reliable local check). */
export async function readUiaElementText(
  automationId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const snapshot = await readUiaSnapshot(signal);
  if (!snapshot) return null;
  const hit = snapshot.elements.find((e) => e.id === automationId);
  return hit?.name ?? null;
}
