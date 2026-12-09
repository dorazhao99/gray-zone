// Small helpers ported from reflection/observer/src/shared.
import type { CaptureTrigger, InputBurstTrigger, TargetInfo } from './protocol';
/** Extract a human-readable message from an unknown thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Coerce an unknown thrown value into an `Error` without losing the original when possible. */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

const AUTH_PATTERNS = [
  'api key not valid',
  'api_key_invalid',
  'api key expired',
  'invalid x-api-key',
  'invalid api key',
  'authentication_error',
  'permission_denied',
  'permission denied',
  'unauthenticated',
  'unauthorized',
];

/**
 * True when the provider rejected the API key. Nothing about the request is
 * wrong, so it must never count toward giving up on the work: it is parked, like
 * being offline, until the key is fixed and the app restarted.
 */
export function isAuthError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 401 || status === 403) return true;
  const message = (
    typeof error === 'string' ? error : errorMessage(error)
  ).toLowerCase();
  return AUTH_PATTERNS.some((pattern) => message.includes(pattern));
}

/** Resolve after `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `worker` over `items` with at most `limit` in flight, in index order. */
export async function mapLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

/** Truncate `value` to at most `length` characters, appending an ellipsis when clipped. */
export function truncate(value: string, length: number): string {
  if (value.length <= length) return value;
  return `${value.slice(0, Math.max(0, length - 3))}...`;
}

/** Return the input with duplicate values removed, preserving first-seen order. */
export function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

/** Any record carrying capture triggers (CaptureRecord, QueuedRecord, …). */
interface TriggerCarrier {
  trigger: CaptureTrigger;
  triggers?: CaptureTrigger[];
}

/** The full trigger list for a record, falling back to the single primary trigger. */
export function captureTriggers(record: TriggerCarrier): CaptureTrigger[] {
  return record.triggers?.length ? record.triggers : [record.trigger];
}

export function isInputBurstTrigger(
  trigger: CaptureTrigger,
): trigger is InputBurstTrigger {
  return trigger.type === 'input.burst';
}

export function inputBurstTriggers(
  record: TriggerCarrier,
): InputBurstTrigger[] {
  return captureTriggers(record).filter(isInputBurstTrigger);
}

/** Stable identity key for a capture target (window > process > bundle). */
export function captureTargetKey(target: TargetInfo | undefined): string {
  if (target?.pid !== undefined && target.windowId !== undefined)
    return `${target.pid}:window:${target.windowId}`;
  if (target?.pid !== undefined) return `${target.pid}:process`;
  if (target?.bundleId) return `bundle:${target.bundleId}`;
  return 'unknown';
}

/** The Gemini key used for captions and stages 1–2, from the environment / .env. */
export function geminiApiKey(): string | undefined {
  return [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.OBSERVER_GEMINI_API_KEY,
  ]
    .map((value) => value?.trim())
    .find((value) => value);
}

// Naive local timestamps ("2026-08-17 20:31:24.057000") used by the pipeline.
export function naiveLocal(date: Date): string {
  const pad = (value: number, width = 2): string =>
    String(value).padStart(width, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.` +
    `${pad(date.getMilliseconds(), 3)}000`
  );
}
function epoch(timestamp: string): number {
  return Date.parse(`${timestamp.slice(0, 10)}T${timestamp.slice(11, 23)}Z`);
}
export function minutesBetween(start: string, end: string): number {
  return (epoch(end) - epoch(start)) / 60000;
}
export function secondsBetween(start: string, end: string): number {
  return (epoch(end) - epoch(start)) / 1000;
}
