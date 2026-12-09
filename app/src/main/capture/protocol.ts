// Wire types for the native observer bridge (Swift, native/observer-bridge)
// and the capture records built from it. Ported from reflection/observer.

export type BridgeEventType =
  | 'window.changed'
  | 'mouse.click'
  | 'mouse.context_menu'
  | 'mouse.drag'
  | 'mouse.up'
  | 'mouse.scroll'
  | 'keyboard.text_input'
  | 'keyboard.submit'
  | 'keyboard.shortcut'
  | 'keyboard.key_up'
  | 'bridge.started'
  | 'bridge.stopped';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface TargetInfo {
  appName?: string;
  bundleId?: string;
  pid?: number;
  windowId?: number;
  windowTitle?: string;
  bounds?: Rect;
}

export interface SnapshotTarget {
  bundleId?: string;
  pid?: number;
  windowId?: number;
}

export interface BridgeEvent {
  type: BridgeEventType;
  timestamp: string;
  target?: TargetInfo;
  point?: Point;
  modifiers?: string[];
  input?: InputEventPayload;
}

export type InputBurstCategory =
  | 'text'
  | 'shortcut'
  | 'submit'
  | 'click'
  | 'drag'
  | 'scroll'
  | 'window';

export interface InputBurst {
  id: string;
  category: InputBurstCategory;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  target?: TargetInfo;
  eventCount: number;
  eventTypes: BridgeEventType[];
  startPoint?: Point;
  endPoint?: Point;
  bounds?: Rect;
  modifiers?: string[];
  text?: string;
  keyCodes?: number[];
  shortcut?: string;
  buttonNumbers?: number[];
  clickCount?: number;
  scrollDelta?: Point;
  drag?: {
    distance: number;
    sampledPoints: Point[];
  };
}

export interface InputBurstTrigger {
  type: 'input.burst';
  timestamp: string;
  target?: TargetInfo;
  point?: Point;
  modifiers?: string[];
  burst: InputBurst;
}

export type CaptureTrigger = BridgeEvent | InputBurstTrigger;

export type InputEventPayload =
  | {
      kind: 'keyboard';
      keyCode: number;
      characters?: string;
      charactersIgnoringModifiers?: string;
      modifierFlags: number;
      isRepeat: boolean;
      eventType: string;
    }
  | {
      kind: 'mouse';
      buttonNumber?: number;
      clickCount?: number;
      eventNumber?: number;
      pressure?: number;
      deltaX?: number;
      deltaY?: number;
      eventType: string;
    };

export interface AXAttributedTextSpan {
  start: number;
  length: number;
  text: string;
  styles?: string[];
  url?: string;
  headingLevel?: number;
}

export interface AXAttributedText {
  text: string;
  markdown?: string;
  source: string;
  spans?: AXAttributedTextSpan[];
}

export interface AXNode {
  id: number;
  stablePath?: string;
  role?: string;
  roleName?: string;
  roleDescription?: string;
  subrole?: string;
  identifier?: string;
  title?: string;
  description?: string;
  help?: string;
  placeholderValue?: string;
  value?: string;
  attributedText?: AXAttributedText;
  valueDescription?: string;
  label?: string;
  associatedLabels?: string[];
  url?: string;
  webAreaURL?: string;
  selectedText?: string;
  selectedRange?: TextRange;
  visibleCharacterRange?: TextRange;
  selectedItems?: string[];
  numberOfCharacters?: number;
  frame?: Rect;
  visibleFrame?: Rect;
  focused?: boolean;
  enabled?: boolean;
  selected?: boolean;
  visible?: boolean;
  isInvisible?: boolean;
  isValueSettable?: boolean;
  childrenCount?: number;
  subtreeCount?: number;
  childSource?: 'children' | 'visibleChildren' | 'merged';
  attributeNames?: string[];
  parameterizedAttributeNames?: string[];
  attributes?: Record<string, string>;
  settable?: string[];
  actions?: string[];
  actionDescriptions?: Record<string, string>;
  children?: AXNode[];
}

export interface SnapshotResult {
  target: TargetInfo;
  axTree?: AXNode;
  renderedTree?: RenderedAXTreeSnapshot;
  focusedElementPath?: string;
  focusCandidatePaths?: string[];
  warnings?: string[];
}

export interface TextRange {
  location: number;
  length: number;
}

export interface PermissionsState {
  accessibility: boolean;
  screen: 'granted' | 'denied' | 'not-determined' | 'unknown';
  /** Not used by Gray Zone (reflection needed it for the notification DB). */
  disk?: 'granted' | 'denied' | 'unknown';
}

export type GuidedPermissionKind = 'accessibility' | 'screen' | 'disk';

export interface GuidedPermissionResult extends Partial<PermissionsState> {
  outcome: string;
  targetPath?: string;
  targetBundlePath?: string;
}

export interface ScreenshotInfo {
  path: string;
  format: 'png';
  provider: 'native-screencapturekit';
  captureMode: 'desktop-independent-window';
  width: number;
  height: number;
  sourceId: string;
  sourceName: string;
  sourceWindowId?: number;
  sourceWindowTitle?: string;
  sha256: string;
  capturedAt: string;
}

