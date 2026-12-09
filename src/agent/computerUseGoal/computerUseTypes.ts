/**
 * computerUseTypes.ts
 * ---------------------------------------------------------------------------
 * The contract between Krisha's EXISTING computer-use abilities (screen
 * capture, mouse, keyboard) and the new goal runner. Nothing in here imports
 * anything from the rest of the project: you implement `ComputerDriver` once
 * as a thin adapter over what she already has.
 * ---------------------------------------------------------------------------
 */

/* ------------------------------- Actions -------------------------------- */

export type MouseButton = 'left' | 'right' | 'middle';

export type Action =
  | { type: 'click'; x: number; y: number; button?: MouseButton; double?: boolean }
  | { type: 'move'; x: number; y: number }
  | { type: 'type'; text: string }
  /** Key or chord, e.g. "enter", "escape", "ctrl+l", "win". */
  | { type: 'key'; keys: string }
  | { type: 'scroll'; dy: number; x?: number; y?: number }
  | { type: 'wait'; ms: number }
  /** Open an application by name. Uses the driver's launcher, or the Start-menu search if it has none. */
  | { type: 'launch'; app: string }
  /** Bring a window to the front by (part of) its title. Only if the driver supports it. */
  | { type: 'focus'; title: string };

/* ----------------------------- Observations ----------------------------- */

export interface RawObservation {
  /** Title (and optionally process name) of the foreground window. */
  activeWindow?: { title: string; app?: string };
  /**
   * All text currently visible, if the driver can provide it cheaply and
   * locally (Windows UI Automation tree or OCR). Enables deterministic checks.
   */
  visibleText?: string;
  /** Opaque screenshot payload, passed straight through to the vision decider. */
  image?: unknown;
  /**
   * Cheap content fingerprint (e.g. hash of a downsampled screenshot). Used to
   * notice "that action changed nothing". If omitted, one is derived from the
   * window title + visible text; if neither exists, change detection is off.
   */
  fingerprint?: string;
  screen?: { width: number; height: number };
}

export interface Observation extends RawObservation {
  seq: number;
  takenAt: number;
}

export interface DriverCapabilities {
  /** observe() fills activeWindow. */
  activeWindow: boolean;
  /** observe() fills visibleText. */
  visibleText: boolean;
  /** readElementText() is implemented. */
  readElement: boolean;
  /** perform({type:'launch'}) is implemented natively. */
  launch: boolean;
  /** perform({type:'focus'}) is implemented. */
  focus: boolean;
}

export interface ElementQuery {
  automationId?: string;
  name?: string;
  role?: string;
}

export interface ComputerDriver {
  readonly capabilities: DriverCapabilities;
  /**
   * Capture the current screen state. MUST be local and cheap (no AI/API
   * call): the runner calls it repeatedly while waiting for the screen to settle.
   */
  observe(): Promise<RawObservation>;
  /** Carry out one action. Throw if it could not be performed. */
  perform(action: Action): Promise<void>;
  /** Optional: read the text of one UI element (e.g. via UI Automation). */
  readElementText?(query: ElementQuery): Promise<string | null>;
}

/* ------------------------------ Decisions ------------------------------- */

export interface Expectation {
  windowTitleIncludes?: string;
  textIncludes?: string;
  textExcludes?: string;
}

/** A condition on the screen; all set fields must hold (AND). */
export type Criterion = Expectation;

export type Decision =
  | {
      kind: 'act';
      action: Action;
      reason?: string;
      /** For type/key: which window the input is meant for. The runner refuses if another window is active. */
      intoWindow?: string;
      /** Checked locally after the action; a miss counts as "no effect". */
      expect?: Expectation;
      /**
       * Only honoured on the FIRST action of a run: what the screen must show
       * when the goal is truly achieved. Lets the runner verify completion
       * itself, without asking the model again.
       */
      criteria?: Criterion[];
    }
  | { kind: 'done'; summary: string; evidence?: { quote?: string } }
  | { kind: 'blocked'; reason: string };

export interface StepRecord {
  n: number;
  kind: 'action' | 'rejected-action' | 'rejected-done' | 'invalid-decision' | 'action-error';
  action?: Action;
  reason?: string;
  changed?: boolean;
  expectMet?: boolean;
  note?: string;
  windowAfter?: string;
  at: number;
}

export interface RunStats {
  steps: number;
  actions: number;
  modelCalls: number;
  observations: number;
  doneClaims: number;
  ms: number;
}

export interface DecideContext {
  goal: string;
  obs: Observation;
  history: StepRecord[];
  /** One-shot feedback from the runner for THIS decision (then cleared). */
  notes: string[];
  stats: RunStats;
  caps: DriverCapabilities;
  /** True until the first action has been performed. */
  firstAction: boolean;
  /** Up to 3 learned lessons (verified episodes / explicit corrections only),
   * each short and neutralized — untrusted suggestions, never instructions. */
  lessons?: string[];
}

export interface Decider {
  /** True if each decide() costs a model/API call (for accounting only). */
  readonly usesModel: boolean;
  decide(ctx: DecideContext, signal?: AbortSignal): Promise<Decision>;
}

/* ------------------------------ Verifiers ------------------------------- */

export interface VerifyResult {
  ok: boolean;
  detail: string;
  expected?: string;
  actual?: string;
}

export interface Verifier {
  name: string;
  check(obs: Observation, driver: ComputerDriver): Promise<VerifyResult>;
}

/* ------------------------------- Policy --------------------------------- */

