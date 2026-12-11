/**
 * Durable episode log — core (fs-free, safe to import from browser and Node).
 *
 * One JSONL record per finished task. Records are deliberately thin:
 *   id, timestamp, goal (redacted), route, steps (action type + result only),
 *   outcome (pass/fail/uncertain), verified (true only when the verifier
 *   confirmed real state), duration_ms, error (redacted summary), model_calls.
 *
 * Never stores raw screen text, page content, tool input/output, secrets or
 * keys. Step input/output is deliberately excluded — only the tool name and
 * step status are kept.
 *
 * Redaction reuses the existing secret-detection patterns from
 * learningTypes.ts (SECRET_VALUE_RE / SECRET_KEY_RE) so the episode log and
 * the learning layer share one definition of "secret-like".
 *
 * Persistence (append to .krisha/episodes.jsonl, rotation at ~5 MB, reader)
 * lives in the server-side sink; this module only defines the record shape,
 * redaction, serialization and an injectable loggers.
 */

import type { AgentTask } from '../types';
import { SECRET_VALUE_RE } from './learningTypes';

const MAX_RECORD_BYTES = 4000; // ~4 KB per record cap

/** Supported verification domains for universal grounded episodes. */
export type VerifierDomain = 'screen' | 'file' | 'browser' | 'command' | 'user';

/** Universal verifier evidence beyond computer.achieve (file, browser, command, user). */
export interface UniversalVerifierEvidence {
  domain: VerifierDomain;
  method: string;
  verified: boolean;
}

/** Implicit user-feedback signals captured from post-task interaction. */
export type ImplicitFeedbackKind =
  | 'accepted'
  | 'corrected'
  | 're_prompted'
  | 'undone'
  | 'cancelled'
  | 'safety_stopped';

export interface ImplicitFeedbackSignal {
  kind: ImplicitFeedbackKind;
  /** Bounded scalar reward in [-1, 1]. */
  reward: number;
  at: number;
}

const IMPLICIT_REWARD_MAP: Record<ImplicitFeedbackKind, number> = {
  accepted: 1.0,
  re_prompted: -0.5,
  corrected: -0.8,
  undone: -0.8,
  cancelled: -1.0,
  safety_stopped: -1.0,
};

/** Compute bounded reward in [-1, 1] for an implicit user feedback signal. */
export function buildImplicitFeedback(
  kind: ImplicitFeedbackKind,
  at = Date.now()
): ImplicitFeedbackSignal {
  return {
    kind,
    reward: IMPLICIT_REWARD_MAP[kind],
    at,
  };
}

/** One finished task. `verified` is true only when an independent verifier
 * confirmed real state (computer.achieve or a universal domain verifier). */
export interface EpisodeRecord {
  id: string;
  timestamp: number; // epoch ms
  goal: string; // redacted, truncated (the computer.achieve goal when available)
  route: string; // tool/route used (e.g. 'computer.achieve' | 'agent')
  steps: Array<{ type: string; result: string }>; // action type + result only
  outcome: 'pass' | 'fail' | 'uncertain';
  verified: boolean;
  duration_ms: number;
  error: string | null; // redacted error summary
  model_calls: number; // real model-call count when the goal runner was used
  /** How the goal was verified (method only - never raw screen text). */
  verification?: { method: string };
  /** Domain of the verifier when known. */
  domain?: VerifierDomain;
  /** Optional implicit user-feedback signal (never raw user text). */
  implicitFeedback?: ImplicitFeedbackSignal;
}

/** The computer.achieve goal-runner result that grounds a verified episode. */
export interface AchieveEvidence {
  /** The goal the goal runner was asked to achieve. */
  goal: string;
  /** True only when an independent check confirmed the goal on screen. */
  verified: boolean;
  /** Which independent check confirmed it (method only, no screen text). */
  verification?: { method: string };
  /** The runner's real model-call count for this goal. */
  model_calls: number;
}

/** Injectable sink: append a line, read all lines back. */
export interface EpisodeSink {
  append(line: string): void;
  readLines(): string[];
}

/** Build a thin episode record from a finished AgentTask. */
export function buildEpisodeRecord(
  task: AgentTask,
  achieve?: AchieveEvidence,
  extra?: {
    verifier?: UniversalVerifierEvidence;
    implicitFeedback?: ImplicitFeedbackSignal;
  }
): EpisodeRecord {
  const steps = (task.plan?.steps ?? []).map((s) => ({
    type: s.toolName,
    result: s.status,
  }));
  const executed = steps.filter((s) => s.result !== 'pending').length;
  const route =
    steps.find((s) => s.type !== 'system.note')?.type ??
    (task.plan?.skillFrom ? 'skill' : 'agent');

  let outcome: EpisodeRecord['outcome'] = 'uncertain';
  if (task.status === 'completed') outcome = 'pass';
  else if (task.status === 'failed' || task.status === 'cancelled') outcome = 'fail';
  else if (task.status === 'uncertain') outcome = 'uncertain';

  // verified is true ONLY when an independent verifier confirmed real state
  // (computer.achieve output.verified or a universal domain verifier).
  const verified = achieve?.verified === true || extra?.verifier?.verified === true;
  const duration_ms = Math.max(0, (task.completedAt ?? task.updatedAt) - task.createdAt);

  const record: EpisodeRecord = {
    id: task.id,
    timestamp: task.completedAt ?? Date.now(),
    goal: achieve?.goal ?? task.goal.rawInput,
    route,
    steps,
    outcome,
    verified,
    duration_ms,
    error: task.error ?? null,
    model_calls: achieve?.model_calls ?? executed,
  };
  if (achieve?.verification) {
    record.verification = achieve.verification;
    record.domain = 'screen';
  } else if (extra?.verifier) {
    record.verification = { method: extra.verifier.method };
    record.domain = extra.verifier.domain;
  }
  if (extra?.implicitFeedback) {
    record.implicitFeedback = extra.implicitFeedback;
  }
  return record;
}

