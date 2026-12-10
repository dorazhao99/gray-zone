// Exposes the typed `window.grayzone` API to the renderer (see shared/ipc.ts).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type GrayzoneApi } from './shared/ipc';

function subscribe<T>(channel: string, cb: (v: T) => void) {
  const h = (_e: IpcRendererEvent, v: T) => cb(v);
  ipcRenderer.on(channel, h);
  return () => {
    ipcRenderer.removeListener(channel, h);
  };
}

const api: GrayzoneApi = {
  getStatus: () => ipcRenderer.invoke(IPC.getStatus),
  onStatus: (cb) => subscribe(IPC.statusChanged, cb),
  setPaused: (p) => ipcRenderer.invoke(IPC.setPaused, p),
  getConfig: () => ipcRenderer.invoke(IPC.getConfig),
  setConfig: (patch) => ipcRenderer.invoke(IPC.setConfig, patch),
  runIngestion: () => ipcRenderer.invoke(IPC.runIngestion),
  learnObjectives: () => ipcRenderer.invoke(IPC.learnObjectives),
  runSynthesis: () => ipcRenderer.invoke(IPC.runSynthesis),
  listTimeline: (limit) => ipcRenderer.invoke(IPC.listTimeline, limit),
  requestPermission: (kind) => ipcRenderer.invoke(IPC.requestPermission, kind),
  forceIntervention: () => ipcRenderer.invoke(IPC.forceIntervention),
  runAssist: () => ipcRenderer.invoke(IPC.runAssist),
  testAgent: (prompt) => ipcRenderer.invoke(IPC.testAgent, prompt),
  listProjects: () => ipcRenderer.invoke(IPC.listProjects),
  readProjectFile: (project, file) =>
    ipcRenderer.invoke(IPC.readProjectFile, project, file),
  writeProjectFile: (project, file, content) =>
    ipcRenderer.invoke(IPC.writeProjectFile, project, file, content),
  createProject: (name) => ipcRenderer.invoke(IPC.createProject, name),
  renameProject: (from, to) => ipcRenderer.invoke(IPC.renameProject, from, to),
  deleteProject: (name) => ipcRenderer.invoke(IPC.deleteProject, name),
  openDeliverables: (name) => ipcRenderer.invoke(IPC.openDeliverables, name),
  onProjectsChanged: (cb) => subscribe(IPC.projectsChanged, cb),
  getApiKeys: () => ipcRenderer.invoke(IPC.getApiKeys),
  setApiKey: (name, value) => ipcRenderer.invoke(IPC.setApiKey, name, value),
  relaunch: () => ipcRenderer.invoke(IPC.relaunch),
  pickPath: (opts) => ipcRenderer.invoke(IPC.pickPath, opts),
  detectSources: (days) => ipcRenderer.invoke(IPC.onboardingDetect, days),
  describeSource: (id, sel, days) =>
    ipcRenderer.invoke(IPC.onboardingDescribe, id, sel, days),
  inferProjects: (sources, days) =>
    ipcRenderer.invoke(IPC.onboardingInfer, sources, days),
  onOnboardingProgress: (cb) => subscribe(IPC.onboardingProgress, cb),
  writeOnboardingProjects: (projects, runId) =>
    ipcRenderer.invoke(IPC.onboardingWriteProjects, projects, runId),
  suggestOnboardingObjectives: (project, runId) =>
    ipcRenderer.invoke(IPC.onboardingObjectives, project, runId),
  saveOnboardingObjectives: (project, setId, shown, selected, context, audio) =>
    ipcRenderer.invoke(
      IPC.onboardingSaveObjectives,
      project,
      setId,
      shown,
      selected,
      context,
      audio,
    ),
  transcribeOnboardingAudio: (project, wav) =>
    ipcRenderer.invoke(IPC.onboardingTranscribe, project, wav),
  onOverlayShow: (cb) => subscribe(IPC.overlayShow, cb),
  onDevEvents: (cb) => subscribe(IPC.devEvents, cb),
  overlayRespond: (r) => ipcRenderer.send(IPC.overlayRespond, r),
  openReport: (p) => ipcRenderer.invoke(IPC.openReport, p),
  replayExecute: (id) => ipcRenderer.invoke(IPC.replayExecute, id),
};

contextBridge.exposeInMainWorld('grayzone', api);
