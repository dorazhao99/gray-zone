-- Research log. Every live-loop row links back so a full chain can be rebuilt:
-- observation -> detection -> proposal -> decision -> execution -> post_rating.
-- Timestamps are ISO-8601 UTC strings.

CREATE TABLE IF NOT EXISTS history_items (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,             -- HistorySource.id
  ts TEXT NOT NULL,
  image_path TEXT,
  app TEXT,
  window_title TEXT,
  text TEXT,
  UNIQUE (source, ts, image_path)
);

CREATE TABLE IF NOT EXISTS episodes (
  id INTEGER PRIMARY KEY,
  start_ts TEXT NOT NULL,
  end_ts TEXT NOT NULL,
  summary TEXT NOT NULL,
  activities_json TEXT,             -- structured output from the ingest model
  source_item_ids TEXT NOT NULL,    -- JSON array of history_items.id
  model TEXT,
  prompt_version TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS objectives (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate',  -- candidate | active | rejected
  user_edited_text TEXT,
  rank INTEGER,
  confidence REAL,
  evidence_episode_ids TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'learned',    -- learned | user_added
  model TEXT,
  prompt_version TEXT,
  learned_at TEXT NOT NULL,
  elicited_at TEXT,
  -- Synced from <projectsDir>/<project>/objectives.md (the source of truth).
  project TEXT,
  context TEXT,
  expires_at TEXT                   -- local YYYY-MM-DD; NULL = indefinite
);

-- Every elicitation interaction, for studying how users revise objectives.
CREATE TABLE IF NOT EXISTS elicitation_events (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  objective_id INTEGER REFERENCES objectives(id),
  action TEXT NOT NULL,
  payload_json TEXT
);

CREATE TABLE IF NOT EXISTS observations (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  image_path TEXT,
  app TEXT,
  window_title TEXT,
  hash TEXT,
  skipped_reason TEXT,              -- non-null if no detection was run
  observation_window_id TEXT        -- observation_windows.id that triggered it
);

CREATE TABLE IF NOT EXISTS detections (
  id INTEGER PRIMARY KEY,
  observation_id INTEGER NOT NULL REFERENCES observations(id),
  ts TEXT NOT NULL,
  should_intervene INTEGER NOT NULL,
  objective_id INTEGER REFERENCES objectives(id),  -- primary (first) objective
  objective_ids_json TEXT,          -- every objective it serves, JSON array
  rationale TEXT,
  output_json TEXT,
  model TEXT,
  prompt_version TEXT,
  latency_ms INTEGER,
  usage_json TEXT
);

CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY,
  detection_id INTEGER REFERENCES detections(id),
  objective_id INTEGER REFERENCES objectives(id),  -- primary (first) objective
  objective_ids_json TEXT,          -- every objective it serves, JSON array
  ts TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  executor TEXT NOT NULL,           -- agent | claude_code | computer_use | none
  capabilities_json TEXT,           -- agent only: JSON array, e.g. ["web","write_deliverables"]
  task_prompt TEXT NOT NULL,
  cwd TEXT,
  gated_reason TEXT,                -- non-null if policy suppressed it
  model TEXT,
  prompt_version TEXT,
  usage_json TEXT
);

CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY,
  proposal_id INTEGER NOT NULL REFERENCES proposals(id),
  ts TEXT NOT NULL,
  decision TEXT NOT NULL,           -- accept | reject | timeout | dismissed
  reason TEXT,
  latency_ms INTEGER
);

-- Worth-showing score for each assist proposal (live loop gates on it; hotkey
-- proposals are scored for analysis but always shown).
CREATE TABLE IF NOT EXISTS proposal_scores (
  id INTEGER PRIMARY KEY,
  proposal_id INTEGER NOT NULL REFERENCES proposals(id),
  ts TEXT NOT NULL,
  source TEXT NOT NULL,             -- dwell | hotkey
  score REAL NOT NULL,
  threshold REAL NOT NULL,
  output_json TEXT,                 -- per-criterion scores and reasons
  model TEXT,
  prompt_version TEXT,
  latency_ms INTEGER,
  usage_json TEXT
);

