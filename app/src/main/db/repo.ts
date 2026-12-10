// Thin insert/query helpers. Keep SQL here so the pipeline modules stay readable.
import type {
  Capability,
  DecisionKind,
  ExecutionStatus,
  ExecutorKind,
  Objective,
  ObjectiveStatus,
  Proposal,
  TimelineEntry,
} from '../../shared/types';
import { getDb, now } from './index';

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

// ---------- history ----------

export function insertHistoryItem(i: {
  source: string;
  ts: string;
  imagePath?: string;
  app?: string;
  windowTitle?: string;
  text?: string;
}): number | null {
  const r = getDb()
    .prepare(
      `INSERT OR IGNORE INTO history_items (source, ts, image_path, app, window_title, text)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      i.source,
      i.ts,
      i.imagePath ?? null,
      i.app ?? null,
      i.windowTitle ?? null,
      i.text ?? null,
    );
  return r.changes ? Number(r.lastInsertRowid) : null;
}

export interface HistoryRow {
  id: number;
  source: string;
  ts: string;
  image_path: string | null;
  app: string | null;
  window_title: string | null;
  text: string | null;
}

/** History items not yet covered by any episode, oldest first. */
export function unepisodedHistoryItems(): HistoryRow[] {
  return getDb()
    .prepare(
      `SELECT h.* FROM history_items h
       WHERE NOT EXISTS (
         SELECT 1 FROM episodes e, json_each(e.source_item_ids) j WHERE j.value = h.id
       )
       ORDER BY h.ts`,
    )
    .all() as HistoryRow[];
}

export function insertEpisode(e: {
  startTs: string;
  endTs: string;
  summary: string;
  activities: unknown;
  sourceItemIds: number[];
  model: string;
  promptVersion: string;
}): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO episodes (start_ts, end_ts, summary, activities_json, source_item_ids, model, prompt_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.startTs,
        e.endTs,
        e.summary,
        json(e.activities),
        json(e.sourceItemIds),
        e.model,
        e.promptVersion,
        now(),
      ).lastInsertRowid,
  );
}

export interface EpisodeRow {
  id: number;
  start_ts: string;
  end_ts: string;
  summary: string;
  activities_json: string | null;
}

export function listEpisodes(): EpisodeRow[] {
  return getDb()
    .prepare(
      `SELECT id, start_ts, end_ts, summary, activities_json FROM episodes ORDER BY start_ts`,
    )
    .all() as EpisodeRow[];
}

// ---------- objectives ----------
// Rows mirror the objectives.md files (projects/sync.ts upserts them); the
// numeric ids are what detections and proposals reference.

interface ObjectiveRow {
  id: number;
  title: string;
  description: string;
  status: ObjectiveStatus;
  user_edited_text: string | null;
  rank: number | null;
  confidence: number | null;
  evidence_episode_ids: string;
  learned_at: string;
  elicited_at: string | null;
  project: string | null;
  context: string | null;
  expires_at: string | null;
}

const toObjective = (r: ObjectiveRow): Objective => ({
  id: r.id,
  title: r.title,
  description: r.description,
  status: r.status,
  userEditedText: r.user_edited_text,
  rank: r.rank,
  confidence: r.confidence,
  evidenceEpisodeIds: JSON.parse(r.evidence_episode_ids),
  learnedAt: r.learned_at,
  elicitedAt: r.elicited_at,
  project: r.project,
  context: r.context,
  expiresAt: r.expires_at,
});

export function insertObjective(o: {
  title: string;
  description: string;
  project: string;
  context?: string | null;
  expiresAt?: string | null;
  rank?: number;
  confidence?: number;
  evidenceEpisodeIds?: number[];
  source?: 'learned' | 'user_added';
  status?: ObjectiveStatus;
  model?: string;
  promptVersion?: string;
}): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO objectives (title, description, status, rank, confidence, evidence_episode_ids, source, model,
                                 prompt_version, learned_at, project, context, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        o.title,
        o.description,
        o.status ?? 'candidate',
        o.rank ?? null,
        o.confidence ?? null,
        json(o.evidenceEpisodeIds ?? []),
        o.source ?? 'learned',
        o.model ?? null,
        o.promptVersion ?? null,
        now(),
        o.project,
        o.context ?? null,
        o.expiresAt ?? null,
      ).lastInsertRowid,
  );
}

/** All objectives of one project (including rejected = removed from file). */
export function listProjectObjectives(project: string): Objective[] {
  return (
    getDb()
      .prepare(`SELECT * FROM objectives WHERE project = ? ORDER BY id`)
      .all(project) as ObjectiveRow[]
  ).map(toObjective);
}

export function getObjective(id: number): Objective | undefined {
  const r = getDb().prepare(`SELECT * FROM objectives WHERE id = ?`).get(id) as
    ObjectiveRow | undefined;
  return r && toObjective(r);
}

/**
 * Objectives the live loop works toward: active, not expired, defined in a
 * project file; ordered by project then the file's heading order.
 */
export function listActiveObjectives(today: string): Objective[] {
  return (
    getDb()
      .prepare(
        `SELECT * FROM objectives
         WHERE status = 'active' AND project IS NOT NULL
           AND (expires_at IS NULL OR expires_at >= ?)
         ORDER BY project, rank IS NULL, rank, id`,
      )
      .all(today) as ObjectiveRow[]
  ).map(toObjective);
}

/** Objectives from before projects existed (no project, not rejected). */
export function legacyObjectives(): Objective[] {
  return (
    getDb()
      .prepare(
        `SELECT * FROM objectives WHERE project IS NULL AND status != 'rejected' ORDER BY rank IS NULL, rank, id`,
      )
      .all() as ObjectiveRow[]
  ).map(toObjective);
}

export function updateObjective(
  id: number,
  patch: {
    status?: ObjectiveStatus;
    description?: string;
    context?: string | null;
    expiresAt?: string | null;
    rank?: number;
    project?: string;
  },
) {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    vals.push(v);
  };
  if (patch.status !== undefined) set('status', patch.status);
  if (patch.description !== undefined) set('description', patch.description);
  if (patch.context !== undefined) set('context', patch.context);
  if (patch.expiresAt !== undefined) set('expires_at', patch.expiresAt);
  if (patch.rank !== undefined) set('rank', patch.rank);
  if (patch.project !== undefined) set('project', patch.project);
  if (!sets.length) return;
  set('elicited_at', now());
  getDb()
    .prepare(`UPDATE objectives SET ${sets.join(', ')} WHERE id = ?`)
    .run(...vals, id);
}

export function projectsWithLiveObjectives(): string[] {
  return (
    getDb()
      .prepare(
        `SELECT DISTINCT project FROM objectives WHERE project IS NOT NULL AND status != 'rejected'`,
      )
      .all() as { project: string }[]
  ).map((r) => r.project);
}

/** Keep DB references pointing at a renamed project folder. */
export function renameProjectRefs(from: string, to: string) {
  const db = getDb();
  db.prepare(`UPDATE objectives SET project = ? WHERE project = ?`).run(
    to,
    from,
  );
  db.prepare(`UPDATE actions SET project = ? WHERE project = ?`).run(to, from);
}

export function insertElicitationEvent(
  objectiveId: number | null,
  action: string,
  payload: unknown,
) {
  getDb()
    .prepare(
      `INSERT INTO elicitation_events (ts, objective_id, action, payload_json) VALUES (?, ?, ?, ?)`,
    )
    .run(now(), objectiveId, action, json(payload));
}

// ---------- live loop ----------

export function insertObservation(o: {
  imagePath: string | null;
  app: string | null;
  windowTitle: string | null;
  hash: string | null;
  skippedReason?: string;
  observationWindowId?: string;
}): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO observations (ts, image_path, app, window_title, hash, skipped_reason, observation_window_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        now(),
        o.imagePath,
        o.app,
        o.windowTitle,
        o.hash,
        o.skippedReason ?? null,
        o.observationWindowId ?? null,
      ).lastInsertRowid,
  );
}

export function insertDetection(d: {
  observationId: number;
  shouldIntervene: boolean;
  /** Every objective it serves, most relevant first. */
  objectiveIds: number[];
  rationale: string;
  output: unknown;
  model: string;
  promptVersion: string;
  latencyMs: number;
  usage: unknown;
}): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO detections (observation_id, ts, should_intervene, objective_id, objective_ids_json, rationale, output_json, model, prompt_version, latency_ms, usage_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.observationId,
        now(),
        d.shouldIntervene ? 1 : 0,
        d.objectiveIds[0] ?? null,
        json(d.objectiveIds),
        d.rationale,
        json(d.output),
        d.model,
        d.promptVersion,
        d.latencyMs,
        json(d.usage),
      ).lastInsertRowid,
  );
}

export function insertProposal(p: {
  detectionId: number | null;
  /** Every objective it serves, most relevant first. */
  objectiveIds: number[];
  title: string;
  description: string;
  executor: ExecutorKind;
  /** For executor 'agent'; defaults to none. */
  capabilities?: Capability[];
  taskPrompt: string;
  cwd: string | null;
  model?: string;
  promptVersion?: string;
  usage?: unknown;
}): Proposal {
  const ts = now();
  const id = Number(
    getDb()
      .prepare(
        `INSERT INTO proposals (detection_id, objective_id, objective_ids_json, ts, title, description, executor, capabilities_json, task_prompt, cwd, model, prompt_version, usage_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.detectionId,
        p.objectiveIds[0] ?? null,
        json(p.objectiveIds),
        ts,
        p.title,
        p.description,
        p.executor,
        json(p.capabilities ?? []),
        p.taskPrompt,
        p.cwd,
        p.model ?? null,
        p.promptVersion ?? null,
        json(p.usage),
      ).lastInsertRowid,
  );
  return { id, createdAt: ts, ...p, capabilities: p.capabilities ?? [] };
}

