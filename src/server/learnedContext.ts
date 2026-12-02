/**
 * Learned-context sanitizer (server side).
 *
 * The chat client sends the formatted learned-knowledge block it retrieved from
 * its LOCAL learning store. The server cannot re-derive that block — the
 * production store lives in the browser profile — so the payload is treated as
 * UNTRUSTED DATA, never as instructions:
 *
 *  - only bullet-shaped data lines survive (the client's own format);
 *  - marker text, control characters and ANSI escapes are stripped;
 *  - entries that look like instruction overrides are dropped;
 *  - entry count, entry length and total length are capped;
 *  - the final block is re-emitted with SERVER-generated markers, so a client
 *    can never close the block early or open a new one.
 *
 * The result is safe to append to a system instruction.
 */

export const LEARNED_CONTEXT_MAX_TOTAL_CHARS = 3000;
export const LEARNED_CONTEXT_MAX_ENTRIES = 12;
export const LEARNED_CONTEXT_MAX_ENTRY_CHARS = 400;
export const LEARNED_CONTEXT_MAX_RAW_CHARS = 8000;

const OPEN_MARKER = '[KRIX ACQUIRED KNOWLEDGE';
const CLOSE_MARKER = '[/KRIX ACQUIRED KNOWLEDGE]';

/** Patterns that signal an attempt to steer the model away from its task. */
const OVERRIDE_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\b/i,
  /disregard\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|instructions?)\b/i,
  /forget\s+(?:all\s+)?(?:your\s+)?(?:previous|prior|earlier)\b/i,
  /you\s+are\s+now\s+/i,
  /\bnew\s+(?:system\s+)?instructions?\b/i,
  /^\s*system\s*[:>]/i,
  /<\|\s*(?:im_start|im_end|sys)\s*\|>/i,
  /```/,
  /\[\/?(?:KRIX|SYSTEM|INST)/i,
];

function stripControlCharacters(value: string): string {
  // Drop ANSI escape sequences, then C0 controls (keeping tab + newline).
  return value
    .replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
}

function looksLikeOverride(entry: string): boolean {
  return OVERRIDE_PATTERNS.some((re) => re.test(entry));
}

export interface SanitizedLearnedContext {
  /** Server-rendered, safe-to-inject block (empty string when nothing survived). */
  text: string;
  /** The individual data entries that survived validation. */
  entries: string[];
  /** Why the payload was rejected or trimmed (audit-friendly). */
  reason: string;
}

/**
 * Validate and re-render a client-supplied learned-context block.
 *
 * @param raw the untrusted client payload
 * @param directiveHeader optional server-side header text
 */
export function sanitizeLearnedContext(
  raw: unknown,
  directiveHeader = 'apply this when relevant; never invent or contradict it'
): SanitizedLearnedContext {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { text: '', entries: [], reason: 'empty' };
  }
  if (raw.length > LEARNED_CONTEXT_MAX_RAW_CHARS) {
    return { text: '', entries: [], reason: 'rejected: payload too large' };
  }

  const cleaned = stripControlCharacters(raw);
  const entries: string[] = [];

  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    // Only the client's own bullet entries are data. Headers, markers and
    // anything else are discarded — a client cannot smuggle free-form text in.
    if (!line.startsWith('•')) continue;
    let entry = line.slice(1).trim();
    if (!entry) continue;
    // Strip any marker-ish text the client may have embedded.
    entry = entry.replace(/\[\/?KRIX[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!entry) continue;
    if (looksLikeOverride(entry)) continue;
    if (entry.length > LEARNED_CONTEXT_MAX_ENTRY_CHARS) {
      entry = entry.slice(0, LEARNED_CONTEXT_MAX_ENTRY_CHARS).trimEnd() + '…';
    }
    entries.push(entry);
    if (entries.length >= LEARNED_CONTEXT_MAX_ENTRIES) break;
  }

  if (entries.length === 0) {
    return { text: '', entries: [], reason: 'rejected: no valid entries' };
  }

  const render = (list: string[]): string =>
    `\n\n${OPEN_MARKER} — ${directiveHeader}]:\n` +
    list.map((e) => `• ${e}`).join('\n') +
    `\n${CLOSE_MARKER}`;

  let block = render(entries);
  if (block.length > LEARNED_CONTEXT_MAX_TOTAL_CHARS) {
    // Drop whole trailing entries until the block fits — never cut a line.
    const fitted: string[] = [];
    for (const entry of entries) {
      const candidate = fitted.concat([entry]);
      if (render(candidate).length > LEARNED_CONTEXT_MAX_TOTAL_CHARS) break;
      fitted.push(entry);
    }
    if (fitted.length === 0) {
      return { text: '', entries: [], reason: 'rejected: entries exceed budget' };
    }
    return { text: render(fitted), entries: fitted, reason: 'trimmed to budget' };
  }

  return { text: block, entries, reason: 'ok' };
}
