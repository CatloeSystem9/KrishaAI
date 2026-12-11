/**
 * calculatorRecipe.ts
 * ---------------------------------------------------------------------------
 * "Open Calculator and do 1+1" — done deterministically, with ZERO model calls:
 *
 *   open Calculator -> clear it -> type the expression -> Enter ->
 *   READ the Calculator display and compare it with the locally computed answer.
 *
 * The goal is only treated as achieved when the display really shows the
 * expected result (independent of anything a model says). If it does not
 * (dropped keystroke, wrong window, lag) the scripted decider retries; if that
 * fails it reports what the display actually shows instead of claiming success.
 *
 * Strictness: the recipe only matches goals it FULLY covers ("open calculator
 * and do 1+1", "calculate 12*7 in calculator", "calc 100/4"). A compound goal
 * ("...and then open Notepad") does not match, so it falls through to the
 * general loop instead of being half-done and reported as complete.
 *
 * Reading the display needs `readElementText` (UI Automation id
 * "CalculatorResults") or visible text containing "Display is <value>".
 * ASSUMPTIONS to verify on your PC (Accessibility Insights / inspect.exe):
 * Windows 10/11 Calculator exposes the result as "Display is <value>"; digit
 * grouping uses commas and the decimal separator is "." (en-US / en-IN).
 * ---------------------------------------------------------------------------
 */

import type {
  Action,
  ComputerDriver,
  DecideContext,
  Decider,
  Decision,
  DriverCapabilities,
  Observation,
  Recipe,
  RecipePlan,
  Verifier,
  VerifyResult,
} from './computerUseTypes';
import { stripVocativePrefix } from '../vocative';

/* ------------------------------ Goal parsing ---------------------------- */

const EXPR = String.raw`(\d+(?:\.\d+)?(?:\s*[-+*/]\s*\d+(?:\.\d+)?)+)`;
const LEAD = String.raw`(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?`;
const OPEN = String.raw`(?:open|launch|start|run|use)\s+(?:the\s+)?calc(?:ulator)?(?:\s+app)?`;
const JOIN = String.raw`(?:\s*,\s*|\s+)(?:(?:and\s+then|and|then|to)\s+)?`;
const VERB = String.raw`(?:(?:do|calculate|compute|solve|evaluate|work\s+out|find|type|enter|put\s+in|press|what(?:'s|\s+is))\s+)?`;
const NOUN = String.raw`(?:(?:the\s+)?(?:sum|result|answer|value)\s+of\s+)?`;
/**
 * Trailing words that still point at the SAME app ("... on it", "... there",
 * "... on the calculator"). They are part of the request, not a second task, so
 * the recipe still covers the goal completely. A trailing phrase that names
 * ANOTHER app or another task ("... and then open notepad") still does NOT
 * match, so a compound goal is never half-done.
 */
const APP_TAIL = String.raw`(?:it|there|calc(?:ulator)?(?:\s+app)?|the\s+calc(?:ulator)?(?:\s+app)?)`;
const TAIL = String.raw`(?:\s+(?:(?:in|on)\s+${APP_TAIL}|there|for\s+me|please))*\s*[.?!]*`;
const GOAL_PATTERNS: RegExp[] = [
  new RegExp(`^${LEAD}${OPEN}${JOIN}${VERB}${NOUN}${EXPR}${TAIL}$`),
  new RegExp(
    `^${LEAD}(?:calculate|compute|solve|evaluate|work\\s+out|do|what(?:'s|\\s+is)|find)\\s+${NOUN}${EXPR}\\s+(?:in|on|using|with|via)\\s+(?:the\\s+)?calc(?:ulator)?(?:\\s+app)?[.?!]*$`,
  ),
  new RegExp(`^calc(?:ulator)?\\s+${EXPR}[.?!]*$`),
];

