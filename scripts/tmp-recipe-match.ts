/**
 * Which route does a screen request take, and does the deterministic recipe
 * cover it?
 *
 * The reported failure: "krisha, please open calculator and do 27*64 on it"
 * reached the CHAT flow, where Krisha answered "I'm opening the calculator on
 * your laptop right now" without touching the screen. Two things had to be
 * true for that to happen, and both must stay true:
 *   1. the request is recognised as a TASK (a vocative must not hide it), and
 *   2. the calculator RECIPE covers it (the trailing "on it" is part of the
 *      request), so it runs deterministically with zero model calls.
 *
 * Pure logic - no screen, no mouse, no server, no model.
 */
import { extractGoal, isComputerAchieveRequest, isMultiStepRequest } from '../src/agent/planner';
import { isScreenGoal } from '../src/agent/computerUseGoal';
import { parseCalculatorGoal } from '../src/agent/computerUseGoal/calculatorRecipe';
import { matchRecipe } from '../src/agent/computerUseGoal/achieve';
import { stripVocativePrefix } from '../src/agent/vocative';

const caps = {
  activeWindow: true,
  visibleText: true,
  readElement: true,
  launch: true,
  focus: false,
} as any;

/** Requests that must be CARRIED OUT (task path + the deterministic recipe). */
const SCREEN_TASKS: [string, string][] = [
  ['Open Calculator and do 1+1', '1+1'],
  ['open calculator and do 27*64 on it', '27*64'],
  ['krisha, please open calculator and do 27*64 on it', '27*64'],
  ['hey krisha, open calculator and do 1+1', '1+1'],
  ['krisha can you please open calculator and do 27*64 on it', '27*64'],
  ['ok krisha, open calculator and do 12*7', '12*7'],
];

/** Ordinary chat must stay chat. */
const CHAT: string[] = [
  'tell me about the weather',
  'hi',
  'what is 1+1',
  'open calculator', // a bare app launch is not a compound screen task
];

/** A goal the recipe does NOT fully cover must not be claimed by it. */
const NOT_THE_RECIPE: string[] = [
  'open calculator and do 1+1 and then open notepad',
  'open calculator and do 1+1 then email me',
  'open calculator and do 1+1 on the desktop',
  'krishana open calculator and do 1+1', // not a vocative
];

let bad = 0;
const fail = (msg: string) => {
  bad++;
  console.log('FAIL ' + msg);
};

for (const [text, expr] of SCREEN_TASKS) {
  const goal = extractGoal(text);
  if (!isMultiStepRequest(text)) fail(`"${text}" is not a multi-step request`);
  if (!isComputerAchieveRequest(text)) fail(`"${text}" is not a computer.achieve request`);
  if (!isScreenGoal(text)) fail(`"${text}" is not a screen goal`);
  const plan = matchRecipe(goal.description, caps);
  if (!plan || plan.recipeId !== 'calculator') fail(`"${text}" does not match the calculator recipe`);
  const parsed = parseCalculatorGoal(goal.description);
  if (parsed?.expression !== expr) fail(`"${text}" parsed as ${parsed?.expression}, expected ${expr}`);
  console.log(`ok   task+recipe  ${expr.padEnd(6)} ${text}`);
}

for (const text of CHAT) {
  if (isComputerAchieveRequest(text)) fail(`"${text}" must stay a chat request`);
  // "open calculator" is covered by the OPEN-APP recipe, not the calculator
  // one (it carries no expression), so only the calculator recipe is excluded.
  if (matchRecipe(text, caps)?.recipeId === 'calculator') fail(`"${text}" must not match the calculator recipe`);
  console.log(`ok   chat         ${text}`);
}

for (const text of NOT_THE_RECIPE) {
  if (matchRecipe(text, caps)) fail(`"${text}" must NOT match the calculator recipe`);
  console.log(`ok   no recipe    ${text}`);
}

// The vocative stripper itself.
if (stripVocativePrefix('krisha, open calculator') !== 'open calculator') fail('vocative strip failed');
if (stripVocativePrefix('hey krisha, open calculator') !== 'open calculator') fail('vocative strip failed');
if (stripVocativePrefix('krishana open calculator') !== 'krishana open calculator') fail('vocative strip is too greedy');
if (stripVocativePrefix('open calculator') !== 'open calculator') fail('vocative strip changed a plain request');

console.log(bad === 0 ? '\nscreen task routing: ALL AS EXPECTED' : `\nscreen task routing: ${bad} FAILURE(S)`);
process.exit(bad === 0 ? 0 : 1);
