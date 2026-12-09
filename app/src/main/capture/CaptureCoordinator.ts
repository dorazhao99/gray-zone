import { EventEmitter } from 'node:events';
import PQueue from 'p-queue';
import { errorMessage } from './util';
import { truncate } from './util';
import { captureTargetKey, captureTriggers } from './util';
import { DEFAULT_RECORDER_SETTINGS } from './protocol';
import type {
  BridgeEvent,
  CaptureRecord,
  CaptureTrigger,
  GuidedPermissionResult,
  GuidedPermissionKind,
  OverlayTranscriptItem,
  PermissionsState,
  Rect,
  RecorderActivityEvent,
  RecorderSettings,
  RecorderStatus,
  RenderedAXTreeSnapshot,
  ScreenshotInfo,
  SnapshotResult,
  SnapshotTarget,
  TargetInfo,
  VisibleWindowInfo,
  WindowInventory,
} from './protocol';
import type {
  CaptureEnricher,
  CaptureEnrichmentAssignment,
  CaptureEnrichmentChunk,
} from '../enrichment/GeminiCaptureEnricher';
import { NativeProbe } from './native/NativeProbe';
import { CaptureStore } from './CaptureStore';
import { InputBurstAggregator } from './InputBurstAggregator';
import {
  PROTECTED_BUNDLE_ID_SET,
  isExcludedAppName,
  recordFilter,
} from './recordFilter';

type CaptureCoordinatorEvents = {
  capture: (record: CaptureRecord) => void;
  status: (status: RecorderStatus) => void;
  activity: (event: RecorderActivityEvent) => void;
};

export interface CaptureCoordinatorHooks {
  /** Captures whose live captioning failed (e.g. offline) — hand off for retry. */
  onEnrichmentFailed?: (records: CaptureRecord[]) => void;
  /** Recording stopped and all in-flight captions are flushed — safe to sync. */
  onStopped?: () => void;
}

export interface CaptureCoordinatorOptions {
  /** Captures per caption call. */
  enrichmentChunkSize?: number;
  /** Caption a partial chunk after this much quiet. */
  enrichmentIdleMs?: number;
}

type QueuedRecord = {
  trigger: CaptureTrigger;
  triggers?: CaptureTrigger[];
  screenshotNeeded: boolean;
};

type PendingCapture = {
  targetKey: string;
  record: QueuedRecord;
  timer?: NodeJS.Timeout;
};

type RenderedSnapshot = {
  snapshot?: SnapshotResult;
  renderedTree?: RenderedAXTreeSnapshot;
};

const CAPTURE_DEBOUNCE_MS = 1200;
const DEFAULT_ENRICHMENT_CHUNK_SIZE = 10;
const DEFAULT_ENRICHMENT_IDLE_MS = 5000;

export class CaptureCoordinator extends EventEmitter {
  private running = false;
  private stopping = false;
  private pendingCapture?: PendingCapture;
  private enrichmentBuffer: CaptureRecord[] = [];
  /**
   * Captures the live path owes a caption, from before the record is written
   * until its caption is, or it is handed to the retry queue. Claimed before the
   * write so the pipeline never reads a capture nobody is captioning yet.
   */
  private readonly captioning = new Map<string, CaptureRecord>();
  private enrichmentBufferPreviousTarget?: TargetInfo;
  private enrichmentFlushTimer?: NodeJS.Timeout;
  private readonly captureQueue = new PQueue({ concurrency: 1 });
  private readonly enrichmentQueue = new PQueue({ concurrency: 1 });
  private readonly enrichmentChunkSize: number;
  private readonly enrichmentIdleMs: number;
  private readonly inputBursts: InputBurstAggregator;
  private permissions: PermissionsState = {
    accessibility: false,
    screen: 'unknown',
  };
  private settings: RecorderSettings = DEFAULT_RECORDER_SETTINGS;