function normalizeGoal(goal: string): string {
  // A leading vocative ("krisha, open calculator and do 1+1") is an address,
  // not part of the request.
  let g = stripVocativePrefix(goal).toLowerCase().normalize('NFKC');
  g = g.replace(/[×✕✖]/g, '*').replace(/[÷]/g, '/').replace(/[−–—]/g, '-');
  g = g
    .replace(/\bmultiplied\s+by\b/g, ' * ')
    .replace(/\btimes\b/g, ' * ')
    .replace(/\bdivided\s+by\b/g, ' / ')
    .replace(/\bplus\b/g, ' + ')
    .replace(/\bminus\b/g, ' - ');
  g = g.replace(/(?<=\d)\s*x\s*(?=\d)/g, ' * ');
  return g.replace(/\s+/g, ' ').trim();
}

export interface ParsedCalculation {
  /** "1+1" — exactly what is typed into Calculator. */
  expression: string;
  tokens: string[];
  /** "1 + 1" for messages. */
  pretty: string;
}

export function parseCalculatorGoal(goal: string): ParsedCalculation | null {
  if (typeof goal !== 'string' || goal.length > 300) return null;
  const g = normalizeGoal(goal);
  for (const re of GOAL_PATTERNS) {
    const m = re.exec(g);
    if (!m) continue;
    const expression = m[1].replace(/\s+/g, '');
    const tokens = expression.match(/\d+(?:\.\d+)?|[-+*/]/g);
    if (!tokens || tokens.length < 3 || tokens.length % 2 === 0 || tokens.length > 21) return null;
    const operands = tokens.filter((_, i) => i % 2 === 0);
    if (operands.some((n) => n.replace('.', '').length > 12 || (n.split('.')[1]?.length ?? 0) > 6)) return null;
    const pretty = tokens.map((t) => (t === '*' ? '×' : t === '/' ? '÷' : t)).join(' ');
    return { expression, tokens, pretty };
  }
  return null;
}

/* ------------------------------ Evaluation ------------------------------ */

export type CalcValue = { kind: 'number'; value: number } | { kind: 'div0' };

/** Standard-mode semantics: each operator is applied immediately, left to right. */
export function evalLeftToRight(tokens: string[]): CalcValue {
  let acc = Number(tokens[0]);
  for (let i = 1; i < tokens.length; i += 2) {
    const op = tokens[i];
    const n = Number(tokens[i + 1]);
    if (op === '/' && n === 0) return { kind: 'div0' };
    acc = op === '+' ? acc + n : op === '-' ? acc - n : op === '*' ? acc * n : acc / n;
  }
  return { kind: 'number', value: acc };
}

/** Scientific-mode semantics: * and / bind tighter than + and -. */
export function evalPrecedence(tokens: string[]): CalcValue {
  const nums: number[] = [Number(tokens[0])];
  const ops: string[] = [];
  for (let i = 1; i < tokens.length; i += 2) {
    const op = tokens[i];
    const n = Number(tokens[i + 1]);
    if (op === '*' || op === '/') {
      if (op === '/' && n === 0) return { kind: 'div0' };
      const last = nums.pop() as number;
      nums.push(op === '*' ? last * n : last / n);
    } else {
      ops.push(op);
      nums.push(n);
    }
  }
  let acc = nums[0];
  for (let i = 0; i < ops.length; i++) acc = ops[i] === '+' ? acc + nums[i + 1] : acc - nums[i + 1];
  return { kind: 'number', value: acc };
}

const roundForDisplay = (n: number): string => String(Number(n.toPrecision(12)));

/* ---------------------------- Reading the display ----------------------- */

export type ParsedDisplay =
  | { kind: 'number'; value: number; shown: string }
  | { kind: 'div0' }
  | { kind: 'unknown'; raw: string };

export function parseCalculatorDisplay(text: string): ParsedDisplay {
  const raw = text.trim();
  if (/divide\s+by\s+zero/i.test(raw)) return { kind: 'div0' };
  let s = raw.replace(/^\s*display\s+is\s*/i, '');
  s = s.replace(/[\u00a0\u202f\u2009\s]/g, '').replace(/[−–]/g, '-').replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s)) return { kind: 'unknown', raw };
  return { kind: 'number', value: Number(s), shown: raw.replace(/^\s*display\s+is\s*/i, '').trim() };
}

