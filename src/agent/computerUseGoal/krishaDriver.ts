/**
 * krishaDriver.ts
 * ---------------------------------------------------------------------------
 * The ComputerDriver adapter — the ONLY project-specific piece of the goal
 * runner. It is a thin layer over code Krisha already has:
 *
 *   observe()  → UI Automation tree (server route, local, no AI) + a LOCAL
 *                screen capture (the same capture source the screen observer
 *                uses). No model call happens here — the vision call lives in
 *                the vision adapter (krishaVision.ts), exactly one per step.
 *   perform()  → the existing Phase 5 mouse service and Phase 6 keyboard
 *                service. Nothing new is invented; the same permission checks,
 *                validation and OS backends apply.
 *
 * Key names are the runner's lowercase chords ("enter", "escape", "win",
 * "ctrl+l"). The keyboard service takes modifiers and a key separately, so a
 * chord is split here.
 * ---------------------------------------------------------------------------
 */
import type { Action, ComputerDriver, ElementQuery, RawObservation } from './computerUseTypes';
import { AbortedError } from './computerUseTypes';
import type { ComputerControlService } from '../computer/computerControl';
import type { KeyboardControlService } from '../computer/keyboardControl';
import type { ClickKind } from '../computer/mouseTypes';
import type { ScreenBounds } from '../computer/mouseTypes';
import type { CapturedFrame } from '../vision/visionTypes';
import { readUiaSnapshot, visibleTextOf, isStopError, ObservationUnavailableError, type UiaSnapshot } from './uiaSnapshot';

/** A local screen capture — never a model call. */
export type LocalCapture = () => Promise<CapturedFrame | null>;
/** Real screen size in pixels (cached; it does not change while running). */
export type ScreenBoundsReader = () => Promise<ScreenBounds | null>;

export interface KrishaDriverDeps {
  mouse: ComputerControlService;
  keyboard: KeyboardControlService;
  /** Local capture of the screen (no analysis, no model). */
  capture: LocalCapture;
  /** Real screen bounds in pixels. */
  screenBounds: ScreenBoundsReader;
  /** Foreground-window UI Automation reader (server route). */
  uia?: () => Promise<UiaSnapshot | null>;
  /** How long a capture may take before it counts as "no image" (ms). */
  captureTimeoutMs?: number;
  /** Optional callback for per-phase timing (start/end ms, Date.now() base). */
  onTiming?: (phase: string, startMs: number, endMs: number) => void;
}

/**
 * How long one capture may take. A capture that never settles is FATAL: the
 * runner checks its budget only BETWEEN steps, so a hanging observe() would
 * run past the goal budget and die on the agent-core step timeout instead of
 * finishing. A capture that does not answer in time is treated as "no image
 * this step" — the run continues on UI Automation text alone.
 */
const CAPTURE_TIMEOUT_MS = 5_000;

/**
 * Resolve to the value, or to null when the promise does not settle in time.
 * Never rejects: a late rejection must not become an unhandled rejection.
 */
function settleOrNull<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * The encoded frame is reused for this long. The runner polls the screen every
 * ~150 ms while it settles; re-encoding a JPEG on every poll would burn CPU
 * for no new information (change detection uses the UI Automation text).
 */
const FRAME_TTL_MS = 250;

