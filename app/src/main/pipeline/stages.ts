/**
 * Stage 1 (observations -> operations) and stage 2 (operations -> actions).
 *
 * Both are ports of the co-creation pipeline's own steps —
 * `pipelines/observation_to_operation.py` and `pipelines/operations_to_actions.py`
 * — with the offline harness's batching rule
 * (`experiments/runner.py::_create_batches`) kept intact, so a batch here is the
 * same object a batch was there.
 */
import {
  ACTION_GENERATION_PROMPT,
  OPERATION_EXTRACTION_PROMPT,
  formatPrompt,
} from './prompts';
import { observationText, type Observation } from './observations';
import { secondsBetween } from '../capture/util';
import type { GeminiTextModel } from './gemini';
import type { GraphEntity } from './GraphStore';

/** A batch closes on a gap longer than this, matching `--buffer-time-threshold`. */
export const BUFFER_TIME_THRESHOLD_SECONDS = 300;
/** …or at this many operations, matching `--buffer-max-size`. */
export const BUFFER_MAX_SIZE = 20;

export interface ExtractedOperation {
  text: string;
  reasoning?: string;
  confidence?: string;
  decay?: string;
  context?: Record<string, unknown>;
}

/** Stage 1: one call per observation window. */
export async function extractOperations(
  model: GeminiTextModel,
  observation: Observation,
  userName: string,
): Promise<ExtractedOperation[]> {
  const prompt = formatPrompt(OPERATION_EXTRACTION_PROMPT, {
    observation_text: observationText(observation),
    user_name: userName,
  });

  const data = await model.json<unknown>(prompt);
  const list = Array.isArray(data)
    ? data
    : (((data as { operations?: unknown })?.operations as unknown[]) ?? []);

  const operations: ExtractedOperation[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!text) continue;
    operations.push({
      text,
      reasoning: asText(item.reasoning),
      confidence: asScore(item.confidence),
      decay: asScore(item.decay),
      context: asContext(item.context),
    });
  }
  return operations;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The model returns 1–10 as either a number or a string; the corpus stores strings. */
function asScore(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return asText(value);
}

/** Gemini sometimes hands back a JSON-encoded string where an object was asked for. */
function asContext(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === 'object')
        return parsed as Record<string, unknown>;
    } catch {
      return { raw: value };
    }
  }
  return undefined;
}

/**
 * Group operations the way the production buffer would: a new batch starts when
 * the gap to the previous operation is longer than the threshold, or when the
 * current one is full.
 */
export function createBatches(
  operations: GraphEntity[],
  timeThresholdSeconds = BUFFER_TIME_THRESHOLD_SECONDS,
  maxSize = BUFFER_MAX_SIZE,
): GraphEntity[][] {
  if (operations.length === 0) return [];

  const sorted = [...operations].sort((left, right) =>
    left.timestamp_start.localeCompare(right.timestamp_start),
  );
  const batches: GraphEntity[][] = [];
  let current: GraphEntity[] = [sorted[0]];

  for (const operation of sorted.slice(1)) {
    const previous = current[current.length - 1];
    const gap = secondsBetween(
      previous.timestamp_start,
      operation.timestamp_start,
    );
    if (gap > timeThresholdSeconds || current.length >= maxSize) {
      batches.push(current);
      current = [operation];
    } else {
      current.push(operation);
    }
  }
  batches.push(current);
  return batches;
}

export interface ActionItem {
  text: string;
  reasoning?: string;
  confidence?: string;
  decay?: string;
  goalHint?: string;
  metadata?: Record<string, unknown>;
  operationIds: number[];
}

interface RawSegment {
  start_index?: unknown;
  end_index?: unknown;
  action?: Record<string, unknown>;
}

/** Stage 2: one call per batch, segmenting it and naming one action per segment. */
export async function buildActions(
  model: GeminiTextModel,
  batch: GraphEntity[],
  options: { userName: string; goals: string[] },
): Promise<ActionItem[]> {
  const prompt = formatPrompt(ACTION_GENERATION_PROMPT, {
    operations_list: batch
      .map(
        (operation, index) =>
          `${index + 1}. ${isoish(operation.timestamp_start)} - ${operation.text}`,
      )
      .join('\n'),
    // The +C study conditions injected an onboarding interview here; production
    // runs leave it empty and so do we.
    user_context: '',
    user_name: options.userName,
    current_goals:
      options.goals.length > 0
        ? options.goals.map((goal) => `- ${goal}`).join('\n')
        : 'No goals established yet.',
  });

  const data = await model.json<{ segments?: unknown }>(prompt);
  return parseActionItems(data, batch);
}

function isoish(timestamp: string): string {
  return timestamp.replace(' ', 'T');
}

/**
 * The model's segmentation, checked against the batch it was given.
 *
 * Segments have to be contiguous, non-overlapping and cover every operation; a
 * segmentation that is not is not repaired, it is discarded, and the batch falls
 * back to a single action over the whole span — the same fallback the Python
 * builder takes, and an honest one, since a partial segmentation would silently
 * drop operations out of the graph.
 */
export function parseActionItems(
  data: { segments?: unknown },
  batch: GraphEntity[],
): ActionItem[] {
  const raw = Array.isArray(data?.segments)
    ? (data.segments as RawSegment[])
    : [];
  const indexed = raw
    .map((segment) => ({
      start: Number(segment.start_index),
      end: Number(segment.end_index),
      payload: segment.action ?? {},
    }))
    .filter(
      (segment) =>
        Number.isInteger(segment.start) && Number.isInteger(segment.end),
    )
    .sort((left, right) => left.start - right.start);

  const covered: number[] = [];
  let valid = indexed.length > 0;
  for (const segment of indexed) {
    if (
      !(
        segment.start >= 1 &&
        segment.start <= segment.end &&
        segment.end <= batch.length
      )
    ) {
      valid = false;
      break;
    }
    for (let index = segment.start; index <= segment.end; index += 1)
      covered.push(index);
  }
  if (valid && covered.length !== batch.length) valid = false;
  if (valid) {
    covered.sort((left, right) => left - right);
    valid = covered.every((value, index) => value === index + 1);
  }

  if (!valid) return [fallbackAction(batch)];

  const actions: ActionItem[] = [];
  for (const segment of indexed) {
    const operations = batch.slice(segment.start - 1, segment.end);
    const payload = segment.payload;
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    actions.push({
      text: text || fallbackText(operations),
      reasoning: asText(payload.reasoning),
      confidence: asScore(payload.confidence),
      decay: asScore(payload.decay),
      goalHint: asText(payload.goal_hint),
      metadata: asContext(payload.metadata),
      operationIds: operations.map((operation) => operation.id),
    });
  }
  return actions;
}

export function fallbackAction(batch: GraphEntity[]): ActionItem {
  return {
    text: fallbackText(batch),
    operationIds: batch.map((operation) => operation.id),
  };
}

function fallbackText(operations: GraphEntity[]): string {
  const first = operations[0]?.timestamp_start.slice(11, 16) ?? '';
  const last =
    operations[operations.length - 1]?.timestamp_start.slice(11, 16) ?? '';
  return `Activity during ${first} - ${last}`;
}
