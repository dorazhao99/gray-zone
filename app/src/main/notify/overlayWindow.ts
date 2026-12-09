// Stage 5: always-on-top card in the top-right corner asking Accept / Reject
// (or a post-execution rating). Shown without stealing focus.
//
// A custom window is used instead of native Notifications because macOS only
// allows action buttons on notifications from signed apps, and we want a
// free-text "why?" field for the research log.
import { BrowserWindow, ipcMain, screen, type IpcMainEvent } from 'electron';
import path from 'node:path';
import { IPC } from '../../shared/ipc';
import type { OverlayPayload, OverlayResponse } from '../../shared/types';

const WIDTH = 380;
const HEIGHT = 240;
const MARGIN = 16;

export function showOverlay(
  payload: OverlayPayload,
): Promise<OverlayResponse | null> {
  const { workArea } = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    x: workArea.x + workArea.width - WIDTH - MARGIN,
    y: workArea.y + MARGIN,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    transparent: true,
    hasShadow: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadRoute(win, 'overlay');

  return new Promise((resolve) => {
    let done = false;
    const finish = (r: OverlayResponse | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ipcMain.removeListener(IPC.overlayRespond, onRespond);
      if (!win.isDestroyed()) win.close();
      resolve(r);
    };
    const onRespond = (e: IpcMainEvent, r: OverlayResponse) => {
      if (e.sender === win.webContents) finish(r);
    };
    ipcMain.on(IPC.overlayRespond, onRespond);
    win.on('closed', () => finish(null));
    const timer = setTimeout(() => finish(null), payload.timeoutSec * 1000);

    win.webContents.once('did-finish-load', () => {
      win.webContents.send(IPC.overlayShow, payload);
      win.showInactive();
    });
  });
}

/** Load the renderer at a hash route, in dev or packaged mode. */
export function loadRoute(win: BrowserWindow, route: string) {
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void win.loadURL(`${MAIN_WINDOW_VITE_DEV_SERVER_URL}#/${route}`);
  } else {
    void win.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
      {
        hash: `/${route}`,
      },
    );
  }
}