/** Redact secret-like values and truncate fields so nothing sensitive is kept. */
export function redactEpisode(record: EpisodeRecord): EpisodeRecord {
  const redact = (text: string | null | undefined, maxChars: number): string | null => {
    if (text === undefined || text === null) return null;
    let s = String(text);
    s = s.replace(SECRET_VALUE_RE, '[redacted]');
    // Crude key=secret scrubbing for goal/error free text.
    s = s.replace(/(?:\b(?:api[_-]?key|password|passwd|secret|token|credential|otp|auth[-_]?code)\b\s*[:=]\s*)[^\s]+/gi, '$1[redacted]');
    if (s.length > maxChars) s = s.slice(0, maxChars).trimEnd() + '…';
    return s;
  };

  return {
    ...record,
    goal: redact(record.goal, 200) ?? '',
    error: redact(record.error, 200),
    steps: record.steps.map((s) => ({
      type: s.type,
      result: s.result,
    })),
  };
}

/** Serialize a record to one JSONL line. */
export function serializeEpisode(record: EpisodeRecord): string {
  return JSON.stringify(record);
}

/** UTF-8 byte length of a string. Works in browsers (TextEncoder) and Node (Buffer). */
function utf8ByteLength(s: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  return Buffer.byteLength(s, 'utf8');
}

/**
 * Ensure a serialized line fits the per-record byte cap by truncating the
 * goal, then the error, then dropping steps — never emitting invalid JSON.
 */
export function fitRecordToBytes(record: EpisodeRecord, maxBytes = MAX_RECORD_BYTES): EpisodeRecord {
  let r = record;
  const toBytes = (x: EpisodeRecord) => utf8ByteLength(serializeEpisode(x));
  if (toBytes(r) <= maxBytes) return r;
  r = { ...r, goal: r.goal.slice(0, 120) };
  if (toBytes(r) <= maxBytes) return r;
  r = { ...r, error: null };
  if (toBytes(r) <= maxBytes) return r;
  r = { ...r, steps: [] };
  return r;
}

/** Base logger: redacts, fits to the byte cap, appends one line per record. */
export class EpisodeLogger {
  private readonly sink: EpisodeSink;
  private readonly maxRecordBytes: number;

  constructor(sink: EpisodeSink, options: { maxRecordBytes?: number } = {}) {
    this.sink = sink;
    this.maxRecordBytes = options.maxRecordBytes ?? MAX_RECORD_BYTES;
  }

  /** Record one finished task. Never throws. */
  record(episode: EpisodeRecord): void {
    try {
      const redacted = redactEpisode(episode);
      const fitted = fitRecordToBytes(redacted, this.maxRecordBytes);
      this.sink.append(serializeEpisode(fitted) + '\n');
      console.info("[episode] recorded", fitted.id, fitted.outcome, fitted.verified);
    } catch {
      // a broken logger must never break task flow
    }
  }

  /** Return all readable episodes in chronological order. Never throws. */
  readAll(sinceMs = 0): EpisodeRecord[] {
    const lines: string[] = [];
    try {
      lines.push(...this.sink.readLines());
    } catch {
      return [];
    }
    const out: EpisodeRecord[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as EpisodeRecord;
        if (!sinceMs || (typeof parsed.timestamp === 'number' && parsed.timestamp >= sinceMs)) {
          out.push(parsed);
        }
      } catch {
        // ignore corrupt lines
      }
    }
    return out;
  }

  /** Return the last N episodes (chronological order). Never throws. */
  readLast(n: number): EpisodeRecord[] {
    const nClamped = Math.max(0, Math.floor(n ?? 0));
    const lines: string[] = [];
    try {
      lines.push(...this.sink.readLines());
    } catch {
      return [];
    }
    const out: EpisodeRecord[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < nClamped; i--) {
      try {
        out.push(JSON.parse(lines[i]) as EpisodeRecord);
      } catch {
        // ignore corrupt lines
      }
    }
    return out.reverse();
  }
}

/** Browser/Node transport sink: POSTs each line to a loopback server route. */
export function createFetchEpisodeLogger(url: string): EpisodeSink {
  return {
    append(line: string) {
      try {
        void fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: line,
        }).catch((err) => {
          // Best-effort: never break task flow, but never silently swallow
          // delivery failures either — a missing episode should be visible.
          console.error(`[episode log] POST ${url} failed: ${String(err?.message || err)}`);
        });
      } catch {
        // best-effort; never break task flow
      }
    },
    readLines(): string[] {
      return []; // browser cannot read the server file directly
    },
  };
}
