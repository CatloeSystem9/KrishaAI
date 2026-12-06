/**
 * actions.ts
 * ---------------------------------------------------------------------------
 * Everything between "a decider proposed an action" and "the driver performs
 * it": strict validation of the proposed action (it often comes from a model),
 * key-chord normalization, and the default safety policy.
 *
 * The default policy exists because mouse+keyboard control can bypass the
 * rest of Krisha's security stack: typing into a terminal runs commands
 * without ever touching the exec gate. Plug your own policy in (RunOptions.policy)
 * to route risky actions through your exec gate / containment layer instead.
 * ---------------------------------------------------------------------------
 */

import type { Action, ActionPolicy, Limits, Observation, PolicyVerdict } from './computerUseTypes';

/* ------------------------------ Key chords ------------------------------ */

const MODIFIER_ALIASES: Record<string, string> = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  win: 'win', windows: 'win', meta: 'win', super: 'win', cmd: 'win', command: 'win',
};
const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'win'];

const KEY_ALIASES: Record<string, string> = {
  return: 'enter', esc: 'escape', del: 'delete', ins: 'insert',
  pgup: 'pageup', pgdn: 'pagedown', pgdown: 'pagedown', ' ': 'space', spacebar: 'space',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
  '+': 'plus', '-': 'minus', '=': 'equals', ',': 'comma', '.': 'period', '/': 'slash',
};

const KEY_RE =
  /^([a-z0-9]|f([1-9]|1[0-2])|enter|escape|tab|space|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|plus|minus|equals|comma|period|slash)$/;

/** "Ctrl+Alt+Del" -> "ctrl+alt+delete". Returns null if any part is not a known key. */
export function normalizeKeys(keys: unknown): string | null {
  if (typeof keys !== 'string') return null;
  const trimmed = keys.trim().toLowerCase();
  if (!trimmed || trimmed.length > 40) return null;
  const parts = trimmed.split('+').map((p) => p.trim());
  if (parts.some((p) => p === '')) return null;
  const mods = new Set<string>();
  let main: string | null = null;
  for (const raw of parts) {
    if (MODIFIER_ALIASES[raw]) {
      mods.add(MODIFIER_ALIASES[raw]);
      continue;
    }
    const k = KEY_ALIASES[raw] ?? raw;
    if (!KEY_RE.test(k)) return null;
    if (main !== null) return null; // only one non-modifier key per chord
    main = k;
  }
  const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
  if (main === null) {
    // a lone modifier (e.g. "win" to open the Start menu) is allowed
    return ordered.length === 1 ? ordered[0] : null;
  }
  return [...ordered, main].join('+');
}

/* ----------------------------- Sanitization ----------------------------- */

export type SanitizeResult = { ok: true; action: Action } | { ok: false; error: string };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const APP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 .+_-]{0,59}$/;

function checkPoint(o: Observation, x: unknown, y: unknown): { x: number; y: number } | string {
  if (!isNum(x) || !isNum(y)) return 'x and y must be numbers';
  const px = Math.round(x);
  const py = Math.round(y);
  if (o.screen && (px < 0 || py < 0 || px >= o.screen.width || py >= o.screen.height)) {
    return `point (${px}, ${py}) is outside the ${o.screen.width}x${o.screen.height} screen`;
  }
  if (px < 0 || py < 0) return 'coordinates cannot be negative';
  return { x: px, y: py };
}

