/**
 * Code review capability — bug hunting in real code files.
 *
 * Two honest modes (the caller is always told which ran):
 *  - 'model'     : the code is sent to the model (text-only call, like office
 *                  content generation / research — online content acquisition)
 *                  with a strict-JSON findings contract;
 *  - 'heuristic' : a fully OFFLINE deterministic scan (pattern checks with
 *                  line numbers) — works with no internet at all.
 *
 * 8 GB-RAM discipline (same doctrine as officeCore):
 *  - hard caps: file count, per-file bytes, total bytes per review batch;
 *  - files are read one at a time and released — nothing accumulates;
 *  - secrets are masked LINE-PRESERVINGLY before anything leaves the machine
 *    (line numbers stay valid; values never leave in clear).
 *
 * Paths resolve through resolveSafePath (allowed roots, traversal refused) —
 * the same filesystem authority as every other route.
 */
import fs from 'fs';
import path from 'path';
import { resolveSafePath } from './serverSafety';

export const CODE_REVIEW_LIMITS = {
  MAX_FILES: 25,
  MAX_FILE_BYTES: 48 * 1024,
  MAX_TOTAL_BYTES: 120 * 1024,
  MAX_CALLS: 8,
  MAX_CHARS_PER_CALL: 40 * 1024,
  MAX_FINDINGS: 100,
  MAX_FINDINGS_PER_CALL: 50,
  WALK_MAX_DEPTH: 6,
  MAX_EXCERPT_CHARS: 160,
} as const;

export type ReviewSeverity = 'bug' | 'warning' | 'smell';

export interface ReviewFinding {
  file: string;
  line?: number;
  severity: ReviewSeverity;
  title: string;
  detail: string;
  fix?: string;
  source: 'model' | 'heuristic';
}

export interface CodeReviewResult {
  mode: 'model' | 'heuristic';
  path: string;
  filesReviewed: string[];
  skipped: Array<{ file: string; reason: string }>;
  findings: ReviewFinding[];
  counts: { bugs: number; warnings: number; smells: number };
  truncated: boolean;
  summary: string;
}

const CODE_EXTENSIONS = new Set([
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'rb', 'php', 'java', 'kt', 'swift',
  'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'vue', 'svelte', 'html', 'css', 'scss',
  'sql', 'sh', 'ps1', 'bat', 'json', 'yml', 'yaml', 'toml', 'lua', 'dart',
]);

const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', '__pycache__',
  '.git', '.next', '.turbo', '.cache', 'bin', 'obj',
]);

function isCodeFile(name: string): boolean {
  return CODE_EXTENSIONS.has(path.extname(name).slice(1).toLowerCase());
}

/**
 * Resolve the review scope: a single code file or a folder walk (bounded
 * depth/count, system dirs skipped). Returns absolute file paths.
 */
export function collectCodeFiles(rawPath: string, maxFiles = CODE_REVIEW_LIMITS.MAX_FILES): { files: string[]; truncated: boolean } {
  const full = resolveSafePath(String(rawPath ?? '').trim(), 'read');
  if (!fs.existsSync(full)) throw new Error(`"${full}" does not exist`);
  const stat = fs.statSync(full);

  if (stat.isFile()) {
    if (!isCodeFile(full)) {
      throw new Error(`"${path.basename(full)}" is not a code file (extensions: ${[...CODE_EXTENSIONS].slice(0, 10).join(', ')}…)`);
    }
    return { files: [full], truncated: false };
  }

  const files: string[] = [];
  let truncated = false;
  const walk = (dir: string, depth: number): void => {
    if (depth > CODE_REVIEW_LIMITS.WALK_MAX_DEPTH || files.length >= maxFiles) {
      if (files.length >= maxFiles) truncated = true;
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      const fullEntry = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        walk(fullEntry, depth + 1);
      } else if (e.isFile() && isCodeFile(e.name)) {
        files.push(fullEntry);
      }
    }
  };
  walk(full, 0);
  if (files.length === 0) {
    throw new Error(`No code files found under "${path.basename(full)}" (skipping node_modules, build output and dot-folders)`);
  }
  files.sort();
  return { files: files.slice(0, maxFiles), truncated };
}

/**
 * LINE-PRESERVING secret masking: replaces the VALUE of obvious secret
 * assignments with [REDACTED] but keeps every line (so line numbers in
 * findings stay valid). Patterns cover common key/token/password spellings.
 */