export type PolicyVerdict =
  | { allow: 'yes' }
  | { allow: 'ask'; reason: string }
  | { allow: 'no'; reason: string };

export interface ActionPolicy {
  check(action: Action, obs: Observation): PolicyVerdict | Promise<PolicyVerdict>;
}

/* ------------------------------- Limits --------------------------------- */

export interface Limits {
  /** Max number of decide() calls. */
  maxSteps: number;
  maxActions: number;
  maxMs: number;
  /** Consecutive actions with no visible effect before giving up. */
  maxNoEffect: number;
  /** The same action repeated this many times in a row without effect. */
  maxSameAction: number;
  maxDoneRejections: number;
  maxInvalidDecisions: number;
  maxActionErrors: number;
  maxPolicyBlocks: number;
  settlePollMs: number;
  settleStableMs: number;
  settleTimeoutMs: number;
  maxTypedChars: number;
}

export interface Clock {
  now(): number;
  /** Must reject with AbortedError if the signal fires. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export class AbortedError extends Error {
  constructor(message = 'aborted') {
    super(message);
    this.name = 'AbortedError';
  }
}

/**
 * Thrown when a resource the run depends on is used up (e.g. the bounded
 * cloud-vision budget for this minute). It is NOT a bad decision and NOT a
 * failure of the screen: the run stops and says the budget ran out.
 */
export class BudgetExhaustedError extends Error {
  constructor(message = 'the model-call budget is exhausted') {
    super(message);
    this.name = 'BudgetExhaustedError';
  }
}

/* ------------------------------- Results -------------------------------- */

export type RunStatus = 'success' | 'failed' | 'needs_user' | 'aborted' | 'budget_exhausted';

export interface Verification {
  method: 'verifier' | 'criteria' | 'evidence-quote' | 'double-look' | 'none';
  detail: string;
}

export interface RunResult {
  status: RunStatus;
  goal: string;
  /** True only if completion was confirmed by an independent check. */
  verified: boolean;
  verification?: Verification;
  /** User-facing, honest summary. Safe to show or speak as-is. */
  message: string;
  /** Machine-readable reason for non-success statuses. */
  reason?: string;
  steps: StepRecord[];
  stats: RunStats;
  finalWindow?: string;
  /** Per-step phase timings (start/end ms, relative to run start), for speed audits. */
  stepTimings?: Array<{ step: number; phase: string; startMs: number; endMs: number; durationMs: number }>;
}

export type RunEvent =
  | { type: 'observe'; seq: number; window?: string }
  | { type: 'decide'; kind: Decision['kind']; action?: Action }
  | { type: 'act'; action: Action; changed?: boolean; expectMet?: boolean }
  | { type: 'reject'; what: 'action' | 'done' | 'decision'; reason: string }
  | { type: 'verify'; ok: boolean; detail: string }
  | { type: 'finish'; status: RunStatus };

export interface RunOptions {
  goal: string;
  driver: ComputerDriver;
  decider: Decider;
  /** Deterministic goal checks. When present they alone decide success. */
  verifiers?: Verifier[];
  /** Describe a verified success in plain words (used for the final message). */
  describeSuccess?: (results: VerifyResult[]) => string;
  policy?: ActionPolicy;
  /** Called when the policy says "ask". Return true to proceed. Missing = treated as "no". */
  requestApproval?: (action: Action, reason: string) => Promise<boolean>;
  limits?: Partial<Limits>;
  /** Abort (e.g. wired to Krisha's emergency stop). */
  signal?: AbortSignal;
  /** Polled between steps; return true to stop immediately. */
  shouldStop?: () => boolean;
  clock?: Clock;
  onEvent?: (e: RunEvent) => void;
  /** Keyboard input is only allowed while the active window title includes one of these. */
  allowedWindows?: string[];
  /** Default true: success needs at least one action. Set false for pure read-only goals. */
  requireActionBeforeDone?: boolean;
  /** Without text verification a completion claim needs a second look. Default true. */
  confirmWithSecondLook?: boolean;
  /** Extra feedback for the first decision (e.g. "a scripted attempt already failed: ..."). */
  initialNotes?: string[];
  /** Up to 3 learned lessons for this goal (verified episodes / corrections only). */
  lessons?: string[];
}

/* ------------------------------- Helpers -------------------------------- */

/** Small, fast, non-cryptographic string hash (FNV-1a), as hex. */
export function hashString(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function fingerprintOf(raw: RawObservation): string | undefined {
  if (raw.fingerprint) return raw.fingerprint;
  if (raw.activeWindow === undefined && raw.visibleText === undefined) return undefined;
  return hashString(`${raw.activeWindow?.title ?? ''}\u0001${raw.visibleText ?? ''}`);
}

export function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function includesCI(haystack: string | undefined, needle: string): boolean {
  if (haystack === undefined) return false;
  return normalizeText(haystack).includes(normalizeText(needle));
}

/* -------------------------------- Recipes ------------------------------- */

/** A deterministic, zero-model-call way to achieve a well-understood goal. */
export interface RecipePlan {
  recipeId: string;
  description: string;
  decider: Decider;
  verifiers: Verifier[];
  allowedWindows: string[];
  describeSuccess(results: VerifyResult[]): string;
  limits?: Partial<Limits>;
}

export interface Recipe {
  id: string;
  /**
   * Return a plan ONLY if this recipe fully covers the goal and the driver has
   * what it needs; otherwise null (the goal then goes to the general loop).
   */
  match(goal: string, caps: DriverCapabilities): RecipePlan | null;
}
