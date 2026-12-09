// Mouse/keyboard injection for the computer-use executor.
// Implementation shells out to `cliclick` (brew install cliclick), which needs
// the app (or the terminal running `pnpm start`) to have Accessibility access.
// Swap in another implementation (nut.js, a Swift helper, ...) behind this interface.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Coordinates are in screen points (not screenshot pixels). */
export interface InputDriver {
  move(x: number, y: number): Promise<void>;
  click(
    x: number,
    y: number,
    button?: 'left' | 'right' | 'middle',
    count?: 1 | 2 | 3,
  ): Promise<void>;
  mouseDown(x: number, y: number): Promise<void>;
  mouseUp(x: number, y: number): Promise<void>;
  drag(from: [number, number], to: [number, number]): Promise<void>;
  type(text: string): Promise<void>;
  /** xdotool-style combo, e.g. "cmd+s", "Return", "ctrl+shift+Tab". */
  key(combo: string, repeat?: number): Promise<void>;
  holdKey(combo: string, seconds: number): Promise<void>;
  scroll(
    x: number,
    y: number,
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
  ): Promise<void>;
  cursorPosition(): Promise<[number, number]>;
}

const MODIFIERS: Record<string, string> = {
  cmd: 'cmd',
  command: 'cmd',
  super: 'cmd',
  meta: 'cmd',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
  fn: 'fn',
};

// xdotool / common names -> cliclick `kp:` names.
const NAMED_KEYS: Record<string, string> = {
  return: 'return',
  enter: 'enter',
  esc: 'esc',
  escape: 'esc',
  tab: 'tab',
  space: 'space',
  backspace: 'delete',
  delete: 'fwd-delete',
  up: 'arrow-up',
  down: 'arrow-down',
  left: 'arrow-left',
  right: 'arrow-right',
  home: 'home',
  end: 'end',
  page_up: 'page-up',
  pageup: 'page-up',
  page_down: 'page-down',
  pagedown: 'page-down',
  f1: 'f1',
  f2: 'f2',
  f3: 'f3',
  f4: 'f4',
  f5: 'f5',
  f6: 'f6',
  f7: 'f7',
  f8: 'f8',
  f9: 'f9',
  f10: 'f10',
  f11: 'f11',
  f12: 'f12',
};

const pt = (x: number, y: number) => `${Math.round(x)},${Math.round(y)}`;

export class CliclickDriver implements InputDriver {
  private async cc(...cmds: string[]) {
    await run('cliclick', ['-e', '20', ...cmds]);
  }

  move(x: number, y: number) {
    return this.cc(`m:${pt(x, y)}`);
  }

  click(
    x: number,
    y: number,
    button: 'left' | 'right' | 'middle' = 'left',
    count: 1 | 2 | 3 = 1,
  ) {
    if (button === 'right') return this.cc(`rc:${pt(x, y)}`);
    if (button === 'middle')
      throw new Error('middle click not supported by cliclick');
    return this.cc(
      `${count === 3 ? 'tc' : count === 2 ? 'dc' : 'c'}:${pt(x, y)}`,
    );
  }

  mouseDown(x: number, y: number) {
    return this.cc(`dd:${pt(x, y)}`);
  }

  mouseUp(x: number, y: number) {
    return this.cc(`du:${pt(x, y)}`);
  }

  drag(from: [number, number], to: [number, number]) {
    return this.cc(`dd:${pt(...from)}`, `dm:${pt(...to)}`, `du:${pt(...to)}`);
  }

  type(text: string) {
    return this.cc(`t:${text}`);
  }

  async key(combo: string, repeat = 1) {
    const cmds = comboToCommands(combo);
    for (let i = 0; i < repeat; i++) await this.cc(...cmds);
  }

  async holdKey(combo: string, seconds: number) {
    const { mods, key } = splitCombo(combo);
    if (mods.length) await this.cc(`kd:${mods.join(',')}`);
    // TODO: cliclick can't hold a non-modifier key; press it once instead.
    if (key) await this.cc(keyCommand(key));
    await new Promise((r) => setTimeout(r, seconds * 1000));
    if (mods.length) await this.cc(`ku:${mods.join(',')}`);
  }

  async scroll(
    x: number,
    y: number,
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number,
  ) {
    // TODO: cliclick has no scroll-wheel command. Approximate with arrow keys
    // after focusing the point; replace with a CGEvent-based helper if needed.
    await this.move(x, y);
    const k = {
      up: 'arrow-up',
      down: 'arrow-down',
      left: 'arrow-left',
      right: 'arrow-right',
    }[direction];
    for (let i = 0; i < amount * 3; i++) await this.cc(`kp:${k}`);
  }

  async cursorPosition(): Promise<[number, number]> {
    const { stdout } = await run('cliclick', ['p']);
    const [x, y] = stdout.trim().split(',').map(Number);
    return [x, y];
  }
}

function splitCombo(combo: string) {
  const parts = combo
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  const mods: string[] = [];
  let key: string | null = null;
  for (const p of parts) {
    const m = MODIFIERS[p.toLowerCase()];
    if (m) mods.push(m);
    else key = p;
  }
  return { mods, key };
}

function keyCommand(key: string): string {
  const named = NAMED_KEYS[key.toLowerCase()];
  if (named) return `kp:${named}`;
  if (key.length === 1) return `t:${key.toLowerCase()}`;
  throw new Error(`unsupported key: ${key}`);
}

function comboToCommands(combo: string): string[] {
  const { mods, key } = splitCombo(combo);
  const cmds: string[] = [];
  if (mods.length) cmds.push(`kd:${mods.join(',')}`);
  if (key) cmds.push(keyCommand(key));
  if (mods.length) cmds.push(`ku:${mods.join(',')}`);
  return cmds;
}
