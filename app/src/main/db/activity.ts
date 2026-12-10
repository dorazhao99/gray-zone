// SQL for the activity pipeline: captures -> captions -> observation windows
// -> operations -> actions. Kept apart from repo.ts (the intervention log).
import type { CaptureEnrichment, CaptureRecord } from '../capture/protocol';
import { getDb, now } from './index';

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

// ---------- captures ----------

export interface CaptureRow {
  id: string;
  ts: string;
  app: string | null;
  bundle_id: string | null;
  window_title: string | null;
  trigger_kind: string | null;
  screenshot_path: string | null;
  tree_path: string | null;
  record_json: string;
  enrichment_status: string | null;
  enrichment_json: string | null;
  enriched_at: string | null;
}

export function insertCapture(
  record: CaptureRecord,
  treePath: string | null,
): void {
  const trigger = record.trigger;
  const triggerKind =
    trigger.type === 'input.burst' ? trigger.burst.category : trigger.type;
  // The rendered tree lives on disk; the AX tree is never kept.
  const { renderedTree: _tree, axTree: _ax, enrichment, ...rest } = record;
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO captures
         (id, ts, app, bundle_id, window_title, trigger_kind, screenshot_path, tree_path,
          record_json, enrichment_status, enrichment_json, enriched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.startedAt,
      record.target.appName ?? null,
      record.target.bundleId ?? null,
      record.target.windowTitle ?? null,
      triggerKind,
      record.screenshot?.path ?? null,
      treePath,
      JSON.stringify(rest),
      enrichment?.status ?? null,
      json(enrichment),
      enrichment ? enrichment.generatedAt : null,
    );
}

export function updateCaptureEnrichment(
  captureId: string,
  enrichment: CaptureEnrichment,
): void {
  getDb()
    .prepare(
      `UPDATE captures SET enrichment_status = ?, enrichment_json = ?, enriched_at = ? WHERE id = ?`,
    )
    .run(enrichment.status, JSON.stringify(enrichment), now(), captureId);
}

export function getCapture(id: string): CaptureRow | undefined {
  return getDb().prepare(`SELECT * FROM captures WHERE id = ?`).get(id) as
    | CaptureRow
    | undefined;
}

/** Captures at or after `sinceIso` (ISO-8601 UTC), oldest first. */
export function capturesSince(sinceIso: string): CaptureRow[] {
  return getDb()
    .prepare(`SELECT * FROM captures WHERE ts >= ? ORDER BY id`)
    .all(sinceIso) as CaptureRow[];
}

/** Capture ids in order, strictly after `afterId` when given. */
export function captureIdsAfter(afterId?: string): string[] {
  const rows = (
    afterId
      ? getDb()
          .prepare(`SELECT id FROM captures WHERE id > ? ORDER BY id`)
          .all(afterId)
      : getDb().prepare(`SELECT id FROM captures ORDER BY id`).all()
  ) as { id: string }[];
  return rows.map((r) => r.id);
}

/**
 * Captures whose caption failed, or is missing and was captured before
 * `missingBefore` (ISO) — i.e. the live captioner is no longer working on it.
 */
export function capturesNeedingEnrichment(missingBefore: string): string[] {
  const rows = getDb()
    .prepare(
      `SELECT record_json FROM captures
       WHERE enrichment_status = 'failed'
          OR (enrichment_status IS NULL AND ts < ?)
       ORDER BY id`,
    )
    .all(missingBefore) as { record_json: string }[];
  return rows.map((r) => r.record_json);
}

export function insertSuppressedEvent(reason: string, eventType: string) {
  getDb()
    .prepare(
      `INSERT INTO suppressed_events (ts, reason, event_type) VALUES (?, ?, ?)`,
    )
    .run(now(), reason, eventType);
}

// ---------- observation windows ----------

export function insertObservationWindow(w: {
  id: string;
  startTs?: string;
  endTs?: string;
  app?: string;
  windowTitle?: string;
  captureIds?: string[];
  summary?: string;
  transcription?: string;
  status: 'extracted' | 'gave_up';
}) {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO observation_windows
         (id, start_ts, end_ts, app, window_title, capture_ids, summary, transcription, status, extracted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      w.id,
      w.startTs ?? null,
      w.endTs ?? null,
      w.app ?? null,
      w.windowTitle ?? null,
      JSON.stringify(w.captureIds ?? []),
      w.summary ?? null,
      w.transcription ?? null,
      w.status,
      now(),
    );
}

export function observationWindowExists(id: string): boolean {
  return Boolean(
    getDb().prepare(`SELECT 1 FROM observation_windows WHERE id = ?`).get(id),
  );
}

