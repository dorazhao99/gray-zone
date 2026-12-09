import { EventEmitter } from 'node:events';
import type {
  BridgeEvent,
  GuidedPermissionResult,
  GuidedPermissionKind,
  NativeScreenshotCapture,
  OverlayState,
  PermissionsState,
  Rect,
  SnapshotResult,
  SnapshotTarget,
  WindowInventory,
} from '../protocol';
import { NativeBridgeAdapter } from './NativeBridgeAdapter';

type NativePermissionsState = Pick<
  PermissionsState,
  'accessibility' | 'screen'
>;

interface NativeProbeEvents {
  event: (event: BridgeEvent) => void;
  exit: (code: number | null) => void;
}

export class NativeProbe extends EventEmitter {
  private readonly adapter = new NativeBridgeAdapter();

  constructor() {
    super();
    this.adapter.on('event', (event) => this.emit('event', event));
    this.adapter.on('exit', (code) => this.emit('exit', code));
  }

  on(event: 'event', listener: NativeProbeEvents['event']): this;
  on(event: 'exit', listener: NativeProbeEvents['exit']): this;
  on(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }

  async permissions(): Promise<NativePermissionsState> {
    return this.adapter.request<NativePermissionsState>({
      type: 'permissions',
    });
  }

  async requestGuidedPermission(
    permissionKind: GuidedPermissionKind,
    targetPath?: string,
    sourceRect?: Rect,
  ): Promise<GuidedPermissionResult> {
    return this.adapter.request<GuidedPermissionResult>({
      type: 'requestGuidedPermission',
      permissionKind,
      targetPath,
      sourceRect,
    });
  }

  async startEvents(): Promise<void> {
    await this.adapter.request({ type: 'start' });
  }

  async stopEvents(): Promise<void> {
    if (!this.adapter.isRunning()) return;
    await this.adapter.request({ type: 'stop' });
  }

  async snapshot(
    maxDepth: number,
    maxNodes: number,
    target?: SnapshotTarget,
  ): Promise<SnapshotResult> {
    return this.adapter.request<SnapshotResult>({
      type: 'snapshot',
      maxDepth,
      maxNodes,
      target,
    });
  }

  async captureWindowPng(
    target?: SnapshotTarget,
  ): Promise<NativeScreenshotCapture> {
    return this.adapter.request<NativeScreenshotCapture>({
      type: 'captureWindowPng',
      target,
    });
  }

  async windowInventory(): Promise<WindowInventory> {
    return this.adapter.request<WindowInventory>({ type: 'windowInventory' });
  }

  async updateOverlay(overlay: OverlayState): Promise<void> {
    await this.adapter.request<void>({ type: 'overlayUpdate', overlay });
  }

  async hideOverlay(): Promise<void> {
    if (!this.adapter.isRunning()) return;
    await this.adapter.request<void>({ type: 'overlayHide' });
  }

  dispose(): void {
    this.adapter.dispose();
  }
}