  constructor(
    private readonly native: NativeProbe,
    private readonly store: CaptureStore,
    settings?: RecorderSettings,
    private readonly enricher?: CaptureEnricher,
    private readonly hooks: CaptureCoordinatorHooks = {},
    options: CaptureCoordinatorOptions = {},
  ) {
    super();
    if (settings) this.settings = settings;
    this.enrichmentChunkSize =
      options.enrichmentChunkSize ?? DEFAULT_ENRICHMENT_CHUNK_SIZE;
    this.enrichmentIdleMs =
      options.enrichmentIdleMs ?? DEFAULT_ENRICHMENT_IDLE_MS;
    this.inputBursts = new InputBurstAggregator((record) =>
      this.stageCapture(record),
    );
    this.native.on('event', (event) => this.ingestNativeEvent(event));
    this.native.on('exit', () => this.handleNativeExit());
  }

  on(event: 'capture', listener: CaptureCoordinatorEvents['capture']): this;
  on(event: 'status', listener: CaptureCoordinatorEvents['status']): this;
  on(event: 'activity', listener: CaptureCoordinatorEvents['activity']): this;
  on(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }

  async refreshPermissions(): Promise<PermissionsState> {
    const nativePermissions = await this.native.permissions();
    this.permissions = { ...this.permissions, ...nativePermissions };
    this.emitStatus();
    return this.permissions;
  }

  async requestGuidedPermission(
    permissionKind: GuidedPermissionKind,
    targetPath?: string,
    sourceRect?: Rect,
  ): Promise<PermissionsState> {
    const result = await this.native.requestGuidedPermission(
      permissionKind,
      targetPath,
      sourceRect,
    );
    this.permissions = mergeGuidedPermissionResult(this.permissions, result);
    this.emitStatus();
    return this.permissions;
  }

  status(): RecorderStatus {
    return {
      running: this.running,
      permissions: this.permissions,
    };
  }

  setSettings(settings: RecorderSettings): void {
    this.settings = settings;
    this.inputBursts.clear();
    this.clearPendingCapture();
  }

  async start(): Promise<void> {
    if (this.running) return;
    const permissions = await this.refreshPermissions();
    const missing = missingRequiredPermissions(permissions);
    if (missing.length > 0) {
      throw new Error(
        `Missing required permissions: ${missing.join(', ')}. Run the guided permission flow first.`,
      );
    }
    await this.native.startEvents();
    this.stopping = false;
    this.running = true;
    this.emitStatus();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.stopping = true;
    this.inputBursts.flushAll();
    this.flushPendingCapture();
    await this.waitForQueueIdle();
    this.flushEnrichmentBuffer('stop');
    await this.waitForEnrichmentIdle();
    this.running = false;
    this.inputBursts.clear();
    this.clearPendingCapture();
    this.captureQueue.clear();
    await this.native.stopEvents().catch((error: Error) => {
      console.warn(`[capture] unable to stop native events: ${error.message}`);
    });
    this.stopping = false;
    this.emitStatus();
    // Live captions for buffered captures are now generated and written — trigger
    // a sync so the final state (incl. those captions) is uploaded promptly.
    this.hooks.onStopped?.();
  }

  async captureNow(): Promise<void> {
    if (!this.running) return;

    this.enqueue({
      trigger: {
        type: 'window.changed',
        timestamp: new Date().toISOString(),
      },
      screenshotNeeded: true,
    });
  }

  ingestNativeEvent(event: BridgeEvent): void {
    if (!this.running || this.stopping) return;
    if (isLifecycleEvent(event)) return;
    if (isSelfEvent(event)) return;

    const disposition = recordFilter(event, this.settings);
    if (disposition.action === 'suppress') {
      this.emit('activity', {
        type: 'suppressed',
        timestamp: event.timestamp,
        reason: disposition.reason,
      });
      void this.store
        .appendSuppressed(event, disposition.reason)
        .then(() => this.emitStatus());
      return;
    }

    this.emit('activity', {
      type: 'target',
      timestamp: event.timestamp,
      target: event.target,
    });
    this.inputBursts.ingest(event);
  }

  private handleNativeExit(): void {
    this.running = false;
    this.stopping = false;
    this.inputBursts.clear();
    this.clearPendingCapture();
    this.captureQueue.clear();
    this.clearEnrichmentState();
    this.emitStatus();
  }

