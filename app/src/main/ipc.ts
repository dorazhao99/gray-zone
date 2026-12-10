import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { IPC, type PickPathOptions } from '../shared/ipc';
import type {
  ApiKeyName,
  ContextRecording,
  InferredProject,
  SourceSelection,
  UiConfig,
} from '../shared/types';
import { getConfig, toUiConfig, updateConfig } from './config';
import * as repo from './db/repo';
import { runIngestion } from './history/ingest';
import { learnObjectives } from './objectives/learner';
import {
  describeSource,
  detectSources,
  rangeForDays,
} from './onboarding/detect';
import { generateObjectives } from './onboarding/objectives';
import { saveObjectiveResponse } from './onboarding/saveObjectives';
import { transcribeRecording } from './onboarding/transcribe';
import { inferProjects } from './onboarding/projects';
import { writeProjects } from './onboarding/write';
import type { Orchestrator } from './orchestrator';
import { syncDevHud } from './notify/devHud';
import { reloadProjects } from './projects';
import { keyStatus, setApiKey } from './secrets';
import * as store from './projects/store';
import { syncObjectives } from './projects/sync';

export function registerIpc(orch: Orchestrator) {
  ipcMain.handle(IPC.getStatus, () => orch.status());
  ipcMain.handle(IPC.setPaused, (_e, paused: boolean) =>
    paused ? orch.pause() : orch.start(),
  );
  ipcMain.handle(IPC.getConfig, () => toUiConfig(getConfig()));
  ipcMain.handle(IPC.setConfig, (_e, patch: Partial<UiConfig>) => {
    const before = getConfig().projectsDir;
    const c = updateConfig(patch);
    orch.applyConfig();
    if (c.projectsDir !== before) reloadProjects();
    syncDevHud();
    return toUiConfig(c);
  });
  ipcMain.handle(IPC.runIngestion, () => runIngestion());
  ipcMain.handle(IPC.learnObjectives, () => learnObjectives());
  ipcMain.handle(IPC.runSynthesis, () => orch.runSynthesis());
  ipcMain.handle(IPC.listTimeline, (_e, limit: number) => repo.timeline(limit));
  ipcMain.handle(
    IPC.requestPermission,
    (_e, kind: 'accessibility' | 'screen') => orch.requestPermission(kind),
  );
  ipcMain.handle(IPC.forceIntervention, () => orch.forceIntervention());
  ipcMain.handle(IPC.replayExecute, (_e, proposalId: number) =>
    orch.replay(proposalId),
  );
  ipcMain.handle(IPC.runAssist, () => orch.assist());
  ipcMain.handle(IPC.testAgent, (_e, prompt?: string) =>
    orch.testAgent(prompt?.trim() || DEFAULT_AGENT_TEST),
  );

  ipcMain.handle(IPC.getApiKeys, () => keyStatus());
  ipcMain.handle(IPC.setApiKey, (_e, name: ApiKeyName, value: string | null) =>
    setApiKey(name, value),
  );
  ipcMain.handle(IPC.relaunch, () => {
    app.relaunch();
    app.quit();
  });

  ipcMain.handle(IPC.pickPath, async (e, o: PickPathOptions) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts: Electron.OpenDialogOptions = {
      title: o.title,
      defaultPath: existingDir(o.defaultPath),
      filters: o.kind === 'file' ? o.filters : undefined,
      // Claude Code logs live under ~/.claude, hidden by default.
      properties: [
        o.kind === 'folder' ? 'openDirectory' : 'openFile',
        'showHiddenFiles',
        ...(o.kind === 'folder' ? (['createDirectory'] as const) : []),
      ],
    };
    const r = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  });

  // Onboarding.
  ipcMain.handle(IPC.onboardingDetect, (_e, days: number) =>
    detectSources(days),
  );
  ipcMain.handle(
    IPC.onboardingDescribe,
    (_e, id: string, sel: SourceSelection, days: number) =>
      describeSource(id, sel, days),
  );
  ipcMain.handle(
    IPC.onboardingInfer,
    (e, sources: SourceSelection[], days: number) =>
      inferProjects(sources, rangeForDays(days), (p) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.onboardingProgress, p);
      }),
  );
  ipcMain.handle(
    IPC.onboardingWriteProjects,
    (_e, projects: InferredProject[], runId: number | null) =>
      writeProjects(projects, runId),
  );
  ipcMain.handle(
    IPC.onboardingObjectives,
    (_e, project: string, runId: number | null) =>
      generateObjectives(project, runId),
  );
  ipcMain.handle(
    IPC.onboardingSaveObjectives,
    (
      _e,
      project: string,
      setId: number,
      shown: string[],
      selected: string[],
      context: string,
      audio: ContextRecording[],
    ) => saveObjectiveResponse(project, setId, shown, selected, context, audio),
  );
  ipcMain.handle(
    IPC.onboardingTranscribe,
    (_e, project: string, wav: ArrayBuffer) =>
      transcribeRecording(project, wav),
  );

  // Projects: folders of markdown files. All paths are checked in store.ts.
  ipcMain.handle(IPC.listProjects, () => store.listProjects());
  ipcMain.handle(IPC.readProjectFile, (_e, project: string, file: string) =>
    store.readFile(project, file),
  );
  ipcMain.handle(
    IPC.writeProjectFile,
    (_e, project: string, file: string, content: string) => {
      store.writeFile(project, file, content);
      // Don't wait for the watcher: the live loop should see edits at once.
      if (file === store.OBJECTIVES) syncObjectives();
    },
  );
  ipcMain.handle(IPC.createProject, (_e, name: string) =>
    store.createProject(name),
  );
  ipcMain.handle(IPC.renameProject, (_e, from: string, to: string) => {
    store.renameProject(from, to);
    repo.renameProjectRefs(from, store.safeName(to));
    syncObjectives();
  });
  ipcMain.handle(IPC.deleteProject, async (_e, name: string) => {
    await store.deleteProject(name);
    syncObjectives();
  });
  ipcMain.handle(IPC.openReport, async (_e, p: string) => {
    if (!store.isInProjects(p)) throw new Error('Not a project file');
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
  });
  ipcMain.handle(IPC.openDeliverables, async (_e, name: string) => {
    const err = await shell.openPath(store.deliverablesDir(name));
    if (err) throw new Error(err);
  });
}

const DEFAULT_AGENT_TEST =
  'Open Google and search for events near me, then save a short list of the best ones to deliverables';

/** Nearest existing ancestor of `p`, so the dialog opens somewhere sensible. */
function existingDir(p?: string | null): string | undefined {
  let cur = p ? path.resolve(p) : '';
  while (cur && !fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) return undefined;
    cur = up;
  }
  return cur || undefined;
}
