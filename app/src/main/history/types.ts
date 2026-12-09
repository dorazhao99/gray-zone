// A HistorySource yields past activity records for objective learning and
// onboarding. Add new sources (browser history, notes, ...) by implementing
// this interface and registering them in history/ingest.ts and
// onboarding/sources.ts.

export interface HistoryItem {
  /** ISO-8601 timestamp. */
  ts: string;
  imagePath?: string;
  app?: string;
  windowTitle?: string;
  /** Free text (OCR, caption, prompt, log line, etc.). */
  text?: string;
}

/** Inclusive time window; sources may use it to skip files cheaply. */
export interface TimeRange {
  since: Date;
  until: Date;
}

export interface HistorySource {
  /** Stable id stored on each history_items row. */
  id: string;
  listItems(range?: TimeRange): AsyncIterable<HistoryItem>;
}

export const inRange = (ts: string, range?: TimeRange) => {
  if (!range) return true;
  const t = Date.parse(ts);
  return t >= range.since.getTime() && t <= range.until.getTime();
};
