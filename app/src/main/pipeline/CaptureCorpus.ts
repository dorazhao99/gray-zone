/**
 * Reading captures for the pipeline, from SQLite (reflection read them off
 * disk). Capture ids are ISO timestamps with every separator replaced by `-`,
 * so an id is both the key and the sort order, and remembering the last id
 * processed is all the cursor the pipeline needs.
 */
import { existsSync, readFileSync } from 'node:fs';
import * as activity from '../db/activity';
import type {
  CaptureEnrichment,
  CaptureRecord,
  RenderedAXTreeSnapshot,
  SemanticUiTreeNode,
} from '../capture/protocol';
import type { PipelineCapture } from './observations';

/** ISO-8601 with every separator replaced by `-`. Anything else is not a capture. */
export const CAPTURE_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

/** `2026-08-18T03-31-24-057Z` -> unix seconds, or undefined if it is not an id. */
export function captureIdToSeconds(id: string): number | undefined {
  if (!CAPTURE_ID.test(id)) return undefined;
  const iso = `${id.slice(0, 13)}:${id.slice(14, 16)}:${id.slice(17, 19)}.${id.slice(20, 23)}Z`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed / 1000 : undefined;
}

export class CaptureCorpus {
  /** Capture ids in chronological order, strictly after `afterId` when given. */
  async ids(afterId?: string): Promise<string[]> {
    return activity.captureIdsAfter(afterId);
  }

  async load(captureId: string): Promise<PipelineCapture | undefined> {
    const row = activity.getCapture(captureId);
    if (!row) return undefined;
    const record = JSON.parse(row.record_json) as CaptureRecord;

    const ts =
      (record.startedAt ? Date.parse(record.startedAt) / 1000 : undefined) ??
      captureIdToSeconds(captureId);
    if (ts === undefined || !Number.isFinite(ts)) return undefined;

    const target = record.target ?? {};
    const trigger = record.trigger as
      | { burst?: Record<string, unknown>; target?: typeof target }
      | undefined;
    const burst = trigger?.burst ?? {};
    // `window` bursts carry the title on the burst target, not on record.target.
    const burstTarget =
      (burst.target as typeof target | undefined) ?? trigger?.target ?? {};
    const { target: _dropped, ...burstFields } = burst;

    const enrichment = row.enrichment_json
      ? (JSON.parse(row.enrichment_json) as CaptureEnrichment)
      : undefined;
    const rendered = readTree(row.tree_path);
    const tree = enrichment?.semanticTreeUpdate?.tree;

    return {
      id: record.id || captureId,
      ts,
      app: target.appName ?? burstTarget.appName ?? '',
      bundleId: target.bundleId ?? burstTarget.bundleId ?? '',
      windowTitle: target.windowTitle ?? burstTarget.windowTitle ?? '',
      burst: burstFields,
      actions: (enrichment?.actions ?? [])
        .map((action) => (action.caption ?? '').trim())
        .filter(Boolean),
      denseCaption: (enrichment?.denseCaption ?? '').trim(),
      enrichmentStatus: enrichment?.status ?? 'missing',
      semanticTree: Array.isArray(tree) ? (tree as SemanticUiTreeNode[]) : [],
      treeLines: (rendered?.lines ?? []).map((line) => String(line)),
      hasScreenshot: Boolean(
        row.screenshot_path && existsSync(row.screenshot_path),
      ),
      screenshotPath: row.screenshot_path ?? undefined,
    };
  }
}

function readTree(
  path: string | null,
): Partial<RenderedAXTreeSnapshot> | undefined {
  if (!path) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RenderedAXTreeSnapshot;
  } catch {
    return undefined;
  }
}
