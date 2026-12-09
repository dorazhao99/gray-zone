// Onboarding step 2: infer personal projects (Little, 1983) from the chosen
// history sources. Port of elicitation/projects.py:
//   map:    one call per 3-hour block → candidate projects with evidence
//   reduce: one call merging all block notes → distinct projects
// Text items (Claude Code prompts, capture captions) are rendered as log
// lines; raw screenshots are sampled and sent as images.
//
// Map results are cached per block in onboarding_blocks, keyed by a hash of
// the block's items + model + map prompt version, so a retry (or a later run
// over an overlapping window) only pays for new, changed, or failed blocks.
import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import PQueue from 'p-queue';
import type {
  InferredProject,
  OnboardingProgress,
  SourceSelection,
} from '../../shared/types';
import { getConfig } from '../config';
import * as repo from '../db/repo';
import { sourceFor } from '../history/sources';
import type { HistoryItem, TimeRange } from '../history/types';
import { imageBlock, structured, text } from '../llm/client';
import { onboardingMapPrompt, onboardingReducePrompt } from '../llm/prompts';
import { BlockProjects, InferredProjects } from '../llm/schemas';

const BLOCK_HOURS = 3;
const MAX_IMAGES_PER_BLOCK = 8;
const MAX_BLOCK_CHARS = 150_000;
const CONCURRENCY = 6;

export interface InferResult {
  runId: number;
  projects: InferredProject[];
  itemCount: number;
  blockCount: number;
  failedBlocks: string[];
  /** Blocks whose map result came from the cache. */
  cachedBlocks: number;
}

export async function inferProjects(
  sources: SourceSelection[],
  range: TimeRange,
  onProgress: (p: OnboardingProgress) => void = () => {},
): Promise<InferResult> {
  const model = getConfig().models.onboarding;
  const maxEdge = getConfig().observer.maxCaptureEdge;

  onProgress({
    phase: 'loading',
    done: 0,
    total: sources.length,
    message: 'Reading sources…',
  });
  const items: HistoryItem[] = [];
  for (const [i, sel] of sources.entries()) {
    const src = sourceFor(sel);
    for await (const it of src.listItems(range)) items.push(it);
    onProgress({
      phase: 'loading',
      done: i + 1,
      total: sources.length,
      message: `Read ${items.length} items`,
    });
  }
  items.sort((a, b) => a.ts.localeCompare(b.ts));

  const blocks = toBlocks(items);
  const names = [...blocks.keys()];
  const usage = { input_tokens: 0, output_tokens: 0 };
  const addUsage = (u: Anthropic.Beta.BetaUsage) => {
    usage.input_tokens += u.input_tokens;
    usage.output_tokens += u.output_tokens;
  };

  // Map (cached per block).
  const notes: Record<string, BlockProjects['projects']> = {};
  const failedBlocks: string[] = [];
  const keys = new Map(
    names.map((n) => [n, blockKey(blocks.get(n)!, model)] as const),
  );
  const cached = repo.getOnboardingBlocks([...keys.values()]);
  for (const n of names) {
    const hit = cached.get(keys.get(n)!);
    if (hit) notes[n] = hit as BlockProjects['projects'];
  }
  const todo = names.filter((n) => !(n in notes));
  const cachedBlocks = names.length - todo.length;
  let done = 0;
  const report = () =>
    onProgress({
      phase: 'map',
      done: cachedBlocks + done,
      total: names.length,
      message: `Reading block ${cachedBlocks + done}/${names.length}${cachedBlocks ? ` (${cachedBlocks} cached)` : ''}`,
    });
  report();
  const queue = new PQueue({ concurrency: CONCURRENCY });
  await Promise.all(
    todo.map((name) =>
      queue.add(async () => {
        try {
          const { output, usage: u } = await structured({
            model,
            schema: BlockProjects,
            system: onboardingMapPrompt.system,
            content: blockContent(name, blocks.get(name)!, maxEdge),
            effort: 'medium',
          });
          addUsage(u);
          notes[name] = output.projects;
          repo.putOnboardingBlock({
            key: keys.get(name)!,
            block: name,
            notes: output.projects,
            model,
            promptVersion: onboardingMapPrompt.version,
            usage: u,
          });
        } catch (err) {
          console.error(`onboarding: map ${name} failed`, err);
          failedBlocks.push(name);
        }
        done++;
        report();
      }),
    ),
  );
  if (names.length && failedBlocks.length === names.length)
    throw new Error(
      `All ${names.length} blocks failed; see the main-process log.`,
    );

  // Reduce.
  let projects: InferredProject[] = [];
  const withNotes = names.filter((n) => notes[n]?.length);
  if (withNotes.length) {
    onProgress({
      phase: 'reduce',
      done: 0,
      total: 1,
      message: 'Merging into projects…',
    });
    const body = withNotes
      .map((n) => `<block name="${n}">\n${JSON.stringify(notes[n])}\n</block>`)
      .join('\n\n');
    const { output, usage: u } = await structured({
      model,
      schema: InferredProjects,
      system: onboardingReducePrompt.system,
      content: [text(body)],
      effort: 'high',
      maxTokens: 32000,
    });
    addUsage(u);
    projects = output.projects;
  }

  const runId = repo.insertOnboardingRun({
    sources,
    since: range.since.toISOString(),
    until: range.until.toISOString(),
    itemCount: items.length,
    blockCount: names.length,
    map: notes,
    projects,
    model,
    promptVersion: `${onboardingMapPrompt.version}+${onboardingReducePrompt.version}`,
    usage,
  });
  onProgress({
    phase: 'done',
    done: 1,
    total: 1,
    message: `${projects.length} projects`,
  });
  return {
    runId,
    projects,
    itemCount: items.length,
    blockCount: names.length,
    failedBlocks,
    cachedBlocks,
  };
}