  private stageCapture(record: QueuedRecord): void {
    if (!this.running) return;

    const queuedRecord = normalizeQueuedRecord(record);
    this.emitTranscriptActivity(queuedRecord);
    const targetKey = captureTargetKey(triggerTarget(queuedRecord.trigger));
    if (this.pendingCapture && this.pendingCapture.targetKey !== targetKey) {
      this.flushPendingCapture();
    }

    if (!this.pendingCapture) {
      this.pendingCapture = { targetKey, record: queuedRecord };
      this.schedulePendingCapture();
      return;
    }

    this.pendingCapture.record = mergeCaptureRecord(
      this.pendingCapture.record,
      queuedRecord,
    );
    this.schedulePendingCapture();
  }

  private schedulePendingCapture(): void {
    if (!this.pendingCapture) return;
    if (this.pendingCapture.timer) clearTimeout(this.pendingCapture.timer);
    this.pendingCapture.timer = setTimeout(
      () => this.flushPendingCapture(),
      CAPTURE_DEBOUNCE_MS,
    );
  }

  private flushPendingCapture(): void {
    if (!this.pendingCapture) return;

    const record = this.pendingCapture.record;
    if (this.pendingCapture.timer) clearTimeout(this.pendingCapture.timer);
    this.pendingCapture = undefined;
    this.enqueue(record);
  }

  private emitTranscriptActivity(record: QueuedRecord): void {
    for (const trigger of captureTriggers(record)) {
      const item = overlayTranscriptItem(trigger);
      if (!item) continue;
      this.emit('activity', {
        type: 'transcript',
        timestamp: item.timestamp,
        item,
      });
    }
  }

  private clearPendingCapture(): void {
    if (this.pendingCapture?.timer) clearTimeout(this.pendingCapture.timer);
    this.pendingCapture = undefined;
  }

  private enqueue(record: QueuedRecord): void {
    void this.captureQueue
      .add(() => this.captureOne(record))
      .catch((error) => {
        console.warn(
          `[capture] unable to process capture: ${errorMessage(error)}`,
        );
      });
  }

  private async captureOne(next: QueuedRecord): Promise<void> {
    const startedAt = new Date().toISOString();
    const id = startedAt.replace(/[:.]/g, '-');
    const errors: string[] = [];
    const triggers = captureTriggers(next);
    const primaryTrigger = next.trigger;
    const snapshotTrigger = triggers[triggers.length - 1] ?? primaryTrigger;

    const eventTarget = triggerTarget(snapshotTrigger);
    const targetHint = eventTarget
      ? {
          bundleId: eventTarget.bundleId,
          pid: eventTarget.pid,
          windowId: eventTarget.windowId,
        }
      : undefined;

    const [skyshot, windowContext] = await Promise.all([
      this.captureSkyshot(
        id,
        next.screenshotNeeded,
        targetHint,
        eventTarget,
        errors,
      ),
      this.captureWindowContext(errors),
    ]);

    const record: CaptureRecord = {
      id,
      trigger: primaryTrigger,
      triggers: triggers.length > 1 ? triggers : undefined,
      target: skyshot.target,
      screenshot: skyshot.screenshot,
      windowContext,
      renderedTree: skyshot.renderedTree,
      warnings: skyshot.snapshot?.warnings,
      errors: errors.length > 0 ? errors : undefined,
      startedAt,
      completedAt: new Date().toISOString(),
    };

    if (this.enricher) this.captioning.set(id, record);
    let storedRecord: CaptureRecord;
    try {
      storedRecord = await this.store.appendCapture(record);
    } catch (error) {
      this.captioning.delete(id);
      throw error;
    }
    this.emit('capture', storedRecord);
    this.emitStatus();
    this.enqueueEnrichment(storedRecord);
  }

  /** True while the live path is still working on this capture's caption. */
  captionPending(captureId: string): boolean {
    return this.captioning.has(captureId);
  }

