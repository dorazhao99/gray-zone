/**
 * Keeps the graph caught up with the recorder, one tick at a time.
 *
 * Stage 1 runs close behind the capture stream: captures are folded into
 * observation windows as soon as a window can no longer grow, and each closed
 * window costs one call. Stage 2 waits — grouping operations into actions needs
 * to see where a stretch of work ended, so ungrouped operations are left alone
 * until nothing new has landed for half an hour, and only then batched.
 *
 * Both stages park rather than drop when the network is gone: the cursor does
 * not advance past work that failed, so the next tick after the machine is back
 * online picks up exactly where it stopped. That is the same guarantee the
 * caption retry queue gives the enrichment pass one layer down.
 */
import { EventEmitter } from 'node:events';
import { mapLimit } from '../capture/util';
import { errorMessage, isAuthError } from '../capture/util';
import { naiveLocal, minutesBetween } from '../capture/util';
import { CaptureCorpus, captureIdToSeconds } from './CaptureCorpus';
import { GraphStore, type GraphEntity } from './GraphStore';
import {
  GeminiTextModel,
  isModelMissing,
  isNetworkError,
  isTransient,
} from './gemini';
import {
  GROUP_SECONDS,
  MAX_GROUP,
  groupCaptures,
  toObservation,
  type AnnotatedObservation,
  type Observation,
  type PipelineCapture,
} from './observations';
import {
  BUFFER_MAX_SIZE,
  buildActions,
  createBatches,
  extractOperations,
  fallbackAction,
  type ActionItem,
} from './stages';

/** How often the pipeline looks for work. */
const TICK_MS = 60_000;
/** Operations idle for this long are safe to group: the stretch of work ended. */
const ACTION_GROUPING_IDLE_MINUTES = 30;
/**
 * Failures, other than transient ones, after which a window or batch is given up
 * on. Without a limit, one the model can never answer (a blocked response, JSON
 * it keeps getting wrong) would be retried every tick and hold everything behind it.
 */
const MAX_FAILURES = 3;
/** Stage 1 calls in flight. One per window, and windows are independent. */
const STAGE1_CONCURRENCY = 4;
/**
 * Windows extracted per tick. A backlog — a first run over an existing corpus,
 * or a week the app was closed — would otherwise go out as one burst of
 * thousands of calls; this drains it at a steady rate instead, newest work
 * still arriving on time because the recorder only produces a window a minute.
 */
const MAX_WINDOWS_PER_TICK = 12;
/**
 * Batches grouped per tick. Each is one call, made in order because each chains
 * onto the action before it; a backlog of them would otherwise hold the tick,
 * and with it extraction and the live check, for minutes.
 */
const MAX_BATCHES_PER_TICK = 3;
/**
 * With a backlog ahead of the cursor, the last this-many minutes of captures are
 * extracted first so the live check still sees the present. The tail starts at a
 * gap longer than any window can span, so its windows are the same ones the
 * backlog pass will reach later and skip as already extracted.
 */
const LIVE_TAIL_MINUTES = 15;
const LIVE_TAIL_WINDOWS = 4;

type PipelineEvents = {
  actions: (actions: GraphEntity[]) => void;
  /** One window, as soon as its operations exist. What the live check reads. */
  observation: (observation: AnnotatedObservation) => void;
  progress: () => void;
};

export interface PipelineServiceOptions {
  graph: GraphStore;
  corpus: CaptureCorpus;
  model?: GeminiTextModel;
  userName: () => string;
  goals: () => string[];
  tickMs?: number;
  maxWindowsPerTick?: number;
  /**
   * True while something — the live captioner or the retry queue — is working on
   * this capture's caption, so it is still coming. An observation built without
   * one loses most of its signal, so the pipeline waits for it, however long.
   */
  captionPending?: (captureId: string) => boolean;
  /** Why captions are not getting through, if they are not: shown while the pipeline waits on one. */
  captionBlocked?: () => string | undefined;
}