export function maskCodeSecrets(text: string): { masked: string; maskedLines: number[] } {
  const secretValue = /(api[_-]?key|apikey|secret|password|passwd|pwd|token|access[_-]?key|auth[_-]?token|client[_-]?secret)(\s*[:=]\s*)(["'])(?:(?!\3).{8,})\3/gi;
  const sk = /(["'])sk-[A-Za-z0-9]{16,}\1/g;
  const maskedLines: number[] = [];
  const lines = text.split('\n');
  const out = lines.map((line, i) => {
    let masked = line.replace(secretValue, (_m, key, sep, q) => `${key}${sep}${q}[REDACTED]${q}`);
    masked = masked.replace(sk, '[REDACTED-KEY]');
    if (masked !== line) {
      maskedLines.push(i + 1);
      return masked;
    }
    return line;
  });
  return { masked: out.join('\n'), maskedLines };
}

export interface HeuristicCheck {
  severity: ReviewSeverity;
  title: string;
  detail: string;
  fix?: string;
  test: (line: string, ext: string) => boolean;
}

/**
 * Deterministic offline checks — clearly labeled "heuristic: possible issue".
 * Language-aware where cheap (js/ts rules only run on js/ts files).
 */
const JS_LIKE = new Set(['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs']);

const HEURISTIC_CHECKS: HeuristicCheck[] = [
  {
    severity: 'bug',
    title: 'debugger statement left in code',
    detail: 'A debugger statement will pause execution when devtools are open.',
    fix: 'Remove the debugger statement.',
    test: (line, ext) => JS_LIKE.has(ext) && /\bdebugger\b/.test(line),
  },
  {
    severity: 'bug',
    title: 'eval() usage',
    detail: 'eval executes arbitrary strings as code — a code-injection and a correctness hazard.',
    fix: 'Replace with an explicit parser or a lookup structure.',
    test: (line, ext) => JS_LIKE.has(ext) && /\beval\s*\(/.test(line),
  },
  {
    severity: 'bug',
    title: 'empty catch block swallows errors',
    detail: 'Errors thrown in the try body disappear without a trace.',
    fix: 'Log the error or handle it explicitly.',
    test: (line) => /catch\s*(\([^)]*\))?\s*\{\s*\}/.test(line),
  },
  {
    severity: 'bug',
    title: 'possible hardcoded secret',
    detail: 'A literal that looks like an API key/password/token is assigned inline. (Flagged locally only — never sent anywhere.)',
    fix: 'Move the secret into environment variables or the vault (LPV).',
    test: (line) => /(api[_-]?key|apikey|secret|password|passwd|pwd|token|client[_-]?secret)\s*[:=]\s*["'][^"']{8,}["']/i.test(line),
  },
  {
    severity: 'warning',
    title: 'loose equality (== / !=)',
    detail: 'Loose equality performs type coercion — a common source of subtle bugs (null/undefined/0/"").',
    fix: 'Use strict equality (=== / !==).',
    test: (line, ext) => JS_LIKE.has(ext) && /[^=!<>]==[^=]|[^!]!=[^=]/.test(line) && !/===|!==/.test(line),
  },
  {
    severity: 'warning',
    title: 'var declaration',
    detail: 'var is function-scoped and hoisted — block scoping bugs are common.',
    fix: 'Use const or let.',
    test: (line, ext) => JS_LIKE.has(ext) && /(^|\s)var\s+[A-Za-z_$]/.test(line),
  },
  {
    severity: 'warning',
    title: 'innerHTML assignment',
    detail: 'Assigning innerHTML with dynamic content can inject markup (XSS vector).',
    fix: 'Use textContent or sanitize the input.',
    test: (line, ext) => JS_LIKE.has(ext) && /\.innerHTML\s*(\+?=)/.test(line),
  },
  {
    severity: 'warning',
    title: 'bare except in Python',
    detail: 'A bare except: swallows every exception, including KeyboardInterrupt and genuine bugs.',
    fix: 'Catch specific exception types.',
    test: (line, ext) => ext === 'py' && /except\s*:/.test(line),
  },
  {
    severity: 'smell',
    title: 'TODO / FIXME / HACK marker',
    detail: 'An unfinished-work marker left in the code.',
    fix: 'Resolve it or track it in a task.',
    test: (line) => /\b(TODO|FIXME|HACK|XXX)\b/.test(line),
  },
  {
    severity: 'smell',
    title: 'console/print debug output',
    detail: 'Debug logging left in the code path.',
    fix: 'Remove it or route it through a logger with levels.',
    test: (line, ext) => JS_LIKE.has(ext) ? /console\.log\s*\(/.test(line) : ext === 'py' ? /(^|\s)print\s*\(/.test(line) : false,
  },
];

/** Deterministic offline scan of one file (already-read content). */
export function heuristicScanFile(file: string, content: string): ReviewFinding[] {
  const ext = path.extname(file).slice(1).toLowerCase();
  const rel = path.basename(file);
  const findings: ReviewFinding[] = [];
  const lines = content.split('\n');
  lines.forEach((line, idx) => {
    for (const check of HEURISTIC_CHECKS) {
      if (findings.length >= 30) return;
      let l = line;
      if (l.length > CODE_REVIEW_LIMITS.MAX_EXCERPT_CHARS) l = l.slice(0, CODE_REVIEW_LIMITS.MAX_EXCERPT_CHARS) + '…';
      if (check.test(line, ext)) {
        findings.push({
          file: rel,
          line: idx + 1,
          severity: check.severity,
          title: check.title,
          detail: `${check.detail} Excerpt: \`${l.trim()}\``,
          fix: check.fix,
          source: 'heuristic',
        });
      }
    }
  });
  return findings;
}

/** Build the numbered code payload for the model (line numbers stay stable). */
export function buildModelPayload(file: string, content: string): string {
  const lines = content.split('\n');
  const header = `FILE: ${path.basename(file)}\n`;
  const body = lines.map((l, i) => `${i + 1}: ${l.length > 240 ? l.slice(0, 240) + '…' : l}`).join('\n');
  return header + body;
}

/** Parse + validate the model's strict-JSON findings. */
export function parseModelFindings(text: string, expectedFiles: string[], lineCounts: Record<string, number>): ReviewFinding[] {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        throw new Error('The model returned review output that is not valid JSON');
      }
    } else {
      throw new Error('The model returned review output that is not valid JSON');
    }
  }
  const container = parsed as { findings?: unknown };
  const raw = Array.isArray(container?.findings) ? container.findings : [];
  const allowedFiles = new Set(expectedFiles.map((f) => path.basename(f)));
  const sevOf = (v: unknown): ReviewSeverity =>
    v === 'bug' || v === 'warning' || v === 'smell' ? v : 'warning';
  const findings: ReviewFinding[] = [];
  for (const f of raw.slice(0, CODE_REVIEW_LIMITS.MAX_FINDINGS_PER_CALL)) {
    const o = f as Record<string, unknown>;
    const file = String(o.file ?? '').trim();
    const base = path.basename(file);
    if (!base || !allowedFiles.has(base)) continue; // refuse findings about files we did not send
    const lineRaw = Number(o.line);
    const lineCount = lineCounts[base] ?? 0;
    const line = Number.isFinite(lineRaw) && lineRaw >= 1 && (lineCount === 0 || lineRaw <= lineCount) ? Math.round(lineRaw) : undefined;
    findings.push({
      file: base,
      line,
      severity: sevOf(o.severity),
      title: String(o.title ?? 'Issue').slice(0, 160),
      detail: String(o.detail ?? '').slice(0, 600),
      fix: typeof o.fix === 'string' && o.fix.trim() ? o.fix.trim().slice(0, 400) : undefined,
      source: 'model',
    });
    if (findings.length >= CODE_REVIEW_LIMITS.MAX_FINDINGS_PER_CALL) break;
  }
  return findings;
}

const SEVERITY_ORDER: Record<ReviewSeverity, number> = { bug: 0, warning: 1, smell: 2 };

/** Aggregate + rank findings, dedupe identical (file,line,title) pairs. */
export function aggregateFindings(all: ReviewFinding[]): ReviewFinding[] {
  const seen = new Set<string>();
  const out: ReviewFinding[] = [];
  for (const f of all) {
    const key = `${f.file}|${f.line ?? '-'}|${f.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  return out.slice(0, CODE_REVIEW_LIMITS.MAX_FINDINGS);
}

export function summarizeReview(result: Omit<CodeReviewResult, 'summary'>): string {
  const { mode, filesReviewed, findings, counts, truncated, skipped } = result;
  const modeText =
    mode === 'model'
      ? 'model review (code was secret-masked, text-only call)'
      : 'offline heuristic scan (no internet used)';
  const truncatedNote = truncated ? ` — scope had more files than the ${CODE_REVIEW_LIMITS.MAX_FILES}-file review cap; narrow the path for full coverage` : '';
  const skippedNote = skipped.length > 0 ? ` (${skipped.length} file(s) skipped: ${skipped.slice(0, 3).map((s) => `${path.basename(s.file)} — ${s.reason}`).join('; ')}${skipped.length > 3 ? '…' : ''})` : '';
  const top = findings.slice(0, 3).map((f) => `${f.file}:${f.line ?? '?'} ${f.title}`).join('; ');
  return (
    `Reviewed ${filesReviewed.length} file(s) via ${modeText}${truncatedNote}${skippedNote}. ` +
    `Found ${findings.length} issue(s): ${counts.bugs} bug(s), ${counts.warnings} warning(s), ${counts.smells} smell(s).` +
    (top ? ` Top: ${top}.` : ' No issues found — the code looks clean to this pass.')
  );
}
