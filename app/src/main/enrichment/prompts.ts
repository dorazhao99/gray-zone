import type {
  CaptureRecord,
  CaptureSemanticTreeUpdate,
  InputBurst,
  InputBurstTrigger,
  Point,
  TargetInfo,
} from '../capture/protocol';
import { truncate } from '../capture/util';
import { unique } from '../capture/util';
import { captureTargetKey, inputBurstTriggers } from '../capture/util';
import denseImageOutputFormat from './prompts/dense-image-output.txt?raw';
import observerChunkLabelingPrompt from './prompts/observer-chunk-labeling.txt?raw';

const MAX_TEXT_VALUE_CHARS = 1200;
const MAX_CHUNK_LOG_CHARS = 48000;
const MAX_ACTION_EVIDENCE_LINES = 24;
const MAX_SEMANTIC_HISTORY_CHARS = 14000;

export interface CaptureChunkPromptInput {
  records: CaptureRecord[];
  previousTarget?: TargetInfo;
  reason?: string;
  semanticHistoryByContext?: ReadonlyMap<string, CaptureSemanticTreeUpdate[]>;
}

export function buildCaptureChunkEnrichmentPrompt(
  input: CaptureChunkPromptInput,
): string {
  const logs = [
    `Chunk reason: ${input.reason ?? 'scheduled'}`,
    `Frame count: ${input.records.length}`,
    '',
    'Recent Semantic Tree History:',
    formatSemanticHistoryForKeys(
      unique(input.records.map((record) => semanticContextKey(record.target))),
      input.semanticHistoryByContext,
    ),
    '',
    ...input.records.map((record, index) =>
      formatCaptureFrame(
        record,
        index,
        index === 0 ? input.previousTarget : input.records[index - 1]?.target,
      ),
    ),
  ].join('\n');

  return observerChunkLabelingPrompt
    .replace('{{OUTPUT_FORMAT}}', denseImageOutputFormat)
    .replace('{{LOGS}}', truncate(logs, MAX_CHUNK_LOG_CHARS));
}

function formatCaptureFrame(
  record: CaptureRecord,
  index: number,
  previousTarget: TargetInfo | undefined,
): string {
  const frameNumber = index + 1;

  return [
    `Frame ${frameNumber} Event:`,
    `Context key: ${semanticContextKey(record.target)}`,
    `Target: ${formatTargetBrief(record.target)}`,
    formatCursorPositions(record),
    'Input events:',
    formatActionEvidence(record, previousTarget),
    '',
  ].join('\n');
}

function formatSemanticHistoryForKeys(
  keys: string[],
  semanticHistoryByContext:
    | ReadonlyMap<string, CaptureSemanticTreeUpdate[]>
    | undefined,
): string {
  if (!semanticHistoryByContext) return 'No previous semantic tree history.';

  return keys
    .map((key) => {
      const history = semanticHistoryByContext.get(key) ?? [];
      if (history.length === 0)
        return `Context: ${key}\nRecent semantic tree events: NONE`;
      return [
        `Context: ${key}`,
        'Recent semantic tree events for this context, oldest to newest:',
        truncate(
          JSON.stringify(history.slice(-5), null, 2),
          MAX_SEMANTIC_HISTORY_CHARS,
        ),
      ].join('\n');
    })
    .join('\n\n');
}

function formatActionEvidence(
  record: CaptureRecord,
  previousTarget?: TargetInfo,
): string {
  const triggers = inputBurstTriggers(record);
  const lines = [
    ...formatTargetTransitionEvidenceLines(record, previousTarget),
    ...formatGroupedActionEvidenceLines(record, triggers),
  ];
  if (lines.length === 0) return 'No actions recorded.';

  return lines
    .slice(0, MAX_ACTION_EVIDENCE_LINES)
    .map((line) => `\t${line}`)
    .join('\n');
}

function formatTargetTransitionEvidenceLines(
  record: CaptureRecord,
  previousTarget: TargetInfo | undefined,
): string[] {
  if (
    !previousTarget ||
    captureTargetKey(previousTarget) === captureTargetKey(record.target)
  )
    return [];
  return [
    `Switched focus from ${formatTargetBrief(previousTarget)} to ${formatTargetBrief(record.target)}`,
  ];
}

function formatGroupedActionEvidenceLines(
  record: CaptureRecord,
  triggers: InputBurstTrigger[],
): string[] {
  const lines: string[] = [];
  let index = 0;

  while (index < triggers.length) {
    const burst = triggers[index].burst;
    if (burst.category !== 'scroll') {
      const line = formatActionEvidenceLine(record, burst, index + 1);
      if (line) lines.push(line);
      index += 1;
      continue;
    }

    const direction = scrollDirection(burst.scrollDelta);
    let endIndex = index;
    while (
      endIndex + 1 < triggers.length &&
      triggers[endIndex + 1].burst.category === 'scroll' &&
      scrollDirection(triggers[endIndex + 1].burst.scrollDelta) === direction
    ) {
      endIndex += 1;
    }

    lines.push(
      formatScrollGroupEvidenceLine(
        record,
        triggers,
        index,
        endIndex,
        direction,
      ),
    );
    index = endIndex + 1;
  }

  return lines;
}

