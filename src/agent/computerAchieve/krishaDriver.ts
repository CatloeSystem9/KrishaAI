/**
 * krishaDriver.ts
 * ---------------------------------------------------------------------------
 * The ONE project-specific adapter: a `ComputerDriver` over Krisha's existing
 * screen-capture, mouse and keyboard services (Phase 4/5/6). Nothing here
 * calls a model: `observe()` is a local screenshot + a read-only UI Automation
 * snapshot through the fixed internal server route.
 *
 * Coordinate space: the UI Automation script reports the Windows virtual
 * screen bounds (SystemInformation.VirtualScreen equivalents) — NOT the 240px
 * analysis buffer and NOT the downscaled JPEG — so model-proposed click
 * coordinates are in real screen pixels.
 * ---------------------------------------------------------------------------
 */
import type { Action, ComputerDriver, ElementQuery, RawObservation } from './computerUseTypes';
import { hashString } from './computerUseTypes';
import type { ComputerControlService } from '../computer/computerControl';
import type { KeyboardControlService } from '../computer/keyboardControl';
import type { CaptureSource } from '../vision/visionTypes';

interface UiaElement {
  id?: string;
  name?: string;
  value?: string;
}

export interface UiaSnapshot {
  title: string;
  app: string;
  bounds: { x: number; y: number; width: number; height: number };
  elements: UiaElement[];
}

export interface KrishaDriverDeps {
  capture: CaptureSource;
  mouse: ComputerControlService;
  keyboard: KeyboardControlService;
}

/** The snapshot is cheap but not free (one PowerShell round-trip). */
const UIA_CACHE_MS = 250;
/** One screenshot serves every observe inside this window. */
const CAPTURE_CACHE_MS = 250;
const MAX_VISIBLE_TEXT = 8_000;

async function fetchUiaSnapshot(): Promise<UiaSnapshot> {
  let response: Response;
  try {
    response = await fetch('/api/computer/uia-snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch (err: any) {
    throw new Error(`UI Automation snapshot unreachable: ${String(err?.message || err)}`);
  }
  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error('UI Automation snapshot returned malformed JSON');
  }
  if (!response.ok || data?.success !== true || !data.result) {
    throw new Error(`UI Automation snapshot failed: ${String(data?.error || `HTTP ${response.status}`)}`);
  }
  const r = data.result as Partial<UiaSnapshot>;
  return {
    title: typeof r.title === 'string' ? r.title : '',
    app: typeof r.app === 'string' ? r.app : '',
    bounds: {
      x: Number(r.bounds?.x) || 0,
      y: Number(r.bounds?.y) || 0,
      width: Number(r.bounds?.width) || 0,
      height: Number(r.bounds?.height) || 0,
    },
    elements: Array.isArray(r.elements)
      ? r.elements
          .filter((e): e is UiaElement => Boolean(e) && typeof e === 'object')
          .slice(0, 300)
          .map((e) => ({ id: typeof e.id === 'string' ? e.id : '', name: typeof e.name === 'string' ? e.name : '', value: typeof e.value === 'string' ? e.value : '' }))
      : [],
  };
}

/** Translate kit key names to the names the server's vkFor() understands. */
function serverKey(name: string): string {
  const k = name.trim().toLowerCase();
  return k === 'equals' ? 'equal' : k;
}

