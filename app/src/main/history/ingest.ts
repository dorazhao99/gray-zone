// Stage 1a: load history items into SQLite, chunk them into time-windowed
// episodes, and summarise each episode with Claude (vision).
import type Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../config';
import * as repo from '../db/repo';
import { imageBlock, structured, text } from '../llm/client';
import { ingestPrompt } from '../llm/prompts';
import { EpisodeSummary } from '../llm/schemas';
import { ActivityLogSource } from './activityLogSource';
import { ClaudeCodeSource } from './claudeCodeSource';
import { screenshotSource } from './sources';
import type { HistorySource } from './types';

/** Max screenshots sent per episode (sampled evenly). */
const MAX_IMAGES_PER_EPISODE = 6;

export function configuredSources(): HistorySource[] {
  const c = getConfig();
  const sources: HistorySource[] = [];
  if (c.historyScreenshotDir)
    sources.push(
      screenshotSource(c.historyScreenshotDir, c.historyScreenshotMode),
    );
  if (c.historyActivityLogPath)
    sources.push(new ActivityLogSource(c.historyActivityLogPath));
  if (c.historyClaudeCodeDir)
    sources.push(new ClaudeCodeSource(c.historyClaudeCodeDir));
  return sources;
}

export async function runIngestion(
  log: (msg: string) => void = console.log,
): Promise<{ items: number; episodes: number }> {
  let items = 0;
  for (const src of configuredSources()) {
    for await (const it of src.listItems()) {
      if (repo.insertHistoryItem({ source: src.id, ...it }) != null) items++;
    }
    log(`ingest: loaded ${src.id}`);
  }

  const pending = repo.unepisodedHistoryItems();
  const chunks = chunkByWindow(pending, getConfig().history.episodeMinutes);
  let episodes = 0;
  for (const chunk of chunks) {
    // TODO(research): batch this (Message Batches API) for large histories.
    await summariseEpisode(chunk);
    episodes++;
    log(`ingest: episode ${episodes}/${chunks.length}`);
  }
  return { items, episodes };
}

function chunkByWindow(
  rows: repo.HistoryRow[],
  minutes: number,
): repo.HistoryRow[][] {
  const out: repo.HistoryRow[][] = [];
  let cur: repo.HistoryRow[] = [];
  let start = 0;
  for (const r of rows) {
    const t = Date.parse(r.ts);
    if (cur.length && t - start > minutes * 60_000) {
      out.push(cur);
      cur = [];
    }
    if (!cur.length) start = t;
    cur.push(r);
  }
  if (cur.length) out.push(cur);
  return out;
}

async function summariseEpisode(rows: repo.HistoryRow[]) {
  const model = getConfig().models.ingest;
  const withImages = rows.filter((r) => r.image_path);
  const step = Math.max(
    1,
    Math.ceil(withImages.length / MAX_IMAGES_PER_EPISODE),
  );
  const sampled = withImages.filter((_, i) => i % step === 0);

  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  const metaLines = rows
    .filter((r) => r.app || r.window_title || r.text)
    .map(
      (r) =>
        `${r.ts} | ${r.app ?? ''} | ${r.window_title ?? ''} | ${r.text ?? ''}`,
    );
  if (metaLines.length)
    content.push(text(`Activity log:\n${metaLines.join('\n')}`));
  for (const r of sampled) {
    content.push(text(`Screenshot at ${r.ts}:`));
    content.push(imageBlock(r.image_path!));
  }
  if (!content.length) return;

  const { output } = await structured({
    model,
    schema: EpisodeSummary,
    system: ingestPrompt.system,
    content,
    effort: 'low',
  });
  repo.insertEpisode({
    startTs: rows[0].ts,
    endTs: rows[rows.length - 1].ts,
    summary: output.summary,
    activities: output.activities,
    sourceItemIds: rows.map((r) => r.id),
    model,
    promptVersion: ingestPrompt.version,
  });
}