function formatActionEvidenceLine(
  record: CaptureRecord,
  burst: InputBurst,
  index: number,
): string | undefined {
  const prefix = `Input ${index}:`;
  switch (burst.category) {
    case 'text':
      if (!burst.text) return undefined;
      return `${prefix} Typed ${JSON.stringify(truncate(burst.text ?? '', MAX_TEXT_VALUE_CHARS))}`;
    case 'submit':
      return `${prefix} Submitted with ${burst.shortcut ?? 'Enter'}`;
    case 'shortcut':
      return `${prefix} Pressed shortcut ${burst.shortcut ?? burst.keyCodes?.join('+') ?? 'unknown'}`;
    case 'click':
      return `${prefix} Mouse clicked ${formatButtons(burst.buttonNumbers)} ${formatClickCount(burst.clickCount)}${formatPointerHint(record, burst.endPoint ?? burst.startPoint)}`;
    case 'drag':
      if (Math.round(burst.drag?.distance ?? 0) <= 0) return undefined;
      return `${prefix} Mouse dragged from ${formatRelativePoint(record, burst.startPoint)} to ${formatRelativePoint(record, burst.endPoint)} (${Math.round(burst.drag?.distance ?? 0)}pt)`;
    case 'scroll':
      return `${prefix} Scrolled ${scrollDirection(burst.scrollDelta)}${formatPointerHint(record, burst.endPoint ?? burst.startPoint)}`;
    case 'window':
      return `${prefix} Switched focus to ${formatTargetBrief(burst.target) ?? formatTargetBrief(record.target) ?? 'unknown target'}`;
  }
}

function formatScrollGroupEvidenceLine(
  record: CaptureRecord,
  triggers: InputBurstTrigger[],
  startIndex: number,
  endIndex: number,
  direction: string,
): string {
  const count = endIndex - startIndex + 1;
  const prefix =
    startIndex === endIndex
      ? `Input ${startIndex + 1}:`
      : `Inputs ${startIndex + 1}-${endIndex + 1}:`;
  const lastBurst = triggers[endIndex].burst;
  const distance = count === 1 ? '' : count === 2 ? ' twice' : ' repeatedly';
  return `${prefix} Scrolled ${direction}${distance}${formatPointerHint(record, lastBurst.endPoint ?? lastBurst.startPoint)}`;
}

function formatCursorPositions(record: CaptureRecord): string {
  const points = inputBurstTriggers(record)
    .filter((trigger) => isPromptVisibleBurst(trigger.burst))
    .flatMap((trigger) => [trigger.burst.startPoint, trigger.burst.endPoint])
    .filter((point): point is Point => point !== undefined);

  if (points.length === 0) return '';
  const first = formatRelativePoint(record, points[0]);
  const last = formatRelativePoint(record, points[points.length - 1]);
  return points.length === 1 || first === last
    ? `Cursor position: ${first}`
    : `Cursor positions: ${first} to ${last}`;
}

function isPromptVisibleBurst(burst: InputBurst): boolean {
  if (burst.category === 'text') return Boolean(burst.text);
  if (burst.category === 'drag')
    return Math.round(burst.drag?.distance ?? 0) > 0;
  return true;
}

function formatButtons(buttons: number[] | undefined): string {
  if (!buttons?.length) return 'mouse';
  return buttons
    .map((button) => {
      if (button === 0) return 'left';
      if (button === 1) return 'right';
      if (button === 2) return 'middle';
      return `button${button}`;
    })
    .join('+');
}

function formatClickCount(clickCount: number | undefined): string {
  if (!clickCount || clickCount <= 1) return 'once';
  if (clickCount === 2) return 'twice';
  return `${clickCount} times`;
}

function scrollDirection(delta: Point | undefined): string {
  if (!delta) return 'unknown direction';
  const vertical = Math.abs(delta.y) >= Math.abs(delta.x);
  if (vertical) {
    if (delta.y > 0) return 'up';
    if (delta.y < 0) return 'down';
  }
  if (delta.x > 0) return 'right';
  if (delta.x < 0) return 'left';
  return 'no movement';
}

export function semanticContextKey(target: TargetInfo | undefined): string {
  return `${target?.bundleId ?? 'unknown'} | ${target?.windowTitle ?? 'unknown'}`;
}

function formatTargetBrief(target: TargetInfo | undefined): string | undefined {
  if (!target) return undefined;
  return [
    target.appName,
    target.windowTitle ? JSON.stringify(target.windowTitle) : undefined,
  ]
    .filter(Boolean)
    .join(' ');
}

function formatPoint(point: Point | undefined): string | undefined {
  if (!point) return undefined;
  return `(${Math.round(point.x)}, ${Math.round(point.y)})`;
}

function formatRelativePoint(
  record: CaptureRecord,
  point: Point | undefined,
): string {
  if (!point) return 'unknown position';
  const relativePoint = pointToRelativePoint(record, point);
  if (!relativePoint) return `screen=${formatPoint(point)}`;
  const outside = relativePoint.inBounds ? '' : ' outside-window';
  return `(${relativePoint.x}, ${relativePoint.y})${outside}`;
}

function formatPointerHint(
  record: CaptureRecord,
  point: Point | undefined,
): string {
  return point ? ` at ${formatRelativePoint(record, point)}` : '';
}

function pointToRelativePoint(
  record: CaptureRecord,
  point: Point,
): { x: number; y: number; inBounds: boolean } | undefined {
  const bounds = record.target.bounds;
  if (!bounds || !record.screenshot) return undefined;

  const relativeX = (point.x - bounds.x) / bounds.width;
  const relativeY = (point.y - bounds.y) / bounds.height;
  return {
    x: Math.round(relativeX * 1000),
    y: Math.round(relativeY * 1000),
    inBounds:
      relativeX >= 0 && relativeX <= 1 && relativeY >= 0 && relativeY <= 1,
  };
}