export interface NativeScreenshotCapture {
  pngBase64: string;
  format: 'png';
  provider: 'native-screencapturekit';
  captureMode: 'desktop-independent-window';
  width: number;
  height: number;
  sourceId: string;
  sourceName: string;
  sourceWindowId?: number;
  sourceWindowTitle?: string;
  capturedAt: string;
}

export interface VisibleWindowInfo {
  zOrder: number;
  appName?: string;
  bundleId?: string;
  pid: number;
  windowId: number;
  windowTitle?: string;
  bounds?: Rect;
}

export interface WindowInventory {
  capturedAt: string;
  provider: 'cg-window-list';
  windows: VisibleWindowInfo[];
  totalWindowCount: number;
}

export interface CaptureArtifacts {
  directory: string;
  recordPath: string;
  manifestPath: string;
  renderedTreePath?: string;
  screenshotPath?: string;
  enrichmentPath?: string;
}

export interface RenderedAXTreeSnapshot {
  lines: string[];
  focusedLine?: string;
  selectedText?: string;
  truncated: boolean;
}

export type CaptureEnrichmentStatus = 'complete' | 'failed' | 'skipped';

export interface CaptureActionLabel {
  start: number;
  end: number;
  caption: string;
}

export type CaptureSemanticTreeUpdateKind =
  | 'full_tree'
  | 'small_update'
  | 'same_tree';

export interface SemanticUiTreeNode {
  uiElement: string;
  content: string;
  isUserFocused: boolean;
  children?: SemanticUiTreeNode[];
}

export interface CaptureSemanticTreeUpdate {
  kind: CaptureSemanticTreeUpdateKind;
  reason?: string;
  contextKey: string;
  tree?: SemanticUiTreeNode[];
}

export interface CaptureEnrichment {
  status: CaptureEnrichmentStatus;
  provider: 'google-genai';
  model: string;
  generatedAt: string;
  denseCaption?: string;
  semanticTreeUpdate?: CaptureSemanticTreeUpdate;
  actions?: CaptureActionLabel[];
  warnings?: string[];
  error?: string;
}

export interface CaptureRecord {
  id: string;
  trigger: CaptureTrigger;
  triggers?: CaptureTrigger[];
  target: TargetInfo;
  screenshot?: ScreenshotInfo;
  windowContext?: WindowInventory;
  axTree?: AXNode;
  renderedTree?: RenderedAXTreeSnapshot;
  enrichment?: CaptureEnrichment;
  warnings?: string[];
  errors?: string[];
  artifacts?: CaptureArtifacts;
  startedAt: string;
  completedAt: string;
}

export type AppRecordingMode = 'all-except-excluded' | 'only-included';

export interface RecorderSettings {
  appRecording: {
    mode: AppRecordingMode;
    includedBundleIds: string[];
    excludedBundleIds: string[];
    /** App display names (e.g. "1Password"), matched case-insensitively. */
    excludedAppNames?: string[];
  };
}

export const PROTECTED_BUNDLE_IDS = [
  'com.1password.1password',
  'com.1password.safari',
  // The lock and login screen.
  'com.apple.loginwindow',
] as const;

export const DEFAULT_RECORDER_SETTINGS: RecorderSettings = {
  appRecording: {
    mode: 'all-except-excluded',
    includedBundleIds: [],
    excludedBundleIds: [],
  },
};

export interface RecorderStatus {
  running: boolean;
  permissions: PermissionsState;
}

export interface OverlayTranscriptItem {
  id: string;
  category: InputBurstCategory;
  label: string;
  timestamp: string;
  target?: TargetInfo;
}

export type RecorderActivityEvent =
  | {
      type: 'target';
      timestamp: string;
      target?: TargetInfo;
    }
  | {
      type: 'transcript';
      timestamp: string;
      item: OverlayTranscriptItem;
    }
  | {
      type: 'suppressed';
      timestamp: string;
      reason: string;
    };

export interface OverlayState {
  visible: boolean;
  running: boolean;
  observerFocused: boolean;
  suppressed: boolean;
  updatedAt: string;
  target?: TargetInfo;
  transcript?: OverlayTranscriptItem;
  captureCount?: number;
  inputBurstCount?: number;
}

export type NativeCommand =
  | { id: string; type: 'permissions' }
  | {
      id: string;
      type: 'requestGuidedPermission';
      permissionKind: GuidedPermissionKind;
      targetPath?: string;
      sourceRect?: Rect;
    }
  | { id: string; type: 'start' }
  | { id: string; type: 'stop' }
  | {
      id: string;
      type: 'snapshot';
      maxDepth: number;
      maxNodes: number;
      target?: SnapshotTarget;
    }
  | { id: string; type: 'captureWindowPng'; target?: SnapshotTarget }
  | { id: string; type: 'windowInventory' }
  | { id: string; type: 'overlayUpdate'; overlay: OverlayState }
  | { id: string; type: 'overlayHide' };

export type NativeMessage =
  | { kind: 'response'; id: string; ok: true; result?: unknown }
  | { kind: 'response'; id: string; ok: false; error: string }
  | { kind: 'event'; event: BridgeEvent };
