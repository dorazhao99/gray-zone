/**
 * Captures -> observation windows: the input stage 1 reads.
 *
 * The recorder fires one capture per input burst (roughly one a second), while
 * the operation extractor expects what Tempo's own screen observer sent it —
 * several consecutive frames described together. One observation per burst would
 * both mis-model the pipeline (one "operation" per click) and cost one LLM call
 * per click, so consecutive captures are grouped into one window while they stay
 * in the same app, within `GROUP_SECONDS` of each other, up to `MAX_GROUP`
 * captures.
 *
 * This is a port of `cocreation_convert.py` plus the parts of `observer_data.py`
 * it reads the corpus through, with the flags fixed at the values the existing
 * corpus was built with.
 */
import { truncate } from '../capture/util';
import type { SemanticUiTreeNode } from '../capture/protocol';

/** Close a window after this much idle time. */
export const GROUP_SECONDS = 45;
/** Most captures in one window. */
export const MAX_GROUP = 8;
/** Cap on the on-screen text handed to stage 1. */
export const MAX_TRANSCRIPT_CHARS = 2500;

/** One capture directory, parsed into the fields the pipeline needs. */
export interface PipelineCapture {
  id: string;
  /** Unix seconds. */
  ts: number;
  app: string;
  bundleId: string;
  windowTitle: string;
  burst: Record<string, unknown>;
  actions: string[];
  denseCaption: string;
  enrichmentStatus: string;
  semanticTree: SemanticUiTreeNode[];
  treeLines: string[];
  hasScreenshot: boolean;
  screenshotPath?: string;
}

/** A window of captures, rendered as the observation text stage 1 reads. */
export interface Observation {
  /** The first capture's id — stable, sortable, and unique per window. */
  id: string;
  startTs: number;
  endTs: number;
  summary: string;
  transcription: string;
  appName: string;
  windowTitle: string;
  bundleId: string;
  captureIds: string[];
  /** The window's most recent screenshot, if any capture has one. */
  screenshotPath?: string;
}

/** An observation window plus what stage 1 read out of it. */
export interface AnnotatedObservation extends Observation {
  operations: string[];
}

export function contextLabel(capture: PipelineCapture): string {
  const title = capture.windowTitle.trim();
  if (title && capture.app) return `${capture.app} — ${title}`;
  return title || capture.app;
}

/**
 * One line describing what the user did during this capture.
 *
 * Prefers the enrichment's action captions. About a quarter of captures are pure
 * dwell or scroll with nothing worth captioning; for those a faithful label is
 * synthesised from the raw input burst rather than invented by a model.
 */
export function actionLabel(capture: PipelineCapture): string {
  const captions = capture.actions
    .map((action) => action.trim())
    .filter(Boolean);
  if (captions.length > 0) return captions.join(' ');
  return burstDescription(capture.burst, contextLabel(capture));
}

function clip(text: string, limit: number): string {
  const flat = text.replace(/[\n\r]/g, ' ');
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
}

function numberAt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Deterministic rendering of an input burst. Purely mechanical: it never asserts
 * anything the raw event log does not contain.
 */
export function burstDescription(
  burst: Record<string, unknown>,
  where = '',
): string {
  if (!burst || Object.keys(burst).length === 0) {
    return where ? `Idle in ${where}.` : 'Idle.';
  }

  const category = typeof burst.category === 'string' ? burst.category : '';
  const suffix = where ? ` in ${where}` : '';

  if (category === 'text') {
    const typed = typeof burst.text === 'string' ? burst.text.trim() : '';
    if (typed) return `Typed "${clip(typed, 160)}"${suffix}.`;
    return `Typed ${numberAt(burst.eventCount) ?? 0} keystrokes${suffix}.`;
  }

  if (category === 'shortcut' || category === 'submit') {
    const modifiers = Array.isArray(burst.modifiers)
      ? burst.modifiers.join('+')
      : '';
    const combo =
      (typeof burst.shortcut === 'string' && burst.shortcut) ||
      modifiers ||
      'a key';
    const verb = category === 'submit' ? 'Submitted with' : 'Pressed';
    return `${verb} ${combo}${suffix}.`;
  }

  if (category === 'click') {
    const point = (burst.endPoint ?? burst.startPoint) as
      | { x?: number; y?: number }
      | undefined;
    const count = numberAt(burst.clickCount) ?? 1;
    const verb =
      count === 1
        ? 'Clicked'
        : count === 2
          ? 'Double-clicked'
          : count === 3
            ? 'Triple-clicked'
            : `Clicked ${count}x`;
    if (point) {
      return `${verb} at (${Math.round(point.x ?? 0)}, ${Math.round(point.y ?? 0)})${suffix}.`;
    }
    return `${verb}${suffix}.`;
  }

  if (category === 'drag') {
    const distance = numberAt(
      (burst.drag as { distance?: unknown } | undefined)?.distance,
    );
    return `Dragged${distance === undefined ? '' : ` ${Math.round(distance)}px`}${suffix}.`;
  }

  if (category === 'scroll') {
    const dy =
      numberAt((burst.scrollDelta as { y?: unknown } | undefined)?.y) ?? 0;
    const direction = dy < 0 ? 'down' : dy > 0 ? 'up' : '';
    return `Scrolled ${direction}${suffix}.`.replace('  ', ' ');
  }

  if (category === 'window') {
    return where ? `Switched to ${where}.` : 'Switched windows.';
  }

  return `Interacted${suffix}.`;
}