  private enqueueEnrichment(record: CaptureRecord): void {
    if (!this.enricher) return;

    const recordTargetKey = captureTargetKey(record.target);
    const currentTargetKey =
      this.enrichmentBuffer.length > 0
        ? captureTargetKey(
            this.enrichmentBuffer[this.enrichmentBuffer.length - 1].target,
          )
        : undefined;
    if (
      this.enrichmentBuffer.length > 0 &&
      currentTargetKey !== undefined &&
      currentTargetKey !== recordTargetKey &&
      currentTargetKey !== 'unknown' &&
      recordTargetKey !== 'unknown'
    ) {
      this.flushEnrichmentBuffer('target-change');
    }

    this.enrichmentBuffer.push(record);
    if (this.enrichmentBuffer.length >= this.enrichmentChunkSize) {
      this.flushEnrichmentBuffer('chunk-size');
      return;
    }

    this.scheduleEnrichmentFlush();
  }

  private enqueueEnrichmentChunk(chunk: CaptureEnrichmentChunk): void {
    void this.enrichmentQueue
      .add(() => this.enrichChunk(chunk))
      .catch((error) => {
        console.warn(
          `[enrichment] unable to process chunk ${chunkLabel(chunk)}: ${errorMessage(error)}`,
        );
      });
  }

  private async enrichChunk(chunk: CaptureEnrichmentChunk): Promise<void> {
    if (!this.enricher) return;

    let assignments: CaptureEnrichmentAssignment[];
    try {
      assignments = await this.enricher.enrichChunk(chunk);
    } catch (error) {
      console.warn(
        `[enrichment] unexpected failure for chunk ${chunkLabel(chunk)}: ${errorMessage(error)}`,
      );
      this.handOff(chunk.records);
      return;
    }

    const failedRecords: CaptureRecord[] = [];
    for (const assignment of assignments) {
      try {
        const enrichedRecord = await this.store.writeEnrichment(
          assignment.record,
          assignment.enrichment,
        );
        this.emit('capture', enrichedRecord);
        if (assignment.enrichment.status === 'failed')
          failedRecords.push(enrichedRecord);
        else this.captioning.delete(assignment.record.id);
      } catch (error) {
        console.warn(
          `[enrichment] unable to write enrichment for capture ${assignment.record.id}: ${errorMessage(error)}`,
        );
        failedRecords.push(assignment.record);
      }
    }

    // Hand failed captions to the retry queue without blocking the live path.
    this.handOff(failedRecords);
  }

  /** Passes captures the live path could not caption to the retry queue, which holds them from here. */
  private handOff(records: CaptureRecord[]): void {
    if (records.length > 0) this.hooks.onEnrichmentFailed?.(records);
    for (const record of records) this.captioning.delete(record.id);
  }

  private scheduleEnrichmentFlush(): void {
    if (!this.enricher || this.enrichmentBuffer.length === 0) return;
    if (this.enrichmentFlushTimer) clearTimeout(this.enrichmentFlushTimer);
    this.enrichmentFlushTimer = setTimeout(
      () => this.flushEnrichmentBuffer('idle'),
      this.enrichmentIdleMs,
    );
  }

  private flushEnrichmentBuffer(reason: string): void {
    if (this.enrichmentFlushTimer) {
      clearTimeout(this.enrichmentFlushTimer);
      this.enrichmentFlushTimer = undefined;
    }
    if (!this.enricher || this.enrichmentBuffer.length === 0) return;

    const records = this.enrichmentBuffer;
    const previousTarget = this.enrichmentBufferPreviousTarget;
    this.enrichmentBuffer = [];
    this.enrichmentBufferPreviousTarget = records[records.length - 1]?.target;
    this.enqueueEnrichmentChunk({ records, previousTarget, reason });
  }

  private clearEnrichmentState(): void {
    if (this.enrichmentFlushTimer) clearTimeout(this.enrichmentFlushTimer);
    this.enrichmentFlushTimer = undefined;
    this.enrichmentBuffer = [];
    this.enrichmentBufferPreviousTarget = undefined;
    this.enrichmentQueue.clear();
    // Dropped mid-caption: the retry queue finishes them.
    this.handOff([...this.captioning.values()]);
  }