/** One proposal by id, as the executor needs it (null if missing). */
export function getProposal(id: number): Proposal | null {
  const r = getDb()
    .prepare(
      `SELECT id, detection_id, objective_id, objective_ids_json, ts, title, description, executor, capabilities_json, task_prompt, cwd
       FROM proposals WHERE id = ?`,
    )
    .get(id) as
    | {
        id: number;
        detection_id: number | null;
        objective_id: number | null;
        objective_ids_json: string | null;
        ts: string;
        title: string;
        description: string;
        executor: ExecutorKind;
        capabilities_json: string | null;
        task_prompt: string;
        cwd: string | null;
      }
    | undefined;
  if (!r) return null;
  const parse = <T>(s: string | null, fallback: T): T => {
    try {
      return s ? (JSON.parse(s) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    id: r.id,
    detectionId: r.detection_id,
    objectiveIds: parse<number[]>(
      r.objective_ids_json,
      r.objective_id != null ? [r.objective_id] : [],
    ),
    title: r.title,
    description: r.description,
    executor: r.executor,
    capabilities: parse<Capability[]>(r.capabilities_json, []),
    taskPrompt: r.task_prompt,
    cwd: r.cwd,
    createdAt: r.ts,
  };
}

export function markProposalGated(id: number, reason: string) {
  getDb()
    .prepare(`UPDATE proposals SET gated_reason = ? WHERE id = ?`)
    .run(reason, id);
}

/** Any proposal created since `sinceIso`, shown or not. */
export function proposalsCreatedSince(sinceIso: string): number {
  return (
    getDb()
      .prepare(`SELECT COUNT(*) AS n FROM proposals WHERE ts >= ?`)
      .get(sinceIso) as { n: number }
  ).n;
}

/** Proposals actually shown to the user (not gated) since `sinceIso`. */
export function shownProposalsSince(
  sinceIso: string,
): { id: number; ts: string; title: string }[] {
  return getDb()
    .prepare(
      `SELECT id, ts, title FROM proposals WHERE gated_reason IS NULL AND ts >= ? ORDER BY ts DESC`,
    )
    .all(sinceIso) as { id: number; ts: string; title: string }[];
}

export function recentRejectedProposals(
  limit: number,
): { title: string; reason: string | null }[] {
  return getDb()
    .prepare(
      `SELECT p.title, d.reason FROM decisions d JOIN proposals p ON p.id = d.proposal_id
       WHERE d.decision = 'reject' ORDER BY d.id DESC LIMIT ?`,
    )
    .all(limit) as { title: string; reason: string | null }[];
}

/** Recent decided proposals (newest first), for the scorer's preference check. */
export function recentDecisions(
  limit: number,
): { title: string; decision: DecisionKind; reason: string | null }[] {
  return getDb()
    .prepare(
      `SELECT p.title, d.decision, d.reason FROM decisions d JOIN proposals p ON p.id = d.proposal_id
       ORDER BY d.id DESC LIMIT ?`,
    )
    .all(limit) as {
    title: string;
    decision: DecisionKind;
    reason: string | null;
  }[];
}

export function insertProposalScore(s: {
  proposalId: number;
  source: 'dwell' | 'hotkey';
  score: number;
  threshold: number;
  output: unknown;
  model: string;
  promptVersion: string;
  latencyMs: number;
  usage: unknown;
}) {
  getDb()
    .prepare(
      `INSERT INTO proposal_scores (proposal_id, ts, source, score, threshold, output_json, model, prompt_version, latency_ms, usage_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      s.proposalId,
      now(),
      s.source,
      s.score,
      s.threshold,
      json(s.output),
      s.model,
      s.promptVersion,
      s.latencyMs,
      json(s.usage),
    );
}

export function insertDecision(
  proposalId: number,
  decision: DecisionKind,
  reason: string | null,
  latencyMs: number,
) {
  getDb()
    .prepare(
      `INSERT INTO decisions (proposal_id, ts, decision, reason, latency_ms) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(proposalId, now(), decision, reason, latencyMs);
}

export function startExecution(
  proposalId: number,
  executor: ExecutorKind,
  status: ExecutionStatus = 'running',
): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO executions (proposal_id, executor, status, started_at) VALUES (?, ?, ?, ?)`,
      )
      .run(proposalId, executor, status, now()).lastInsertRowid,
  );
}

export function finishExecution(
  id: number,
  status: ExecutionStatus,
  summary: string | null,
) {
  getDb()
    .prepare(
      `UPDATE executions SET status = ?, result_summary = ?, ended_at = ? WHERE id = ?`,
    )
    .run(status, summary, now(), id);
}

export function insertExecutionEvent(
  executionId: number,
  seq: number,
  payload: unknown,
) {
  getDb()
    .prepare(
      `INSERT INTO execution_events (execution_id, seq, ts, payload_json) VALUES (?, ?, ?, ?)`,
    )
    .run(executionId, seq, now(), json(payload));
}

export function insertPostRating(
  executionId: number,
  rating: number | null,
  comment: string | null,
) {
  getDb()
    .prepare(
      `INSERT INTO post_ratings (execution_id, ts, rating, comment) VALUES (?, ?, ?, ?)`,
    )
    .run(executionId, now(), rating, comment);
}

export function timeline(limit: number): TimelineEntry[] {
  const rows = getDb()
    .prepare(
      `SELECT o.id AS observationId, o.ts, o.app, o.window_title AS windowTitle,
              d.rationale, s.score, s.threshold AS scoreThreshold,
              p.gated_reason AS gatedReason,
              p.id AS proposalId, p.title AS proposalTitle,
              p.description AS proposalDescription,
              dc.decision, dc.reason AS decisionReason,
              e.id AS executionId, e.status AS executionStatus
       FROM observations o
       LEFT JOIN detections d ON d.observation_id = o.id
       LEFT JOIN proposals p ON p.detection_id = d.id
       LEFT JOIN proposal_scores s ON s.proposal_id = p.id
       LEFT JOIN decisions dc ON dc.proposal_id = p.id
       LEFT JOIN executions e ON e.proposal_id = p.id
       WHERE o.skipped_reason IS NULL
       ORDER BY o.id DESC LIMIT ?`,
    )
    .all(limit) as TimelineEntry[];
  return rows;
}

// ---------- onboarding ----------

export function insertOnboardingRun(r: {
  sources: unknown;
  since: string;
  until: string;
  itemCount: number;
  blockCount: number;
  map: unknown;
  projects: unknown;
  model: string;
  promptVersion: string;
  usage: unknown;
}): number {
  const res = getDb()
    .prepare(
      `INSERT INTO onboarding_runs (ts, sources_json, since, until, item_count, block_count,
         map_json, projects_json, model, prompt_version, usage_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      now(),
      json(r.sources),
      r.since,
      r.until,
      r.itemCount,
      r.blockCount,
      json(r.map),
      json(r.projects),
      r.model,
      r.promptVersion,
      json(r.usage),
    );
  return Number(res.lastInsertRowid);
}

export function setOnboardingKept(runId: number, kept: string[]) {
  getDb()
    .prepare(`UPDATE onboarding_runs SET kept_json = ? WHERE id = ?`)
    .run(json(kept), runId);
}

/** Cached map results by key (missing keys are absent from the map). */
export function getOnboardingBlocks(keys: string[]): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const stmt = getDb().prepare(
    `SELECT notes_json FROM onboarding_blocks WHERE key = ?`,
  );
  for (const k of keys) {
    const row = stmt.get(k) as { notes_json: string } | undefined;
    if (row) out.set(k, JSON.parse(row.notes_json));
  }
  return out;
}

export function putOnboardingBlock(b: {
  key: string;
  block: string;
  notes: unknown;
  model: string;
  promptVersion: string;
  usage: unknown;
}) {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO onboarding_blocks
         (key, block, notes_json, model, prompt_version, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      b.key,
      b.block,
      json(b.notes),
      b.model,
      b.promptVersion,
      json(b.usage),
      now(),
    );
}

export function insertOnboardingObjectives(r: {
  runId: number | null;
  project: string;
  candidates: unknown;
  shown: string[];
  model: string;
  promptVersion: string;
  usage: unknown;
}): number {
  const res = getDb()
    .prepare(
      `INSERT INTO onboarding_objectives (run_id, project, candidates_json, shown_json,
         model, prompt_version, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      r.runId,
      r.project,
      json(r.candidates),
      json(r.shown),
      r.model,
      r.promptVersion,
      json(r.usage),
      now(),
    );
  return Number(res.lastInsertRowid);
}

export function saveOnboardingObjectiveResponse(
  id: number,
  r: { selected: string[]; context: string; audio: unknown },
) {
  getDb()
    .prepare(
      `UPDATE onboarding_objectives
         SET selected_json = ?, context = ?, audio_json = ?, saved_at = ?
       WHERE id = ?`,
    )
    .run(json(r.selected), r.context, json(r.audio), now(), id);
}