/** Validate an action proposed by a decider. Never trust it as-is: it may come from a model. */
export function sanitizeAction(raw: unknown, obs: Observation, limits: Pick<Limits, 'maxTypedChars'>): SanitizeResult {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'the action must be an object' };
  const a = raw as Record<string, unknown>;
  switch (a.type) {
    case 'click': {
      const p = checkPoint(obs, a.x, a.y);
      if (typeof p === 'string') return { ok: false, error: `click: ${p}` };
      const button = a.button === undefined ? 'left' : a.button;
      if (button !== 'left' && button !== 'right' && button !== 'middle') return { ok: false, error: 'click: button must be left, right or middle' };
      return { ok: true, action: { type: 'click', ...p, button, double: a.double === true } };
    }
    case 'move': {
      const p = checkPoint(obs, a.x, a.y);
      if (typeof p === 'string') return { ok: false, error: `move: ${p}` };
      return { ok: true, action: { type: 'move', ...p } };
    }
    case 'type': {
      if (typeof a.text !== 'string' || a.text.length === 0) return { ok: false, error: 'type: text must be a non-empty string' };
      if (a.text.length > limits.maxTypedChars) return { ok: false, error: `type: text is longer than ${limits.maxTypedChars} characters` };
      if (CONTROL_RE.test(a.text)) return { ok: false, error: 'type: text contains control characters' };
      return { ok: true, action: { type: 'type', text: a.text } };
    }
    case 'key': {
      const keys = normalizeKeys(a.keys);
      if (!keys) return { ok: false, error: `key: "${String(a.keys).slice(0, 40)}" is not a recognised key or chord` };
      return { ok: true, action: { type: 'key', keys } };
    }
    case 'scroll': {
      if (!isNum(a.dy) || Math.abs(a.dy) > 5000) return { ok: false, error: 'scroll: dy must be a number between -5000 and 5000' };
      const out: Action = { type: 'scroll', dy: Math.round(a.dy) };
      if (a.x !== undefined || a.y !== undefined) {
        const p = checkPoint(obs, a.x, a.y);
        if (typeof p === 'string') return { ok: false, error: `scroll: ${p}` };
        out.x = p.x;
        out.y = p.y;
      }
      return { ok: true, action: out };
    }
    case 'wait': {
      if (!isNum(a.ms) || a.ms < 0) return { ok: false, error: 'wait: ms must be a non-negative number' };
      return { ok: true, action: { type: 'wait', ms: Math.min(Math.round(a.ms), 10_000) } };
    }
    case 'launch': {
      if (typeof a.app !== 'string' || !APP_NAME_RE.test(a.app.trim())) {
        return { ok: false, error: 'launch: app must be a plain application name (letters, digits, spaces, . + _ -)' };
      }
      return { ok: true, action: { type: 'launch', app: a.app.trim() } };
    }
    case 'focus': {
      if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 120 || CONTROL_RE.test(a.title)) {
        return { ok: false, error: 'focus: title must be a short non-empty string' };
      }
      return { ok: true, action: { type: 'focus', title: a.title.trim() } };
    }
    default:
      return { ok: false, error: `unknown action type "${String(a.type)}"` };
  }
}

export function describeAction(a: Action): string {
  switch (a.type) {
    case 'click': return `${a.double ? 'double-click' : a.button === 'right' ? 'right-click' : 'click'} (${a.x}, ${a.y})`;
    case 'move': return `move to (${a.x}, ${a.y})`;
    case 'type': return `type "${a.text.length > 40 ? a.text.slice(0, 40) + '…' : a.text}"`;
    case 'key': return `press ${a.keys}`;
    case 'scroll': return `scroll ${a.dy}`;
    case 'wait': return `wait ${a.ms} ms`;
    case 'launch': return `open ${a.app}`;
    case 'focus': return `focus "${a.title}"`;
  }
}

/** Stable identity of an action, for repeat detection. */
export function actionKey(a: Action): string {
  return JSON.stringify(a);
}

/* ------------------------------ Default policy -------------------------- */

const TERMINAL_RE = /\b(powershell|pwsh|cmd\.exe|command prompt|windows terminal|wt\.exe|conhost|bash|wsl|git bash|mintty|terminal)\b/i;

const FORBIDDEN_CHORDS = new Set(['ctrl+alt+delete', 'ctrl+shift+escape', 'win+l']);
const ASK_CHORDS = new Set(['alt+f4', 'win+r']);

/**
 * Conservative defaults:
 *  - never type or press keys into a terminal (that would run commands outside the exec gate);
 *  - never lock the PC / open Task Manager / Ctrl+Alt+Del;
 *  - ask before Alt+F4 (can discard unsaved work) and Win+R (the Run box executes programs);
 *  - ask before multi-line text when the foreground window is unknown.
 * Replace it with a policy backed by your own exec gate if you have one.
 */
export const defaultPolicy: ActionPolicy = {
  check(action: Action, obs: Observation): PolicyVerdict {
    if (action.type === 'type' || action.type === 'key') {
      const where = `${obs.activeWindow?.title ?? ''} ${obs.activeWindow?.app ?? ''}`;
      if (TERMINAL_RE.test(where)) {
        return { allow: 'no', reason: 'keyboard input into a terminal could run commands outside the execution gate' };
      }
    }
    if (action.type === 'key') {
      const k = normalizeKeys(action.keys) ?? '';
      if (FORBIDDEN_CHORDS.has(k)) return { allow: 'no', reason: `${k} is not allowed for automated control` };
      if (ASK_CHORDS.has(k)) return { allow: 'ask', reason: `${k} can close work or run programs` };
    }
    if (action.type === 'type' && /[\r\n]/.test(action.text) && obs.activeWindow === undefined) {
      return { allow: 'ask', reason: 'multi-line text would be typed into a window I cannot identify' };
    }
    return { allow: 'yes' };
  },
};
