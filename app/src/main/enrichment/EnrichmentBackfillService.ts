// Feeds captures whose caption failed (or never ran) into the retry queue:
// how failures from a previous run get picked up, plus a low-frequency safety
// net for anything the live path missed. The queue de-duplicates, so
// re-scanning is harmless. Ported from reflection, reading SQLite not disk.
import type { CaptureStore } from '../capture/CaptureStore';
import type { CaptionRetryQueue } from './CaptionRetryQueue';

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;
// A capture from this run whose caption is merely missing is left to the live
// captioner for this long, so the backfill never races it on fresh captures.
const MISSING_GRACE_MS = 5 * 60 * 1000;

export class EnrichmentBackfillService {
  private timer?: NodeJS.Timeout;
  private readonly startedAt = Date.now();

  constructor(
    private readonly store: CaptureStore,
    private readonly queue: CaptionRetryQueue,
    private readonly intervalMs = DEFAULT_INTERVAL_MS,
  ) {}

  start(): void {
    this.stop();
    this.scan();
    this.timer = setInterval(() => this.scan(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  scan(): number {
    // Anything from before this run has no live captioner working on it.
    const cutoff = Math.max(this.startedAt, Date.now() - MISSING_GRACE_MS);
    const records = this.store.needingEnrichment(
      new Date(cutoff).toISOString(),
    );
    this.queue.enqueue(records);
    return records.length;
  }
}
