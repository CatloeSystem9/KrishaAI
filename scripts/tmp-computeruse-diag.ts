/**
 * TEMPORARY diagnostic (not shipped): does the planner now route compound
 * screen tasks to `computer.achieve` (one step) instead of to a list of
 * single click/type steps?
 */
import {
  splitIntoClauses,
  classifyStep,
  isMultiStepRequest,
  HeuristicPlanner,
} from '../src/agent/planner';
import { matchScreenGoal, isScreenGoal } from '../src/agent/computerUseGoal/screenGoalDetection';

const GOALS = [
  'Open Calculator and do 1+1',
  'open calculator and do 1+1',
  'open the calculator and calculate 12 * 7',
  'calculate 12 * 7 in calculator',
  'open calculator and then type 1+1',
  'open notepad',
  'open notepad and type hello',
  'search for cats in chrome',
  'find the report and open it',
  'create a file named notes.txt in Documents',
  'tell me about the weather',
];

for (const g of GOALS) {
  const plan = new HeuristicPlanner().makePlan({ description: g, rawInput: g, kind: 'command' });
  console.log('==============================================');
  console.log('GOAL:', JSON.stringify(g));
  console.log('  clauses        :', JSON.stringify(splitIntoClauses(g)));
  console.log('  classifyStep   :', classifyStep(g)?.toolName ?? 'null');
  console.log('  isScreenGoal   :', isScreenGoal(g), JSON.stringify(matchScreenGoal(g)));
  console.log('  isMultiStep    :', isMultiStepRequest(g));
  console.log('  PLAN           :', plan.steps.map((s) => `${s.toolName}${JSON.stringify(s.input)}`).join(' | '));
}
