// "Transcribed actions": screen captures that already carry a text caption.
//  - CaptureFolderSource: observer-style folders, <root>/<captureId>/ with
//    record.json (target app/window) and enrichment.json (denseCaption).
//  - GrayZoneCaptureSource: this app's own live captures (captures table).
// A capture without a caption falls back to its screenshot (imagePath).
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db';
import {
  inRange,
  type HistoryItem,
  type HistorySource,
  type TimeRange,
} from './types';

/** "2026-10-29T05-00-58-488Z" → "2026-10-29T05:00:58.488Z". */
const CAPTURE_ID = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;

export function captureIdToIso(id: string): string | null {
  const m = CAPTURE_ID.exec(id);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
}

/** Capture ids under `root`, sorted, optionally within a range (by name only). */
export function captureIds(root: string, range?: TimeRange): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  return names
    .filter((n) => {
      const iso = captureIdToIso(n);
      return iso !== null && inRange(iso, range);
    })
    .sort();
}

/** True when `dir` looks like a folder of observer capture folders. */
export function isCaptureFolder(dir: string): boolean {
  const ids = captureIds(dir);
  return ids
    .slice(-5)
    .some((id) => fs.existsSync(path.join(dir, id, 'record.json')));
}

export class CaptureFolderSource implements HistorySource {
  id: string;
  constructor(private root: string) {
    this.id = `captures:${root}`;
  }

  async *listItems(range?: TimeRange): AsyncIterable<HistoryItem> {
    for (const id of captureIds(this.root, range)) {
      const dir = path.join(this.root, id);
      const record = readJson(path.join(dir, 'record.json'));
      if (!record) continue;
      const enrichment = readJson(path.join(dir, 'enrichment.json'));
      const caption = String(enrichment?.denseCaption ?? '').trim();
      const shot = path.join(dir, 'screenshot.png');
      const item: HistoryItem = {
        ts: captureIdToIso(id)!,
        app: record.target?.appName,
        windowTitle: record.target?.windowTitle,
      };
      if (caption) item.text = caption;
      else if (fs.existsSync(shot)) item.imagePath = shot;
      else continue;
      yield item;
    }
  }
}

export class GrayZoneCaptureSource implements HistorySource {
  id = 'grayzone-captures';

  async *listItems(range?: TimeRange): AsyncIterable<HistoryItem> {
    const rows = getDb()
      .prepare(
        `SELECT ts, app, window_title, screenshot_path, enrichment_json FROM captures
         WHERE ts >= ? AND ts <= ? ORDER BY ts`,
      )
      .all(
        range?.since.toISOString() ?? '',
        range?.until.toISOString() ?? '9999',
      ) as {
      ts: string;
      app: string | null;
      window_title: string | null;
      screenshot_path: string | null;
      enrichment_json: string | null;
    }[];
    for (const r of rows) {
      let caption = '';
      try {
        caption = String(
          JSON.parse(r.enrichment_json ?? '{}')?.denseCaption ?? '',
        ).trim();
      } catch {
        // unparsable enrichment: fall back to the screenshot
      }
      const item: HistoryItem = {
        ts: r.ts,
        app: r.app ?? undefined,
        windowTitle: r.window_title ?? undefined,
      };
      if (caption) item.text = caption;
      else if (r.screenshot_path && fs.existsSync(r.screenshot_path))
        item.imagePath = r.screenshot_path;
      else continue;
      yield item;
    }
  }
}

/** Range-limited count and span of Gray Zone's own captures. */
export function grayZoneCaptureStats(range: TimeRange) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM captures
       WHERE ts >= ? AND ts <= ?`,
    )
    .get(range.since.toISOString(), range.until.toISOString()) as {
    n: number;
    first: string | null;
    last: string | null;
  };
}

function readJson(p: string): any {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}
