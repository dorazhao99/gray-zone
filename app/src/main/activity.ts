// Activity understanding, ported from reflection/observer:
//
//   native bridge (input events, AX tree, window screenshots)
//     → input bursts → debounced captures           capture/
//     → per-capture action captions (Gemini)        enrichment/
//     → observation windows → operations (stage 1)  pipeline/
//     → operations → actions (stage 2)
//
// Each new observation window (with its operations) is emitted as
// 'observation'; the orchestrator runs the dwell trigger on it.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { CaptureCoordinator } from './capture/CaptureCoordinator';
import { CaptureStore } from './capture/CaptureStore';
import { NativeProbe } from './capture/native/NativeProbe';
import {
  DEFAULT_RECORDER_SETTINGS,
  type PermissionsState,
  type RecorderSettings,
} from './capture/protocol';
import { errorMessage } from './capture/util';
import { getConfig } from './config';
import { CaptionRetryQueue } from './enrichment/CaptionRetryQueue';
import { EnrichmentBackfillService } from './enrichment/EnrichmentBackfillService';
import { GeminiCaptureEnricher } from './enrichment/GeminiCaptureEnricher';
import { activeObjectives } from './objectives/elicitation';
import { CaptureCorpus } from './pipeline/CaptureCorpus';
import { GeminiTextModel } from './pipeline/gemini';
import { GraphStore } from './pipeline/GraphStore';
import type { AnnotatedObservation } from './pipeline/observations';
import { PipelineService } from './pipeline/PipelineService';
import type { ActivityStatus } from '../shared/types';

export type { AnnotatedObservation };

export function recorderSettings(): RecorderSettings {
  const blocklist = getConfig().appBlocklist;
  return {
    appRecording: {
      ...DEFAULT_RECORDER_SETTINGS.appRecording,
      // Entries may be app names ("1Password") or bundle ids.
      excludedBundleIds: blocklist.filter((b) => b.includes('.')),
      excludedAppNames: blocklist,
    },
  };
}

export class ActivityService extends EventEmitter {
  private readonly native = new NativeProbe();
  private readonly store: CaptureStore;
  private readonly coordinator: CaptureCoordinator;
  private readonly retryQueue?: CaptionRetryQueue;
  private readonly backfill?: EnrichmentBackfillService;
  private readonly pipeline: PipelineService;
  private permissions: PermissionsState = {
    accessibility: false,
    screen: 'unknown',
  };
  /** Set at construction when there's no Gemini key. */
  private setupWarning: string | null = null;
  private recorderError: string | null = null;

  constructor() {
    super();
    const c = getConfig();
    this.store = new CaptureStore(path.join(c.dataDir, 'captures'));

    const model = GeminiTextModel.create(c.activity.pipelineModel);
    if (!model) {
      this.setupWarning =
        'No Gemini API key (GEMINI_API_KEY): captures are recorded but not turned into operations/actions.';
    }
    this.pipeline = new PipelineService({
      graph: new GraphStore(() => model?.model ?? ''),
      corpus: new CaptureCorpus(),
      model,
      userName: () => getConfig().userName,
      goals: () =>
        activeObjectives().map((o) => `${o.title}: ${o.description}`),
      captionPending: (id) =>
        Boolean(
          this.coordinator?.captionPending(id) || this.retryQueue?.holds(id),
        ),
      captionBlocked: () => this.retryQueue?.blockedReason(),
    });

    // The retry queue runs on its own enricher so backfill never delays live captions.
    const retryEnricher = GeminiCaptureEnricher.create(c.activity.captionModel);
    if (retryEnricher) {
      this.retryQueue = new CaptionRetryQueue({
        enricher: retryEnricher,
        store: this.store,
        // A drained queue means captions the pipeline was waiting on have landed.
        onDrained: () => void this.pipeline.tick(),
      });
      this.backfill = new EnrichmentBackfillService(
        this.store,
        this.retryQueue,
      );
    }

    this.coordinator = new CaptureCoordinator(
      this.native,
      this.store,
      recorderSettings(),
      GeminiCaptureEnricher.create(c.activity.captionModel),
      {
        onEnrichmentFailed: (records) => this.retryQueue?.enqueue(records),
        onStopped: () => void this.pipeline.tick(),
      },
      {
        enrichmentChunkSize: c.activity.captionChunkSize,
        enrichmentIdleMs: c.activity.captionChunkIdleMs,
      },
    );
    this.coordinator.on('status', (s) => {
      this.permissions = s.permissions;
      this.emit('status');
    });
    this.pipeline.on('observation', (o) => this.emit('observation', o));
    this.pipeline.on('progress', () => this.emit('status'));
  }

  on(event: 'observation', l: (o: AnnotatedObservation) => void): this;
  on(event: 'status', l: () => void): this;
  on(event: string | symbol, l: (...args: never[]) => void): this {
    return super.on(event, l as (...args: unknown[]) => void);
  }

  /**
   * Start recording. The pipeline and caption backfill keep running across
   * pauses so a backlog drains, but nothing new is captured while paused.
   */
  async start(): Promise<void> {
    try {
      await this.coordinator.start();
      this.recorderError = null;
    } catch (err) {
      this.recorderError = `Recorder: ${errorMessage(err)}`;
      this.emit('status');
      throw err;
    }
    this.backfill?.start();
    this.pipeline.start();
    this.emit('status');
  }

  async stop(): Promise<void> {
    await this.coordinator.stop();
    this.emit('status');
  }

  get recording(): boolean {
    return this.coordinator.status().running;
  }

  /**
   * Group everything recorded so far into actions, closing the trailing batch
   * early. A few ticks, since each one only takes a limited number of batches.
   */
  async flush(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      if (this.pipeline.snapshot().running) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      await this.pipeline.tick({ flush: true });
      const s = this.pipeline.snapshot();
      if (s.ungroupedOperations === 0 || s.offline || s.lastError) return;
    }
  }

  /** Re-read the app blocklist after a config change. */
  applySettings() {
    this.coordinator.setSettings(recorderSettings());
  }

  async refreshPermissions(): Promise<PermissionsState> {
    try {
      this.permissions = await this.coordinator.refreshPermissions();
    } catch (err) {
      this.recorderError = `Recorder: ${errorMessage(err)}`;
    }
    return this.permissions;
  }

  /** Bridge-guided permission prompt (opens System Settings with a helper). */
  async requestPermission(kind: 'accessibility' | 'screen') {
    return this.coordinator.requestGuidedPermission(kind);
  }

  status(): ActivityStatus {
    const p = this.pipeline.snapshot();
    return {
      recording: this.recording,
      bridgePermissions: {
        accessibility: this.permissions.accessibility,
        screen: this.permissions.screen,
      },
      captionRetryQueue: this.retryQueue?.size() ?? 0,
      pipeline: {
        enabled: p.enabled,
        offline: p.offline,
        observations: p.observations,
        operations: p.operations,
        actions: p.actions,
        pendingCaptures: p.pendingCaptures,
        ungroupedOperations: p.ungroupedOperations,
        lastRunAt: p.lastRunAt ?? null,
      },
      lastError: this.recorderError ?? p.lastError ?? this.setupWarning,
    };
  }

  dispose() {
    this.backfill?.stop();
    this.pipeline.stop();
    this.native.dispose();
  }
}
