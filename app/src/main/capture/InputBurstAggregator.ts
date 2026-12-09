import type {
  BridgeEvent,
  BridgeEventType,
  CaptureTrigger,
  InputBurst,
  InputBurstCategory,
  InputBurstTrigger,
  InputEventPayload,
  Point,
  Rect,
  TargetInfo,
} from './protocol';
import { captureTargetKey } from './util';

type BurstConfig = {
  idleMs: number;
  maxMs: number;
  screenshotNeeded: boolean;
};

type ActiveBurst = {
  id: string;
  category: InputBurstCategory;
  target?: TargetInfo;
  targetKey: string;
  startedAt: string;
  endedAt: string;
  startedAtMs: number;
  lastEventMs: number;
  eventCount: number;
  eventTypes: Set<BridgeEventType>;
  modifiers: Set<string>;
  startPoint?: Point;
  endPoint?: Point;
  bounds?: Rect;
  text: string;
  keyCodes: Set<number>;
  shortcutKeys: Set<string>;
  buttonNumbers: Set<number>;
  clickCount: number;
  scrollDeltaX: number;
  scrollDeltaY: number;
  dragDistance: number;
  sampledPoints: Point[];
  idleTimer?: NodeJS.Timeout;
  maxTimer?: NodeJS.Timeout;
  screenshotNeeded: boolean;
};

export type ClosedBurstRecord = {
  trigger: CaptureTrigger;
  screenshotNeeded: boolean;
};

const BURST_CONFIGS: Record<InputBurstCategory, BurstConfig> = {
  text: { idleMs: 500, maxMs: 6000, screenshotNeeded: true },
  shortcut: { idleMs: 120, maxMs: 500, screenshotNeeded: true },
  submit: { idleMs: 120, maxMs: 500, screenshotNeeded: true },
  click: { idleMs: 140, maxMs: 400, screenshotNeeded: true },
  drag: { idleMs: 240, maxMs: 4000, screenshotNeeded: true },
  scroll: { idleMs: 350, maxMs: 3000, screenshotNeeded: true },
  window: { idleMs: 180, maxMs: 1000, screenshotNeeded: true },
};

const MAX_SAMPLED_POINTS = 16;

export class InputBurstAggregator {
  private activeBursts = new Map<string, ActiveBurst>();
  private nextBurstId = 0;

  constructor(private readonly onClose: (record: ClosedBurstRecord) => void) {}

  ingest(event: BridgeEvent): void {
    const category = this.categoryFor(event);
    if (!category) return;

    const eventMs = Date.parse(event.timestamp);
    if (!Number.isFinite(eventMs)) return;
    const targetKey = captureTargetKey(event.target);
    this.flushTargetSwitches(targetKey);

    if (category === 'submit') {
      this.flushCategoryForTarget('text', targetKey);
    } else if (category === 'window') {
      this.flushNonWindowBursts();
    }

    const key = burstKey(category, targetKey);
    const existing = this.activeBursts.get(key);
    const config = BURST_CONFIGS[category];

    if (existing && eventMs - existing.lastEventMs > config.idleMs) {
      this.close(existing);
    }

    const burst =
      this.activeBursts.get(key) ??
      this.startBurst(event, category, targetKey, eventMs);
    this.updateBurst(burst, event, eventMs);
    this.schedule(burst);
  }

  flushAll(): void {
    for (const burst of [...this.activeBursts.values()]) {
      this.close(burst);
    }
  }

  clear(): void {
    for (const burst of this.activeBursts.values()) {
      clearBurstTimers(burst);
    }
    this.activeBursts.clear();
  }

  private startBurst(
    event: BridgeEvent,
    category: InputBurstCategory,
    targetKey: string,
    eventMs: number,
  ): ActiveBurst {
    const burst: ActiveBurst = {
      id: `burst-${++this.nextBurstId}`,
      category,
      target: event.target,
      targetKey,
      startedAt: event.timestamp,
      endedAt: event.timestamp,
      startedAtMs: eventMs,
      lastEventMs: eventMs,
      eventCount: 0,
      eventTypes: new Set(),
      modifiers: new Set(),
      text: '',
      keyCodes: new Set(),
      shortcutKeys: new Set(),
      buttonNumbers: new Set(),
      clickCount: 0,
      scrollDeltaX: 0,
      scrollDeltaY: 0,
      dragDistance: 0,
      sampledPoints: [],
      screenshotNeeded: BURST_CONFIGS[category].screenshotNeeded,
    };
    this.activeBursts.set(burstKey(category, targetKey), burst);
    return burst;
  }