/**
 * Cache key for one block's map call: everything that determines its input
 * (items, model, prompt version, rendering limits). Screenshots are keyed by
 * path, not pixels.
 */
function blockKey(items: HistoryItem[], model: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        model,
        prompt: onboardingMapPrompt.version,
        limits: [BLOCK_HOURS, MAX_IMAGES_PER_BLOCK, MAX_BLOCK_CHARS],
        items: items.map((i) => [
          i.ts,
          i.app ?? null,
          i.windowTitle ?? null,
          i.text ?? null,
          i.imagePath ?? null,
        ]),
      }),
    )
    .digest('hex');
}

/** Items grouped into local 3-hour blocks named "YYYY-MM-DD_HHMM". */
function toBlocks(items: HistoryItem[]): Map<string, HistoryItem[]> {
  const out = new Map<string, HistoryItem[]>();
  for (const it of items) {
    const d = new Date(it.ts);
    d.setHours(d.getHours() - (d.getHours() % BLOCK_HOURS), 0, 0, 0);
    const name = `${localDate(d)}_${pad(d.getHours())}00`;
    out.set(name, [...(out.get(name) ?? []), it]);
  }
  return out;
}

function blockContent(
  name: string,
  items: HistoryItem[],
  maxEdge: number,
): Anthropic.Beta.BetaContentBlockParam[] {
  const start = new Date(items[0].ts);
  start.setHours(start.getHours() - (start.getHours() % BLOCK_HOURS), 0, 0, 0);
  const header = `# Activity ${name.slice(0, 10)} ${pad(start.getHours())}:00–${pad((start.getHours() + BLOCK_HOURS) % 24)}:00 (local), ${items.length} items`;

  const lines = items
    .filter((it) => it.text)
    .map((it) => {
      const where = [it.app, it.windowTitle].filter(Boolean).join(' · ');
      return `${clock(it.ts)} [${where}] ${redact(it.text!).replace(/\s+/g, ' ')}`;
    });
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    text(
      `${header}\n\n${capLines(lines, MAX_BLOCK_CHARS).join('\n') || '(no text in this block)'}`,
    ),
  ];

  const shots = items.filter((it) => it.imagePath && !it.text);
  const step = Math.max(1, Math.ceil(shots.length / MAX_IMAGES_PER_BLOCK));
  for (const it of shots.filter((_, i) => i % step === 0)) {
    try {
      const img = imageBlock(it.imagePath!, maxEdge);
      const where = [it.app, it.windowTitle].filter(Boolean).join(' · ');
      content.push(
        text(`Screenshot at ${clock(it.ts)}${where ? ` [${where}]` : ''}:`),
      );
      content.push(img);
    } catch {
      // unreadable image: skip
    }
  }
  return content;
}

/**
 * Mask things that look like credentials before text leaves the machine.
 * Captions and prompts sometimes transcribe keys verbatim.
 */
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}/g, // Anthropic / OpenAI
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
export function redact(s: string): string {
  return SECRET_PATTERNS.reduce((t, re) => t.replace(re, '[REDACTED]'), s);
}

/** Keep evenly spaced lines so the block fits in `max` chars. */
function capLines(lines: string[], max: number): string[] {
  const total = lines.reduce((n, l) => n + l.length + 1, 0);
  if (total <= max) return lines;
  const keepEvery = Math.ceil(total / max);
  return lines.filter((_, i) => i % keepEvery === 0);
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (ts: string) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
