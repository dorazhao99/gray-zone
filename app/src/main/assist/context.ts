// The last few minutes of activity, rendered as text for the assist: one
// block per observation window (the activity pipeline's stage-1 unit) with
// its time span, app / window, the operations extracted from it, and a screen
// caption. Captures newer than the last window (stage 1 runs a minute or two
// behind) are listed raw at the end, and a fresh screenshot covers "now".
import type Anthropic from '@anthropic-ai/sdk';
import { naiveLocal } from '../capture/util';
import type { CaptureEnrichment } from '../capture/protocol';
import { getConfig } from '../config';
import * as activity from '../db/activity';
import { captureScreen } from '../observer/capture';

export interface RecentContext {
  /** History of the last N minutes, oldest first; the last line is "now". */
  text: string;
  /** Fresh screenshot of the primary display, if it could be taken. */
  screenshot: Anthropic.Beta.BetaImageBlockParam | null;
  screenshotPath: string | null;
  /** App / window of the newest capture (the user's current focus). */
  app: string | null;
  windowTitle: string | null;
  captureCount: number;
}

const MAX_CAPTION = 1200;
const MAX_TEXT = 60_000;

export async function recentContext(
  minutes: number,
  /** Why the assist is running, shown to the model (hotkey vs dwell). */
  reason: string,
): Promise<RecentContext> {
  const c = getConfig();
  const since = new Date(Date.now() - minutes * 60_000);
  const sinceIso = since.toISOString();
  const captures = activity.capturesSince(sinceIso);
  const byId = new Map(captures.map((cap) => [cap.id, cap]));
  const windows = activity.observationWindowsSince(sinceIso);

  const lines: string[] = [];
  let covered = '';
  for (const w of windows) {
    const ids = parseIds(w.capture_ids);
    const last = ids.at(-1);
    if (last && last > covered) covered = last;
    const where = [w.app, w.window_title].filter(Boolean).join(' — ');
    lines.push(
      '',
      `## ${clock(w.start_ts)}–${clock(w.end_ts)} ${where || 'Unknown app'}`,
    );
    const ops = (w.ops ?? '').split('\n').filter(Boolean);
    lines.push(
      ...(ops.length
        ? ops.map((o) => `- ${o}`)
        : ['- (no operation extracted)']),
    );
    // Screen content: the newest captioned capture in the window.
    const caption = [...ids]
      .reverse()
      .map((id) => parse(byId.get(id)?.enrichment_json ?? null)?.denseCaption)
      .find(Boolean);
    if (caption) lines.push(`  Screen: ${clip(caption.replace(/\s+/g, ' '))}`);
  }

  // Captures stage 1 has not reached yet.
  const pending = captures.filter((cap) => cap.id > covered);
  if (pending.length) {
    lines.push('', '## Not yet summarised (most recent)');
    let lastWhere: string | null = null;
    for (const cap of pending) {
      const where = [cap.app, cap.window_title].filter(Boolean).join(' — ');
      if (where !== lastWhere) {
        lines.push(`[${where || 'Unknown app'}]`);
        lastWhere = where;
      }
      const e = parse(cap.enrichment_json);
      const acts = (e?.actions ?? []).map((a) => a.caption).filter(Boolean);
      lines.push(
        `  ${clock(cap.ts)} ${acts.length ? acts.join('; ') : `(${cap.trigger_kind ?? 'capture'})`}`,
      );
      if (e?.denseCaption)
        lines.push(`  Screen: ${clip(e.denseCaption.replace(/\s+/g, ' '))}`);
    }
  }

  let history = lines.join('\n').trim();
  if (history.length > MAX_TEXT) history = '…' + history.slice(-MAX_TEXT);

  const text = [
    `# Activity in the last ${minutes} minutes (now: ${naiveLocal(new Date()).slice(0, 19)})`,
    history ||
      '(no activity recorded in this window: observing may be paused; rely on the screenshot)',
    `\n${reason} The screenshot shows the screen at this moment.`,
  ].join('\n');

  let screenshot: Anthropic.Beta.BetaImageBlockParam | null = null;
  let screenshotPath: string | null = null;
  try {
    const shot = await captureScreen({
      maxEdge: c.observer.maxCaptureEdge,
      saveDir: `${c.dataDir}/assist`,
    });
    screenshotPath = shot.path;
    screenshot = {
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: shot.png.toString('base64'),
      },
    };
  } catch (err) {
    console.warn('[assist] screenshot failed', err);
  }

  const last = captures.at(-1);
  return {
    text,
    screenshot,
    screenshotPath,
    app: last?.app ?? null,
    windowTitle: last?.window_title ?? null,
    captureCount: captures.length,
  };
}

function parseIds(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v)
      ? v.filter((x) => typeof x === 'string').sort()
      : [];
  } catch {
    return [];
  }
}

function parse(json: string | null): CaptureEnrichment | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as CaptureEnrichment;
  } catch {
    return null;
  }
}

const clip = (s: string) =>
  s.length > MAX_CAPTION ? s.slice(0, MAX_CAPTION) + '…' : s;

/** ISO UTC → local HH:MM:SS. */
const clock = (iso: string) => naiveLocal(new Date(iso)).slice(11, 19);
