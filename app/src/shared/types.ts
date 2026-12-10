// Domain types shared by the main process and the renderer.
// LLM output schemas (zod) live in main/llm/schemas.ts.

export type ExecutorKind = 'agent' | 'claude_code' | 'computer_use' | 'none';

/**
 * What the agent executor may use for one task (main/executor/agentExecutor.ts).
 * The model picks the minimum set (prompt: CAPABILITY_RULE).
 *   web                 public websites, in the user's Chrome (open-browser-use)
 *   read_workspace      read the user's local files and signed-in apps / tabs
 *   write_deliverables  create files in the project's deliverables/ folder
 *   create_in_workspace create NEW artifacts in the user's apps (Sheet, Doc, …)
 *   suggest_edits       stage changes to existing artifacts (suggesting mode,
 *                       patch, or revised copy); never applied directly
 *   execute_code        run scripts / analyses (Bash, sandboxed to deliverables/)
 */
export const CAPABILITIES = [
  'web',
  'read_workspace',
  'write_deliverables',
  'create_in_workspace',
  'suggest_edits',
  'execute_code',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Capabilities that act through the user's Chrome (open-browser-use). */
export const BROWSER_CAPABILITIES: readonly Capability[] = [
  'web',
  'read_workspace',
  'create_in_workspace',
  'suggest_edits',
];

/** Short chip / card text for a capability. */
export const capabilityLabel = (c: Capability): string =>
  ({
    web: 'web',
    read_workspace: 'reads your workspace',
    write_deliverables: 'writes to deliverables',
    create_in_workspace: 'creates in your apps',
    suggest_edits: 'suggests edits',
    execute_code: 'runs code',
  })[c];

/**
 * DB status. objectives.md "suggested" ↔ candidate; an objective removed
 * from its file becomes rejected.
 */
export type ObjectiveStatus =
  'candidate' | 'active' | 'paused' | 'done' | 'rejected';

export interface Objective {
  id: number;
  title: string;
  description: string;
  status: ObjectiveStatus;
  /** User's own rewording during elicitation, if any. */
  userEditedText: string | null;
  rank: number | null;
  confidence: number | null;
  evidenceEpisodeIds: number[];
  learnedAt: string;
  elicitedAt: string | null;
  /** Project folder whose objectives.md defines it. */
  project: string | null;
  context: string | null;
  /** Local YYYY-MM-DD; null = indefinite. */
  expiresAt: string | null;
}

/** Project folders and their markdown files. */
export type ProjectTree = { name: string; files: string[] }[];

/** Pushed when anything under the projects folder changes. */
export interface ProjectsChange {
  project: string | null;
  file: string | null;
}

export interface Proposal {
  id: number;
  detectionId: number | null;
  /** Objectives this serves, most relevant first (may be empty). */
  objectiveIds: number[];
  title: string;
  description: string;
  executor: ExecutorKind;
  /** For executor 'agent': what it may use. Empty otherwise. */
  capabilities: Capability[];
  /** Prompt handed to the executor if accepted. */
  taskPrompt: string;
  /** Working directory for claude_code executions. */
  cwd: string | null;
  createdAt: string;
}

/** Result of the dwell trigger (main/intervention/trigger.ts). */
export interface Trigger {
  ok: boolean;
  reason:
    | 'same_task'
    | 'cooldown'
    | 'no_recent_activity'
    | 'stale'
    | 'low_coverage'
    | 'different_tasks'
    | 'embedding_error';
  /** Newest action's object_label (or text): the current task. */
  taskLabel: string | null;
  /** Start of the earliest action in the window, epoch ms. */
  taskSince: number | null;
  /** Min cosine similarity of the window's actions to the newest one. */
  similarity: number | null;
  /** Error message when reason is embedding_error. */
  error?: string;
}

export type DecisionKind = 'accept' | 'reject' | 'timeout' | 'dismissed';

export interface Decision {
  kind: DecisionKind;
  reason: string | null;
}

export type ExecutionStatus =
  'running' | 'succeeded' | 'failed' | 'aborted' | 'dry_run';

export type OrchestratorState =
  | 'paused'
  | 'idle'
  | 'observing'
  | 'proposing'
  | 'awaiting_decision'
  | 'executing';

export interface AppStatus {
  state: OrchestratorState;
  dryRun: boolean;
  lastObservationAt: string | null;
  lastError: string | null;
  permissions: { screen: string; accessibility: boolean };
  activity: ActivityStatus;
}

/** Capture → caption → operation → action pipeline (main/activity.ts). */
export interface ActivityStatus {
  recording: boolean;
  /** Permissions as seen by the native observer bridge (event tap, ScreenCaptureKit). */
  bridgePermissions: { accessibility: boolean; screen: string };
  captionRetryQueue: number;
  pipeline: {
    enabled: boolean;
    offline: boolean;
    observations: number;
    operations: number;
    actions: number;
    pendingCaptures: number;
    ungroupedOperations: number;
    lastRunAt: string | null;
  };
  lastError: string | null;
}

/** Editable subset of config exposed to the UI. */
export interface UiConfig {
  dryRun: boolean;
  /** How the activity prompts refer to the person ("{user_name} is ..."). */
  userName: string;
  /** App names or bundle ids that are never recorded. */
  appBlocklist: string[];
  /** Folder holding the project folders (objectives/activities/interventions .md). */
  projectsDir: string;
  /** Local HH:MM at which the end-of-day synthesis runs. */
  synthesisTime: string;
  historyScreenshotDir: string | null;
  /** raw = image files; transcribed = observer-style capture folders with captions. */
  historyScreenshotMode: ScreenshotMode;
  historyActivityLogPath: string | null;
  /** Claude Code transcripts root (~/.claude/projects). */
  historyClaudeCodeDir: string | null;
  defaultCwd: string | null;
  /** First-run onboarding finished. */
  onboarded: boolean;
  /** Default history window for onboarding, days. */
  onboardingDays: number;
  /** Developer mode: a floating HUD shows every live-loop decision. */
  devMode: boolean;
}

/** One live-loop decision shown in the developer-mode HUD. */
export interface DevEvent {
  ts: string;
  kind:
    | 'skip'
    | 'trigger'
    | 'score'
    | 'proposal'
    | 'gated'
    | 'decision'
    | 'assist'
    | 'error';
  /** Pass / fail colouring; undefined = neutral. */
  ok?: boolean;
  title: string;
  detail?: string;
}

// ---------- onboarding ----------

export type ApiKeyName = 'anthropic' | 'gemini';

/** Where a key comes from; the key itself never reaches the renderer. */
export interface ApiKeyStatus {
  source: 'app' | 'env' | 'none';
  /** Last 4 characters, e.g. "…a1B2". */
  hint: string | null;
}

export type ScreenshotMode = 'auto' | 'raw' | 'transcribed';

export type SourceKind =
  'claude_code' | 'screenshots' | 'grayzone_captures' | 'imessage';

/** A data source found (or not) on this machine. */
export interface SourceInfo {
  id: string;
  kind: SourceKind;
  label: string;
  path: string | null;
  available: boolean;
  /** Items inside the requested window (cheap estimate). */
  itemCount: number;
  firstTs: string | null;
  lastTs: string | null;
  /** Screenshots only: the form detected at `path`. */
  detectedMode?: 'raw' | 'transcribed';
  note?: string;
}

/** What the user picked on the sources step. */
export interface SourceSelection {
  kind: SourceKind;
  path: string | null;
  mode?: ScreenshotMode;
}

export interface OnboardingProgress {
  phase: 'loading' | 'map' | 'reduce' | 'done';
  done: number;
  total: number;
  message: string;
}

/** A personal project (Little, 1983) inferred from history. */
export interface InferredProject {
  slug: string;
  title: string;
  summary: string;
  first_seen: string;
  last_seen: string;
  time_spent_estimate: string;
  activities: string[];
  artifacts: string[];
  collaborators: string[];
  evidence: { time: string; observation: string }[];
  open_questions: string[];
}

/** Candidate objective for a project (method TBD; see main/onboarding/objectives.ts). */
export interface CandidateObjective {
  text: string;
}

/** Onboarding objective suggestions for one project; setId keys the saved response. */
export interface ObjectiveSuggestions {
  setId: number;
  objectives: CandidateObjective[];
}

/** One voice recording of onboarding context and its transcript. */
export interface ContextRecording {
  path: string;
  transcript: string;
}

/** One row of the research timeline (Log view). */
export interface TimelineEntry {
  observationId: number;
  ts: string;
  app: string | null;
  windowTitle: string | null;
  /** Assist rationale (source, project match). */
  rationale: string | null;
  /** Worth-showing score and the threshold it was compared to. */
  score: number | null;
  scoreThreshold: number | null;
  /** Why a proposal was not shown (low_score, rate limit, ...). */
  gatedReason: string | null;
  proposalId: number | null;
  proposalTitle: string | null;
  proposalDescription: string | null;
  decision: DecisionKind | null;
  decisionReason: string | null;
  executionId: number | null;
  executionStatus: ExecutionStatus | null;
}

export type OverlayPayload =
  | {
      /** 'proposal' asks accept/reject; 'rating' asks for a post-execution rating. */
      mode: 'proposal' | 'rating';
      proposal: Proposal;
      executionId?: number;
      /** Seconds before the card closes itself; 0 = never. */
      timeoutSec: number;
      /** Small labels above the title (e.g. project, objective, "NO PROJECT MATCH"). */
      chips?: string[];
      /** Extra line under the description (e.g. why this objective, why now). */
      subtitle?: string;
      /** Rating mode: what the execution produced, shown above the rating. */
      result?: {
        status: string;
        summary: string | null;
        reportPath: string | null;
      };
    }
  | {
      /** Placeholder while an on-demand assist is running, or its error. */
      mode: 'working';
      message: string;
      error?: boolean;
      timeoutSec: number;
      chips?: string[];
    };

export type OverlayResponse =
  | { mode: 'proposal'; decision: Decision }
  | { mode: 'rating'; rating: number | null; comment: string | null };