  private async captureSkyshot(
    id: string,
    screenshotNeeded: boolean,
    targetHint: SnapshotTarget | undefined,
    eventTarget: TargetInfo | undefined,
    errors: string[],
  ): Promise<{
    target: TargetInfo;
    snapshot?: SnapshotResult;
    screenshot?: ScreenshotInfo;
    renderedTree?: RenderedAXTreeSnapshot;
  }> {
    const renderedSnapshot = await this.captureFreshAXTree(targetHint, errors);
    const snapshot = renderedSnapshot.snapshot;
    const target = snapshot?.target ?? eventTarget ?? {};
    let screenshot: ScreenshotInfo | undefined;

    if (screenshotNeeded) {
      screenshot = await this.captureNativeWindowPng(id, target, errors);
    }

    return {
      target,
      snapshot,
      screenshot,
      renderedTree: renderedSnapshot.renderedTree,
    };
  }

  private async captureFreshAXTree(
    targetHint: SnapshotTarget | undefined,
    errors: string[],
  ): Promise<RenderedSnapshot> {
    const snapshot = await this.native
      .snapshot(32, 12000, targetHint)
      .catch((error: Error) => {
        errors.push(`AX snapshot failed: ${error.message}`);
        return undefined;
      });
    const renderedTree = snapshot?.renderedTree;
    if (snapshot?.axTree && !renderedTree) {
      errors.push('AX snapshot missing native rendered tree');
    }
    return { snapshot, renderedTree };
  }

  private async captureNativeWindowPng(
    id: string,
    target: TargetInfo,
    errors: string[],
  ): Promise<ScreenshotInfo | undefined> {
    const nativeCapture = await this.native
      .captureWindowPng(snapshotTarget(target))
      .catch((error: Error) => {
        errors.push(`Native screenshot failed: ${error.message}`);
        return undefined;
      });
    if (!nativeCapture) return undefined;

    return this.store
      .writeScreenshot(id, nativeCapture)
      .catch((error: Error) => {
        errors.push(`Screenshot write failed: ${error.message}`);
        return undefined;
      });
  }

  private async captureWindowContext(
    errors: string[],
  ): Promise<WindowInventory | undefined> {
    const inventory = await this.native
      .windowInventory()
      .catch((error: Error) => {
        errors.push(`Window inventory failed: ${error.message}`);
        return undefined;
      });
    if (!inventory) return undefined;
    return filterWindowInventory(inventory, this.settings);
  }

  private async waitForQueueIdle(): Promise<void> {
    await this.captureQueue.onIdle();
  }

  private async waitForEnrichmentIdle(): Promise<void> {
    await this.enrichmentQueue.onIdle();
  }

  private emitStatus(): void {
    this.emit('status', this.status());
  }
}

function missingRequiredPermissions(permissions: PermissionsState): string[] {
  const missing: string[] = [];
  if (!permissions.accessibility) missing.push('Accessibility');
  if (permissions.screen !== 'granted') missing.push('Screen Recording');
  return missing;
}

function overlayTranscriptItem(
  trigger: CaptureTrigger,
): OverlayTranscriptItem | undefined {
  if (trigger.type !== 'input.burst') return undefined;

  const label = overlayLabelForBurst(trigger.burst);
  if (!label) return undefined;

  return {
    id: trigger.burst.id,
    category: trigger.burst.category,
    label,
    timestamp: trigger.timestamp,
    target: trigger.burst.target,
  };
}

function overlayLabelForBurst(
  burst: Extract<CaptureTrigger, { type: 'input.burst' }>['burst'],
): string | undefined {
  switch (burst.category) {
    case 'text':
      return burst.text ? `Typed ${quoteOverlayText(burst.text)}` : undefined;
    case 'submit':
      return `Submitted with ${burst.shortcut ?? 'enter'}`;
    case 'shortcut':
      return `Pressed ${burst.shortcut ?? burst.keyCodes?.join('+') ?? 'shortcut'}`;
    case 'click':
      if (burst.eventTypes.includes('mouse.context_menu'))
        return 'Right-clicked';
      return burst.clickCount && burst.clickCount > 1
        ? 'Double-clicked'
        : 'Clicked';
    case 'drag':
      return burst.drag?.distance
        ? `Dragged ${burst.drag.distance} px`
        : 'Dragged';
    case 'scroll':
      return 'Scrolled';
    case 'window':
      return burst.target?.appName
        ? `Switched to ${burst.target.appName}`
        : 'Switched windows';
  }
}

