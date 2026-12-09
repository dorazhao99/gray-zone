import type { CaptureEnricher } from './GeminiCaptureEnricher';
import type { CaptureStore } from '../capture/CaptureStore';
import type { CaptureRecord } from '../capture/protocol';
import { sleep } from '../capture/util';
import { errorMessage } from '../capture/util';
import { isTransient } from '../pipeline/gemini';

const DEFAULT_MAX_WORKERS = 4;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
/**
 * Failures, other than transient ones, after which a capture is settled as
 * `skipped`. Some captures can never be captioned (a safety block, an unreadable
 * image), and until one is settled the pipeline holds every window behind it.
 */
const MAX_FAILURES = 3;

type Outcome = { ok: true } | { ok: false; transient: boolean; error: string };

export interface CaptionRetryQueueOptions {
  enricher: CaptureEnricher;
  store: CaptureStore;
  /** Called after a queued capture is successfully (re)captioned and written. */
  onEnriched?: (record: CaptureRecord) => void;
  /** Called when the queue empties (no pending and no in-flight work). */
  onDrained?: () => void;
  maxWorkers?: number;
}

/**
 * The "error queue": captures whose caption failed (usually: offline) are parked
 * here and retried by a pool of up to N workers that scales with the queue size.
 *
 * It runs on its OWN enricher instance, fully separate from the live recorder's
 * captioning path — so backfilling never delays instant caption generation. Items
 * that keep failing (still offline) are re-queued with exponential backoff so the
 * workers don't hot-loop; a single success resets the backoff and they drain fast.
 */
export class CaptionRetryQueue {
  private readonly enricher: CaptureEnricher;
  private readonly store: CaptureStore;
  private readonly onEnriched?: (record: CaptureRecord) => void;
  private readonly onDrained?: () => void;
  private readonly maxWorkers: number;

  private readonly pending = new Map<string, CaptureRecord>();
  private readonly inFlight = new Set<string>();
  private activeWorkers = 0;
  /** Transient failures in a row, across captures: being offline is shared, so it slows every worker. */
  private consecutiveFailures = 0;
  /** Why the last attempt failed transiently, while nothing has succeeded since. */
  private transientError?: string;
  /** Failures per capture that weren't from being offline. */
  private readonly failures = new Map<string, number>();

  constructor(options: CaptionRetryQueueOptions) {
    this.enricher = options.enricher;
    this.store = options.store;
    this.onEnriched = options.onEnriched;
    this.onDrained = options.onDrained;
    this.maxWorkers = Math.max(1, options.maxWorkers ?? DEFAULT_MAX_WORKERS);
  }

  size(): number {
    return this.pending.size + this.inFlight.size;
  }

  /**
   * True while this capture's caption may still come. Offline or with a rejected
   * key that is for as long as it takes; otherwise until it is captioned or
   * settled as skipped, a few tries at most.
   */
  holds(captureId: string): boolean {
    return this.pending.has(captureId) || this.inFlight.has(captureId);
  }

  /** What is keeping the queue from getting any caption through, if something is. */
  blockedReason(): string | undefined {
    return this.transientError;
  }

  /** Park captures for retry. De-duplicated by capture id. */
  enqueue(records: CaptureRecord[]): void {
    let added = false;
    for (const record of records) {
      if (!record?.id || this.inFlight.has(record.id)) continue;
      this.pending.set(record.id, record);
      added = true;
    }
    if (added) this.ensureWorkers();
  }

  // Scale workers to the outstanding work (capped at maxWorkers); re-evaluated on
  // every enqueue and whenever a worker finishes.
  private ensureWorkers(): void {
    const desired = Math.min(
      this.maxWorkers,
      this.pending.size + this.inFlight.size,
    );
    while (this.activeWorkers < desired) {
      this.activeWorkers += 1;
      void this.runWorker();
    }
  }

  private async runWorker(): Promise<void> {
    try {
      for (;;) {
        const record = this.takeNext();
        if (!record) break;

        this.inFlight.add(record.id);
        let outcome: Outcome;
        try {
          outcome = await this.attempt(record);
        } catch (error) {
          outcome = {
            ok: false,
            transient: isTransient(error),
            error: errorMessage(error),
          };
        } finally {
          this.inFlight.delete(record.id);
        }

        if (outcome.ok) {
          this.consecutiveFailures = 0;
          this.transientError = undefined;
          this.failures.delete(record.id);
        } else if (outcome.transient) {
          this.pending.set(record.id, record); // still offline, or the key is still rejected — try again later
          this.consecutiveFailures += 1;
          this.transientError = outcome.error;
          await sleep(this.backoffMs());
        } else {
          const count = (this.failures.get(record.id) ?? 0) + 1;
          this.failures.set(record.id, count);
          if (count < MAX_FAILURES) this.pending.set(record.id, record);
          else await this.settleAsSkipped(record, outcome.error);
          await sleep(BASE_BACKOFF_MS);
        }
      }
    } finally {
      this.activeWorkers -= 1;
      if (this.pending.size > 0) {
        this.ensureWorkers();
      } else if (this.activeWorkers === 0 && this.inFlight.size === 0) {
        this.onDrained?.();
      }
    }
  }

  private async attempt(record: CaptureRecord): Promise<Outcome> {
    const assignments = await this.enricher.enrichChunk({ records: [record] });
    const enrichment = assignments[0]?.enrichment;
    if (!enrichment)
      return {
        ok: false,
        transient: false,
        error: 'The enricher returned nothing.',
      };
    if (enrichment.status === 'failed') {
      const error = enrichment.error ?? 'Captioning failed.';
      return { ok: false, transient: isTransient(error), error };
    }
    const updated = await this.store.writeEnrichment(record, enrichment);
    this.onEnriched?.(updated);
    return { ok: true };
  }

  /** Writes the capture down as skipped, so neither the backfill nor the pipeline waits on it again. */
  private async settleAsSkipped(
    record: CaptureRecord,
    error: string,
  ): Promise<void> {
    this.failures.delete(record.id);
    console.warn(
      `[enrichment] gave up captioning ${record.id} after ${MAX_FAILURES} attempts: ${error}`,
    );
    try {
      const updated = await this.store.writeEnrichment(record, {
        status: 'skipped',
        provider: 'google-genai',
        model: '',
        generatedAt: new Date().toISOString(),
        error: `Gave up after ${MAX_FAILURES} failed attempts: ${error}`,
      });
      this.onEnriched?.(updated);
    } catch (writeError) {
      console.warn(
        `[enrichment] unable to settle ${record.id}: ${errorMessage(writeError)}`,
      );
    }
  }

  private takeNext(): CaptureRecord | undefined {
    const next = this.pending.keys().next();
    if (next.done) return undefined;
    const record = this.pending.get(next.value);
    this.pending.delete(next.value);
    return record;
  }

  private backoffMs(): number {
    const exp = BASE_BACKOFF_MS * 2 ** Math.min(this.consecutiveFailures, 5);
    return Math.min(MAX_BACKOFF_MS, exp) + Math.floor(Math.random() * 1000);
  }
}