  private updateBurst(
    burst: ActiveBurst,
    event: BridgeEvent,
    eventMs: number,
  ): void {
    const previousPoint = burst.endPoint;
    burst.endedAt = event.timestamp;
    burst.lastEventMs = eventMs;
    burst.target = event.target ?? burst.target;
    burst.eventCount += 1;
    burst.eventTypes.add(event.type);
    event.modifiers?.forEach((modifier) => burst.modifiers.add(modifier));

    if (event.point) {
      burst.startPoint ??= event.point;
      burst.endPoint = event.point;
      burst.bounds = expandBounds(burst.bounds, event.point);
      this.samplePoint(burst, event.point);
      if (burst.category === 'drag' && previousPoint) {
        burst.dragDistance += distance(previousPoint, event.point);
      }
    }

    if (!event.input) return;
    if (event.input.kind === 'keyboard') {
      this.updateKeyboardBurst(burst, event.input);
    } else {
      this.updateMouseBurst(burst, event.input);
    }
  }

  private updateKeyboardBurst(
    burst: ActiveBurst,
    input: InputEventPayload & { kind: 'keyboard' },
  ): void {
    burst.keyCodes.add(input.keyCode);

    if (
      burst.category === 'text' &&
      input.eventType === '10' &&
      !input.isRepeat
    ) {
      const text = input.characters ?? input.charactersIgnoringModifiers;
      if (text && !isControlText(text)) {
        burst.text += text;
      }
    }

    if (burst.category === 'shortcut' || burst.category === 'submit') {
      burst.shortcutKeys.add(keyboardLabel(input));
    }
  }

  private updateMouseBurst(
    burst: ActiveBurst,
    input: InputEventPayload & { kind: 'mouse' },
  ): void {
    if (input.buttonNumber !== undefined) {
      burst.buttonNumbers.add(input.buttonNumber);
    }
    if (input.clickCount !== undefined) {
      burst.clickCount = Math.max(burst.clickCount, input.clickCount);
    }
    if (input.deltaX !== undefined) {
      burst.scrollDeltaX += input.deltaX;
    }
    if (input.deltaY !== undefined) {
      burst.scrollDeltaY += input.deltaY;
    }
  }

  private samplePoint(burst: ActiveBurst, point: Point): void {
    if (burst.sampledPoints.length < MAX_SAMPLED_POINTS) {
      burst.sampledPoints.push(point);
      return;
    }

    burst.sampledPoints[burst.sampledPoints.length - 1] = point;
  }

  private schedule(burst: ActiveBurst): void {
    clearBurstTimers(burst);
    const config = BURST_CONFIGS[burst.category];
    burst.idleTimer = setTimeout(() => this.close(burst), config.idleMs);
    const elapsed = Date.now() - burst.startedAtMs;
    const remaining = Math.max(0, config.maxMs - elapsed);
    burst.maxTimer = setTimeout(() => this.close(burst), remaining);
  }

  private close(burst: ActiveBurst): void {
    const key = burstKey(burst.category, burst.targetKey);
    if (this.activeBursts.get(key) !== burst) return;

    clearBurstTimers(burst);
    this.activeBursts.delete(key);
    this.onClose({
      trigger: this.toTrigger(burst),
      screenshotNeeded: burst.screenshotNeeded,
    });
  }

  private toTrigger(burst: ActiveBurst): InputBurstTrigger {
    const summary: InputBurst = {
      id: burst.id,
      category: burst.category,
      startedAt: burst.startedAt,
      endedAt: burst.endedAt,
      durationMs: Math.max(0, burst.lastEventMs - burst.startedAtMs),
      target: burst.target,
      eventCount: burst.eventCount,
      eventTypes: [...burst.eventTypes],
      startPoint: burst.startPoint,
      endPoint: burst.endPoint,
      bounds: burst.bounds,
      modifiers: burst.modifiers.size > 0 ? [...burst.modifiers] : undefined,
      text: burst.text || undefined,
      keyCodes: burst.keyCodes.size > 0 ? [...burst.keyCodes] : undefined,
      shortcut:
        burst.category === 'shortcut' || burst.category === 'submit'
          ? shortcutLabel([...burst.modifiers], [...burst.shortcutKeys])
          : undefined,
      buttonNumbers:
        burst.buttonNumbers.size > 0 ? [...burst.buttonNumbers] : undefined,
      clickCount: burst.clickCount || undefined,
      scrollDelta:
        burst.scrollDeltaX || burst.scrollDeltaY
          ? { x: burst.scrollDeltaX, y: burst.scrollDeltaY }
          : undefined,
      drag:
        burst.category === 'drag'
          ? {
              distance: Math.round(burst.dragDistance),
              sampledPoints: burst.sampledPoints,
            }
          : undefined,
    };

    return {
      type: 'input.burst',
      timestamp: burst.endedAt,
      target: burst.target,
      point: burst.endPoint,
      modifiers: summary.modifiers,
      burst: summary,
    };
  }

