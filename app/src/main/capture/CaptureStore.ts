// Where captures go: artifacts (screenshot, rendered AX tree) on disk under
// dataDir/captures/<id>/, everything else in SQLite. Stands in for reflection's
// SessionStore with the same method shapes, so the coordinator and the caption
// retry queue are ported unchanged.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as activity from '../db/activity';
import type {
  BridgeEvent,
  CaptureEnrichment,
  CaptureRecord,
  NativeScreenshotCapture,
  ScreenshotInfo,
} from './protocol';

export class CaptureStore {
  constructor(private readonly capturesRoot: string) {}

  private async dir(captureId: string): Promise<string> {
    const d = path.join(this.capturesRoot, captureId);
    await mkdir(d, { recursive: true });
    return d;
  }

  async writeScreenshot(
    captureId: string,
    capture: NativeScreenshotCapture,
  ): Promise<ScreenshotInfo> {
    const file = path.join(await this.dir(captureId), 'screenshot.png');
    const png = Buffer.from(capture.pngBase64, 'base64');
    await writeFile(file, png);
    const { pngBase64: _png, ...metadata } = capture;
    return {
      ...metadata,
      path: file,
      sha256: createHash('sha256').update(png).digest('hex'),
    };
  }

  async appendCapture(record: CaptureRecord): Promise<CaptureRecord> {
    let treePath: string | null = null;
    if (record.renderedTree) {
      treePath = path.join(await this.dir(record.id), 'rendered-tree.json');
      await writeFile(treePath, JSON.stringify(record.renderedTree));
    }
    activity.insertCapture(record, treePath);
    // Callers keep the slim record (no tree) in memory, as reflection did.
    const { renderedTree: _tree, axTree: _ax, ...slim } = record;
    return slim;
  }

  async writeEnrichment(
    record: CaptureRecord,
    enrichment: CaptureEnrichment,
  ): Promise<CaptureRecord> {
    activity.updateCaptureEnrichment(record.id, enrichment);
    return { ...record, enrichment };
  }

  async appendSuppressed(event: BridgeEvent, reason: string): Promise<void> {
    activity.insertSuppressedEvent(reason, event.type);
  }

  /** Captures the live captioner is no longer working on but have no caption. */
  needingEnrichment(missingBefore: string): CaptureRecord[] {
    return activity
      .capturesNeedingEnrichment(missingBefore)
      .map((j) => JSON.parse(j) as CaptureRecord);
  }
}
