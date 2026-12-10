// Gate for deciding whether the model should search for an intervention for
// the user: nothing shown recently (outsideCooldown), and the last few minutes of
// activity are all the same task. Activity = stage-1 operations grouped by
// observation window (they land ~1-2 min after the fact; stage-2 actions lag
// ~10 min because the pipeline batches them). Same task = mean pairwise cosine
// similarity of the windows' embeddings (Gemini, cached per window).
import { getConfig } from '../config';
import * as activity from '../db/activity';
import type { WindowOps } from '../db/activity';
import type { Trigger } from '../../shared/types';
import { cosine, embedWindows } from './embed';
import { outsideCooldown } from './policy';

const MIN = 60_000;

/** Whether to look for an intervention now; `reason` says why not. */
export async function trigger(now = new Date()): Promise<Trigger> {
  const { dwell } = getConfig().policy;
  const no = (
    reason: Trigger['reason'],
    extra: Partial<Trigger> = {},
  ): Trigger => ({
    ok: false,
    reason,
    taskLabel: null,
    taskSince: null,
    similarity: null,
    ...extra,
  });

  // 1. Time since the last suggestion (includes Cmd+G assists).
  if (!outsideCooldown()) return no('cooldown');

  // 2. Observation windows in the time window; the newest must be recent.
  const nowMs = now.getTime();
  const windowStart = nowMs - dwell.windowMinutes * MIN;
  const rows = activity.windowsWithOpsSince(
    new Date(windowStart).toISOString(),
  );
  if (!rows.length) return no('no_recent_activity');
  const newest = rows[rows.length - 1];
  const taskLabel = newest.ops;
  const taskSince = Date.parse(rows[0].start_ts);
  const base = { taskLabel, taskSince };
  const lastEnd = Math.max(...rows.map(end));
  if (nowMs - lastEnd > dwell.maxStalenessMinutes * MIN)
    return no('stale', base);

  // 3. Enough of the time window is covered by activity to judge.
//   const covered = Math.min(nowMs, lastEnd) - Math.max(windowStart, taskSince);
//   if (covered < dwell.minCoverage * dwell.windowMinutes * MIN)
//     return no('low_coverage', base);

  // 4. The windows are about the same thing: mean pairwise similarity. A mean
  // (not a min) so one stray window (a glance at another app) doesn't veto.
  let similarity = 1;
  if (rows.length > 1) {
    let vecs: Map<string, Float32Array>;
    try {
      vecs = await embedWindows(rows);
    } catch (err) {
      console.warn('[trigger] embedding failed', err);
      return no('embedding_error', { ...base, error: String(err) });
    }
    const v = rows.map((r) => vecs.get(r.id)!);
    let sum = 0;
    let n = 0;
    for (let i = 0; i < v.length; i++)
      for (let j = i + 1; j < v.length; j++) {
        sum += cosine(v[i], v[j]);
        n++;
      }
    similarity = sum / n;
  }
  if (similarity < dwell.minSimilarity)
    return no('different_tasks', { ...base, similarity });

  return { ok: true, reason: 'same_task', ...base, similarity };
}

/** Human-readable skip reason for observations.skipped_reason. */
export function triggerSkipReason(t: Trigger): string {
  return t.similarity != null
    ? `dwell:${t.reason}(${t.similarity.toFixed(2)})`
    : `dwell:${t.reason}`;
}

const end = (r: WindowOps) => Date.parse(r.end_ts);
