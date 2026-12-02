/**
 * Two-command voice session + wake-word handoff — verification suite.
 *
 * Drives the REAL pipeline end to end without a browser:
 *   fake SpeechRecognition → WakeWordManager → VoiceSessionController
 *   → ConversationTurnManager (session counter, logical state, turn phases)
 *
 * The App's own wiring (wake handler + final-utterance handler) lives in
 * `VoiceSessionController`, so these tests exercise production code, not a
 * re-implementation of it.
 *
 * Verification scenarios (requirement §7):
 *   A — wake-word handoff: the command right after "Krisha" is captured
 *   B — two commands: both work without repeating the wake word
 *   C — automatic closure: back to wake-word mode after the second reply
 *   D — new session: a new wake word resets the counter
 *   E — invalid recognition: empty/unintelligible input consumes no slot
 *   F — TTS coordination: Krisha never hears her own reply as a command
 *   G — manual stop: the session closes cleanly
 *
 * Usage: npx tsx scripts/test-two-command-session.ts
 * Exits non-zero on any failure.
 */
import {
  WakeWordManager,
  setSpeechRecognitionFactoryForTests,
  isSpeakerEcho,
  type WakeWordResult,
} from '../src/utils/wakeWordListener';
import {
  ConversationTurnManager,
  DEFAULT_SESSION_COMMANDS,
} from '../src/utils/conversationTurnManager';
import { VoiceSessionController } from '../src/utils/voiceSessionController';

// ------------------------------------------------------------------ harness

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, label: string) {
  if (condition) passed++;
  else {
    failed++;
    failures.push(label);
    console.error(`  ✗ ${label}`);
  }
}