export function countObservationWindows(): number {
  return (
    getDb().prepare(`SELECT COUNT(*) AS n FROM observation_windows`).get() as {
      n: number;
    }
  ).n;
}

// ---------- operations & actions ----------

export interface EntityRow {
  id: number;
  ts_start: string;
  ts_end: string | null;
  text: string;
  metadata_json: string | null;
}

const OP_COLUMNS = `id, ts AS ts_start, NULL AS ts_end, text, metadata_json`;

export function insertOperation(o: {
  observationWindowId: string;
  ts: string;
  text: string;
  metadata: Record<string, unknown>;
  model: string;
}): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO operations (observation_window_id, ts, text, metadata_json, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        o.observationWindowId,
        o.ts,
        o.text,
        JSON.stringify(o.metadata),
        o.model,
        now(),
      ).lastInsertRowid,
  );
}

/** Operations not yet part of any action, oldest first. */
export function ungroupedOperations(): EntityRow[] {
  return getDb()
    .prepare(
      `SELECT ${OP_COLUMNS} FROM operations WHERE action_id IS NULL ORDER BY ts, id`,
    )
    .all() as EntityRow[];
}

/** Operations at or after `sinceLocal` (naive local), oldest first. */
export function operationsSince(sinceLocal: string): EntityRow[] {
  return getDb()
    .prepare(
      `SELECT ${OP_COLUMNS} FROM operations WHERE ts >= ? ORDER BY ts, id`,
    )
    .all(sinceLocal) as EntityRow[];
}

/** Newest operations first. */
export function recentOperations(limit: number): EntityRow[] {
  return getDb()
    .prepare(
      `SELECT ${OP_COLUMNS} FROM operations ORDER BY ts DESC, id DESC LIMIT ?`,
    )
    .all(limit) as EntityRow[];
}

export function countOperations(ungroupedOnly = false): number {
  return (
    getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM operations${ungroupedOnly ? ' WHERE action_id IS NULL' : ''}`,
      )
      .get() as { n: number }
  ).n;
}

export function insertAction(a: {
  tsStart: string;
  tsEnd: string | null;
  text: string;
  metadata: Record<string, unknown>;
  operationIds: number[];
  model: string;
}): number {
  const db = getDb();
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO actions (ts_start, ts_end, text, metadata_json, model, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          a.tsStart,
          a.tsEnd,
          a.text,
          JSON.stringify(a.metadata),
          a.model,
          now(),
        ).lastInsertRowid,
    );
    const link = db.prepare(`UPDATE operations SET action_id = ? WHERE id = ?`);
    for (const opId of a.operationIds) link.run(id, opId);
    return id;
  })();
}

/** An observation window with its stage-1 operations, for the dwell trigger. */
export interface WindowOps {
  id: string;
  /** ISO-8601 UTC. */
  start_ts: string;
  end_ts: string;
  app: string | null;
  /** The window's operations, joined with "; ". */
  ops: string;
}

/** An observation window for the assist's context. */
export interface WindowRow {
  id: string;
  start_ts: string;
  end_ts: string;
  app: string | null;
  window_title: string | null;
  capture_ids: string;
  /** Operations joined with "\n", or null if stage 1 extracted none. */
  ops: string | null;
}

/** All observation windows ending at or after `sinceIso` (UTC), oldest first. */
export function observationWindowsSince(sinceIso: string): WindowRow[] {
  return getDb()
    .prepare(
      `SELECT w.id, w.start_ts, COALESCE(w.end_ts, w.start_ts) AS end_ts, w.app,
              w.window_title, w.capture_ids, group_concat(o.text, char(10)) AS ops
       FROM observation_windows w
       LEFT JOIN operations o ON o.observation_window_id = w.id
       WHERE w.start_ts IS NOT NULL AND COALESCE(w.end_ts, w.start_ts) >= ?
       GROUP BY w.id
       ORDER BY w.start_ts, w.id`,
    )
    .all(sinceIso) as WindowRow[];
}

/** Extracted windows (with operations) ending at or after `sinceIso` (UTC), oldest first. */
export function windowsWithOpsSince(sinceIso: string): WindowOps[] {
  return getDb()
    .prepare(
      `SELECT w.id, w.start_ts, COALESCE(w.end_ts, w.start_ts) AS end_ts, w.app,
              group_concat(o.text, '; ') AS ops
       FROM observation_windows w
       JOIN operations o ON o.observation_window_id = w.id
       WHERE w.start_ts IS NOT NULL AND COALESCE(w.end_ts, w.start_ts) >= ?
       GROUP BY w.id
       ORDER BY w.start_ts, w.id`,
    )
    .all(sinceIso) as WindowOps[];
}

/** Cached embeddings for these windows under `model`. */
export function getWindowEmbeddings(
  ids: string[],
  model: string,
): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>();
  if (!ids.length) return out;
  const rows = getDb()
    .prepare(
      `SELECT window_id, vector FROM window_embeddings
       WHERE model = ? AND window_id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(model, ...ids) as { window_id: string; vector: Buffer }[];
  for (const r of rows) {
    // Copy: the Buffer may be a view into a shared pool.
    const bytes = new Uint8Array(r.vector);
    out.set(r.window_id, new Float32Array(bytes.buffer));
  }
  return out;
}

export function insertWindowEmbedding(
  windowId: string,
  model: string,
  vector: Float32Array,
): void {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO window_embeddings (window_id, model, dim, vector, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      windowId,
      model,
      vector.length,
      Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
      now(),
    );
}

/** Newest actions first. */
export function recentActions(limit: number): EntityRow[] {
  return getDb()
    .prepare(
      `SELECT id, ts_start, ts_end, text, metadata_json FROM actions
       ORDER BY ts_start DESC, id DESC LIMIT ?`,
    )
    .all(limit) as EntityRow[];
}

export function countActions(): number {
  return (
    getDb().prepare(`SELECT COUNT(*) AS n FROM actions`).get() as { n: number }
  ).n;
}

export function insertActionRelation(
  sourceId: number,
  targetId: number,
  relationType: string,
  subtype: string,
) {
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO action_relations (source_id, target_id, relation_type, relation_subtype)
       VALUES (?, ?, ?, ?)`,
    )
    .run(sourceId, targetId, relationType, subtype);
}

// ---------- pipeline state ----------

export function getPipelineState(key: string): string | undefined {
  const row = getDb()
    .prepare(`SELECT value FROM pipeline_state WHERE key = ?`)
    .get(key) as { value: string } | undefined;
  return row?.value ?? undefined;
}

export function setPipelineState(key: string, value: string) {
  getDb()
    .prepare(
      `INSERT INTO pipeline_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value);
}

