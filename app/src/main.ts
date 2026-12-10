// GEMINI_API_KEY (activity pipeline) and ANTHROPIC_API_KEY may live in app/.env.
import 'dotenv/config';
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  Tray,
} from 'electron';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import { IPC } from './shared/ipc';
import { loadConfig } from './main/config';
import { openDb } from './main/db';
import { registerIpc } from './main/ipc';
import { syncDevHud } from './main/notify/devHud';
import { loadRoute } from './main/notify/overlayWindow';
import { Orchestrator } from './main/orchestrator';
import { checkPermissions } from './main/permissions';
import { initProjects, stopProjects } from './main/projects';
import { loadSecrets } from './main/secrets';

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) app.quit();

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

function openDashboard() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 720,
    title: 'Gray Zone',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  loadRoute(mainWindow, '');
}

function buildTray(orch: Orchestrator) {
  // TODO: add a real template icon (assets/trayTemplate.png).
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle('◐');
  const refresh = () => {
    const paused = orch.status().state === 'paused';
    tray!.setContextMenu(
      Menu.buildFromTemplate([
        { label: `Status: ${orch.status().state}`, enabled: false },
        paused
          ? { label: 'Resume observing', click: () => void orch.start() }
          : { label: 'Pause observing', click: () => void orch.pause() },
        { label: 'Open dashboard', click: openDashboard },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]),
    );
  };
  orch.on('status', refresh);
  refresh();
}

app.whenReady().then(() => {
  const config = loadConfig();
  // Keys saved in the app → process.env, before any API client exists.
  loadSecrets();
  openDb(config.dataDir);
  checkPermissions(true);

  initProjects((changes) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(IPC.projectsChanged, changes);
  });

  const orch = new Orchestrator();
  registerIpc(orch);
  orch.synthesis.start();
  orch.on('status', (s) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(IPC.statusChanged, s);
  });

  buildTray(orch);
  syncDevHud();
  globalShortcut.register(
    config.pauseShortcut,
    () => void (orch.status().state === 'paused' ? orch.start() : orch.pause()),
  );
  if (
    !globalShortcut.register(config.assistShortcut, () => void orch.assist())
  ) {
    console.warn(`[assist] could not register ${config.assistShortcut}`);
  }
  app.on('will-quit', () => {
    stopProjects();
    orch.dispose();
  });
  openDashboard();
  // Observing starts paused; resume from the dashboard or tray.

  app.on('activate', openDashboard);
});

// Keep running in the tray when windows close.
app.on('window-all-closed', () => {});
app.on('will-quit', () => globalShortcut.unregisterAll());
