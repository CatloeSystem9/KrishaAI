/**
 * Real E5 protected-store status (SPF remediation §10 verification aid).
 *
 * Usage: npx tsx scripts/spf-real-store-status.ts
 *
 * Boots the E5 layer against the REAL store (no env overrides in this
 * process) and prints the integrity state as ONE JSON line. Run it before and
 * after test campaigns and compare the two lines: `stopKind`, `audit` and
 * `filesDigest` must be IDENTICAL — test suites use isolated
 * KRISHA_SANDBOX_DIR tmpdirs and must never mutate the real store.
 * (`files` maps each store file to size:sha256-prefix so a difference can be
 * pinned to the file that changed.)
 *
 * Notes:
 *  - Close the running Krisha app first. A live server legitimately appends
 *    audit entries, which would look like a change.
 *  - Exit code: 0 = state printed, 2 = the store could not be read (an
 *    {"error": ...} line is printed instead).
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getStorageInfo, verifyAuditChain, stopKind } from '../serverSafety';

/** sha256 over every regular file under `root` (sorted, relative paths). Read-only. */
function hashStore(root: string): { fileCount: number; filesDigest: string; files: Record<string, string> } {
  const files: Record<string, string> = {};
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      files[path.relative(root, dir) || '.'] = `unreadable-dir:${(err as NodeJS.ErrnoException).code ?? 'error'}`;
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        try {
          const data = fs.readFileSync(full);
          files[rel] = `${data.length}:${crypto.createHash('sha256').update(data).digest('hex').slice(0, 16)}`;
        } catch (err) {
          files[rel] = `unreadable:${(err as NodeJS.ErrnoException).code ?? 'error'}`;
        }
      }
    }
  };
  if (fs.existsSync(root)) walk(root);
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const filesDigest = crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  return { fileCount: Object.keys(sorted).length, filesDigest, files: sorted };
}

/**
 * Print, flush, THEN exit. A bare `console.log(...); process.exit(0)` can cut
 * the line short when stdout is a pipe, which would silently break the
 * before/after comparison.
 */
function finish(line: string, code: number): void {
  process.stdout.write(line + '\n', () => process.exit(code));
}

try {
  const audit = verifyAuditChain();
  const storage = getStorageInfo();
  const store = hashStore(storage.root);
  finish(
    JSON.stringify({
      root: storage.root,
      protection: storage.protection,
      stopKind: stopKind(),
      audit: { ok: audit.ok, entries: audit.entries, segments: audit.segments, firstBrokenLine: audit.firstBrokenLine, reason: audit.reason },
      fileCount: store.fileCount,
      filesDigest: store.filesDigest,
      files: store.files,
    }),
    0
  );
} catch (err) {
  finish(JSON.stringify({ error: String((err as Error)?.message ?? err) }), 2);
}
// The E5 boot keeps handles open (recovery pipe, integrity timer) — finish()
// exits explicitly once the line is flushed.
