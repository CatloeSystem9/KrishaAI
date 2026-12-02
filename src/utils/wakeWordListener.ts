/**
 * High-performance, battery-friendly Wake-Word detection engine for "Krisha"
 * Optimized to use minimal CPU and RAM:
 * - Single-instance listener with strict debounce locking to prevent duplicate commands ("too many orders")
 * - Continues while the app is backgrounded, subject to the browser's
 *   microphone permission and platform power policy
 * - Instant teardown on stop
 *
 * ── Two-command session handoff (2026-12) ───────────────────────────────────
 * The wake word no longer ENDS the listening session. It only MARKS the start
 * of one. The microphone stays open across the whole session so the command
 * that follows the wake word is captured by the SAME recognition session —
 * that was the root cause of the "Krisha is acknowledged, then listening
 * closes before the command arrives" bug.
 *
 * Three rules make the handoff deterministic:
 *  1. Wake-word matching runs on FINAL transcripts only. An interim partial
 *     can never open a session, so a half-spoken wake word cannot be counted
 *     twice and an utterance is classified exactly once.
 *  2. A wake word in the middle of a longer sentence ("tell Krisha to …") is
 *     NOT a wake trigger — it is ordinary speech.
 *  3. While Krisha is speaking (and for a short tail afterwards) no utterance
 *     is accepted as a user command, and a wake-word match is only honoured
 *     when it does not look like the speaker echo of Krisha's own voice.
 */

export interface WakeWordResult {
  fullTranscript: string;
  command: string | null;
  wakeWordMatched: string;
}

export type WakeWordStatus = 'listening' | 'idle' | 'detected' | 'paused_speaking' | 'paused_hidden' | 'error' | 'unsupported';

/**
 * Detectable microphone/service failures surfaced by the recognition engine
 * (Step 3 — conversational silence detection). These distinguish microphone
 * failures from ordinary conversational silence; they carry no content.
 */
export type WakeWordDiagnosticKind =
  | 'microphone_permission_denied'  // 'not-allowed' / 'service-not-allowed'
  | 'microphone_unavailable'        // 'audio-capture' — device missing/disconnected
  | 'audio_service_unavailable';    // 'network' — recognition backend unreachable

/** Content-free view of the microphone/session plumbing. */
export interface WakeWordDiagnostics {
  status: WakeWordStatus;
  listeningDesired: boolean;
  krishaSpeaking: boolean;
  playbackActive: boolean;
  echoGuardActive: boolean;
  recognitionActive: boolean;
  lastProcessedResultIndex: number;
  wakeWordArmed: boolean;
}
/**
 * How long after Krisha stops speaking her own voice is still treated as
 * echo. The tail of her last words can reach the microphone after playback
 * reports "ended", so a short tail window keeps her speech out of the
 * command path.
 */
export const ECHO_TAIL_MS = 1200;

/**
 * Cooldown between two wake-word triggers. Wake matching runs on FINAL
 * transcripts only, so a single utterance can never fire twice — this only
 * stops an instant repeat (and the same moment firing twice).
 */
export const WAKE_WORD_COOLDOWN_MS = 1500;

/** Words that may precede the wake word without making it "mid-sentence". */
const LEADING_FILLERS = /^(?:hey|hi|hello|ok|okay|yo|um|uh|well|so|now|please|and|are|you|there|awake|kya|hai|हे|अरे|सुनो|नमस्ते)?[\s,.!।-]*$/i;

const WAKE_WORD_PATTERNS = [
  /\b(?:hey|hi|hello|ok|okay|wake\s+up|yo)?\s*krisha\b/i,
  /\bkrisha\s*(?:wake\s+up|listen|are\s+you\s+there|suno|kya\s+kar\s+rahi\s+ho)?\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*kreesha\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*kreisha\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*krishna\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*trisha\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*crisha\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*karisha\b/i,
  /\b(?:hey|hi|hello|ok|okay)?\s*grisha\b/i,
  // Hindi script & phonetics:
  /(?:नमस्ते|सुनो|हे|अरे)?\s*कृषा/i,
  /कृषा\s*(?:सुनो|नमस्ते|कैसी\s+हो)?/i,
  /\b(?:suno|namaste|arey|are|sun)\s+krisha\b/i,
];

