/**
 * Server-side file sink for the durable episode log (.krisha/episodes.jsonl).
 *
 * Imports `fs` — only the server (Node) imports this; the browser transport
 * (createFetchEpisodeLogger in episodeLog.ts) is fs-free.
 *
 * Append-only JSONL:
 *  - rotates (~renames) the file when it reaches ~5 MB,
 *  - caps each record at ~4 KB (handled by the EpisodeLogger core),
 *  - no delete/edit path exists.
 *
 * .krisha/ is gitignored, so the log survives reloads and is never committed.
 */

import fs from 'fs';
import path from 'path';
import type { EpisodeSink } from '../agent/learning/episodeLog';

const MAX_FILE_BYTES = 5_000_000; // ~5 MB rotation point
const MAX_ROTATED_FILES = 4;

/** Create a file-backed EpisodeSink writing to `logPath`. */
export function createFileEpisodeSink(logPath: string, options: { maxFileBytes?: number } = {}): EpisodeSink {
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const dir = path.dirname(logPath);
  const base = path.basename(logPath);

  function ensureDir(): void {
    fs.mkdirSync(dir, { recursive: true });
  }

  function rotateIfNeeded(): void {
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(logPath);
    } catch {
      stat = null;
    }
    if (stat && stat.size >= maxFileBytes) {
      const rotated = path.join(dir, `${base}.${Date.now()}.1`);
      try {
        fs.renameSync(logPath, rotated);
      } catch {
        // rotation is best-effort; append will still go to the current file
      }
      pruneRotations();
    }
  }

  /** Keep only the most recent rotated files. */
  function pruneRotations(): void {
    try {
      const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.`) && f.endsWith('.1'));
      files.sort().reverse();
      for (const f of files.slice(MAX_ROTATED_FILES)) {
        try {
          fs.unlinkSync(path.join(dir, f));
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    append(line: string): void {
      try {
        ensureDir();
        rotateIfNeeded();
        fs.appendFileSync(logPath, line, { encoding: 'utf8' });
      } catch {
        // persistence failure must never break the agent flow
      }
    },
    readLines(): string[] {
      try {
        return fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
      } catch {
        return [];
      }
    },
  };
}
