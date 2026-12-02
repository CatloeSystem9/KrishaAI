/**
 * Voice session controller — the seam between the wake-word listener and the
 * conversational turn manager.
 *
 * It holds NO state of its own: every decision is delegated to the EXISTING
 * pipeline —
 *   - `WakeWordManager` owns the microphone, the wake-word match and the
 *     echo guard (it delivers one final utterance at a time, and never
 *     delivers Krisha's own voice);
 *   - `ConversationTurnManager` owns the session counter, the logical state
 *     and the turn lifecycle.
 *
 * The controller only sequences them, so the whole wake-word → command →
 * response → wake-word cycle can be driven deterministically in a test
 * without a browser.
 *
 * Lifecycle (requirement §2):
 *   wake word → session opens (counter = 0)
 *             → command 1 accepted  (counter = 1)
 *             → reply delivered
 *             → command 2 accepted  (counter = 2)
 *             → reply delivered
 *             → session closes → wake-word mode
 */
import type { WakeWordResult } from './wakeWordListener';
import {
  getConversationTurnManager,
  DEFAULT_SESSION_COMMANDS,
  type ConversationTurnManager,
} from './conversationTurnManager';

export interface VoiceSessionControllerOptions {
  /** Send an accepted user command into the chat pipeline. */
  sendCommand: (text: string) => void;
  /** How many commands one wake word unlocks (default 2). */
  maxCommands?: number;
  /** Turn manager to use (defaults to the app singleton). */
  turnManager?: ConversationTurnManager;
  /** Called right after a wake word opened a new session. */
  onSessionOpened?: (sessionId: number) => void;
  /**
   * True while the chat pipeline cannot take a new message (a reply is still
   * being generated). A command that arrives then is NOT accepted — it must
   * never consume a command slot without being answered.
   */
  isBusy?: () => boolean;
}

export class VoiceSessionController {
  private readonly sendCommand: (text: string) => void;
  private readonly maxCommands: number;
  private readonly turnManager: ConversationTurnManager;
  private readonly onSessionOpened?: (sessionId: number) => void;
  private readonly isBusy?: () => boolean;

  constructor(options: VoiceSessionControllerOptions) {
    this.sendCommand = options.sendCommand;
    this.maxCommands = options.maxCommands ?? DEFAULT_SESSION_COMMANDS;
    this.turnManager = options.turnManager ?? getConversationTurnManager();
    this.onSessionOpened = options.onSessionOpened;
    this.isBusy = options.isBusy;
  }

  /**
   * A wake word was matched. Opens a FRESH session (the counter restarts at
   * zero) and takes the command that was spoken in the same utterance.
   *
   * Returns true when an inline command was accepted and sent.
   */
  handleWakeWord(res: WakeWordResult): boolean {
    const mgr = this.turnManager;
    // A new wake word always means a new session (counter reset).
    const sessionId = mgr.openVoiceSession(this.maxCommands);
    // Open the turn (listening); the command submission adopts it.
    const turnId = mgr.beginTurn('wake_word');
    this.onSessionOpened?.(sessionId);

    const inline = (res.command || '').trim();
    if (inline.length > 1) {
      // A response is still in flight → the inline command cannot be taken
      // now. It is NOT counted; the session still waits for command 1.
      if (turnId === null) return false;
      if (this.isBusy?.()) return false;
      const accepted = mgr.acceptVoiceCommand(inline, turnId);
      if (!accepted.accepted) return false;
      this.sendCommand(inline);
      return true;
    }
    return false;
  }

  /**
   * A final utterance that is NOT a wake word.
   *
   * While a session is open the utterance is the NEXT command of that
   * session. With no session open the existing free-form live-follow-up
   * pathway applies.
   *
   * Returns true when the utterance became a command.
   */
  handleUtterance(text: string): boolean {
    const mgr = this.turnManager;
    const trimmed = (text || '').trim();
    if (!trimmed) return false;

    if (mgr.isAwaitingSessionCommand()) {
      // A response that is still in flight — or a noise-length utterance —
      // means this is NOT a command: it must not consume a command slot, and
      // it must not even open a turn.
      if (!mgr.canAcceptSessionCommand(trimmed)) return false;
      if (this.isBusy?.()) return false;
      // Open/adopt the turn: the command submission adopts it.
      const turnId = mgr.beginTurn('voice_session');
      if (turnId === null) return false;
      const accepted = mgr.acceptVoiceCommand(trimmed, turnId);
      if (!accepted.accepted) {
        mgr.failTurn(turnId);
        return false;
      }
      this.sendCommand(trimmed);
      return true;
    }

    if (!mgr.canAcceptLiveFollowUp(trimmed)) return false;
    const followUpId = mgr.beginTurn('voice_followup');
    if (followUpId === null) return false;
    this.sendCommand(trimmed);
    return true;
  }

  /** Manual stop: close the session cleanly. */
  stop(): void {
    this.turnManager.closeVoiceSession();
  }
}

// ------------------------------------------------------------------ singleton

let singleton: VoiceSessionController | null = null;

/**
 * The app-wide controller. `sendCommand` is supplied lazily by the App so the
 * controller never captures a stale React closure.
 */
export function getVoiceSessionController(
  options?: VoiceSessionControllerOptions
): VoiceSessionController {
  if (!singleton) {
    if (!options) throw new Error('VoiceSessionController requires options on first use');
    singleton = new VoiceSessionController(options);
  }
  return singleton;
}

export function resetVoiceSessionControllerForTests(): void {
  singleton = null;
}