  private flushTargetSwitches(nextTargetKey: string): void {
    if (nextTargetKey === 'unknown') return;

    for (const burst of [...this.activeBursts.values()]) {
      if (burst.targetKey !== nextTargetKey) {
        this.close(burst);
      }
    }
  }

  private flushCategoryForTarget(
    category: InputBurstCategory,
    targetKey: string,
  ): void {
    const burst = this.activeBursts.get(burstKey(category, targetKey));
    if (burst) {
      this.close(burst);
    }
  }

  private flushNonWindowBursts(): void {
    for (const burst of [...this.activeBursts.values()]) {
      if (burst.category !== 'window') {
        this.close(burst);
      }
    }
  }

  private categoryFor(event: BridgeEvent): InputBurstCategory | undefined {
    switch (event.type) {
      case 'keyboard.text_input':
        return 'text';
      case 'keyboard.key_up':
        return this.keyUpCategory(event);
      case 'keyboard.shortcut':
        return 'shortcut';
      case 'keyboard.submit':
        return 'submit';
      case 'mouse.click':
      case 'mouse.context_menu':
        return 'click';
      case 'mouse.up':
        return this.mouseUpCategory(event);
      case 'mouse.drag':
        return 'drag';
      case 'mouse.scroll':
        return 'scroll';
      case 'window.changed':
        return 'window';
      case 'bridge.started':
      case 'bridge.stopped':
        return undefined;
    }
  }

  private keyUpCategory(event: BridgeEvent): InputBurstCategory | undefined {
    const targetKey = captureTargetKey(event.target);
    if (event.input?.kind === 'keyboard' && isSubmitKey(event.input.keyCode)) {
      return this.activeBursts.has(burstKey('submit', targetKey))
        ? 'submit'
        : undefined;
    }
    if (this.activeBursts.has(burstKey('shortcut', targetKey)))
      return 'shortcut';
    if (this.activeBursts.has(burstKey('text', targetKey))) return 'text';
    return undefined;
  }

  private mouseUpCategory(event: BridgeEvent): InputBurstCategory | undefined {
    const targetKey = captureTargetKey(event.target);
    if (this.activeBursts.has(burstKey('drag', targetKey))) return 'drag';
    if (this.activeBursts.has(burstKey('click', targetKey))) return 'click';
    return undefined;
  }
}

function burstKey(category: InputBurstCategory, targetKey: string): string {
  return `${targetKey}:${category}`;
}

function clearBurstTimers(burst: ActiveBurst): void {
  if (burst.idleTimer) clearTimeout(burst.idleTimer);
  if (burst.maxTimer) clearTimeout(burst.maxTimer);
  burst.idleTimer = undefined;
  burst.maxTimer = undefined;
}

function expandBounds(bounds: Rect | undefined, point: Point): Rect {
  if (!bounds) {
    return { x: point.x, y: point.y, width: 0, height: 0 };
  }

  const minX = Math.min(bounds.x, point.x);
  const minY = Math.min(bounds.y, point.y);
  const maxX = Math.max(bounds.x + bounds.width, point.x);
  const maxY = Math.max(bounds.y + bounds.height, point.y);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function distance(left: Point, right: Point): number {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function isControlText(text: string): boolean {
  return [...text].every(
    (character) =>
      character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
}

function keyboardLabel(
  input: InputEventPayload & { kind: 'keyboard' },
): string {
  if (isSubmitKey(input.keyCode)) return 'enter';
  const text = input.charactersIgnoringModifiers ?? input.characters;
  if (text && !isControlText(text)) return text;
  return `key:${input.keyCode}`;
}

function isSubmitKey(keyCode: number): boolean {
  return keyCode === 36 || keyCode === 76;
}

function shortcutLabel(
  modifiers: string[],
  keys: string[],
): string | undefined {
  if (modifiers.length === 0 && keys.length === 0) return undefined;
  return [...modifiers, ...keys].join('+');
}