export function createKrishaDriver(deps: KrishaDriverDeps): ComputerDriver {
  let uiaCache: { at: number; value: UiaSnapshot } | null = null;
  let uiaInFlight: Promise<UiaSnapshot> | null = null;
  let captureCache: { at: number; value: Awaited<ReturnType<CaptureSource['capture']>> } | null = null;
  let captureInFlight: Promise<Awaited<ReturnType<CaptureSource['capture']>>> | null = null;

  async function uia(): Promise<UiaSnapshot> {
    if (uiaCache && Date.now() - uiaCache.at < UIA_CACHE_MS) return uiaCache.value;
    if (uiaInFlight) return uiaInFlight;
    uiaInFlight = fetchUiaSnapshot()
      .then((value) => {
        uiaCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        uiaInFlight = null;
      });
    return uiaInFlight;
  }

  async function screenshot(): Promise<Awaited<ReturnType<CaptureSource['capture']>>> {
    if (captureCache && Date.now() - captureCache.at < CAPTURE_CACHE_MS) return captureCache.value;
    if (captureInFlight) return captureInFlight;
    captureInFlight = deps.capture
      .capture()
      .then((value) => {
        captureCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        captureInFlight = null;
      });
    return captureInFlight;
  }

  async function pressChord(keys: string): Promise<void> {
    const parts = keys
      .split('+')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) throw new Error('empty key chord');
    const key = parts[parts.length - 1];
    const modifiers = parts.slice(0, -1);
    if (key === 'plus') {
      // The server maps 'equal' but not 'plus'. A lone plus is text; a chord
      // (ctrl+plus) is dispatched as the equivalent 'ctrl+equal' key.
      if (modifiers.length === 0) {
        await deps.keyboard.type('+', { verify: false });
        return;
      }
      await deps.keyboard.hotkey(modifiers, 'equal', { verify: false });
      return;
    }
    const main = serverKey(key);
    if (modifiers.length > 0) {
      await deps.keyboard.hotkey(modifiers, main, { verify: false });
    } else {
      await deps.keyboard.pressKey(main, { verify: false });
    }
  }

  return {
    capabilities: {
      activeWindow: true,
      visibleText: true,
      readElement: true,
      // The runner opens apps through the Start-menu search (Win → type → Enter).
      launch: false,
      focus: false,
    },

    async observe(): Promise<RawObservation> {
      const [snap, shot] = await Promise.all([uia(), screenshot()]);
      const visibleText = ([] as string[])
        .concat(
          snap.elements
            .map((e) => e.name)
            .filter((n): n is string => typeof n === 'string' && n.trim().length > 0),
          snap.elements
            .map((e) => e.value)
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && !snap.elements.some((e) => e.name === v))
        )
        .join('\n')
        .slice(0, MAX_VISIBLE_TEXT);

      // Change detection must notice canvas-only screens too: sample the raw
      // analysis pixels cheaply alongside the window title + UI text.
      const data = shot.data;
      let sample = '';
      for (let i = 0; i < data.length; i += 4096) sample += String(data[i]);
      const fingerprint = hashString(`${snap.title}\u0001${visibleText}\u0001${sample}`);

      let screenSize: { width: number; height: number } | undefined;
      if (snap.bounds.width > 0 && snap.bounds.height > 0) {
        screenSize = { width: snap.bounds.width, height: snap.bounds.height };
      } else if (typeof screen !== 'undefined' && screen.width > 0 && screen.height > 0) {
        screenSize = {
          width: Math.round(screen.width * (window.devicePixelRatio || 1)),
          height: Math.round(screen.height * (window.devicePixelRatio || 1)),
        };
      }

      return {
        activeWindow: snap.title ? { title: snap.title, app: snap.app || undefined } : undefined,
        visibleText,
        image: shot.dataUrl,
        fingerprint,
        screen: screenSize,
      };
    },

    async perform(action: Action): Promise<void> {
      // The next observation MUST reflect the action, never a pre-action cache.
      uiaCache = null;
      captureCache = null;
      switch (action.type) {
        case 'click': {
          const kind = action.double ? 'double' : action.button === 'right' ? 'right' : 'left';
          await deps.mouse.click(kind, { coordinates: { x: action.x, y: action.y }, verify: false });
          return;
        }
        case 'move': {
          await deps.mouse.moveTo({ coordinates: { x: action.x, y: action.y }, verify: false });
          return;
        }
        case 'type': {
          await deps.keyboard.type(action.text, { verify: false });
          return;
        }
        case 'key': {
          await pressChord(action.keys);
          return;
        }
        case 'scroll': {
          const input: { deltaY: number; coordinates?: { x: number; y: number }; verify: false } = {
            deltaY: action.dy,
            verify: false,
          };
          if (typeof action.x === 'number' && typeof action.y === 'number') {
            input.coordinates = { x: action.x, y: action.y };
          }
          await deps.mouse.scroll(input);
          return;
        }
        case 'wait': {
          await new Promise<void>((resolve) => setTimeout(resolve, action.ms));
          return;
        }
        case 'launch': {
          // Normally the runner emulates this itself (capabilities.launch is
          // false). Kept for completeness and for future native launching.
          await deps.keyboard.pressKey('win', { verify: false });
          await new Promise<void>((resolve) => setTimeout(resolve, 700));
          await deps.keyboard.type(action.app, { verify: false });
          await new Promise<void>((resolve) => setTimeout(resolve, 900));
          await deps.keyboard.pressKey('enter', { verify: false });
          return;
        }
        case 'focus': {
          throw new Error('this driver cannot focus windows directly');
        }
        default:
          throw new Error(`unsupported action ${(action as { type?: string }).type ?? 'unknown'}`);
      }
    },

    async readElementText(query: ElementQuery): Promise<string | null> {
      const snap = await uia();
      const byId = query.automationId
        ? snap.elements.find((e) => e.id && e.id === query.automationId)
        : undefined;
      if (byId) {
        if (byId.name && byId.name.trim()) return byId.name.trim();
        if (byId.value && byId.value.trim()) return byId.value.trim();
      }
      if (query.name) {
        const needle = query.name.toLowerCase();
        const byName = snap.elements.find((e) => (e.name ?? '').toLowerCase().includes(needle));
        if (byName) {
          if (byName.name && byName.name.trim()) return byName.name.trim();
          if (byName.value && byName.value.trim()) return byName.value.trim();
        }
      }
      return null;
    },
  };
}
