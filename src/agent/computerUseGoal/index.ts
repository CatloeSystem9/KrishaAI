/**
 * computerUseGoal — the computer-use GOAL RUNNER.
 * ---------------------------------------------------------------------------
 * A screen task must not end because one action succeeded. This module owns a
 * closed loop (observe → decide → act → settle → verify) that stops only when
 * an independent check confirms the goal, when it honestly cannot continue, or
 * when the safety stop aborts it.
 *
 * Public surface:
 *   achieveGoal()          — the entry point (recipe → vision, with fallback)
 *   createComputerAchieveTool() — the `computer.achieve` agent tool
 *   createKrishaDriver()   — the ComputerDriver adapter over the existing code
 *   createKrishaVisionCall() — one model call per step, through the existing
 *                               model waterfall
 *   matchScreenGoal()      — "is this a compound screen task?" (planner)
 *
 * `simDesktop.ts` and `test-computer-use.ts` are TEST ONLY and are deliberately
 * NOT exported here, so they can never enter the production bundle.
 */
export type {
  Action,
  ActionPolicy,
  Clock,
  ComputerDriver,
  Criterion,
  Decision,
  Decider,
  DriverCapabilities,
  ElementQuery,
  Expectation,
  Limits,
  Observation,
  PolicyVerdict,
  RawObservation,
  Recipe,
  RecipePlan,
  RunEvent,
  RunOptions,
  RunResult,
  RunStats,
  RunStatus,
  StepRecord,
  Verification,
  Verifier,
  VerifyResult,
} from './computerUseTypes';
export { AbortedError, fingerprintOf, hashString, includesCI, normalizeText } from './computerUseTypes';

export { DEFAULT_LIMITS, evalExpectation, realClock, runGoal } from './goalRunner';
export { actionKey, defaultPolicy, describeAction, normalizeKeys, sanitizeAction } from './actions';
export { buildDecisionPrompt, createVisionDecider, DecisionParseError, parseDecision, type VisionCall } from './visionDecider';
export {
  createCalculatorDecider,
  createCalculatorVerifier,
  evalLeftToRight,
  evalPrecedence,
  parseCalculatorDisplay,
  parseCalculatorGoal,
  readCalculatorDisplay,
  calculatorRecipe,
} from './calculatorRecipe';
export { openAppRecipe, parseOpenAppGoal } from './openAppRecipe';
export {
  achieveGoal,
  matchRecipe,
  DEFAULT_RECIPES,
  type AchieveDeps,
  type AchieveResult,
  type AchieveRoute,
} from './achieve';
export { createComputerAchieveTool, type ComputerAchieveToolDeps } from './computerAchieveTool';
export { createKrishaDriver, type KrishaDriverDeps } from './krishaDriver';
export { createKrishaVisionCall } from './krishaVision';
export { readUiaSnapshot, setUiaServerBaseUrl, visibleTextOf, type UiaElement, type UiaSnapshot } from './uiaSnapshot';
export { isScreenGoal, matchScreenGoal, type ScreenGoalMatch } from './screenGoalDetection';
