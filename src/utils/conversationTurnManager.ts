/**
 * Live Conversation Continuity (Step 5) — conversational turn manager.
 *
 * Coordinates ONE coherent conversation flow (listening → processing →
 * speaking → listening/idle) on top of the existing surfaces — nothing here
 * replaces them:
 *   - Step 1 watchdog: suspension/server truth (stale turns are marked, never
 *     replayed).
 *   - Step 2 voice pipeline: playback + its session discipline; this manager
 *     only OBSERVES playback start/end through the existing activity listener
 *     and never drives a second playback path.
 *   - Step 3 tracker: the SOLE inactivity source; its `active_conversation`
 *     window IS the live-continuity window — consecutive voice turns need no
 *     wake word while the conversation is still active.
 *   - Step 4 proactive service: unaffected structurally — a live conversation
 *     keeps the tracker in active_conversation, which the proactive service
 *     already treats as ineligible; this manager additionally consumes the
 *     activity that produces that state.
 *
 * Content discipline: turns are tracked by id, phase, timestamps and outcome
 * only — never transcripts or message content. No polling: every state change
 * is pushed by an existing event source.
 */

export type TurnPhase = 'idle' | 'listening' | 'processing' | 'speaking';
export type TurnOutcome = 'completed' | 'interrupted' | 'failed' | 'stale';
export type TurnSource = 'text' | 'wake_word' | 'voice_followup' | 'voice_session' | 'transcribed';

/**
 * The three logical states of the voice session (requirement §4).
 *
 *   WAKE_WORD_MODE        — Krisha waits for "Krisha"; no command is accepted.
 *   CONTINUOUS_CONVERSATION — a session is open and waiting for the next
 *                            command of the session (no wake word needed).
 *   PROCESSING_RESPONSE   — a command of the session is being answered
 *                            (generation or playback in flight).
 */
export type VoiceSessionState =
  | 'WAKE_WORD_MODE'
  | 'CONTINUOUS_CONVERSATION'
  | 'PROCESSING_RESPONSE';

/** Default number of commands one wake word unlocks. */
export const DEFAULT_SESSION_COMMANDS = 2;

/** Minimum length of an utterance that may be accepted as a session command. */
export const MIN_SESSION_COMMAND_CHARS = 2;

export interface VoiceSessionDiagnostics {
  state: VoiceSessionState;
  /** True while a session is open (a wake word was heard, session not closed). */
  active: boolean;
  sessionId: number;
  /** Commands successfully accepted in the current session. */
  commandCount: number;
  maxCommands: number;
  /** The command slot the session is waiting for (0 = none — session complete). */
  awaitingCommand: number;
  /** Epoch ms of the last accepted command (0 = none). */
  lastCommandAt: number;
  /** Number of sessions completed since start. */
  completedSessions: number;
  /** Why the last command was refused (empty = none). */
  lastRefusal: VoiceCommandRefusal | null;
}

export type VoiceCommandRefusal =
  | 'no_session'
  | 'session_complete'
  | 'busy'
  | 'empty'
  | 'too_short';

export interface VoiceCommandAcceptance {
  accepted: boolean;
  /** Commands accepted in this session after this call. */
  count: number;
  /** True when this was the LAST command of the session. */
  isFinal: boolean;
  reason: VoiceCommandRefusal | null;
}

export interface TurnRecord {
  id: number;
  phase: TurnPhase;
  source: TurnSource;
  startedAt: number;
  /** Epoch ms the reply's speech started (0 = not yet). */
  speechStartedAt: number;
  /** Epoch ms the turn reached a terminal outcome (0 = ongoing). */
  endedAt: number;
  outcome: TurnOutcome | 'ongoing';
}

export interface TurnManagerDiagnostics {
  phase: TurnPhase;
  currentTurnId: number;
  liveContinuity: boolean;
  /** Turns kept for bounded observability (content-free). */
  recentTurns: Array<{ id: number; source: TurnSource; outcome: TurnOutcome | 'ongoing'; durationMs: number }>;
  interruptions: number;
  staleTurns: number;
  failedTurns: number;
}

type Unsubscribe = () => void;

/** Grace period after Krix stops speaking before live follow-ups are accepted
 *  (echo-tail / speaker bleed guard — bounded, no timers kept open). */
