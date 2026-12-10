// Developer mode: a small always-on-top panel (bottom-right) listing every
// live-loop decision as it happens: skipped windows, the dwell trigger with its
// similarity score, worth-showing scores, proposals, gating, decisions, assist
// runs and errors. Shown without stealing focus; hidden when dev mode is off.
import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { IPC } from '../../shared/ipc';
import type { DevEvent } from '../../shared/types';
import { getConfig } from '../config';
import { loadRoute } from './overlayWindow';

const WIDTH = 420;
const HEIGHT = 360;
const MARGIN = 16;
const KEEP = 60;

const events: DevEvent[] = [];
let win: BrowserWindow | null = null;
let ready = false;

/** Record a decision; shown in the HUD when developer mode is on. */
export function devEvent(e: Omit<DevEvent, 'ts'>) {
  events.unshift({ ts: new Date().toISOString(), ...e });
  if (events.length > KEEP) events.length = KEEP;
  if (!enabled()) return;
  ensureWindow();
  push();
}

/** Open or close the HUD to match the devMode setting. */
export function syncDevHud() {
  if (enabled()) {
    ensureWindow();
  } else if (win && !win.isDestroyed()) {
    win.close();
  }
}

function enabled(): boolean {
  try {
    return getConfig().devMode;
  } catch {
    return false;
  }
}

function push() {
  if (win && !win.isDestroyed() && ready)
    win.webContents.send(IPC.devEvents, events);
}

function ensureWindow() {
  if (win && !win.isDestroyed()) return;
  const { workArea } = screen.getPrimaryDisplay();
  ready = false;
  win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    x: workArea.x + workArea.width - WIDTH - MARGIN,
    y: workArea.y + workArea.height - HEIGHT - MARGIN,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    transparent: true,
    hasShadow: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadRoute(win, 'dev');
  win.webContents.once('did-finish-load', () => {
    ready = true;
    push();
    win?.showInactive();
  });
  win.on('closed', () => {
    win = null;
    ready = false;
  });
}