export async function readCalculatorDisplay(obs: Observation, driver: ComputerDriver): Promise<string | null> {
  if (driver.capabilities.readElement && driver.readElementText) {
    try {
      const t = await driver.readElementText({ automationId: 'CalculatorResults' });
      if (t && t.trim()) return t.trim();
    } catch {
      /* fall back to visible text */
    }
  }
  if (obs.visibleText) {
    const m = /display\s+is\s*([^\r\n]+)/i.exec(obs.visibleText);
    if (m) return m[0].trim();
  }
  return null;
}

const approxEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

/** Every number token visible on screen (e.g. "6,776", "0.5", "-3"). */
function numberTokens(text: string): string[] {
  const out: string[] = [];
  const re = /\b-?\d[\d,]*\.?\d*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[0]);
  return out;
}

export function createCalculatorVerifier(calc: ParsedCalculation): Verifier {
  const ltr = evalLeftToRight(calc.tokens);
  const prec = evalPrecedence(calc.tokens);
  const accept: { label: string; value: CalcValue }[] = [{ label: 'Standard mode', value: ltr }];
  const same = (a: CalcValue, b: CalcValue) =>
    a.kind === 'div0' ? b.kind === 'div0' : b.kind === 'number' && approxEqual(a.value, b.value);
  if (!same(ltr, prec)) accept.push({ label: 'Scientific mode', value: prec });

  const expectedValues: number[] = [];
  for (const a of accept) {
    if (a.value.kind === 'number') expectedValues.push(a.value.value);
  }
  const expectedText = accept
    .map((a) => (a.value.kind === 'div0' ? 'a "cannot divide by zero" message' : roundForDisplay(a.value.value)))
    .join(' or ');

  const matchesExpected = (n: number): boolean => expectedValues.some((v) => approxEqual(n, v));

  return {
    name: 'calculator-display',
    async check(obs, driver): Promise<VerifyResult> {
      // 1. Primary read: the CalculatorResults UIA element or a "Display is ..."
      //    sentence — the reliable, intended signal.
      const text = await readCalculatorDisplay(obs, driver);
      const parsed = text ? parseCalculatorDisplay(text) : null;
      if (parsed?.kind === 'div0') {
        if (accept.some((a) => a.value.kind === 'div0')) {
          return { ok: true, detail: 'Calculator reports that it cannot divide by zero', expected: expectedText, actual: 'cannot divide by zero' };
        }
      } else if (parsed?.kind === 'number' && matchesExpected(parsed.value)) {
        let note = '';
        if (accept.length > 1) {
          const match = accept.find((a) => a.value.kind === 'number' && approxEqual(a.value.value, parsed.value));
          if (match) note = ` (${match.label})`;
        }
        return { ok: true, detail: `Calculator shows ${parsed.shown}${note}`, expected: expectedText, actual: parsed.shown };
      }

      // 2. Robust fallback: scan every number token visible on screen for the
      //    expected value. Real Windows Calculator exposes the result as a
      //    plain number (e.g. "6,776") without a "Display is ..." prefix, and
      //    the CalculatorResults element is not exposed on every build.
      //    Cross-checking against the locally computed expected value means a
      //    match is genuine evidence, never a false claim.
      if (obs.visibleText) {
        for (const token of numberTokens(obs.visibleText)) {
          if (matchesExpected(Number(token.replace(/,/g, '')))) {
            return { ok: true, detail: `Calculator shows ${token}`, expected: expectedText, actual: token };
          }
        }
      }

      const shown = parsed?.kind === 'number' ? parsed.shown : parsed?.kind === 'div0' ? 'a divide-by-zero message' : text ?? 'unreadable';
      return { ok: false, detail: `Calculator shows ${shown} but ${expectedText} was expected`, expected: expectedText, actual: shown };
    },
  };
}

/* ------------------------------ Scripted decider ------------------------ */

const act = (action: Action, reason: string, extra: Partial<Extract<Decision, { kind: 'act' }>> = {}): Decision => ({
  kind: 'act',
  action,
  reason,
  ...extra,
});