export const LIVE_FOLLOWUP_GRACE_MS = 900;
/** Minimum meaningful length for a live follow-up utterance (noise guard). */
export const LIVE_FOLLOWUP_MIN_CHARS = 2;

export interface ConversationTurnManagerOptions {
  now?: () => number;
  /** Called when the manager wants playback stopped (interruption). The App
   *  wires this to the EXISTING stopKrishaSpeech() — no second playback path. */
  stopPlayback?: () => void;
}

interface VoiceSession {
  id: number;
  maxCommands: number;
  commandCount: number;
  /** The command slot the session waits for (0 = the session is complete). */
  awaitingCommand: number;
  /** The turn that carries the reply to the most recent command. */
  commandTurnId: number | null;
  startedAt: number;
  lastCommandAt: number;
}

export class ConversationTurnManager {
  private nowFn: () => number;
  private stopPlayback: () => void;

  private turnCounter = 0;
  private current: TurnRecord | null = null;
  private history: TurnRecord[] = [];
  /** The turn whose playback is live (stale-end guard for superseded turns). */
  private speechTurnId: number | null = null;
  private liveContinuity = false;
  private speechEndedAt = 0;
  private interruptions = 0;
  private staleTurns = 0;
  private failedTurns = 0;
  private listeners = new Set<(phase: TurnPhase) => void>();

  // ---- voice session (two-command conversational session) ----
  private session: VoiceSession | null = null;
  private sessionCounter = 0;
  private completedSessions = 0;
  private lastRefusal: VoiceCommandRefusal | null = null;
  private sessionListeners = new Set<(d: VoiceSessionDiagnostics) => void>();

  constructor(options: ConversationTurnManagerOptions = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    this.stopPlayback = options.stopPlayback ?? (() => undefined);
  }