/** A plain wait (the launch needs a moment for the shell to react). */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createKrishaDriver(deps: KrishaDriverDeps): ComputerDriver {
  const { mouse, keyboard, capture, screenBounds } = deps;
  const readUia = deps.uia ?? (() => readUiaSnapshot());
  const captureTimeoutMs = deps.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS;
  const onTiming = deps.onTiming;

  const timed = async <T>(phase: string, fn: () => Promise<T>): Promise<T> => {
    if (!onTiming) return await fn();
    const startMs = Date.now();
    try {
      return await fn();
    } finally {
      onTiming(phase, startMs, Date.now());
    }
  };

  let bounds: ScreenBounds | null = null;
  let frame: { dataUrl: string; at: number } | null = null;

  const currentBounds = async (): Promise<ScreenBounds | null> => {
    if (bounds) return bounds;
    try {
      bounds = await screenBounds();
    } catch {
      bounds = null;
    }
    return bounds;
  };

  /** Local capture, cached briefly so settling polls stay cheap. */
  const currentFrame = async (): Promise<string | undefined> => {
    const now = Date.now();
    if (frame && now - frame.at < FRAME_TTL_MS) return frame.dataUrl;
    // Bounded: a capture that never answers must not hang the whole run.
    return await timed('capture', async () => {
      const captured = await settleOrNull(capture(), captureTimeoutMs);
      if (!captured?.dataUrl) return undefined;
      frame = { dataUrl: captured.dataUrl, at: now };
      return frame.dataUrl;
    });
  };

  /**
   * Read the foreground window, turning an active emergency stop into an abort.
   *
   * A TRANSIENT failure (the worker timed out, the server hiccuped) is
   * retried twice — the screen settles and a run should not die because one
   * poll missed. A REFUSAL (rate limit, missing permission) is NOT retried:
   * it is reported, because "I could not look" must never look like "there was
   * nothing there".
   */
  const readForeground = async (): Promise<UiaSnapshot | null> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await readUia();
      } catch (err) {
        if (isStopError(err)) throw new AbortedError('the emergency stop is active');
        const transient = err instanceof ObservationUnavailableError && (err.status === 0 || err.status >= 500);
        if (!transient || attempt >= 2) throw err;
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  };

  /**
   * Open an app through the Start-menu search — VERIFIED before typing.
   *
   * The app name has to land in the SEARCH BOX. A blind "win + type + enter"
   * types into whatever window happens to hold the focus (another app, a chat
   * box): that is both unsafe and unreliable. So the search box has to be
   * positively identified first — the foreground window is the SearchHost
   * ("Search", element "Search box"). A window that cannot be read is NOT
   * taken for the search box: nothing is typed until the search box is really
   * there.
   */
  const launchApp = async (app: string): Promise<void> => {
    return await timed('launch', async () => {
      const name = app.trim();
    for (let attempt = 0; attempt < 4; attempt++) {
      await keyboard.pressKey('win', { verify: false });
      await sleep(300);
      const snapshot = await readForeground();
      if (snapshot === null) {
        throw new Error('the screen could not be read, so the app name was not typed anywhere');
      }
      const title = snapshot.title ?? '';
      const searchBox = snapshot.elements.some(
        (e) => e.id === 'SearchTextBox' || /^search\s?box$/i.test(e.name ?? '')
      );
      if (searchBox || /search/i.test(title)) break; // the search box is really there
      if (attempt === 3) {
        throw new Error(
          `the Start-menu search did not open (the focused window is "${title || 'not readable'}"), so the app name was not typed anywhere`
        );
      }
      await sleep(200);
    }
    await keyboard.type(name, { verify: false });
    await sleep(400);
    await keyboard.pressKey('enter', { verify: false });
    // The search UI can stay on top for a moment after Enter. If it does, it
    // is still the focused window, and the next keystrokes would go into the
    // search box instead of the app that was just opened.
    await sleep(500);
    const after = await readForeground();
    if (after && /search/i.test(after.title)) {
      await keyboard.pressKey('escape', { verify: false });
      await sleep(200);
    }
    });
  };

  return {
    capabilities: {
      // observe() fills activeWindow (the real foreground window title).
      activeWindow: true,
      // observe() fills visibleText (UI Automation accessible names).
      visibleText: true,
      // readElementText() is implemented — this is the reliable Calculator check.
      readElement: true,
      // The runner opens apps through the Start-menu search, and this driver
      // implements that launch NATIVELY (capabilities.launch = true) because
      // it has to VERIFY that the search box really has the focus before a
      // single character is typed (see launchApp below).
      launch: true,
      // No focus implementation: the runner refuses to type into the wrong
      // window instead of guessing which window to raise.
      focus: false,
    },

    async observe(): Promise<RawObservation> {
      return await timed('observe', async () => {
        const snapshot = await readForeground();
        const boundsNow = await currentBounds();
        const image = await currentFrame();
        const observation: RawObservation = {};
        if (snapshot && snapshot.title) {
          observation.activeWindow = { title: snapshot.title, app: snapshot.app || undefined };
        }
        const text = visibleTextOf(snapshot);
        if (text !== undefined) observation.visibleText = text;
        if (image) observation.image = image;
        if (boundsNow) observation.screen = { width: boundsNow.width, height: boundsNow.height };
        return observation;
      });
    },

    async perform(action: Action): Promise<void> {
      const phase = `action:${action.type}`;
      await timed(phase, async () => {
        switch (action.type) {
        case 'click': {
          const kind: ClickKind = action.double ? 'double' : action.button === 'right' ? 'right' : 'left';
          // verify:false — the runner verifies by re-observing after the screen
          // settles; the service's own change detection would duplicate that.
          await mouse.click(kind, { coordinates: { x: action.x, y: action.y }, verify: false });
          return;
        }
        case 'move': {
          await mouse.moveTo({ coordinates: { x: action.x, y: action.y }, verify: false });
          return;
        }
        case 'type': {
          await keyboard.type(action.text, { verify: false });
          return;
        }
        case 'key': {
          const keys = action.keys.trim().toLowerCase();
          const parts = keys.split('+').map((p) => p.trim()).filter(Boolean);
          const main = parts.pop() ?? '';
          const modifiers = parts;
          if (modifiers.length === 0) {
            await keyboard.pressKey(main, { verify: false });
            return;
          }
          await keyboard.hotkey(modifiers, main, { verify: false });
          return;
        }
        case 'scroll': {
          const boundsNow = await currentBounds();
          const coordinates =
            action.x !== undefined && action.y !== undefined
              ? { x: action.x, y: action.y }
              : boundsNow
                ? { x: Math.round(boundsNow.width / 2), y: Math.round(boundsNow.height / 2) }
                : undefined;
          await mouse.scroll({ deltaY: action.dy, coordinates, verify: false });
          return;
        }
        case 'wait': {
          await new Promise((resolve) => setTimeout(resolve, action.ms));
          return;
        }
        case 'launch': {
          await launchApp(action.app);
          return;
        }
        default:
          throw new Error(`unsupported action ${(action as Action).type}`);
      }
    });
    },

    async readElementText(query: ElementQuery): Promise<string | null> {
      return await timed('readElement', async () => {
        const snapshot = await readForeground();
      if (!snapshot) return null;
      if (query.automationId) {
        const byId = snapshot.elements.find((e) => e.id === query.automationId);
        if (byId) return byId.name || null;
      }
      if (query.name) {
        const needle = query.name.toLowerCase();
        const byName = snapshot.elements.find((e) => e.name.toLowerCase() === needle);
        if (byName) return byName.name || null;
      }
      if (query.role) {
        const role = query.role.toLowerCase();
        const byRole = snapshot.elements.find((e) => e.id.toLowerCase() === role || e.name.toLowerCase() === role);
        if (byRole) return byRole.name || null;
      }
      return null;
      });
    },
  };
}