function quoteOverlayText(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return JSON.stringify(truncate(normalized, 96));
}

function mergeGuidedPermissionResult(
  current: PermissionsState,
  result: GuidedPermissionResult,
): PermissionsState {
  return {
    ...current,
    accessibility: result.accessibility ?? current.accessibility,
    screen: result.screen ?? current.screen,
  };
}

function snapshotTarget(target: TargetInfo): SnapshotTarget {
  return {
    bundleId: target.bundleId,
    pid: target.pid,
    windowId: target.windowId,
  };
}

function triggerTarget(trigger: CaptureTrigger): TargetInfo | undefined {
  return trigger.target;
}

function mergeCaptureRecord(
  current: QueuedRecord,
  next: QueuedRecord,
): QueuedRecord {
  const triggers = mergeCaptureTriggers(
    captureTriggers(current),
    captureTriggers(next),
  );
  const screenshotNeeded = current.screenshotNeeded || next.screenshotNeeded;
  return {
    trigger: primaryCaptureTrigger(triggers),
    triggers: triggers.length > 1 ? triggers : undefined,
    screenshotNeeded,
  };
}

function normalizeQueuedRecord(record: QueuedRecord): QueuedRecord {
  const triggers = captureTriggers(record);
  return {
    ...record,
    trigger: primaryCaptureTrigger(triggers),
    triggers: triggers.length > 1 ? triggers : undefined,
  };
}

function mergeCaptureTriggers(
  current: CaptureTrigger[],
  next: CaptureTrigger[],
): CaptureTrigger[] {
  return [...current, ...next];
}

function primaryCaptureTrigger(triggers: CaptureTrigger[]): CaptureTrigger {
  return (
    triggers.find((trigger) => !isLowSignalTrigger(trigger)) ?? triggers[0]
  );
}

function isLowSignalTrigger(trigger: CaptureTrigger): boolean {
  if (trigger.type === 'window.changed') return true;
  return trigger.type === 'input.burst' && trigger.burst.category === 'window';
}

function isLifecycleEvent(event: BridgeEvent): boolean {
  return event.type === 'bridge.started' || event.type === 'bridge.stopped';
}

/** Gray Zone's own dashboard and overlay windows are never recorded. */
function isSelfEvent(event: BridgeEvent): boolean {
  return event.target?.pid === process.pid;
}

function filterWindowInventory(
  inventory: WindowInventory,
  settings: RecorderSettings,
): WindowInventory {
  const windows = inventory.windows
    .filter((window) => shouldKeepWindow(window, settings))
    .map((window, zOrder) => ({ ...window, zOrder }));
  return {
    ...inventory,
    windows,
    totalWindowCount: windows.length,
  };
}

function shouldKeepWindow(
  window: VisibleWindowInfo,
  settings: RecorderSettings,
): boolean {
  if (window.pid === process.pid) return false;
  const bundleId = window.bundleId?.toLowerCase();
  if (bundleId && PROTECTED_BUNDLE_ID_SET.has(bundleId)) return false;
  if (isExcludedAppName(window.appName, settings)) return false;

  const includedBundleIds = new Set(
    settings.appRecording.includedBundleIds.map((entry) => entry.toLowerCase()),
  );
  const excludedBundleIds = new Set(
    settings.appRecording.excludedBundleIds.map((entry) => entry.toLowerCase()),
  );

  if (settings.appRecording.mode === 'only-included') {
    return bundleId !== undefined && includedBundleIds.has(bundleId);
  }

  return bundleId === undefined || !excludedBundleIds.has(bundleId);
}

function chunkLabel(chunk: CaptureEnrichmentChunk): string {
  if (chunk.records.length === 0) return 'empty';
  const first = chunk.records[0].id;
  const last = chunk.records[chunk.records.length - 1].id;
  return first === last ? first : `${first}..${last}`;
}
