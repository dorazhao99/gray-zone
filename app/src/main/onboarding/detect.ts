// Onboarding step 1: which data sources exist on this machine, and how much
// of each falls inside the window. Counts are cheap scans (file names and
// mtimes), not full parses.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SourceInfo, SourceSelection } from '../../shared/types';
import { getConfig } from '../config';
import { sessionFiles } from '../history/claudeCodeSource';
import { IMESSAGE_DB } from '../history/imessageSource';
import {
  defaultScreenshotDir,
  listScreenshots,
  parseTimestamp,
} from '../history/screenshotDirSource';
import {
  captureIdToIso,
  captureIds,
  grayZoneCaptureStats,
  isCaptureFolder,
} from '../history/transcribedCaptureSource';
import type { TimeRange } from '../history/types';

export const OBSERVER_CAPTURES = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'observer',
  'recordings',
  'captures',
);

export function rangeForDays(days: number, until = new Date()): TimeRange {
  return { since: new Date(until.getTime() - days * 86_400_000), until };
}

/** Every source we know about, with defaults filled in from config. */
export function detectSources(days: number): SourceInfo[] {
  const c = getConfig();
  const range = rangeForDays(days);
  const rawDir =
    c.historyScreenshotDir && c.historyScreenshotMode !== 'transcribed'
      ? c.historyScreenshotDir
      : defaultScreenshotDir();
  const transcribedDir =
    c.historyScreenshotDir && c.historyScreenshotMode === 'transcribed'
      ? c.historyScreenshotDir
      : OBSERVER_CAPTURES;
  return [
    describe(
      'claude_code',
      { kind: 'claude_code', path: c.historyClaudeCodeDir },
      range,
    ),
    describe(
      'screenshots_raw',
      { kind: 'screenshots', path: rawDir, mode: 'raw' },
      range,
    ),
    describe(
      'screenshots_transcribed',
      { kind: 'screenshots', path: transcribedDir, mode: 'transcribed' },
      range,
    ),
    describe(
      'grayzone_captures',
      { kind: 'grayzone_captures', path: null },
      range,
    ),
    describe('imessage', { kind: 'imessage', path: IMESSAGE_DB }, range),
  ];
}

/** Re-describe one source after the user edits its path or mode. */
export function describeSource(
  id: string,
  sel: SourceSelection,
  days: number,
): SourceInfo {
  return describe(id, sel, rangeForDays(days));
}

function describe(
  id: string,
  sel: SourceSelection,
  range: TimeRange,
): SourceInfo {
  const base = {
    id,
    kind: sel.kind,
    path: sel.path,
    itemCount: 0,
    firstTs: null as string | null,
    lastTs: null as string | null,
  };
  try {
    switch (sel.kind) {
      case 'claude_code': {
        const label = 'Claude Code sessions';
        if (!sel.path || !isDir(sel.path))
          return { ...base, label, available: false, note: 'Folder not found' };
        const files = sessionFiles(sel.path, range);
        const mtimes = files
          .map((f) => fs.statSync(f).mtime.toISOString())
          .sort();
        return {
          ...base,
          label,
          available: files.length > 0,
          itemCount: files.length,
          lastTs: mtimes.at(-1) ?? null,
          note: `${files.length} sessions active in the window`,
        };
      }
      case 'screenshots': {
        if (!sel.path || !isDir(sel.path))
          return {
            ...base,
            label: 'Screenshots',
            available: false,
            note: 'Folder not found',
          };
        const transcribed =
          sel.mode === 'transcribed' ||
          (sel.mode !== 'raw' && isCaptureFolder(sel.path));
        if (transcribed) {
          const ids = captureIds(sel.path, range);
          return {
            ...base,
            label: 'Screen captures (transcribed actions)',
            detectedMode: 'transcribed',
            available: ids.length > 0,
            itemCount: ids.length,
            firstTs: ids.length ? captureIdToIso(ids[0]) : null,
            lastTs: ids.length ? captureIdToIso(ids.at(-1)!) : null,
            note: `${ids.length} captures; captions are used as text`,
          };
        }
        const ts = listScreenshots(sel.path)
          .map(parseTimestamp)
          .filter(
            (t) =>
              t >= range.since.toISOString() && t <= range.until.toISOString(),
          )
          .sort();
        return {
          ...base,
          label: 'Screenshots (raw images)',
          detectedMode: 'raw',
          available: ts.length > 0,
          itemCount: ts.length,
          firstTs: ts[0] ?? null,
          lastTs: ts.at(-1) ?? null,
          note: `${ts.length} screenshots; sampled images are sent to the model`,
        };
      }
      case 'grayzone_captures': {
        const s = grayZoneCaptureStats(range);
        return {
          ...base,
          label: 'Gray Zone recordings',
          available: s.n > 0,
          itemCount: s.n,
          firstTs: s.first,
          lastTs: s.last,
          note: s.n
            ? `${s.n} captures recorded by this app`
            : 'Nothing recorded yet',
        };
      }
      case 'imessage':
        return {
          ...base,
          label: 'iMessage',
          available: false,
          note: 'Coming soon',
        };
    }
  } catch (err) {
    return {
      ...base,
      label: sel.kind,
      available: false,
      note: `Could not read: ${(err as Error).message}`,
    };
  }
}

function isDir(p: string) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