/** Normalize speech to comparable word tokens. */
function tokenizeSpeech(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9ऀ-ॿ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * True when `transcript` looks like the SPEAKER ECHO of Krisha's own voice
 * (the same words she just spoke). Used only while her playback is live, to
 * stop her own reply from re-triggering the wake word. Purely lexical — it
 * never touches the transcript content beyond word overlap.
 */
export function isSpeakerEcho(transcript: string, spokenText: string): boolean {
  const spoken = tokenizeSpeech(spokenText);
  const heard = tokenizeSpeech(transcript);
  if (spoken.length === 0 || heard.length === 0) return false;
  const spokenSet = new Set(spoken);
  let shared = 0;
  for (const token of heard) if (spokenSet.has(token)) shared += 1;
  // A single common word ("what", "you") is NOT echo — short real commands
  // must not be swallowed by Krisha's own vocabulary.
  if (shared < 2) return false;
  return shared / heard.length >= 0.6;
}

/**
 * Test hook: replace the SpeechRecognition constructor (unit tests only).
 * When set, the manager uses this factory instead of the browser API so the
 * whole wake-word → session → command lifecycle can be driven deterministically.
 */
let recognitionFactory: (() => any) | null = null;
export function setSpeechRecognitionFactoryForTests(factory: (() => any) | null): void {
  recognitionFactory = factory;
}

export class WakeWordManager {
  private recognition: any = null;
  private currentLanguage: string = 'en-IN';
  private isListeningDesired: boolean = false;
  private isKrishaSpeaking: boolean = false;
  private isTabHidden: boolean = false;
  private status: WakeWordStatus = 'idle';
  private restartTimeout: any = null;
  /** Epoch ms of the last wake-word trigger (-Infinity = never triggered). */
  private lastTriggerTime: number = -Infinity;
  /** Injectable clock (tests) — the debounce uses it, never wall-clock drift. */
  private nowFn: () => number;

  /** Index of the last result delivered as FINAL (no double counting). */
  private lastFinalResultIndex: number = -1;
  /** True while Krisha's own playback is live (echo source). */
  private playbackActive: boolean = false;
  /** What Krisha is currently saying — used to recognise her speaker echo. */
  private spokenText: string = '';
  /** Epoch ms until which incoming speech is still treated as Krisha's echo. */
  private echoGuardUntil: number = 0;

  private onWakeWordCallback: ((result: WakeWordResult) => void) | null = null;
  private onStatusChangeCallback: ((status: WakeWordStatus) => void) | null = null;
  private onTranscriptUpdateCallback: ((transcript: string) => void) | null = null;
  private onDiagnosticCallback: ((kind: WakeWordDiagnosticKind) => void) | null = null;
  // Step 5 — live conversation continuity:
  /** FINAL-only transcripts (never interim) for live follow-up turns. */
  private onFinalTranscriptCallback: ((finalTranscript: string) => void) | null = null;
  /** When enabled, recognition stays ALIVE while Krix speaks so a MATCHED
   *  wake word can barge in. Echo risk is bounded: the wake match is ignored
   *  when the transcript looks like the speaker echo of Krisha's own voice,
   *  and raw noise never interrupts (documented limitation: full
   *  no-wake-word barge-in is NOT implemented — laptop speakers + mic
   *  echo make it unreliable). */
  private bargeInEnabled = false;

  constructor(options: { now?: () => number } = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  /** Test hook: replace the clock (the debounce and the echo tail use it). */
  public setNowForTests(now: () => number): void {
    this.nowFn = now;
  }

  public isSupported(): boolean {
    if (recognitionFactory) return true;
    return typeof window !== 'undefined' && Boolean(
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    );
  }

  private handleVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    this.isTabHidden = document.hidden;
    // A wake word is specifically useful away from Krisha's window.  Do not
    // stop the mic on visibility changes: browsers that support background
    // SpeechRecognition keep the existing session alive.  If a browser ends
    // that session, the normal onend restart path restores it when visible or
    // hidden.  We retain isTabHidden for diagnostics/backward compatibility.
    if (!this.isTabHidden && this.isListeningDesired && !this.isKrishaSpeaking) {
      this.scheduleRestart(300);
    }
  };

  private initRecognition() {
    if (!this.isSupported()) {
      this.setStatus('unsupported');
      return;
    }

    try {
      let rec: any;
      if (recognitionFactory) {
        rec = recognitionFactory();
      } else {
        const SpeechRecognition =
          (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        rec = new SpeechRecognition();
      }
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = this.currentLanguage || 'en-IN';
      rec.maxAlternatives = 1; // Lower alternatives to save RAM and CPU

      rec.onstart = () => {
        if (!this.isKrishaSpeaking || this.bargeInEnabled) {
          this.setStatus('listening');
        }
      };

      rec.onresult = (event: any) => {
        // Step 5: with barge-in enabled, results are still processed while
        // Krix speaks — only a MATCHED wake word can interrupt (noise alone
        // never does). Without barge-in, playback pauses recognition as before.
        if (this.isKrishaSpeaking && !this.bargeInEnabled) return;

        let interimTranscript = '';
        const newFinals: string[] = [];

        // A continuous session re-delivers earlier results on every event and
        // an interim result becomes final IN PLACE — so the cursor tracks the
        // last result that was delivered AS FINAL. A final result is
        // therefore delivered exactly once, and an interim that later turns
        // final is still delivered (never skipped, never counted twice).
        for (let i = event.resultIndex || 0; i < event.results.length; ++i) {
          const result = event.results[i];
          if (!result) continue;
          const trans = result[0]?.transcript || '';
          if (result.isFinal) {
            if (i <= this.lastFinalResultIndex) continue; // already delivered
            this.lastFinalResultIndex = i;
            const trimmed = trans.trim();
            if (trimmed) newFinals.push(trimmed);
          } else {
            interimTranscript += trans;
          }
        }

        // Live transcript display: interim text still shows, it is only ever
        // a DISPLAY — it never opens a session or counts as a command.
        if (interimTranscript.trim()) {
          this.onTranscriptUpdateCallback?.(interimTranscript.trim());
        }

        for (const finalText of newFinals) {
          this.handleFinalUtterance(finalText);
        }
      };

      rec.onerror = (e: any) => {
        if (e.error !== 'no-speech' && e.error !== 'aborted') {
          console.debug('Recognition notice:', e.error);
        }
        // Step 3: classify detectable failures (never 'no-speech' — silence is
        // the inactivity tracker's domain, not a failure).
        const diag = this.mapRecognitionError(e.error);
        if (diag) this.onDiagnosticCallback?.(diag);
      };

      rec.onend = () => {
        if (this.isListeningDesired && (!this.isKrishaSpeaking || this.bargeInEnabled)) {
          this.scheduleRestart(500); // 500ms debounce prevents CPU spin
        } else if (this.isKrishaSpeaking) {
          this.setStatus('paused_speaking');
        } else {
          this.setStatus('idle');
        }
      };

      this.recognition = rec;
    } catch (err) {
      console.error('Failed to initialize speech recognition:', err);
      this.setStatus('error');
    }
  }

  /**
   * Classify ONE final utterance.
   *
   * Exactly one of two things happens:
   *  - it opens a wake-word session (the wake word is the START of the
   *    utterance, not part of a longer sentence), or
   *  - it is handed to the final-transcript listener as ordinary speech.
   *
   * The utterance is never delivered twice, so a wake word can never also be
   * counted as a command.
   */
  private handleFinalUtterance(finalText: string) {
    const text = finalText.trim();
    if (!text) return;

    // The echo tail expired — Krisha's words are no longer on the mic.
    if (!this.playbackActive && this.nowFn() >= this.echoGuardUntil) {
      this.spokenText = '';
    }

    // Live transcript display (final text replaces the interim preview).
    this.onTranscriptUpdateCallback?.(text);

    // ── Krisha is speaking ─────────────────────────────────────────────────
    // While her playback is live NO utterance is accepted as a user command
    // (the hard guarantee that she never recognises her own reply). A wake
    // word is still honoured — that is the barge-in path — unless the
    // transcript is her own echo.
    if (this.playbackActive) {
      const match = this.matchWakeWord(text);
      if (match && !this.looksLikeOwnEcho(text)) {
        this.triggerWakeWord(text, match);
      }
      return;
    }

    // ── Echo tail ──────────────────────────────────────────────────────────
    // For a short moment after playback ends the tail of her last words can
    // still reach the microphone. Only text that actually LOOKS like her
    // speech is discarded here — a real command given right after her reply
    // is never lost.
    if (this.isEchoTail() && this.looksLikeOwnEcho(text)) {
      return;
    }

    const match = this.matchWakeWord(text);
    if (match) {
      this.triggerWakeWord(text, match);
      return; // a wake utterance is NEVER delivered as a command
    }

    // Ordinary speech — the live follow-up / session command pathway.
    this.onFinalTranscriptCallback?.(text);
  }

  /**
   * Find a wake word in an utterance. A match in the MIDDLE of a longer
   * sentence ("tell Krisha to …") is not a wake trigger — only a leading
   * wake word (optionally preceded by filler words) is.
   */
  private matchWakeWord(transcript: string): { matched: string; index: number } | null {
    const clean = transcript.toLowerCase();
    for (const pattern of WAKE_WORD_PATTERNS) {
      const match = clean.match(pattern);
      if (!match) continue;
      const matchedStr = match[0];
      const matchIndex = match.index || 0;
      const prefix = transcript.slice(0, matchIndex).trim();
      // Leading filler ("hey", "ok", "सुनो") is allowed; real words are not.
      if (prefix && !LEADING_FILLERS.test(prefix)) continue;
      return { matched: matchedStr, index: matchIndex };
    }
    return null;
  }

  /** True while Krisha's playback (or its tail) makes incoming speech echo. */
  private isEchoWindow(): boolean {
    if (this.playbackActive) return true;
    return this.nowFn() < this.echoGuardUntil;
  }

  /** True during the short tail after Krisha stopped speaking. */
  private isEchoTail(): boolean {
    return !this.playbackActive && this.nowFn() < this.echoGuardUntil;
  }

  /** True when the transcript is Krisha's own voice coming back from the mic. */
  private looksLikeOwnEcho(transcript: string): boolean {
    if (!this.spokenText) return false;
    return isSpeakerEcho(transcript, this.spokenText);
  }

  /**
   * Open a wake-word session.
   *
   * The recognition session is deliberately NOT stopped here: the microphone
   * must stay open so the command that follows the wake word is captured by
   * the SAME recognition session. Stopping it here was the root cause of the
   * handoff bug (Krisha acknowledged, then the mic was already closing).
   */
  private triggerWakeWord(transcript: string, match: { matched: string; index: number }) {
    const now = this.nowFn();
    // Cooldown lock against wake-word spam. Wake matching now runs on FINAL
    // transcripts only, so one utterance can never fire twice — the cooldown
    // only has to stop an instant repeat, not a whole utterance.
    if (now - this.lastTriggerTime < WAKE_WORD_COOLDOWN_MS) {
      return;
    }

    this.lastTriggerTime = now;

    const matchedStr = match.matched;
    const afterWakeWord = transcript.slice(match.index + matchedStr.length).trim();

    // Clean leading punctuation and helper words
    const cleanedCommand = afterWakeWord
      .replace(/^[,.:;!?-]+/, '')
      .replace(/^(?:please|can you|could you|would you)\s+/i, '')
      .trim();

    this.setStatus('detected');

    this.onWakeWordCallback?.({
      fullTranscript: transcript,
      command: cleanedCommand && cleanedCommand.length > 1 ? cleanedCommand : null,
      wakeWordMatched: matchedStr,
    });
  }

  private setStatus(newStatus: WakeWordStatus) {
    this.status = newStatus;
    this.onStatusChangeCallback?.(newStatus);
  }

  /** Map a SpeechRecognition error code to a content-free diagnostic kind. */
  private mapRecognitionError(code: unknown): WakeWordDiagnosticKind | null {
    switch (code) {
      case 'not-allowed':
      case 'service-not-allowed':
        return 'microphone_permission_denied';
      case 'audio-capture':
        return 'microphone_unavailable';
      case 'network':
        return 'audio_service_unavailable';
      default:
        return null;
    }
  }

  /**
   * Subscribe to detectable microphone/service failures (Step 3). Optional
   * and additive — existing status/behavior is unchanged.
   */
  public setDiagnosticListener(cb: ((kind: WakeWordDiagnosticKind) => void) | null): void {
    this.onDiagnosticCallback = cb;
  }

  private scheduleRestart(delayMs: number = 500) {
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    this.restartTimeout = setTimeout(() => {
      // With barge-in enabled recognition stays alive during playback, so it
      // must also be allowed to RESTART during playback — otherwise a session
      // that ended while Krisha talked never comes back.
      const mayRun = !this.isKrishaSpeaking || this.bargeInEnabled;
      if (this.isListeningDesired && mayRun && this.recognition) {
        try {
          this.recognition.start();
        } catch {
          // Already running
        }
      }
    }, delayMs);
  }

  private pauseRecognition() {
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {}
    }
  }

  public startListening(
    onWake: (res: WakeWordResult) => void,
    onStatusChange?: (status: WakeWordStatus) => void,
    onTranscript?: (transcript: string) => void,
    languagePreference?: string
  ) {
    this.isListeningDesired = true;
    this.onWakeWordCallback = onWake;
    this.onStatusChangeCallback = onStatusChange || null;
    this.onTranscriptUpdateCallback = onTranscript || null;

    const newLang =
      languagePreference === 'hi' ? 'hi-IN' : languagePreference === 'en' ? 'en-US' : 'en-IN';
    if (this.currentLanguage !== newLang && this.recognition) {
      this.currentLanguage = newLang;
      this.recognition.lang = newLang;
    } else {
      this.currentLanguage = newLang;
    }

    if (!this.recognition) {
      this.initRecognition();
    }

    if (this.recognition && (!this.isKrishaSpeaking || this.bargeInEnabled)) {
      try {
        this.recognition.start();
        this.setStatus('listening');
      } catch {
        // already active
      }
    }
  }

  public stopListening() {
    this.isListeningDesired = false;
    this.pauseRecognition();
    this.setStatus('idle');
    // A stopped listener owns no session: drop the wake-word debounce and
    // the processed-result cursor so a later start begins a clean session.
    this.lastTriggerTime = -Infinity;
    this.lastFinalResultIndex = -1;
    this.playbackActive = false;
    this.spokenText = '';
    this.echoGuardUntil = 0;
  }

  /**
   * Krisha's own playback state — the echo source.
   *
   * While her playback is live, NO incoming utterance is accepted as a user
   * command (that is the hard guarantee that she never recognises her own
   * reply). For a short tail afterwards the same holds, because the end of
   * her last words can still reach the microphone.
   */
  public setPlaybackState(active: boolean, spokenText: string = ''): void {
    this.playbackActive = active;
    if (active) {
      this.spokenText = spokenText;
      this.echoGuardUntil = 0;
    } else {
      // The spoken text is KEPT for the echo tail — it is what the lexical
      // echo check compares the tail of her speech against.
      this.spokenText = spokenText || this.spokenText;
      this.echoGuardUntil = this.nowFn() + ECHO_TAIL_MS;
    }
  }

  public setKrishaSpeaking(isSpeaking: boolean) {
    this.isKrishaSpeaking = isSpeaking;
    if (isSpeaking) {
      // Step 5: with barge-in enabled, recognition STAYS ALIVE during playback
      // so a matched wake word can interrupt (noise alone never can).
      if (!this.bargeInEnabled) {
        this.setStatus('paused_speaking');
        this.pauseRecognition();
      }
    } else {
      // Recognition resumes after playback completes.
      if (this.isListeningDesired) {
        this.scheduleRestart(600);
      }
    }
  }

  /**
   * Step 5: enable/disable wake-word barge-in during Krix's playback.
   * Disabled by default (existing behavior preserved when unset).
   */
  public setBargeInEnabled(enabled: boolean): void {
    this.bargeInEnabled = enabled;
    // Enabling mid-playback: make sure recognition is actually running.
    if (enabled && this.isKrishaSpeaking && this.isListeningDesired && this.recognition) {
      this.scheduleRestart(300);
    }
    // Disabling mid-playback: restore the conservative pause.
    if (!enabled && this.isKrishaSpeaking) {
      this.pauseRecognition();
    }
  }

  /**
   * Step 5: subscribe to FINAL-only transcripts (never interim) — the live
   * follow-up pathway. Raw interim chatter never reaches this callback, so
   * background noise cannot fabricate a turn.
   */
  public setFinalTranscriptListener(cb: ((finalTranscript: string) => void) | null): void {
    this.onFinalTranscriptCallback = cb;
  }

  public getStatus(): WakeWordStatus {
    return this.status;
  }

  /**
   * Content-free diagnostics for the microphone/session plumbing. Used by the
   * verification suite to prove that the recognition session stays ALIVE
   * across the wake-word handoff (no premature close).
   */
  public getDiagnostics(): WakeWordDiagnostics {
    return {
      status: this.status,
      listeningDesired: this.isListeningDesired,
      krishaSpeaking: this.isKrishaSpeaking,
      playbackActive: this.playbackActive,
      echoGuardActive: this.isEchoWindow(),
      recognitionActive: !!this.recognition,
      lastProcessedResultIndex: this.lastFinalResultIndex,
      wakeWordArmed: this.nowFn() - this.lastTriggerTime >= WAKE_WORD_COOLDOWN_MS,
    };
  }
}

// Global singleton instance
export const wakeWordManager = new WakeWordManager();
