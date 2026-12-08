/**
 * screenGoalDetection.ts
 * ---------------------------------------------------------------------------
 * Decides whether a request is a COMPOUND SCREEN TASK — something that needs
 * the mouse and keyboard on a live desktop and therefore must be driven by the
 * goal runner (observe → decide → act → settle → verify) instead of by a
 * one-shot tool call.
 *
 * It is deliberately conservative. A request is a screen task only when it
 * names an application AND an action to perform in it ("open Calculator and do
 * 1+1"), or an action to perform in a named application ("search for cats in
 * chrome"). A bare "open notepad" is NOT a screen task: the existing
 * application launcher is the better, exec-gated path for that.
 *
 * This module is pure (no I/O, no model) so the planner can use it.
 * ---------------------------------------------------------------------------
 */
import { parseCalculatorGoal } from './calculatorRecipe';
import { stripVocativePrefix } from '../vocative';

export interface ScreenGoalMatch {
  /** The application the request is about, when it names one. */
  app?: string;
  /** The instruction that follows the application mention. */
  instruction?: string;
  /** The built-in routine that fully covers this request, when one exists. */
  recipeId?: string;
}

/**
 * Verbs that describe an interaction WITH THE SCREEN. They are the tail of a
 * compound request ("open <app> and <verb> ...").
 *
 * 'search' is deliberately absent: "search for X in Chrome" is a WEB search,
 * not a screen task, and it must keep its existing route.
 */
const SCREEN_VERBS: ReadonlySet<string> = new Set([
  'do', 'calculate', 'compute', 'evaluate', 'type', 'enter', 'press', 'click', 'double',
  'check', 'show', 'set', 'change', 'switch', 'select', 'fill', 'clear',
  'add', 'subtract', 'multiply', 'divide', 'put', 'save', 'apply', 'copy', 'paste',
  'mute', 'unmute', 'volume', 'zoom', 'scroll', 'drag', 'refresh', 'reload', 'play',
  'maximize', 'minimize', 'snapshot', 'compare',
]);

/**
 * The same idea for the "<verb> ... in <app>" shape. Verbs that are primarily
 * about files (read/write/find/save) are excluded here: "save the file as
 * report.pdf in Downloads" is a file operation, not a screen task.
 */
const IN_APP_VERBS: ReadonlySet<string> = new Set([
  'do', 'calculate', 'compute', 'evaluate', 'type', 'enter', 'press', 'click', 'double',
  'check', 'show', 'set', 'change', 'switch', 'select', 'fill', 'clear',
  'add', 'subtract', 'multiply', 'divide', 'put', 'apply', 'copy', 'paste',
  'mute', 'unmute', 'volume', 'zoom', 'scroll', 'drag', 'refresh', 'reload', 'play',
  'maximize', 'minimize', 'snapshot', 'compare',
]);

/** Words that mean the "app" is really a file, a folder or a system location. */
const NOT_AN_APP = /\b(file|files|folder|folders|directory|directories|document|documents|photo|photos|image|images|picture|pictures|downloads|documents|desktop|pictures|videos|music)\b/i;
const PATH_LIKE = /[\\/.:]/;

const LEAD = String.raw`(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?`;
const SEPARATOR = String.raw`(?:,\s*|\s+and\s+then\s+|\s+and\s+|\s+then\s+|\s+;\s*)`;
const APP_WORD = String.raw`([A-Za-z][A-Za-z0-9 .+_-]{0,40}?)`;

const COMPOUND_RE = new RegExp(
  `^${LEAD}(?:open|launch|start|run|use|go\\s+to|switch\\s+to)\\s+(?:the\\s+)?${APP_WORD}\\s*${SEPARATOR}\\s*(.+?)\\s*[.?!]*$`,
  'i'
);
const IN_APP_RE = new RegExp(
  `^${LEAD}([a-z]+)\\s+(.+?)\\s+(?:in|inside|within)\\s+(?:the\\s+)?${APP_WORD}\\s*[.?!]*$`,
  'i'
);

function firstWord(text: string): string {
  const m = /^\s*([A-Za-z]+)/.exec(text);
  return m ? m[1].toLowerCase() : '';
}

function isAppName(name: string): boolean {
  const clean = name.trim();
  if (clean.length < 2 || clean.length > 40) return false;
  if (PATH_LIKE.test(clean)) return false;
  if (NOT_AN_APP.test(clean)) return false;
  // A name made only of "the" is not an app.
  return /[A-Za-z]{2}/.test(clean) && !/^the$/i.test(clean);
}

/**
 * Match a request against the screen-task shapes.
 * Returns null when the request is not a compound screen task.
 */
export function matchScreenGoal(goal: string): ScreenGoalMatch | null {
  if (typeof goal !== 'string') return null;
  // A leading vocative ("krisha, please open calculator and do 1+1") is an
  // address, not part of the request: strip it before matching, otherwise the
  // request is missed and answered as small talk instead of being carried out.
  const text = stripVocativePrefix(goal);
  if (text.length < 8 || text.length > 300) return null;

  // A built-in routine that fully covers the request wins outright.
  if (parseCalculatorGoal(text)) {
    return { app: 'calculator', recipeId: 'calculator' };
  }

  const compound = COMPOUND_RE.exec(text);
  if (compound) {
    const app = compound[1].trim();
    const instruction = compound[2].trim();
    if (isAppName(app) && instruction.length > 0 && SCREEN_VERBS.has(firstWord(instruction))) {
      return { app, instruction };
    }
  }

  const inApp = IN_APP_RE.exec(text);
  if (inApp) {
    const verb = inApp[1].toLowerCase();
    const body = inApp[2].trim();
    const app = inApp[3].trim();
    if (IN_APP_VERBS.has(verb) && body.length > 0 && isAppName(app)) {
      return { app, instruction: body };
    }
  }

  return null;
}

/** True when the request is a compound screen task. */
export function isScreenGoal(goal: string): boolean {
  return matchScreenGoal(goal) !== null;
}
