// Typed app config, persisted as JSON in userData/config.json.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { UiConfig } from '../shared/types';

export interface Config extends UiConfig {
  /** Root for captures, DB, and other research data. */
  dataDir: string;
  models: {
    /** Batch summarisation of history episodes (vision). */
    ingest: string;
    /** Inferring candidate objectives from episodes. */
    learner: string;
    /** Live "should I intervene?" call; runs every observation. */
    detector: string;
    /** Drafting the intervention once the detector fires. */
    proposer: string;
    /** Computer-use executor loop. */
    computerUse: string;
    /** End-of-day synthesis of actions into project folders. */
    synthesizer: string;
    /** Onboarding: history blocks → personal projects (map + reduce). */
    onboarding: string;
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
    /** Minutes of recent operations given to the detector. */
    detectorContextMinutes: number;
    /** Most recent actions (stage 2) given to the detector. */
    detectorRecentActions: number;
    /** Observation windows older than this are logged but not detected on (backlog). */
    maxDetectAgeSec: number;
  };
  policy: {
    minSecondsBetweenProposals: number;
    maxProposalsPerHour: number;
    overlayTimeoutSec: number;
    askPostRating: boolean;
  };
  executor: {
    computerUseMaxSteps: number;
    /** Agent SDK permission mode for accepted Claude Code tasks. */
    claudeCodePermissionMode: 'default' | 'acceptEdits' | 'plan';
    claudeCodeMaxTurns: number;
  };
  history: {
    /** Minutes per episode when chunking historical items. */
    episodeMinutes: number;
  };
  pauseShortcut: string;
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
    models: {
      ingest: 'claude-opus-5-5',
      learner: 'claude-opus-5-5',
      detector: 'claude-opus-5-5',
      proposer: 'claude-opus-5-5',
      computerUse: 'claude-opus-5-5',
      synthesizer: 'claude-opus-5-5',
      onboarding: 'claude-opus-5-5',
    },
    observer: { maxCaptureEdge: 1920 },
    activity: {
      captionModel: 'gemini-3.1-flash-lite',
      pipelineModel: 'gemini-3-flash-preview',
      captionChunkSize: 10,
      captionChunkIdleMs: 5000,
      detectorContextMinutes: 15,
      detectorRecentActions: 8,
      maxDetectAgeSec: 300,
    },
    policy: {
      minSecondsBetweenProposals: 600,
      maxProposalsPerHour: 4,
      overlayTimeoutSec: 60,
      askPostRating: true,
    },
    executor: {
      computerUseMaxSteps: 30,
      claudeCodePermissionMode: 'acceptEdits',
      claudeCodeMaxTurns: 30,
    },
    history: { episodeMinutes: 15 },
    pauseShortcut: 'CommandOrControl+Shift+Alt+P',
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