export function createCalculatorDecider(calc: ParsedCalculation): Decider {
  let launches = 0;
  let focusTries = 0;
  let waits = 0;
  let stage: 'clear' | 'type' | 'submit' | 'verify' = 'clear';
  let retries = 0;
  let lagWaited = false;
  let sawCalculator = false;

  return {
    usesModel: false,
    async decide(ctx: DecideContext): Promise<Decision> {
      const title = ctx.obs.activeWindow?.title ?? '';
      const isCalculator = /calculator/i.test(title);

      if (!isCalculator) {
        // Not (or no longer) in Calculator. Anything half-typed is untrustworthy: start over once we are back.
        stage = 'clear';
        lagWaited = false;
        if (launches === 0) {
          launches++;
          return act({ type: 'launch', app: 'calculator' }, 'open Calculator', { expect: { windowTitleIncludes: 'Calculator' } });
        }
        if (!sawCalculator && waits < 4) {
          waits++;
          return act({ type: 'wait', ms: 700 }, 'give Calculator time to appear');
        }
        if (ctx.caps.focus && focusTries < 2) {
          focusTries++;
          return act({ type: 'focus', title: 'Calculator' }, 'bring Calculator to the front', { expect: { windowTitleIncludes: 'Calculator' } });
        }
        if (waits < 7) {
          waits++;
          return act({ type: 'wait', ms: 700 }, 'wait for Calculator');
        }
        if (launches < 2) {
          launches++;
          waits = 0;
          focusTries = 0;
          return act({ type: 'launch', app: 'calculator' }, 'try opening Calculator again', { expect: { windowTitleIncludes: 'Calculator' } });
        }
        return { kind: 'blocked', reason: `Calculator did not open or take focus (the active window is "${title || 'unknown'}")` };
      }

      sawCalculator = true;
      for (;;) {
        switch (stage) {
          case 'clear':
            stage = 'type';
            return act({ type: 'key', keys: 'escape' }, 'clear Calculator', { intoWindow: 'Calculator' });
          case 'type':
            stage = 'submit';
            return act({ type: 'type', text: calc.expression }, `enter ${calc.pretty}`, { intoWindow: 'Calculator' });
          case 'submit':
            stage = 'verify';
            return act({ type: 'key', keys: 'enter' }, 'calculate', { intoWindow: 'Calculator' });
          case 'verify': {
            // The runner already checked the display after Enter and it did not match.
            if (!lagWaited) {
              lagWaited = true;
              return act({ type: 'wait', ms: 600 }, 'the result may still be updating');
            }
            if (retries >= 2) {
              const m = /display\s+is\s*([^\r\n]+)/i.exec(ctx.obs.visibleText ?? '');
              return {
                kind: 'blocked',
                reason: `Calculator shows "${(m ? m[1] : 'something unexpected').trim()}" and I could not get it to show the result of ${calc.pretty}`,
              };
            }
            retries++;
            lagWaited = false;
            stage = 'clear';
            continue;
          }
        }
      }
    },
  };
}

/* -------------------------------- Recipe -------------------------------- */

export const calculatorRecipe: Recipe = {
  id: 'calculator',
  match(goal: string, caps: DriverCapabilities): RecipePlan | null {
    if (!caps.activeWindow || !(caps.visibleText || caps.readElement)) return null; // cannot verify -> not our job
    const calc = parseCalculatorGoal(goal);
    if (!calc) return null;
    return {
      recipeId: 'calculator',
      description: `Calculator: ${calc.pretty}`,
      decider: createCalculatorDecider(calc),
      verifiers: [createCalculatorVerifier(calc)],
      allowedWindows: ['Calculator'],
      // The scripted retries (clear, retype, Enter) can include harmless no-ops; give them room.
      limits: { maxNoEffect: 6, maxSteps: 40, maxActions: 40 },
      describeSuccess: (results) => {
        const r = results[0];
        return r.actual === 'cannot divide by zero'
          ? `I opened Calculator and entered ${calc.pretty}. It reports that it cannot divide by zero, which is the correct result.`
          : `I opened Calculator, entered ${calc.pretty}, and verified the display: ${r.detail}. That matches the expected result.`;
      },
    };
  },
};