// ---------- end-of-day synthesis ----------

/** Local days (YYYY-MM-DD) that still have actions not routed to a project. */
export function unsynthesizedDays(): string[] {
  return (
    getDb()
      .prepare(
        `SELECT DISTINCT substr(ts_start, 1, 10) AS day FROM actions WHERE project IS NULL ORDER BY day`,
      )
      .all() as { day: string }[]
  ).map((r) => r.day);
}

export function unsynthesizedActions(day: string): EntityRow[] {
  return getDb()
    .prepare(
      `SELECT id, ts_start, ts_end, text, metadata_json FROM actions
       WHERE project IS NULL AND substr(ts_start, 1, 10) = ?
       ORDER BY ts_start, id`,
    )
    .all(day) as EntityRow[];
}

/** Operation texts per action id. */
export function operationsByAction(actionIds: number[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  if (!actionIds.length) return out;
  const rows = getDb()
    .prepare(
      `SELECT action_id, text FROM operations
       WHERE action_id IN (SELECT value FROM json_each(?)) ORDER BY ts, id`,
    )
    .all(JSON.stringify(actionIds)) as { action_id: number; text: string }[];
  for (const r of rows) {
    const list = out.get(r.action_id) ?? [];
    list.push(r.text);
    out.set(r.action_id, list);
  }
  return out;
}

export function setActionsProject(actionIds: number[], project: string) {
  const stmt = getDb().prepare(`UPDATE actions SET project = ? WHERE id = ?`);
  getDb().transaction(() => {
    for (const id of actionIds) stmt.run(project, id);
  })();
}

export function insertSynthesis(s: {
  day: string;
  trigger: 'scheduled' | 'catch_up' | 'manual';
  actionIds: number[];
  output: unknown;
  filesWritten: string[];
  model: string | null;
  promptVersion: string | null;
  usage: unknown;
}): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO syntheses (day, ts, trigger, action_ids, output_json, files_written, model, prompt_version, usage_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.day,
        now(),
        s.trigger,
        JSON.stringify(s.actionIds),
        json(s.output),
        JSON.stringify(s.filesWritten),
        s.model,
        s.promptVersion,
        json(s.usage),
      ).lastInsertRowid,
  );
}

/** Whether the scheduled (end-of-day) synthesis already ran for `day`. */
export function scheduledSynthesisRan(day: string): boolean {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 FROM syntheses WHERE day = ? AND trigger = 'scheduled' LIMIT 1`,
      )
      .get(day),
  );
}
