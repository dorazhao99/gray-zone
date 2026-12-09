// Reads an app/window activity log (JSONL), one record per line.
import fs from 'node:fs';
import readline from 'node:readline';
import type { HistoryItem, HistorySource } from './types';

export class ActivityLogSource implements HistorySource {
  id: string;
  constructor(private file: string) {
    this.id = `activity:${file}`;
  }

  async *listItems(): AsyncIterable<HistoryItem> {
    const rl = readline.createInterface({
      input: fs.createReadStream(this.file),
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      const item = parseLine(JSON.parse(line));
      if (item) yield item;
    }
  }
}

/**
 * TODO(history): map your logger's record format. Assumed shape:
 *   {"ts": "...", "app": "...", "title": "...", "text"?: "...", "screenshot"?: "/abs/path.png"}
 */
function parseLine(r: any): HistoryItem | null {
  if (!r?.ts) return null;
  return {
    ts: new Date(r.ts).toISOString(),
    app: r.app,
    windowTitle: r.title ?? r.window_title,
    text: r.text,
    imagePath: r.screenshot,
  };
}
