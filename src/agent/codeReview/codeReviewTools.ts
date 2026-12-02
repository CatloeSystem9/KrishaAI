/**
 * Code-review agent tool — bug hunting in real code files via the local
 * server's /api/code/review pipeline (codeReview.ts):
 *  - 'model' mode: secret-masked, bounded text-only model calls (online);
 *  - 'heuristic' mode: fully offline deterministic scan.
 * The result always states which mode ran. Read-only on disk.
 */
import type { AgentTool, ToolResult } from '../types';
import { ok, fail } from '../types';

const FS_READ = ['filesystem.read'] as const;
const REQUEST_TIMEOUT_MS = 180_000; // chunked model calls can take a while

let BASE_URL = '';

export function setCodeReviewBackendBaseUrl(url: string): void {
  BASE_URL = url.replace(/\/$/, '');
}

interface ReviewResponse {
  success: boolean;
  result?: {
    mode: 'model' | 'heuristic';
    path: string;
    filesReviewed: string[];
    skipped?: Array<{ file: string; reason: string }>;
    findings?: Array<{
      file: string;
      line?: number;
      severity: 'bug' | 'warning' | 'smell';
      title: string;
      detail: string;
      fix?: string;
      source: 'model' | 'heuristic';
    }>;
    counts?: { bugs: number; warnings: number; smells: number };
    truncated?: boolean;
    summary?: string;
  };
  error?: string;
}

export function createCodeReviewTools(): AgentTool[] {
  return [
    {
      name: 'code.review',
      description:
        'Find bugs in real code files or folders: reads the code (bounded), masks any secrets, and reviews it — deep model review online, or a fully offline heuristic scan when there is no internet. Reports file, line, severity and a concrete fix for each finding.',
      category: 'code',
      riskLevel: 'low',
      cost: 'moderate',
      reliability: 0.8,
      capabilities: ['code.review', 'filesystem.read'],
      permissions: [...FS_READ],
      inputSchema: {
        optional: ['path', 'mode', 'focus'],
        types: { path: 'string', mode: 'string', focus: 'string' } as Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array'>,
        validators: { mode: (v) => v === 'auto' || v === 'model' || v === 'heuristic' },
      },
      verification: {
        strategy: 'self_reported',
        description:
          'Findings cite file + line from code actually read from disk; model findings are validated against the exact files sent; the result states which review mode ran.',
      },
      timeoutMs: REQUEST_TIMEOUT_MS,
      retryPolicy: { maxAttempts: 1 },
      async execute(input, _ctx): Promise<ToolResult> {
        const target = String(input.path ?? '').trim();
        if (!target) {
          return fail('code.review requires a path — a code file or a folder (e.g. "src/agent" or "server.ts")', {
            errorKind: 'invalid_input',
            retryable: false,
          });
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        let body: ReviewResponse;
        try {
          const res = await fetch(`${BASE_URL}/api/code/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              path: target,
              mode: typeof input.mode === 'string' ? input.mode : 'auto',
              focus: typeof input.focus === 'string' ? input.focus : undefined,
            }),
            signal: controller.signal,
          });
          body = (await res.json()) as ReviewResponse;
        } catch (err: any) {
          clearTimeout(timer);
          if (controller.signal.aborted) {
            return fail('Code review timed out — narrow the path (a single file or a smaller folder) and try again', {
              errorKind: 'timeout',
              retryable: true,
            });
          }
          return fail(`Code review failed: ${String(err?.message || err)}`, { errorKind: 'execution_error', retryable: true });
        }
        clearTimeout(timer);
        if (!body.success || !body.result) {
          return fail(body.error ?? 'Code review failed', { errorKind: 'execution_error', retryable: false });
        }
        const r = body.result;
        const findings = (r.findings ?? []).map((f) => ({
          ...f,
          location: `${f.file}${f.line ? `:${f.line}` : ''}`,
        }));
        return ok({
          output: {
            summary: r.summary ?? 'Code review complete.',
            mode: r.mode,
            path: r.path,
            filesReviewed: r.filesReviewed ?? [],
            skipped: r.skipped ?? [],
            truncated: r.truncated === true,
            counts: r.counts ?? { bugs: 0, warnings: 0, smells: 0 },
            findings,
          },
        });
      },
    },
  ];
}
