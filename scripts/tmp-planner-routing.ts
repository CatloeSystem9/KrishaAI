/**
 * TEMPORARY (deleted after the run): which tool does the planner pick?
 *
 * Screen tasks that are COMPOUND must become ONE computer.achieve step (the
 * goal runner drives them to a verified result). Everything else must keep
 * exactly the route it had before.
 */
import { HeuristicPlanner, isMultiStepRequest } from '../src/agent/planner';
import type { AgentGoal } from '../src/agent/types';

const planner = new HeuristicPlanner();

function plan(text: string): string[] {
  const goal: AgentGoal = { description: text, rawInput: text, kind: 'command' };
  return planner.makePlan(goal).steps.map((s) => s.toolName);
}

const CASES: [string, string[]][] = [
  // compound SCREEN tasks -> one computer.achieve step
  ['Open Calculator and do 1+1', ['computer.achieve']],
  ['open calculator and do 1+1', ['computer.achieve']],
  ['open the calculator and calculate 12 * 7', ['computer.achieve']],
  ['calculate 12 * 7 in calculator', ['computer.achieve']],
  ['open calculator and then type 1+1', ['computer.achieve']],
  ['open notepad and type hello', ['computer.achieve']],
  // a vocative addresses Krisha - it must not change what the request is
  ['krisha, please open calculator and do 27*64 on it', ['computer.achieve']],
  ['hey krisha, open calculator and do 1+1', ['computer.achieve']],
  ['krisha can you please open calculator and do 27*64 on it', ['computer.achieve']],
  // everything else keeps its old route
  ['open notepad', ['app.launch']],
  ['search for cats in chrome', ['web.search_website']],
  ['find the report and open it', ['chat.report', 'app.launch']],
  ['create a file named notes.txt in Documents', ['filesystem.create']],
  ['tell me about the weather', ['chat.report']],
];

let bad = 0;
for (const [text, expected] of CASES) {
  const got = plan(text);
  const multi = isMultiStepRequest(text);
  const ok = expected.every((t, i) => got[i] === t);
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} "${text}" -> [${got.join(', ')}]${multi ? ' (multi-step)' : ''}`);
}
console.log(bad === 0 ? '\nplanner routing: ALL AS EXPECTED' : `\nplanner routing: ${bad} FAILURE(S)`);
process.exit(bad === 0 ? 0 : 1);
