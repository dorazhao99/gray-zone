// Reads a folder (recursively) of timestamped raw screenshots.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inRange,
  type HistoryItem,
  type HistorySource,
  type TimeRange,
} from './types';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg']);

export class ScreenshotDirSource implements HistorySource {
  id: string;
  constructor(private dir: string) {
    this.id = `screenshots:${dir}`;
  }

  async *listItems(range?: TimeRange): AsyncIterable<HistoryItem> {
    for (const file of listScreenshots(this.dir)) {
      const ts = parseTimestamp(file);
      if (inRange(ts, range)) yield { ts, imagePath: file };
    }
  }
}

/** Image files under `dir`, recursively (hidden entries skipped). */
export function listScreenshots(dir: string): string[] {
  const out: string[] = [];
  for (const p of walk(dir))
    if (IMAGE_EXT.has(path.extname(p).toLowerCase())) out.push(p);
  return out;
}

/** Folders like ~/Desktop can hold whole projects: stay shallow. */
const MAX_DEPTH = 3;
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);

function* walk(dir: string, depth = 0): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < MAX_DEPTH && !SKIP_DIRS.has(e.name))
        yield* walk(p, depth + 1);
    } else yield p;
  }
}

/**
 * Timestamp from the filename, else file mtime. Handles
 * "...YYYY-MM-DD[ _T]HH.MM.SS..." and macOS names like
 * "Screenshot 2026-10-20 at 3.47.38 PM.png" (1–2 digit hour, optional AM/PM).
 */
export function parseTimestamp(file: string): string {
  const m = path
    .basename(file)
    .match(
      /(\d{4})-(\d{2})-(\d{2})\D{1,4}(\d{1,2})[.:-](\d{2})[.:-](\d{2})(?:\s*([AaPp])\.?[Mm])?/,
    );
  if (m) {
    const [, y, mo, d, hh, mi, s, ampm] = m;
    let h = +hh;
    if (ampm) h = (h % 12) + (/p/i.test(ampm) ? 12 : 0);
    return new Date(+y, +mo - 1, +d, h, +mi, +s).toISOString();
  }
  return fs.statSync(file).mtime.toISOString();
}

/** Where macOS saves screenshots: `defaults` setting, else ~/Desktop. */
export function defaultScreenshotDir(): string {
  try {
    const loc = execFileSync(
      'defaults',
      ['read', 'com.apple.screencapture', 'location'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (loc) return loc.replace(/^~(?=$|\/)/, os.homedir());
  } catch {
    // key not set
  }
  return path.join(os.homedir(), 'Desktop');
}
