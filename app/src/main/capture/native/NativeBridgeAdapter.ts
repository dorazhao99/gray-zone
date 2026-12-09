import { app } from 'electron';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { BridgeEvent, NativeCommand, NativeMessage } from '../protocol';
import { toError } from '../util';

interface NativeBridgeEvents {
  event: (event: BridgeEvent) => void;
  exit: (code: number | null) => void;
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export type NativeBridgeCommand = NativeCommand extends infer Command
  ? Command extends { id: string }
    ? Omit<Command, 'id'>
    : never
  : never;

export class NativeBridgeAdapter extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<string, PendingRequest>();
  private buffer = '';
  private sequence = 0;

  on(event: 'event', listener: NativeBridgeEvents['event']): this;
  on(event: 'exit', listener: NativeBridgeEvents['exit']): this;
  on(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }

  isRunning(): boolean {
    return this.child !== undefined && isChildWritable(this.child);
  }

  dispose(): void {
    for (const request of this.pending.values()) {
      request.reject(new Error('Native bridge disposed'));
    }
    this.pending.clear();
    this.child?.kill();
    this.child = undefined;
  }

  async request<T>(command: NativeBridgeCommand): Promise<T> {
    this.ensureStarted();
    const child = this.child;
    if (!child || !isChildWritable(child)) {
      throw new Error('Native bridge is not writable');
    }

    const id = String(++this.sequence);
    const payload = { ...command, id } as NativeCommand;

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
          if (error) this.rejectPending(id, error);
        });
      } catch (error) {
        this.rejectPending(id, toError(error));
      }
    });
  }

  private ensureStarted(): void {
    if (this.child && isChildWritable(this.child)) return;
    if (this.child) {
      this.child.kill();
      this.child = undefined;
    }

    const executable = findBridgeExecutable();
    const child = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stdin.on('error', (error: Error) => {
      this.rejectAllPending(error);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.readStdout(chunk));
    child.stderr.on('data', (chunk) =>
      console.warn(`[observer-bridge] ${String(chunk).trim()}`),
    );
    child.on('error', (error) => {
      if (this.child === child) this.child = undefined;
      this.rejectAllPending(error);
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = undefined;
      const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`;
      this.rejectAllPending(new Error(`Native bridge exited with ${reason}`));
      this.emit('exit', code);
    });
  }

  private rejectPending(id: string, error: Error): void {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    request.reject(error);
  }

  private rejectAllPending(error: Error): void {
    for (const request of this.pending.values()) {
      request.reject(error);
    }
    this.pending.clear();
  }

  private readStdout(chunk: string): void {
    this.buffer += chunk;

    let newline = this.buffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handleMessage(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private handleMessage(line: string): void {
    let message: NativeMessage;
    try {
      message = JSON.parse(line) as NativeMessage;
    } catch {
      console.warn(`[observer-bridge] invalid json: ${line}`);
      return;
    }

    if (message.kind === 'event') {
      this.emit('event', message.event);
      return;
    }

    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);

    if (message.ok) {
      request.resolve(message.result);
    } else {
      request.reject(new Error(message.error));
    }
  }
}

function isChildWritable(child: ChildProcessWithoutNullStreams): boolean {
  return (
    !child.killed &&
    !child.stdin.destroyed &&
    child.stdin.writable &&
    !child.stdin.writableEnded
  );
}

/**
 * Packaged: the binary ships as an extraResource. Dev (`pnpm start`): the app
 * root is the project dir, where `pnpm build:bridge` leaves it.
 */
function findBridgeExecutable(): string {
  const executable = app.isPackaged
    ? join(process.resourcesPath, 'observer-bridge')
    : join(
        app.getAppPath(),
        'native/observer-bridge/.build/release/observer-bridge',
      );
  if (!existsSync(executable)) {
    throw new Error(
      `Native bridge is not built at ${executable}. Run \`pnpm build:bridge\`.`,
    );
  }
  return executable;
}