  subscribe(listener: (phase: TurnPhase) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Subscribe to voice-session state changes (content-free). */
  subscribeVoiceSession(listener: (d: VoiceSessionDiagnostics) => void): Unsubscribe {
    this.sessionListeners.add(listener);
    listener(this.getVoiceSessionDiagnostics());
    return () => this.sessionListeners.delete(listener);
  }

  // ------------------------------------------------------------ turn lifecycle

  /**
   * A user turn begins. `source` distinguishes the real input pathway; the
   * returned turn id is the stale-guard token for every later callback.
   * Duplicate submissions are refused while a turn is in processing; an
   * ongoing LISTENING turn (wake word heard, message being submitted) is
   * ADOPTED rather than duplicated.
   */
  beginTurn(source: TurnSource): number | null {
    if (this.current && this.current.outcome === 'ongoing') {
      if (this.current.phase === 'processing') {
        // A response is already in flight — refuse (no duplicate submission).
        return null;
      }
      if (this.current.phase === 'listening') {
        // Adopt the listening turn (wake word → its command submission).
        this.current.phase = 'processing';
        this.emit();
        return this.current.id;
      }
      if (this.current.phase === 'speaking') {
        // The user moved on while Krix was speaking (e.g. typed a new message
        // without barging in). The old turn is superseded — playback may
        // continue, and its later end event is discarded as stale.
        this.endCurrent('interrupted');
        this.interruptions += 1;
        this.speechTurnId = null;
      }
    }
    this.turnCounter += 1;
    this.current = {
      id: this.turnCounter,
      phase: source === 'text' ? 'processing' : 'listening',
      source,
      startedAt: this.nowFn(),
      speechStartedAt: 0,
      endedAt: 0,
      outcome: 'ongoing',
    };
    this.emit();
    return this.current.id;
  }

  /** The message was submitted; the reply is being generated. */
  beginProcessing(turnId: number): boolean {
    if (!this.isCurrent(turnId) || !this.current) return false;
    if (this.current.phase === 'processing') return false; // idempotent
    this.current.phase = 'processing';
    this.emit();
    return true;
  }

  /** Krix's reply playback started (existing voice-output signal). */
  beginSpeaking(turnId: number): boolean {
    if (!this.isCurrent(turnId) || !this.current) return false;
    this.current.phase = 'speaking';
    this.current.speechStartedAt = this.nowFn();
    this.emit();
    return true;
  }

  /** Convenience for the shared voice-output listener (no turn id available). */
  notifySpeechStarted(): void {
    if (this.current && this.current.outcome === 'ongoing' && (this.current.phase === 'processing' || this.current.phase === 'listening')) {
      this.beginSpeaking(this.current.id);
      this.speechTurnId = this.current.id;
    }
  }

  /**
   * Convenience for the shared voice-output listener. End events for
   * superseded turns are discarded (stale-callback protection).
   */
  notifySpeechEnded(interrupted = false): void {
    if (this.speechTurnId !== null && this.isCurrent(this.speechTurnId)) {
      this.endSpeaking(this.speechTurnId, interrupted);
    }
    this.speechTurnId = null;
  }

  /** Krix finished speaking: the turn completes and live continuity opens. */
  endSpeaking(turnId: number, interrupted = false): boolean {
    if (!this.isCurrent(turnId) || !this.current) return false;
    const source = this.current.source;
    this.endCurrent(interrupted ? 'interrupted' : 'completed');
    this.speechEndedAt = this.nowFn();
    // The session closes ONLY after the reply to its last command finished —
    // never while the answer is still being produced or spoken.
    const sessionClosed = this.maybeCloseSession(turnId);
    // Voice-driven exchanges stay in conversation: while Step 3 still reports
    // an active conversation, listening continues without a wake word.
    if (!interrupted && !sessionClosed && (source === 'wake_word' || source === 'voice_followup' || source === 'voice_session' || source === 'transcribed')) {
      this.liveContinuity = true;
    }
    return true;
  }

  /** Close the turn explicitly (fetch failure, empty input, etc.). */
  failTurn(turnId: number): void {
    if (!this.isCurrent(turnId) || !this.current) return;
    this.endCurrent('failed');
    this.current = null;
    this.emit();
  }

  /**
   * Complete a turn that finished WITHOUT playback (e.g. the offline reply
   * path): the turn ends honestly as "completed" instead of staying open.
   */
  completeTurn(turnId: number): void {
    if (!this.isCurrent(turnId) || !this.current) return;
    this.endCurrent('completed');
    this.current = null;
    // A session command answered without speech still completes the session
    // once its last command was accepted.
    this.maybeCloseSession(turnId);
    this.emit();
  }

  // ------------------------------------------------------------- interruption

  /**
   * The user's input pathway requests barge-in during Krix's playback.
   * Returns the interrupted turn id (the caller stops playback via the
   * existing pipeline) or null when there is nothing to interrupt. Noise
   * NEVER reaches this method — callers gate on real input signals.
   */
  requestBargeIn(): number | null {
    if (this.current && this.current.phase === 'speaking' && this.current.outcome === 'ongoing') {
      const turnId = this.current.id;
      this.endCurrent('interrupted');
      this.interruptions += 1;
      this.speechTurnId = null;
      this.stopPlayback(); // existing pipeline stop — the cancelled response
      // is already in history as a real (partially spoken) reply; the next
      // turn continues the same conversation context.
      this.current = null;
      this.emit();
      return turnId;
    }
    return null;
  }

  // ------------------------------------------------------- voice session (2 cmds)

  /**
   * A wake word was heard: open a FRESH conversational session.
   *
   * The counter always restarts at zero — a new wake word means a new
   * session. The session stays open until its last command has been answered,
   * then Krisha returns to wake-word mode.
   */
  openVoiceSession(maxCommands: number = DEFAULT_SESSION_COMMANDS): number {
    this.sessionCounter += 1;
    this.lastRefusal = null;
    this.session = {
      id: this.sessionCounter,
      maxCommands: Math.max(1, maxCommands),
      commandCount: 0,
      awaitingCommand: 1,
      commandTurnId: null,
      startedAt: this.nowFn(),
      lastCommandAt: 0,
    };
    this.emitSession();
    return this.session.id;
  }

  /**
   * Accept a user command as the next command of the active session.
   *
   * The counter is incremented ONLY here — after a real utterance was
   * recognised and accepted. The wake word itself, Krisha's acknowledgement,
   * Krisha's own speech, empty results and background noise never reach this
   * method (the listener drops them before they get here).
   *
   * The busy check lives in `canAcceptSessionCommand()` and MUST be run
   * BEFORE the turn is opened — opening a turn moves it to "processing",
   * which is exactly what "busy" would look like.
   */
  acceptVoiceCommand(text: string, turnId: number | null = null): VoiceCommandAcceptance {
    const session = this.session;
    if (!session) return this.refuse('no_session');
    if (session.awaitingCommand === 0) return this.refuse('session_complete');
    if (!text || !text.trim()) return this.refuse('empty');
    // A too-short utterance is noise, not a command — it never consumes a slot.
    if (text.trim().length < MIN_SESSION_COMMAND_CHARS) return this.refuse('too_short');

    session.commandCount += 1;
    session.lastCommandAt = this.nowFn();
    session.awaitingCommand =
      session.commandCount < session.maxCommands ? session.commandCount + 1 : 0;
    if (turnId !== null) session.commandTurnId = turnId;
    this.lastRefusal = null;
    this.emitSession();
    return {
      accepted: true,
      count: session.commandCount,
      isFinal: session.commandCount >= session.maxCommands,
      reason: null,
    };
  }

  /**
   * Whether a command may be accepted RIGHT NOW.
   *
   * False while a response is still in flight (generation or playback) — such
   * an utterance is NOT a command and must not consume a command slot.
   * With `text`, a too-short (noise) utterance is refused as well.
   */
  canAcceptSessionCommand(text?: string): boolean {
    if (!this.session || this.session.awaitingCommand === 0) return false;
    if (text !== undefined && text.trim().length < MIN_SESSION_COMMAND_CHARS) return false;
    if (
      this.current &&
      this.current.outcome === 'ongoing' &&
      (this.current.phase === 'processing' || this.current.phase === 'speaking')
    ) {
      return false;
    }
    return true;
  }

  /** Bind the turn that carries the reply to the most recent command. */
  bindCommandTurn(turnId: number): void {
    if (this.session) this.session.commandTurnId = turnId;
  }

  /** True while the session waits for the next command. */
  isAwaitingSessionCommand(): boolean {
    return !!this.session && this.session.awaitingCommand > 0;
  }

  /** Close the session explicitly (manual stop, wake word disabled, …). */
  closeVoiceSession(): void {
    if (!this.session) return;
    this.session = null;
    this.liveContinuity = false;
    this.emitSession();
  }

  getVoiceSessionState(): VoiceSessionState {
    const session = this.session;
    if (!session) return 'WAKE_WORD_MODE';
    if (session.awaitingCommand === 0) return 'PROCESSING_RESPONSE';
    if (
      this.current &&
      this.current.outcome === 'ongoing' &&
      (this.current.phase === 'processing' || this.current.phase === 'speaking')
    ) {
      return 'PROCESSING_RESPONSE';
    }
    return 'CONTINUOUS_CONVERSATION';
  }

  getVoiceSessionDiagnostics(): VoiceSessionDiagnostics {
    const session = this.session;
    return {
      state: this.getVoiceSessionState(),
      active: !!session,
      sessionId: session?.id ?? 0,
      commandCount: session?.commandCount ?? 0,
      maxCommands: session?.maxCommands ?? DEFAULT_SESSION_COMMANDS,
      awaitingCommand: session?.awaitingCommand ?? 0,
      lastCommandAt: session?.lastCommandAt ?? 0,
      completedSessions: this.completedSessions,
      lastRefusal: this.lastRefusal,
    };
  }

  // ----------------------------------------------------- live continuity window

  /** Voice exchanges open the no-wake-word continuity window. */
  setLiveContinuity(active: boolean): void {
    if (this.liveContinuity === active) return;
    this.liveContinuity = active;
    this.emit();
  }

  /** Whether a live follow-up may be accepted right now. */
  canAcceptLiveFollowUp(text: string): boolean {
    if (!this.liveContinuity) return false;
    // While a voice session is open the SESSION path owns the commands — the
    // free-form follow-up path must not run beside it (one utterance, one
    // command, never two).
    if (this.session) return false;
    if (this.current && this.current.outcome === 'ongoing') return false; // mid-turn
    if (!text || text.trim().length < LIVE_FOLLOWUP_MIN_CHARS) return false; // noise
    if (this.nowFn() - this.speechEndedAt < LIVE_FOLLOWUP_GRACE_MS) return false; // echo tail
    return true;
  }

  // ----------------------------------------------------------------- lifecycle

  /** Step 1 watchdog: server loss / suspension mark in-flight work stale. */
  notifyWatchdogEvent(event: { kind: string; suspendedForMs?: number }): void {
    if (event.kind === 'server_lost' || event.kind === 'system_resumed') {
      if (this.current && this.current.outcome === 'ongoing' && this.current.phase === 'processing') {
        this.endCurrent('stale');
        this.current = null;
        this.emit();
      }
      // 'speaking' turns are ended by the real playback end (Step 2 session
      // events) — sleep freezes audio, the end event never fires, so the
      // suspended speaking turn is closed here as stale too.
      if (event.kind === 'system_resumed' && this.current && this.current.outcome === 'ongoing' && this.current.phase === 'speaking') {
        this.endCurrent('stale');
        this.current = null;
        this.emit();
      }
    }
  }

  /** Explicit stop: everything in flight is cancelled (never "completed"). */
  stopAll(): void {
    if (this.current && this.current.outcome === 'ongoing') {
      this.endCurrent('interrupted');
      this.current = null;
      this.emit();
    }
    this.liveContinuity = false;
    if (this.session) {
      this.session = null;
      this.emitSession();
    }
  }

  getPhase(): TurnPhase {
    if (this.current && this.current.outcome === 'ongoing') return this.current.phase;
    return this.liveContinuity ? 'listening' : 'idle';
  }

  getDiagnostics(): TurnManagerDiagnostics {
    const now = this.nowFn();
    return {
      phase: this.getPhase(),
      currentTurnId: this.current?.id ?? 0,
      liveContinuity: this.liveContinuity,
      recentTurns: this.history.slice(-32).map((t) => ({
        id: t.id,
        source: t.source,
        outcome: t.outcome,
        durationMs: (t.endedAt || now) - t.startedAt,
      })),
      interruptions: this.interruptions,
      staleTurns: this.staleTurns,
      failedTurns: this.failedTurns,
    };
  }

  dispose(): void {
    this.listeners.clear();
    this.sessionListeners.clear();
    this.history = [];
    this.current = null;
    this.session = null;
  }

  // ------------------------------------------------------------------ internals

  /** Refuse a command without touching the counter. */
  private refuse(reason: VoiceCommandRefusal): VoiceCommandAcceptance {
    this.lastRefusal = reason;
    return { accepted: false, count: this.session?.commandCount ?? 0, isFinal: false, reason };
  }

  /**
   * Close the session when its LAST command has been answered.
   * Returns true when the session was closed by this call.
   */
  private maybeCloseSession(turnId: number): boolean {
    const session = this.session;
    if (!session) return false;
    if (session.commandCount < session.maxCommands) return false;
    if (session.awaitingCommand !== 0) return false;
    // Only the reply to the last command closes the session — an unrelated
    // turn finishing early must never close it prematurely.
    if (session.commandTurnId !== turnId) return false;
    this.session = null;
    this.completedSessions += 1;
    // Back to wake-word mode: the free-form no-wake-word window closes too.
    this.liveContinuity = false;
    this.emitSession();
    return true;
  }

  private emitSession(): void {
    const diagnostics = this.getVoiceSessionDiagnostics();
    for (const listener of [...this.sessionListeners]) {
      try {
        listener(diagnostics);
      } catch {
        // a broken subscriber never breaks the session flow
      }
    }
  }

  private isCurrent(turnId: number): boolean {
    return !!this.current && this.current.id === turnId && this.current.outcome === 'ongoing';
  }

  private endCurrent(outcome: TurnOutcome): void {
    if (!this.current) return;
    if (this.speechTurnId === this.current.id) this.speechTurnId = null;
    this.current.outcome = outcome;
    this.current.endedAt = this.nowFn();
    this.history.push(this.current);
    if (this.history.length > 64) this.history.shift();
    if (outcome === 'stale') this.staleTurns += 1;
    if (outcome === 'failed') this.failedTurns += 1;
    this.current = null;
    this.emit();
  }

  private emit(): void {
    const phase = this.getPhase();
    for (const listener of [...this.listeners]) {
      try {
        listener(phase);
      } catch {
        // a broken subscriber never breaks the turn flow
      }
    }
  }
}

// ------------------------------------------------------------------ singleton

let singleton: ConversationTurnManager | null = null;

export function getConversationTurnManager(options?: ConversationTurnManagerOptions): ConversationTurnManager {
  if (!singleton) {
    singleton = new ConversationTurnManager(options);
  }
  return singleton;
}

export function resetConversationTurnManagerForTests(): void {
  singleton?.dispose();
  singleton = null;
}