/**
 * On-screen text for one capture. Prefers the enrichment's compact semantic tree
 * (element/content pairs); falls back to the flattened accessibility tree. Both
 * are exact on-screen text.
 */
export function captureTranscript(
  capture: PipelineCapture,
  maxChars = MAX_TRANSCRIPT_CHARS,
): string {
  if (capture.semanticTree.length > 0) {
    const lines: string[] = [];
    for (const node of capture.semanticTree) {
      const element = (node.uiElement ?? '').trim();
      const content = (node.content ?? '').trim();
      if (!content) continue;
      lines.push(
        `- ${element}${node.isUserFocused ? ' *focused*' : ''}: ${content}`,
      );
    }
    const text = lines.join('\n');
    if (text) return truncate(text, maxChars);
  }

  if (capture.treeLines.length > 0) {
    const body = capture.treeLines
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    if (body) return truncate(body, maxChars);
  }

  return '';
}

function clockOf(ts: number): string {
  const date = new Date(ts * 1000);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Timestamped action labels for the window, plus the frame description(s).
 *
 * A window may span several documents inside one app, so the window title is
 * emitted whenever it changes. The dense caption is emitted once per distinct
 * value: the recorder produces one per enrichment chunk, so it repeats across
 * roughly ten consecutive captures.
 */
export function buildSummary(group: PipelineCapture[]): string {
  const lines: string[] = [];
  let window = '';
  for (const capture of group) {
    const label = actionLabel(capture);
    if (!label) continue;
    if (capture.windowTitle && capture.windowTitle !== window) {
      window = capture.windowTitle;
      lines.push(`[Window: ${window}]`);
    }
    lines.push(`- ${clockOf(capture.ts)} ${label}`);
  }

  const captions: string[] = [];
  for (const capture of group) {
    const caption = capture.denseCaption;
    if (caption && !captions.includes(caption)) captions.push(caption);
  }

  if (captions.length > 0) {
    lines.push('');
    for (const caption of captions) lines.push(`Frame description: ${caption}`);
  }

  return lines.join('\n').trim();
}

/**
 * On-screen text for the window — the last capture that has any. Reading only
 * the final state keeps the prompt bounded and matches what the window's actions
 * produced.
 */
export function buildTranscription(group: PipelineCapture[]): string {
  for (let index = group.length - 1; index >= 0; index -= 1) {
    const text = captureTranscript(group[index]);
    if (text) return text;
  }
  return '';
}

/**
 * Consecutive captures -> observation windows.
 *
 * A window closes when the next capture is more than `GROUP_SECONDS` away, when
 * the focused app changes, or when it already holds `MAX_GROUP` captures.
 * Splitting on the window *title* instead fragments the corpus badly — every
 * browser navigation retitles the window — and `buildSummary` already records
 * title changes inline.
 */
export function groupCaptures(
  captures: PipelineCapture[],
): PipelineCapture[][] {
  const groups: PipelineCapture[][] = [];
  let current: PipelineCapture[] = [];

  const key = (capture: PipelineCapture): string =>
    capture.bundleId || capture.app;

  for (const capture of captures) {
    if (current.length > 0) {
      const previous = current[current.length - 1];
      const gap = capture.ts - previous.ts;
      if (
        gap > GROUP_SECONDS ||
        key(capture) !== key(previous) ||
        current.length >= MAX_GROUP
      ) {
        groups.push(current);
        current = [];
      }
    }
    current.push(capture);
  }

  if (current.length > 0) groups.push(current);
  return groups;
}

/** A window rendered into the sidecar shape stage 1 reads. Empty windows drop out. */
export function toObservation(
  group: PipelineCapture[],
): Observation | undefined {
  const summary = buildSummary(group);
  const transcription = buildTranscription(group);
  if (!summary && !transcription) return undefined;

  const first = group[0];
  const last = group[group.length - 1];
  return {
    id: first.id,
    startTs: first.ts,
    endTs: last.ts,
    summary,
    transcription,
    appName: last.app,
    windowTitle: last.windowTitle,
    bundleId: last.bundleId,
    captureIds: group.map((capture) => capture.id),
    screenshotPath: [...group]
      .reverse()
      .find((capture) => capture.hasScreenshot)?.screenshotPath,
  };
}

/**
 * The observation as the extractor sees it — the exact rendering
 * `runner._build_observation_text` produced from a transcription sidecar.
 */
export function observationText(observation: Observation): string {
  const parts: string[] = [];
  if (observation.appName) parts.push(`[Application: ${observation.appName}]`);
  if (observation.windowTitle)
    parts.push(`[Window: ${observation.windowTitle}]`);
  if (observation.summary) parts.push(`Summary: ${observation.summary}`);
  if (observation.transcription)
    parts.push(`\nTranscription:\n${observation.transcription}`);
  return parts.join('\n');
}
