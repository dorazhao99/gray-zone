// Typed app config, persisted as JSON in userData/config.json.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { Capability, UiConfig } from '../shared/types';

export interface Config extends UiConfig {
  /** Root for captures, DB, and other research data. */
  dataDir: string;
  models: {
    /** Batch summarisation of history episodes (vision). */
    ingest: string;
    /** Inferring candidate objectives from episodes. */
    learner: string;
    /** Computer-use executor loop. */
    computerUse: string;
    /** End-of-day synthesis of actions into project folders. */
    synthesizer: string;
    /** Onboarding: history blocks → personal projects (map + reduce). */
    onboarding: string;
    /** Assist (hotkey or dwell): project-search agent + proposal. */
    assist: string;
    /** Live loop: scores whether an assist proposal is worth showing. */
    scorer: string;
    /** Agent executor (Agent SDK; tools from the task's capabilities). */
    agent: string;
    /** Claude Code (Agent SDK) executor; undefined = SDK default. */
    claudeCode?: string;
  };
  observer: {
    /** Long edge of screenshots sent to Claude, px (≤1080p keeps cost down). */
    maxCaptureEdge: number;
  };
  /** Activity pipeline ported from reflection/observer (Gemini). */
  activity: {
    /** Per-capture action captions (stage 0). */
    captionModel: string;
    /** Observation windows → operations → actions (stages 1–2). */
    pipelineModel: string;
    /** Captures per caption call. */
    captionChunkSize: number;
    /** Caption a partial chunk after this much quiet, ms. */
    captionChunkIdleMs: number;
    /** Observation windows older than this are logged but never trigger (backlog). */
    maxDetectAgeSec: number;
  };
  policy: {
    /** Min gap after a suggestion was shown before the dwell trigger drafts another. */
    minSecondsBetweenProposals: number;
    /** Min gap between dwell drafts, shown or not (each costs a search + proposal + score). */
    minSecondsBetweenDrafts: number;
    maxProposalsPerHour: number;
    overlayTimeoutSec: number;
    askPostRating: boolean;
    /** Live loop: show a proposal only if its worth-showing score is at least this. */
    minScore: number;
    /** Dwell trigger: only look for interventions after time on one task. */
    dwell: {
      /** Minutes of recent activity (observation windows) that must all be the same task. */
      windowMinutes: number;
      /** Min mean pairwise cosine similarity of the windows' operation embeddings. */
      minSimilarity: number;
      /** Fraction of the time window the observation windows must span. */
      minCoverage: number;
      /** Newest observation window must have ended within this many minutes. */
      maxStalenessMinutes: number;
      embeddingModel: string;
    };
  };
  executor: {
    computerUseMaxSteps: number;
    /** Agent SDK permission mode for accepted Claude Code tasks. */
    claudeCodePermissionMode: 'default' | 'acceptEdits' | 'plan';
    claudeCodeMaxTurns: number;
    /** open-browser-use CLI (`obu`) for the web capability; bare name is looked up on PATH. */
    obuPath: string;
    /** Max turns for one agent-executor run. */
    agentMaxTurns: number;
  };
  history: {
    /** Minutes per episode when chunking historical items. */
    episodeMinutes: number;
  };
  pauseShortcut: string;
  /**
   * On-demand assist. Note: a global shortcut is taken from every app, so the
   * default Cmd+G disables "Find Next" elsewhere while Gray Zone runs.
   */
  assistShortcut: string;
  assist: {
    /** Minutes of recent activity the assist looks at. */
    contextMinutes: number;
    /** Tool-use turns for the project-search agent. */
    maxAgentTurns: number;
    /** Seconds the suggestion card stays up; 0 = until answered. */
    overlayTimeoutSec: number;
    /**
     * Capabilities assist tasks may be granted (the model picks the minimum
     * set per task; anything not listed here is dropped). Empty = never execute.
     */
    capabilities: Capability[];
  };
}