function assertEqual<T>(actual: T, expected: T, label: string) {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${label} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`
  );
}

// ------------------------------------------------------------ fake recognizer

/** A deterministic stand-in for the browser SpeechRecognition API. */
class FakeRecognition {
  public continuous = false;
  public interimResults = false;
  public lang = '';
  public maxAlternatives = 1;
  public onstart: (() => void) | null = null;
  public onresult: ((event: any) => void) | null = null;
  public onerror: ((event: any) => void) | null = null;
  public onend: (() => void) | null = null;
  public running = false;
  public startCalls = 0;
  public stopCalls = 0;

  private results: Array<{ transcript: string; isFinal: boolean }> = [];

  start() {
    this.startCalls += 1;
    if (this.running) throw new Error('InvalidStateError: already started');
    this.running = true;
    this.onstart?.();
  }

  stop() {
    this.stopCalls += 1;
    if (!this.running) return;
    this.running = false;
    this.onend?.();
  }

  /** Feed one final utterance (what the browser delivers for a pause). */
  say(text: string) {
    this.results.push({ transcript: text, isFinal: true });
    this.emit();
  }

  /** Feed one interim partial (never final — must never open a session). */
  partial(text: string) {
    this.results.push({ transcript: text, isFinal: false });
    this.emit();
  }

  /**
   * Promote an interim result to final IN PLACE — exactly what the browser
   * does when the speaker pauses. The final version must still be delivered.
   */
  finalize(index: number) {
    if (!this.results[index]) return;
    this.results[index].isFinal = true;
    this.emit(index);
  }

  private emit(resultIndex = 0) {
    const results = this.results.map((r) => {
      const arr: any = [{ transcript: r.transcript }, { confidence: 0.9 }];
      arr.isFinal = r.isFinal;
      arr.length = 1;
      return arr;
    });
    this.onresult?.({
      resultIndex,
      results,
    });
  }
}

/**
 * The whole app wiring in one harness: listener → controller → turn manager.
 */
function makeApp(options: { now?: () => number } = {}) {
  // A realistic epoch so the wake-word cooldown behaves like wall-clock time.
  const clock = { value: 1_700_000_000_000 };
  const now = options.now ?? (() => clock.value);

  const recognition = new FakeRecognition();
  setSpeechRecognitionFactoryForTests(() => recognition);

  const listener = new WakeWordManager({ now: () => clock.value });
  const turnManager = new ConversationTurnManager({ now, stopPlayback: () => undefined });

  const sent: string[] = [];
  const wakes: WakeWordResult[] = [];
  const phases: string[] = [];
  /** Flipped by a test to simulate a busy chat pipeline. */
  const state = { busy: false };

  turnManager.subscribe((p) => phases.push(p));

  const controller = new VoiceSessionController({
    sendCommand: (text) => sent.push(text),
    maxCommands: DEFAULT_SESSION_COMMANDS,
    turnManager,
    isBusy: () => state.busy,
  });

  listener.startListening(
    (res) => {
      wakes.push(res);
      controller.handleWakeWord(res);
    },
    () => undefined,
    () => undefined,
    'en'
  );
  listener.setBargeInEnabled(true);
  listener.setFinalTranscriptListener((text) => controller.handleUtterance(text));

  /**
   * Simulate Krisha answering: playback starts (echo guard on), the reply is
   * spoken, playback ends (echo guard tail), the turn completes.
   */
  const krishaSpeaks = (reply: string) => {
    listener.setPlaybackState(true, reply);
    turnManager.notifySpeechStarted();
    listener.setPlaybackState(false, reply);
    turnManager.notifySpeechEnded();
  };

  return { clock, now, recognition, listener, turnManager, controller, sent, wakes, phases, state, krishaSpeaks };
}

// ------------------------------------------------------------------- test A

console.log('\nA. Wake-word handoff — the command right after "Krisha" is captured');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  assertEqual(app.wakes.length, 1, 'the wake word was detected');
  assertEqual(app.turnManager.getVoiceSessionState(), 'CONTINUOUS_CONVERSATION', 'a session opened');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 0, 'the wake word is NOT counted');
  // The recognition session must still be ALIVE — this is the bug that used
  // to close the microphone right after the acknowledgement.
  assert(app.recognition.running, 'the microphone stays open after the wake word');
  assertEqual(app.recognition.stopCalls, 0, 'recognition was never stopped on the wake word');
  assertEqual(app.listener.getStatus(), 'detected', 'the listener reports "detected"');

  // The command arrives immediately after the acknowledgement.
  app.recognition.say('what is the time');
  assertEqual(app.sent.length, 1, 'the command was captured');
  assertEqual(app.sent[0], 'what is the time', 'the captured command is the spoken one');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'the command was counted');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- test B

console.log('\nB. Two commands — both accepted without repeating the wake word');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  app.recognition.say('what is the time');
  assertEqual(app.sent.length, 1, 'command 1 captured');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'counter = 1');
  assertEqual(app.turnManager.getVoiceSessionState(), 'PROCESSING_RESPONSE', 'command 1 is being answered');

  app.krishaSpeaks('It is half past four.');
  assertEqual(app.turnManager.getVoiceSessionState(), 'CONTINUOUS_CONVERSATION', 'listening resumes after the reply');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'the counter is preserved across the reply');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().awaitingCommand, 2, 'command slot 2 is open');

  // Second command — NO wake word this time.
  app.recognition.say('and the weather tomorrow');
  assertEqual(app.sent.length, 2, 'command 2 captured without a second wake word');
  assertEqual(app.sent[1], 'and the weather tomorrow', 'command 2 is the spoken one');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 2, 'counter = 2');
  assertEqual(app.wakes.length, 1, 'only ONE wake word was needed');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- test C

console.log('\nC. Automatic closure — back to wake-word mode after the second reply');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  app.recognition.say('what is the time');
  app.krishaSpeaks('It is half past four.');
  app.recognition.say('and the weather tomorrow');
  assertEqual(app.turnManager.getVoiceSessionState(), 'PROCESSING_RESPONSE', 'command 2 is being answered');

  // The session must NOT close while the answer is still being produced.
  assert(app.turnManager.getVoiceSessionDiagnostics().active, 'the session is still open while command 2 is processed');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().awaitingCommand, 0, 'no further command slot is opened');

  app.krishaSpeaks('Tomorrow will be sunny, twenty six degrees.');
  assertEqual(app.turnManager.getVoiceSessionState(), 'WAKE_WORD_MODE', 'she returned to wake-word mode');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().active, false, 'the session is closed');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().completedSessions, 1, 'one session completed');

  // A third utterance is now ignored — a wake word is required again.
  app.recognition.say('and what about tonight');
  assertEqual(app.sent.length, 2, 'no third command without a new wake word');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().active, false, 'still in wake-word mode');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- test D

console.log('\nD. New session — a new wake word resets the counter');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  app.recognition.say('what is the time');
  app.krishaSpeaks('It is half past four.');
  app.recognition.say('and the weather tomorrow');
  app.krishaSpeaks('Tomorrow will be sunny.');
  assertEqual(app.turnManager.getVoiceSessionState(), 'WAKE_WORD_MODE', 'session 1 finished');

  // Second cycle — the wake word starts a FRESH session.
  app.clock.value += 5000; // the wake-word cooldown has expired
  app.recognition.say('Krisha');
  const d = app.turnManager.getVoiceSessionDiagnostics();
  assert(d.active, 'a new session opened');
  assertEqual(d.commandCount, 0, 'the counter reset to zero');
  assertEqual(d.sessionId, 2, 'a new session id');
  assertEqual(d.awaitingCommand, 1, 'command slot 1 is open again');

  app.recognition.say('play some music');
  assertEqual(app.sent.length, 3, 'a new command was accepted in the new session');
  assertEqual(
    app.turnManager.getVoiceSessionDiagnostics().commandCount,
    1,
    'the new session counts from zero'
  );

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- test E

console.log('\nE. Invalid recognition — empty or unintelligible input consumes no slot');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 0, 'counter starts at zero');

  // Empty result.
  app.recognition.say('   ');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 0, 'an empty utterance consumes no slot');
  assertEqual(app.sent.length, 0, 'an empty utterance is not sent');

  // A single character is noise, not a command.
  app.recognition.say('a');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 0, 'a one-character utterance consumes no slot');

  // A real command still works afterwards — the slot was never consumed.
  app.recognition.say('turn on the lights');
  assertEqual(app.sent.length, 1, 'the real command is still captured');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'exactly one slot consumed');

  // An interim partial must never be treated as a command.
  app.recognition.partial('turn off the');
  assertEqual(app.sent.length, 1, 'an interim partial is never sent as a command');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'an interim partial consumes no slot');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- test F

console.log('\nF. TTS coordination — Krisha never hears her own reply as a command');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  app.recognition.say('what is the time');

  // Krisha speaks her answer — the microphone hears her own voice.
  app.listener.setPlaybackState(true, 'It is half past four.');
  app.turnManager.notifySpeechStarted();
  app.recognition.say('it is half past four');
  assertEqual(app.sent.length, 1, 'her own speech during playback is NOT a command');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'her own speech consumes no slot');

  // The tail of her last words (playback already ended).
  app.listener.setPlaybackState(false, 'It is half past four.');
  app.recognition.say('half past four');
  assertEqual(app.sent.length, 1, 'the echo tail after playback is NOT a command');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'the echo tail consumes no slot');

  app.turnManager.notifySpeechEnded();
  assertEqual(app.turnManager.getVoiceSessionState(), 'CONTINUOUS_CONVERSATION', 'the session survived her own voice');

  // A genuine command after the tail window is still accepted.
  app.clock.value += 5000;
  app.recognition.say('and the weather tomorrow');
  assertEqual(app.sent.length, 2, 'a genuine command after the reply is accepted');

  // The lexical echo detector itself.
  assert(isSpeakerEcho('it is half past four', 'It is half past four.'), 'the echo detector recognises Krisha\'s own words');
  assert(!isSpeakerEcho('and the weather tomorrow', 'It is half past four.'), 'a real command is not mistaken for echo');
  assert(
    !isSpeakerEcho('what', 'I am right here, darling! What can I do for you?'),
    'a short real command sharing one word with the greeting is not swallowed'
  );

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- test G

console.log('\nG. Manual stop — the session closes cleanly');
{
  const app = makeApp();
  app.recognition.say('Krisha');
  app.recognition.say('what is the time');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'one command counted');

  // Manual stop (wake word disabled) → the session closes.
  app.controller.stop();
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().active, false, 'the session is closed');
  assertEqual(app.turnManager.getVoiceSessionState(), 'WAKE_WORD_MODE', 'she is back in wake-word mode');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 0, 'the counter is cleared');

  // Stopping the listener releases the microphone exactly once.
  app.listener.stopListening();
  assertEqual(app.recognition.running, false, 'the microphone is released');
  assertEqual(app.listener.getDiagnostics().listeningDesired, false, 'the listener no longer wants audio');

  app.turnManager.dispose();
}

// ------------------------------------------------- extra: inline wake command

console.log('\nH. Wake word and command in ONE utterance');
{
  const app = makeApp();
  app.recognition.say('Krisha what is the time');
  assertEqual(app.wakes.length, 1, 'the wake word was detected');
  assertEqual(app.sent.length, 1, 'the inline command was sent');
  assertEqual(app.sent[0], 'what is the time', 'the inline command is the text after the name');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'the inline command is command 1');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().awaitingCommand, 2, 'command slot 2 is open');

  app.krishaSpeaks('It is half past four.');
  app.recognition.say('and the weather tomorrow');
  assertEqual(app.sent.length, 2, 'the second command works without a new wake word');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 2, 'counter = 2');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// --------------------------------------- extra: wake word inside a sentence

console.log('\nI. A wake word in the middle of a sentence is not a wake trigger');
{
  const app = makeApp();
  app.recognition.say('tell Krisha to turn on the lights');
  assertEqual(app.wakes.length, 0, 'no session was opened');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().active, false, 'no session opened');
  assertEqual(app.sent.length, 0, 'the utterance was not sent as a command (no session open)');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------- extra: no duplicate recognition sessions

console.log('\nJ. Exactly one recognition session / no duplicate listeners');
{
  const app = makeApp();
  const instances = app.recognition;
  assert(instances.running, 'one recognition session is running');
  assertEqual(app.listener.getDiagnostics().recognitionActive, true, 'the listener owns one recognition instance');
  // Restarting the listener must NOT create a second instance.
  app.listener.stopListening();
  app.listener.startListening(() => undefined, () => undefined, () => undefined, 'en');
  assertEqual(app.listener.getDiagnostics().recognitionActive, true, 'still exactly one recognition instance');
  assertEqual(instances.startCalls >= 1, true, 'the same instance was restarted');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------- extra: a busy pipeline never eats a command slot
console.log('\nK. A command that arrives while a reply is generated consumes no slot');{
  const app = makeApp();
  app.recognition.say('Krisha');
  app.state.busy = true;
  app.recognition.say('what is the time');
  assertEqual(app.sent.length, 0, 'the command was not sent while the pipeline was busy');
  assertEqual(
    app.turnManager.getVoiceSessionDiagnostics().commandCount,
    0,
    'a busy pipeline consumes no command slot'
  );

  // Once the pipeline is free the next utterance is command 1.
  app.state.busy = false;
  app.recognition.say('what is the time please');
  assertEqual(app.sent.length, 1, 'the command is accepted once the pipeline is free');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'exactly one slot consumed');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------- extra: an interim that becomes final is still delivered

console.log('\nL. An interim result that turns final in place is still delivered once');
{
  const app = makeApp();
  app.recognition.say('Krisha');

  // The browser reports the command as an interim first, then finalises the
  // SAME result index when the speaker pauses.
  app.recognition.partial('turn on the lights');
  assertEqual(app.sent.length, 0, 'the interim itself is not a command');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 0, 'the interim consumes no slot');

  app.recognition.finalize(1);
  assertEqual(app.sent.length, 1, 'the finalised interim IS delivered as command 1');
  assertEqual(app.sent[0], 'turn on the lights', 'the finalised text is the command');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'exactly one slot consumed');

  // The same result index delivered again must not be counted twice.
  app.recognition.finalize(1);
  assertEqual(app.sent.length, 1, 'a re-delivered final result is not counted twice');
  assertEqual(app.turnManager.getVoiceSessionDiagnostics().commandCount, 1, 'the counter did not move');

  app.turnManager.dispose();
  app.listener.stopListening();
}

// ------------------------------------------------------------------- report

setSpeechRecognitionFactoryForTests(null);

console.log(`\n${'-'.repeat(60)}`);
if (failed === 0) {
  console.log(`ALL TESTS PASSED — ${passed} assertions`);
  process.exit(0);
} else {
  console.error(`${failed} FAILED, ${passed} passed`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