CREATE TABLE IF NOT EXISTS executions (
  id INTEGER PRIMARY KEY,
  proposal_id INTEGER NOT NULL REFERENCES proposals(id),
  executor TEXT NOT NULL,
  status TEXT NOT NULL,             -- running | succeeded | failed | aborted | dry_run
  result_summary TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS execution_events (
  id INTEGER PRIMARY KEY,
  execution_id INTEGER NOT NULL REFERENCES executions(id),
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS post_ratings (
  id INTEGER PRIMARY KEY,
  execution_id INTEGER NOT NULL REFERENCES executions(id),
  ts TEXT NOT NULL,
  rating INTEGER,                   -- e.g. 1-5 "was this worth it?"
  comment TEXT
);

-- ---------- activity capture (ported from reflection/observer) ----------
-- Capture -> caption (stage 0) -> observation window -> operation (stage 1)
-- -> action (stage 2). Captures are event-driven (input bursts from the native
-- bridge), not periodic. Screenshots and AX trees stay on disk under
-- dataDir/captures/<id>/; everything else is here.

CREATE TABLE IF NOT EXISTS captures (
  id TEXT PRIMARY KEY,              -- ISO startedAt with separators as '-': sortable
  ts TEXT NOT NULL,                 -- ISO-8601 UTC
  app TEXT,
  bundle_id TEXT,
  window_title TEXT,
  trigger_kind TEXT,                -- burst category or bridge event type
  screenshot_path TEXT,
  tree_path TEXT,                   -- rendered-tree.json
  record_json TEXT NOT NULL,        -- CaptureRecord (triggers, target, window inventory, ...)
  enrichment_status TEXT,           -- NULL while pending | complete | failed | skipped
  enrichment_json TEXT,             -- CaptureEnrichment: actions, dense caption, semantic tree
  enriched_at TEXT
);

-- Events dropped by the record filter (protected / blocklisted apps). No payload.
CREATE TABLE IF NOT EXISTS suppressed_events (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  reason TEXT NOT NULL,
  event_type TEXT
);

-- Captures grouped into one window (same app, <=45 s apart, <=8 captures), as
-- rendered for stage 1. A row here means the window has been extracted.
CREATE TABLE IF NOT EXISTS observation_windows (
  id TEXT PRIMARY KEY,              -- first capture id
  start_ts TEXT,                    -- ISO-8601 UTC
  end_ts TEXT,
  app TEXT,
  window_title TEXT,
  capture_ids TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  transcription TEXT,
  status TEXT NOT NULL,             -- extracted | gave_up
  extracted_at TEXT NOT NULL
);

-- Stage 1 output. ts is naive local time ("2026-08-17 20:31:24.057000"), as
-- the pipeline's batching and prompts expect.
CREATE TABLE IF NOT EXISTS operations (
  id INTEGER PRIMARY KEY,
  observation_window_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  text TEXT NOT NULL,
  metadata_json TEXT,               -- reasoning, confidence, decay, context, capture_ids, ...
  action_id INTEGER REFERENCES actions(id),  -- part_of
  model TEXT,
  created_at TEXT NOT NULL
);

-- Stage 2 output: goal-directed segments of operations.
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY,
  ts_start TEXT NOT NULL,           -- naive local
  ts_end TEXT,
  text TEXT NOT NULL,
  metadata_json TEXT,               -- goal_hint, reasoning, confidence, decay, object_label, ...
  model TEXT,
  created_at TEXT NOT NULL,
  project TEXT                      -- set by the end-of-day synthesis
);

-- Embedding of each observation window's operations, for the dwell trigger's
-- same-task check. One row per window and model; computed once, then cached.
CREATE TABLE IF NOT EXISTS window_embeddings (
  window_id TEXT PRIMARY KEY REFERENCES observation_windows(id),
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,             -- Float32Array bytes
  created_at TEXT NOT NULL
);

-- One end-of-day synthesis run: actions of a day routed into project folders.
CREATE TABLE IF NOT EXISTS syntheses (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,                -- local YYYY-MM-DD
  ts TEXT NOT NULL,
  trigger TEXT NOT NULL,            -- scheduled | catch_up | manual
  action_ids TEXT NOT NULL,
  output_json TEXT,
  files_written TEXT,
  model TEXT,
  prompt_version TEXT,
  usage_json TEXT
);

CREATE TABLE IF NOT EXISTS action_relations (
  source_id INTEGER NOT NULL REFERENCES actions(id),
  target_id INTEGER NOT NULL REFERENCES actions(id),
  relation_type TEXT NOT NULL,      -- temporal
  relation_subtype TEXT NOT NULL,   -- follows | co_occurs | overlaps
  PRIMARY KEY (source_id, target_id, relation_subtype)
);

CREATE TABLE IF NOT EXISTS pipeline_state (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_capt_enrich ON captures(enrichment_status);
CREATE INDEX IF NOT EXISTS idx_op_ts ON operations(ts);
CREATE INDEX IF NOT EXISTS idx_op_action ON operations(action_id);
CREATE INDEX IF NOT EXISTS idx_action_ts ON actions(ts_start);

CREATE INDEX IF NOT EXISTS idx_obs_ts ON observations(ts);
CREATE INDEX IF NOT EXISTS idx_det_obs ON detections(observation_id);
CREATE INDEX IF NOT EXISTS idx_prop_det ON proposals(detection_id);
CREATE INDEX IF NOT EXISTS idx_dec_prop ON decisions(proposal_id);
CREATE INDEX IF NOT EXISTS idx_exec_prop ON executions(proposal_id);

-- Each onboarding run: sources + window → per-block notes (map) → projects (reduce).
CREATE TABLE IF NOT EXISTS onboarding_runs (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  sources_json TEXT NOT NULL,       -- SourceSelection[]
  since TEXT NOT NULL,
  until TEXT NOT NULL,
  item_count INTEGER NOT NULL,
  block_count INTEGER NOT NULL,
  map_json TEXT,                    -- {block: candidate projects}
  projects_json TEXT,               -- reduce output (InferredProject[])
  kept_json TEXT,                   -- projects the user created (titles), set on write
  model TEXT,
  prompt_version TEXT,
  usage_json TEXT
);

-- Onboarding map-step cache: one row per block result. key = sha256 of the
-- block's items + model + prompt version (see onboarding/projects.ts).
CREATE TABLE IF NOT EXISTS onboarding_blocks (
  key TEXT PRIMARY KEY,
  block TEXT NOT NULL,              -- local "YYYY-MM-DD_HHMM"
  notes_json TEXT NOT NULL,         -- candidate projects for this block
  model TEXT,
  prompt_version TEXT,
  usage_json TEXT,
  created_at TEXT NOT NULL
);

-- Onboarding objective elicitation: one row per project. Candidates come from
-- 3-round verbalized sampling (onboarding/objectives.ts); the response columns
-- are filled when the user saves their checklist and context.
CREATE TABLE IF NOT EXISTS onboarding_objectives (
  id INTEGER PRIMARY KEY,
  run_id INTEGER,                   -- onboarding_runs.id (nullable)
  project TEXT NOT NULL,            -- project folder name
  candidates_json TEXT NOT NULL,    -- [{text, probability, rationale, round}] in generation order
  shown_json TEXT,                  -- texts in the order shown to the user
  model TEXT,
  prompt_version TEXT,
  usage_json TEXT,
  created_at TEXT NOT NULL,
  selected_json TEXT,               -- texts the user checked
  context TEXT,                     -- free-text context (typed + transcripts, as edited)
  audio_json TEXT,                  -- [{path, transcript}] recordings
  saved_at TEXT
);