export class PipelineService extends EventEmitter {
  private readonly graph: GraphStore;
  private readonly corpus: CaptureCorpus;
  private readonly model?: GeminiTextModel;
  private readonly tickMs: number;
  private readonly maxWindowsPerTick: number;
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private offline = false;
  private lastRunAt?: string;
  private lastError?: string;
  private pendingCaptures = 0;
  private waitingOnCaption = false;
  /** Consecutive failures per observation window (stage 1) and per batch, by first operation id (stage 2). */
  private readonly windowFailures = new Map<string, number>();
  private readonly batchFailures = new Map<number, number>();

  constructor(private readonly options: PipelineServiceOptions) {
    super();
    this.graph = options.graph;
    this.corpus = options.corpus;
    this.model = options.model;
    this.tickMs = options.tickMs ?? TICK_MS;
    this.maxWindowsPerTick = options.maxWindowsPerTick ?? MAX_WINDOWS_PER_TICK;
  }

  on(event: 'actions', listener: PipelineEvents['actions']): this;
  on(event: 'observation', listener: PipelineEvents['observation']): this;
  on(event: 'progress', listener: PipelineEvents['progress']): this;
  on(event: string | symbol, listener: (...args: never[]) => void): this {
    return super.on(event, listener as (...args: unknown[]) => void);
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.tickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  snapshot(): {
    enabled: boolean;
    offline: boolean;
    running: boolean;
    observations: number;
    operations: number;
    actions: number;
    pendingCaptures: number;
    ungroupedOperations: number;
    lastRunAt?: string;
    lastError?: string;
  } {
    return {
      enabled: Boolean(this.model),
      offline: this.offline,
      running: this.ticking,
      observations: this.graph.observationCount(),
      operations: this.graph.operationCount(),
      actions: this.graph.actionCount(),
      pendingCaptures: this.pendingCaptures,
      ungroupedOperations: this.graph.ungroupedCount(),
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
    };
  }

  /**
   * One pass of both stages. Safe to call at any time; never runs twice at once.
   * `flush` closes the trailing stage-2 batch without waiting for it to go idle
   * (the end-of-day synthesis needs the day's operations grouped).
   */
  async tick(options: { flush?: boolean } = {}): Promise<void> {
    if (this.ticking || !this.model) return;
    this.ticking = true;
    this.emit('progress');
    this.waitingOnCaption = false;
    try {
      await this.runStage1();
      const actions = await this.runStage2(options.flush ?? false);
      this.offline = false;
      const blocked = this.waitingOnCaption
        ? this.options.captionBlocked?.()
        : undefined;
      this.lastError = blocked
        ? `Waiting on captions, which are not getting through: ${blocked}`
        : undefined;
      this.lastRunAt = new Date().toISOString();
      if (actions.length > 0) this.emit('actions', actions);
    } catch (error) {
      if (isNetworkError(error)) {
        this.offline = true;
      } else if (isAuthError(error)) {
        this.offline = false;
        this.lastError = `Gemini rejected the API key, so nothing is being processed. Fix the key and restart the app; the work waits until then. (${errorMessage(error)})`;
        console.warn(`[pipeline] ${this.lastError}`);
      } else if (isModelMissing(error)) {
        this.offline = false;
        this.lastError = `Gemini has no model by that name, so nothing is being processed. Fix the gemini.pipelineModel config setting and restart the app; the work waits until then. (${errorMessage(error)})`;
        console.warn(`[pipeline] ${this.lastError}`);
      } else {
        this.lastError = errorMessage(error);
        console.warn(`[pipeline] tick failed: ${this.lastError}`);
      }
    } finally {
      this.ticking = false;
      this.emit('progress');
    }
  }

  /** Captures -> observation windows -> operations. */
  private async runStage1(): Promise<void> {
    const model = this.model;
    if (!model) return;

    const ids = await this.corpus.ids(this.graph.captureCursor());
    this.pendingCaptures = ids.length;
    if (ids.length === 0) return;

    const budget = this.maxWindowsPerTick * MAX_GROUP + 1;
    if (ids.length > budget) {
      const tail = liveTail(ids.slice(budget), Date.now() / 1000);
      const groups = (
        await this.closedWindows(tail, LIVE_TAIL_WINDOWS, true)
      ).filter((group) => {
        const observation = toObservation(group);
        return observation && !this.graph.hasExtracted(observation.id);
      });
      if (groups.length > 0) {
        const { failure } = await this.extractGroups(model, groups);
        await this.graph.save();
        if (failure) throw failure;
      }
    }

    const groups = await this.closedWindows(
      ids.slice(0, budget),
      this.maxWindowsPerTick,
    );
    if (groups.length === 0) return;

    const { firstFailure, failure } = await this.extractGroups(model, groups);
    const consumed = groups.slice(0, firstFailure);
    const lastCapture = consumed[consumed.length - 1]?.slice(-1)[0];
    if (lastCapture) this.graph.setCaptureCursor(lastCapture.id);
    await this.graph.save();
    this.pendingCaptures = (
      await this.corpus.ids(this.graph.captureCursor())
    ).length;
    this.emit('progress');
    if (failure) throw failure;
  }

  /**
   * Loads `ids` in order and returns the windows that can no longer grow. A
   * capture still waiting on its caption stops the read, and the window it
   * might have joined is held back with it.
   */
  private async closedWindows(
    ids: string[],
    limit: number,
    newest = false,
  ): Promise<PipelineCapture[][]> {
    const captures: PipelineCapture[] = [];
    let stalled = false;
    for (const id of ids) {
      const capture = await this.corpus.load(id);
      if (!capture) continue;
      if (!this.captionReady(capture)) {
        stalled = true;
        this.waitingOnCaption = true;
        break;
      }
      captures.push(capture);
    }
    const grouped = groupCaptures(captures);
    const closed = stalled
      ? grouped.slice(0, -1)
      : closedGroups(grouped, Date.now() / 1000);
    return newest ? closed.slice(-limit) : closed.slice(0, limit);
  }

  /**
   * Windows are independent, so they go out together. The index of the first
   * failure is returned so the cursor only moves past the prefix that succeeded.
   */
  private async extractGroups(
    model: GeminiTextModel,
    groups: PipelineCapture[][],
  ): Promise<{ firstFailure: number; failure: unknown }> {
    let firstFailure = groups.length;
    let failure: unknown;
    await mapLimit(groups, STAGE1_CONCURRENCY, async (group, index) => {
      const observation = toObservation(group);
      if (!observation || this.graph.hasExtracted(observation.id)) return;
      try {
        await this.extractInto(model, observation, group);
        this.windowFailures.delete(observation.id);
      } catch (error) {
        if (
          !isTransient(error) &&
          this.giveUp(this.windowFailures, observation.id)
        ) {
          // Consumed with no operations, so the cursor can move past it.
          console.warn(
            `[pipeline] stage 1 gave up on ${observation.id}: ${errorMessage(error)}`,
          );
          this.graph.markExtracted(observation.id);
          return;
        }
        firstFailure = Math.min(firstFailure, index);
        failure ??= error;
        if (!isNetworkError(error)) {
          console.warn(
            `[pipeline] stage 1 failed for ${observation.id}: ${errorMessage(error)}`,
          );
        }
      }
    });
    return { firstFailure, failure };
  }

  /**
   * A capture without a final caption is waited on only while something is
   * working on it. Nothing holds one across a restart: the startup backfill
   * queues every uncaptioned capture from an earlier run before the pipeline
   * first ticks. One nothing holds — captions are off, or it fell through a
   * crack — is read from its input burst alone rather than stalling everything.
   */
  private captionReady(capture: PipelineCapture): boolean {
    if (
      capture.enrichmentStatus === 'complete' ||
      capture.enrichmentStatus === 'skipped'
    )
      return true;
    return !this.options.captionPending?.(capture.id);
  }

  private async extractInto(
    model: GeminiTextModel,
    observation: Observation,
    group: PipelineCapture[],
  ): Promise<void> {
    const extracted = await extractOperations(
      model,
      observation,
      this.options.userName(),
    );
    const timestamp = naiveLocal(new Date(observation.startTs * 1000));
    const withScreenshot = group.find((capture) => capture.hasScreenshot);

    for (const operation of extracted) {
      this.graph.createOperation(operation.text, timestamp, {
        reasoning: operation.reasoning ?? null,
        confidence: operation.confidence ?? null,
        decay: operation.decay ?? null,
        context: operation.context ?? { app: observation.appName || null },
        capture_ids: observation.captureIds,
        screenshot_capture_id: withScreenshot?.id ?? null,
        observation_id: observation.id,
      });
    }
    this.graph.markExtracted(observation);
    this.emit('observation', {
      ...observation,
      operations: extracted.map((operation) => operation.text),
    });
  }

  /**
   * Operations -> actions, in batches, once the stretch they belong to is over.
   *
   * The trailing batch is held back while it could still grow. Batches before it
   * were closed by a gap longer than the buffer threshold, so nothing that
   * arrives later can join them; the last one has no such proof, and grouping it
   * early would cut an action in half at an arbitrary point.
   */
  private async runStage2(flush: boolean): Promise<GraphEntity[]> {
    const model = this.model;
    if (!model) return [];

    const horizon = this.horizon();
    const ungrouped = this.graph
      .ungrouped()
      .filter((operation) => operation.timestamp_start <= horizon);
    if (ungrouped.length === 0) return [];

    const batches = createBatches(ungrouped);
    const last = batches[batches.length - 1];
    const lastOperation = last[last.length - 1];
    const idleMinutes = minutesBetween(lastOperation.timestamp_start, horizon);
    const lastIsClosed =
      flush ||
      idleMinutes > ACTION_GROUPING_IDLE_MINUTES ||
      last.length >= BUFFER_MAX_SIZE;
    const ready = (lastIsClosed ? batches : batches.slice(0, -1)).slice(
      0,
      MAX_BATCHES_PER_TICK,
    );
    if (ready.length === 0) return [];

    const created: GraphEntity[] = [];
    for (const batch of ready) {
      let actions: GraphEntity[];
      try {
        actions = await this.buildBatch(model, batch);
        this.batchFailures.delete(batch[0].id);
      } catch (error) {
        if (isTransient(error)) throw error;
        if (!this.giveUp(this.batchFailures, batch[0].id)) {
          console.warn(
            `[pipeline] stage 2 failed for a batch: ${errorMessage(error)}`,
          );
          break;
        }
        console.warn(
          `[pipeline] stage 2 gave up on a batch, keeping it as one action: ${errorMessage(error)}`,
        );
        actions = this.addActions([fallbackAction(batch)], batch);
      }
      // Saved batch by batch, so quitting partway keeps what is done.
      await this.graph.save();
      created.push(...actions);
      this.emit('progress');
    }
    return created;
  }

  /**
   * How far the operations are final. With captures still ahead of the cursor,
   * that is the cursor: anything later may yet gain operations, so neither the
   * live tail nor a batch that only looks idle because the backlog behind it
   * has not been read yet can be grouped.
   */
  private horizon(): string {
    const cursor = this.graph.captureCursor();
    const seconds =
      cursor && this.pendingCaptures > 0
        ? captureIdToSeconds(cursor)
        : undefined;
    return naiveLocal(
      seconds === undefined ? new Date() : new Date(seconds * 1000),
    );
  }

  /** Counts one more failure for `key`, and says whether that is the last one allowed. */
  private giveUp<K>(failures: Map<K, number>, key: K): boolean {
    const count = (failures.get(key) ?? 0) + 1;
    if (count < MAX_FAILURES) {
      failures.set(key, count);
      return false;
    }
    failures.delete(key);
    return true;
  }

  private async buildBatch(
    model: GeminiTextModel,
    batch: GraphEntity[],
  ): Promise<GraphEntity[]> {
    const items = await buildActions(model, batch, {
      userName: this.options.userName(),
      goals: this.options.goals(),
    });
    return this.addActions(items, batch);
  }

  /** Writes the actions out of one batch into the graph, linked to what came before. */
  private addActions(items: ActionItem[], batch: GraphEntity[]): GraphEntity[] {
    // The most recent action already in the graph, so a batch boundary does not
    // break the chain of what followed what.
    let previous = this.graph.recentActions(1)[0];
    const recent = this.graph.recentActions(5);
    const created: GraphEntity[] = [];

    for (const item of items) {
      const action = this.createAction(item, batch);
      if (previous && previous.timestamp_start < action.timestamp_start) {
        this.graph.addRelation(previous.id, action.id, 'temporal', 'follows');
      }
      previous = action;
      created.push(action);
    }

    // Actions out of one batch share a session window, so they co-occur even
    // though their individual spans are contiguous.
    for (let left = 0; left < created.length; left += 1) {
      for (let right = left + 1; right < created.length; right += 1) {
        this.graph.addRelation(
          created[left].id,
          created[right].id,
          'temporal',
          'co_occurs',
        );
      }
    }

    for (const action of created) {
      const start = action.timestamp_start;
      const end = action.timestamp_end ?? action.timestamp_start;
      for (const existing of recent) {
        const existingEnd = existing.timestamp_end ?? existing.timestamp_start;
        if (start < existingEnd && existing.timestamp_start < end) {
          this.graph.addRelation(
            Math.min(action.id, existing.id),
            Math.max(action.id, existing.id),
            'temporal',
            'overlaps',
          );
        }
      }
    }

    return created;
  }

  private createAction(item: ActionItem, batch: GraphEntity[]): GraphEntity {
    const valid = new Set(batch.map((operation) => operation.id));
    const operationIds = item.operationIds.filter((id) => valid.has(id));
    const ids = operationIds.length > 0 ? operationIds : [...valid];
    const timestamps = batch
      .filter((operation) => ids.includes(operation.id))
      .map((operation) => operation.timestamp_start)
      .sort();

    const metadata: Record<string, unknown> = { ...item.metadata };
    if (item.goalHint) metadata.goal_hint = item.goalHint;
    if (item.reasoning) metadata.reasoning = item.reasoning;
    if (item.confidence) metadata.confidence = item.confidence;
    if (item.decay) metadata.decay = item.decay;

    return this.graph.createAction({
      text: item.text,
      timestampStart: timestamps[0] ?? naiveLocal(new Date()),
      timestampEnd:
        timestamps.length > 1 ? timestamps[timestamps.length - 1] : null,
      operationIds: ids,
      metadata,
    });
  }
}

/**
 * Windows that can no longer grow. Every group but the last was closed by the
 * capture that started the next one; the last one is only closed once it is full
 * or nothing has arrived for longer than the grouping gap.
 */
export function closedGroups(
  groups: PipelineCapture[][],
  nowSeconds: number,
): PipelineCapture[][] {
  const last = groups[groups.length - 1];
  if (!last) return [];
  const lastCapture = last[last.length - 1];
  const closed =
    last.length >= MAX_GROUP || nowSeconds - lastCapture.ts > GROUP_SECONDS;
  return closed ? groups : groups.slice(0, -1);
}

/**
 * The recent end of a backlog: captures from the earliest gap longer than
 * any window can span within the last {@link LIVE_TAIL_MINUTES}. Ids are sorted.
 */
export function liveTail(ids: string[], nowSeconds: number): string[] {
  const since = nowSeconds - LIVE_TAIL_MINUTES * 60;
  for (let index = 1; index < ids.length; index += 1) {
    const current = captureIdToSeconds(ids[index]);
    const previous = captureIdToSeconds(ids[index - 1]);
    if (current === undefined || previous === undefined || current < since)
      continue;
    if (current - previous > GROUP_SECONDS + 5) return ids.slice(index);
  }
  return [];
}
