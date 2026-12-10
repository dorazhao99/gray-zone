// Stage 5: always-on-top card in the top-right corner asking Accept / Reject
// (or a post-execution rating). Shown without stealing focus.
//
// A custom window is used instead of native Notifications because macOS only
// allows action buttons on notifications from signed apps, and we want a
// free-text "why?" field for the research log.
import {
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  type IpcMainEvent,
} from 'electron';
import path from 'node:path';
import { IPC } from '../../shared/ipc';
import type { OverlayPayload, OverlayResponse } from '../../shared/types';

const WIDTH = 380;
const HEIGHT = 300;
const MARGIN = 16;

export interface OverlaySize {
  width: number;
  height: number;
}

export interface OverlayHandle {
  /** Replace the card's content; restarts the timeout from payload.timeoutSec. */
  update(payload: OverlayPayload): void;
  /** Resolves with the user's response, or null on timeout / close. */
  result: Promise<OverlayResponse | null>;
  /** True once the card has closed (answered, timed out, or closed). */
  readonly closed: boolean;
  close(): void;
}

/** Show a card and wait for the response. */
export function showOverlay(
  payload: OverlayPayload,
  size?: OverlaySize,
): Promise<OverlayResponse | null> {
  return openOverlay(payload, size).result;
}

/** Size for the post-execution results card. */
export const RESULT_SIZE: OverlaySize = { width: 460, height: 480 };

/** Open a card whose content can be swapped while it is up. */
export function openOverlay(
  initial: OverlayPayload,
  size: OverlaySize = { width: WIDTH, height: HEIGHT },
): OverlayHandle {
  const { workArea } = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    width: size.width,
    height: size.height,
    x: workArea.x + workArea.width - size.width - MARGIN,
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
  // Links in result summaries open in the default browser, never in the card.
  const openOutside = (url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return;
    e.preventDefault();
    openOutside(url);
  });

  let done = false;
  let loaded = false;
  let current = initial;
  let timer: NodeJS.Timeout | undefined;
  let resolve!: (r: OverlayResponse | null) => void;
  const result = new Promise<OverlayResponse | null>((r) => (resolve = r));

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
  const arm = (p: OverlayPayload) => {
    clearTimeout(timer);
    if (p.timeoutSec > 0)
      timer = setTimeout(() => finish(null), p.timeoutSec * 1000);
  };

  ipcMain.on(IPC.overlayRespond, onRespond);
  win.on('closed', () => finish(null));
  arm(initial);
  win.webContents.once('did-finish-load', () => {
    loaded = true;
    win.webContents.send(IPC.overlayShow, current);
    win.showInactive();
  });

  return {
    update(p) {
      if (done) return;
      current = p;
      arm(p);
      if (loaded) win.webContents.send(IPC.overlayShow, p);
    },
    result,
    get closed() {
      return done;
    },
    close: () => finish(null),
  };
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
