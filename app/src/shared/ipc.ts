// IPC contract between main and renderer. The preload script exposes
// `window.grayzone` implementing `GrayzoneApi`; main/ipc.ts handles each channel.
import type {
  ApiKeyName,
  ApiKeyStatus,
  AppStatus,
  ContextRecording,
  DevEvent,
  ObjectiveSuggestions,
  InferredProject,
  OnboardingProgress,
  SourceInfo,
  SourceSelection,
  OverlayPayload,
  OverlayResponse,
  ProjectsChange,
  ProjectTree,
  TimelineEntry,
  UiConfig,
} from './types';

export const IPC = {
  getStatus: 'status:get',
  statusChanged: 'status:changed',
  setPaused: 'status:setPaused',
  getConfig: 'config:get',
  setConfig: 'config:set',
  runIngestion: 'history:ingest',
  learnObjectives: 'objectives:learn',
  runSynthesis: 'synthesis:run',
  listTimeline: 'log:timeline',
  requestPermission: 'permissions:request',
  forceIntervention: 'debug:forceIntervention',
  runAssist: 'assist:run',
  testAgent: 'debug:testAgent',
  openReport: 'overlay:openReport',
  listProjects: 'projects:list',
  readProjectFile: 'projects:read',
  writeProjectFile: 'projects:write',
  createProject: 'projects:create',
  renameProject: 'projects:rename',
  deleteProject: 'projects:delete',
  openDeliverables: 'projects:openDeliverables',
  projectsChanged: 'projects:changed',
  pickPath: 'dialog:pickPath',
  getApiKeys: 'keys:get',
  setApiKey: 'keys:set',
  relaunch: 'app:relaunch',
  onboardingDetect: 'onboarding:detect',
  onboardingDescribe: 'onboarding:describe',
  onboardingInfer: 'onboarding:infer',
  onboardingProgress: 'onboarding:progress',
  onboardingWriteProjects: 'onboarding:writeProjects',
  onboardingObjectives: 'onboarding:objectives',
  onboardingSaveObjectives: 'onboarding:saveObjectives',
  onboardingTranscribe: 'onboarding:transcribe',
  overlayShow: 'overlay:show',
  devEvents: 'dev:events',
  overlayRespond: 'overlay:respond',
  replayExecute: 'log:replay',
} as const;

export interface SynthesisSummary {
  day: string;
  actions: number;
  projects: string[];
}

export interface OnboardingInferResult {
  runId: number;
  projects: InferredProject[];
  itemCount: number;
  blockCount: number;
  failedBlocks: string[];
  cachedBlocks: number;
}

export interface PickPathOptions {
  kind: 'folder' | 'file';
  /** Where the dialog opens; usually the current value. */
  defaultPath?: string | null;
  title?: string;
  /** File kind only, e.g. [{ name: 'JSONL', extensions: ['jsonl'] }]. */
  filters?: { name: string; extensions: string[] }[];
}

export interface GrayzoneApi {
  getStatus(): Promise<AppStatus>;
  onStatus(cb: (s: AppStatus) => void): () => void;
  setPaused(paused: boolean): Promise<void>;
  getConfig(): Promise<UiConfig>;
  setConfig(patch: Partial<UiConfig>): Promise<UiConfig>;
  runIngestion(): Promise<{ items: number; episodes: number }>;
  /** Suggest objectives into project objectives.md files. */
  learnObjectives(): Promise<{ candidates: number }>;
  /** End-of-day synthesis for today, now. */
  runSynthesis(): Promise<SynthesisSummary>;
  listTimeline(limit: number): Promise<TimelineEntry[]>;
  /** Native bridge's guided permission flow for the activity recorder. */
  requestPermission(kind: 'accessibility' | 'screen'): Promise<unknown>;
  /** Debug: skip detection and push a canned proposal through the pipeline. */
  forceIntervention(): Promise<void>;
  /** Same as the assist hotkey: suggest background help for the last few minutes. */
  runAssist(): Promise<void>;
  /** Log "Replay": run a past proposal again as a new execution. */
  replayExecute(
    proposalId: number,
  ): Promise<{ status: string; summary: string | null }>;
  /** Run an agent task (web + deliverables) now, skipping the suggestion card. */
  testAgent(prompt?: string): Promise<{
    status: string;
    summary: string | null;
    reportPath: string | null;
  }>;
  // Projects (folders of markdown files):
  listProjects(): Promise<ProjectTree>;
  readProjectFile(project: string, file: string): Promise<string>;
  writeProjectFile(
    project: string,
    file: string,
    content: string,
  ): Promise<void>;
  createProject(name: string): Promise<string>;
  renameProject(from: string, to: string): Promise<void>;
  deleteProject(name: string): Promise<void>;
  /** Reveal a project's deliverables/ folder in Finder. */
  openDeliverables(name: string): Promise<void>;
  onProjectsChanged(cb: (changes: ProjectsChange[]) => void): () => void;
  /** Where each API key comes from (app / env / none), masked. */
  getApiKeys(): Promise<Record<ApiKeyName, ApiKeyStatus>>;
  /** Save (null = remove) a key in encrypted storage, then test it. */
  setApiKey(
    name: ApiKeyName,
    value: string | null,
  ): Promise<{
    status: Record<ApiKeyName, ApiKeyStatus>;
    error: string | null;
  }>;
  /** Restart Gray Zone (the Gemini pipeline reads its key at startup). */
  relaunch(): Promise<void>;
  /** Native open dialog; null when cancelled. */
  pickPath(opts: PickPathOptions): Promise<string | null>;
  // Onboarding:
  /** Known data sources and how much of each is in the last `days` days. */
  detectSources(days: number): Promise<SourceInfo[]>;
  /** Re-check one source after the user edits its path or mode. */
  describeSource(
    id: string,
    sel: SourceSelection,
    days: number,
  ): Promise<SourceInfo>;
  /** History → personal projects (map/reduce). Progress via onOnboardingProgress. */
  inferProjects(
    sources: SourceSelection[],
    days: number,
  ): Promise<OnboardingInferResult>;
  onOnboardingProgress(cb: (p: OnboardingProgress) => void): () => void;
  /** Create project folders for the kept projects; returns folder names. */
  writeOnboardingProjects(
    projects: InferredProject[],
    runId: number | null,
  ): Promise<string[]>;
  /** Candidate objectives for a project (3-round verbalized sampling), saved under setId. */
  suggestOnboardingObjectives(
    project: string,
    runId: number | null,
  ): Promise<ObjectiveSuggestions>;
  /** Save the checklist and context; `shown` is every candidate shown, in order. */
  saveOnboardingObjectives(
    project: string,
    setId: number,
    shown: string[],
    selected: string[],
    context: string,
    audio: ContextRecording[],
  ): Promise<void>;
  /** Save a 16 kHz WAV and transcribe it with Gemini. */
  transcribeOnboardingAudio(
    project: string,
    wav: ArrayBuffer,
  ): Promise<ContextRecording>;
  // Developer HUD window only: the recent decisions, newest first.
  onDevEvents(cb: (events: DevEvent[]) => void): () => void;
  // Overlay window only:
  onOverlayShow(cb: (p: OverlayPayload) => void): () => void;
  overlayRespond(r: OverlayResponse): void;
  /** Open a saved report (must be inside the projects folder). */
  openReport(path: string): Promise<void>;
}

declare global {
  interface Window {
    grayzone: GrayzoneApi;
  }
}