function defaults(): Config {
  const dataDir = path.join(app.getPath('userData'), 'data');
  return {
    dataDir,
    dryRun: true,
    userName: 'the user',
    projectsDir: path.join(app.getPath('userData'), 'projects'),
    synthesisTime: '21:00',
    appBlocklist: ['1Password', 'Keychain Access', 'Messages'],
    historyScreenshotDir: null,
    historyScreenshotMode: 'auto',
    historyActivityLogPath: null,
    historyClaudeCodeDir: path.join(os.homedir(), '.claude', 'projects'),
    defaultCwd: null,
    onboarded: false,
    onboardingDays: 14,
    devMode: false,
    models: {
      ingest: 'claude-sonnet-5-5',
      learner: 'claude-sonnet-5-5',
      computerUse: 'claude-sonnet-5-5',
      synthesizer: 'claude-sonnet-5-5',
      onboarding: 'claude-sonnet-5-5',
      assist: 'claude-sonnet-5-5',
      scorer: 'claude-sonnet-5-5',
      agent: 'claude-sonnet-5-5',
    },
    observer: { maxCaptureEdge: 1920 },
    activity: {
      captionModel: 'gemini-3.1-flash-lite',
      pipelineModel: 'gemini-3-flash-preview',
      captionChunkSize: 10,
      captionChunkIdleMs: 5000,
      maxDetectAgeSec: 300,
    },
    policy: {
      minSecondsBetweenProposals: 600,
      minSecondsBetweenDrafts: 300,
      maxProposalsPerHour: 4,
      overlayTimeoutSec: 60,
      askPostRating: true,
      minScore: 0.6,
      dwell: {
        windowMinutes: 5,
        minSimilarity: 0.7,
        minCoverage: 0.7,
        maxStalenessMinutes: 3,
        embeddingModel: 'gemini-embedding-001',
      },
    },
    executor: {
      computerUseMaxSteps: 30,
      claudeCodePermissionMode: 'acceptEdits',
      claudeCodeMaxTurns: 30,
      obuPath: 'obu',
      agentMaxTurns: 30,
    },
    history: { episodeMinutes: 15 },
    pauseShortcut: 'CommandOrControl+Shift+Alt+P',
    assistShortcut: 'CommandOrControl+G',
    assist: {
      contextMinutes: 5,
      maxAgentTurns: 12,
      overlayTimeoutSec: 180,
      capabilities: ['web', 'write_deliverables'],
    },
  };
}

let current: Config | null = null;
const file = () => path.join(app.getPath('userData'), 'config.json');

export function loadConfig(): Config {
  const base = defaults();
  let saved: Partial<Config> = {};
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    // first run
  }
  current = deepMerge(base, saved);
  fs.mkdirSync(current.dataDir, { recursive: true });
  saveConfig(current);
  return current;
}

export function getConfig(): Config {
  if (!current) throw new Error('config not loaded');
  return current;
}

export function updateConfig(patch: Partial<Config>): Config {
  current = deepMerge(getConfig(), patch);
  saveConfig(current);
  return current;
}

export function toUiConfig(c: Config): UiConfig {
  const {
    dryRun,
    userName,
    appBlocklist,
    projectsDir,
    synthesisTime,
    historyScreenshotDir,
    historyScreenshotMode,
    historyActivityLogPath,
    historyClaudeCodeDir,
    defaultCwd,
    onboarded,
    onboardingDays,
    devMode,
  } = c;
  return {
    dryRun,
    userName,
    appBlocklist,
    projectsDir,
    synthesisTime,
    historyScreenshotDir,
    historyScreenshotMode,
    historyActivityLogPath,
    historyClaudeCodeDir,
    defaultCwd,
    onboarded,
    onboardingDays,
    devMode,
  };
}

function saveConfig(c: Config) {
  fs.writeFileSync(file(), JSON.stringify(c, null, 2));
}

function deepMerge<T>(base: T, patch: Partial<T>): T {
  const out: any = Array.isArray(base) ? [...(base as any)] : { ...base };
  for (const [k, v] of Object.entries(patch ?? {})) {
    const b = (base as any)?.[k];
    out[k] =
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      b &&
      typeof b === 'object'
        ? deepMerge(b, v as any)
        : v;
  }
  return out;
}
