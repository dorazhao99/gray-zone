// Assist, run from the hotkey (Cmd+G) or the dwell trigger: last N minutes of
// activity → project-search agent → (project) weighted objectives + background
// proposal, or (no project) a plain proactive suggestion. Logged as
// observation → detection (full output) → proposal. Suggestion only: executor
// 'none'. The live loop then scores the proposal (score.ts) before showing it.
import { getConfig } from '../config';
import * as repo from '../db/repo';
import { assistPrompts, assistSearchPrompt } from '../llm/prompts';
import type { AssistBaseline, AssistMatch } from '../llm/schemas';
import type { Objective, Proposal } from '../../shared/types';
import type { RecentContext } from './context';
import type { ProjectMatch } from './fsAgent';
import { devEvent } from '../notify/devHud';
import { recentContext } from './context';
import { searchProjects } from './fsAgent';
import {
  projectObjectives,
  proposeBaseline,
  proposeForProject,
} from './propose';

export const NO_PROJECT_MATCH = 'NO PROJECT MATCH';

export type AssistSource = 'hotkey' | 'dwell';

export interface AssistOptions {
  source: AssistSource;
  /** Why it is running, told to the model (e.g. "same task for 6 min"). */
  reason: string;
  /** Reuse this observations row (the dwell trigger's) instead of a new one. */
  observationId?: number;
  onProgress?: (message: string, chips?: string[]) => void;
}

export interface AssistOutcome {
  proposal: Proposal;
  chips: string[];
  subtitle: string;
  /** What the scorer needs. */
  ctx: RecentContext;
  match: ProjectMatch;
  /** The project's objectives (empty without a project match). */
  objectives: Objective[];
  /** Full proposer output (weights, all candidates, choice). */
  result: AssistMatch | AssistBaseline;
}

export async function runAssist(opts: AssistOptions): Promise<AssistOutcome> {
  const c = getConfig();
  const t0 = Date.now();
  const minutes = c.assist.contextMinutes;
  const onProgress = opts.onProgress ?? (() => {});
  const prompts = assistPrompts(opts.source);

  onProgress(`Reading your last ${minutes} minutes…`);
  const ctx = await recentContext(minutes, opts.reason);

  onProgress('Searching your projects…');
  const search = await searchProjects(ctx);
  const m = search.match;

  devEvent({
    kind: 'assist',
    ok: m.match,
    title: m.match ? `project: ${m.project}` : 'NO PROJECT MATCH',
    detail: `task: ${m.immediate_task}\n${m.reason}\n(${search.trace.length} tool calls, ${ctx.captureCount} captures)`,
  });
  const objectives = m.project ? projectObjectives(m.project) : [];
  let chips: string[];
  let subtitle: string;
  let objectiveIds: number[] = [];
  let result: AssistMatch | AssistBaseline;
  let usage: unknown;
  let promptVersion: string;

  if (m.project && objectives.length) {
    onProgress('Weighing objectives…', [m.project]);
    const r = await proposeForProject(ctx, m, objectives, prompts.match);
    const out: AssistMatch = r.output;
    result = out;
    usage = r.usage;
    promptVersion = prompts.match.version;
    const best = pick(out);
    devEvent({
      kind: 'assist',
      title: 'objective weights',
      detail: [...out.weights]
        .sort((a, b) => b.weight - a.weight)
        .map((w) => {
          const o = objectives.find((x) => x.id === w.objective_id);
          return `${w.weight.toFixed(2)}  ${w.status.padEnd(19)} ${o?.title ?? `#${w.objective_id}`}`;
        })
        .join('\n'),
    });
    const byId = new Map(out.weights.map((w) => [w.objective_id, w]));
    // Every objective the chosen task serves, highest weight first; ids the
    // model made up (not in this project) are dropped.
    const served = [...new Set(best.objective_ids)]
      .map((id) => ({
        w: byId.get(id),
        o: objectives.find((x) => x.id === id),
      }))
      .filter((s) => s.o !== undefined)
      .sort((a, b) => (b.w?.weight ?? 0) - (a.w?.weight ?? 0));
    objectiveIds = served.map((s) => s.o!.id);
    chips = [
      m.project,
      ...served.map(
        (s) =>
          `${s.o!.title}${s.w ? ` · ${s.w.weight.toFixed(2)} ${s.w.status}` : ''}`,
      ),
    ];
    subtitle = served[0]?.w
      ? `Why: ${served
          .map((s) => s.w?.reason)
          .filter(Boolean)
          .join(' ')}`
      : best.why_unprompted;
  } else {
    onProgress(
      'No matching project, so looking at what you are doing…',
      m.project ? [m.project, 'NO ACTIVE OBJECTIVES'] : [NO_PROJECT_MATCH],
    );
    const r = await proposeBaseline(ctx, m, prompts.baseline);
    result = r.output;
    usage = r.usage;
    promptVersion = prompts.baseline.version;
    chips = m.project
      ? [m.project, 'NO ACTIVE OBJECTIVES']
      : [NO_PROJECT_MATCH];
    subtitle = `You seem to be: ${m.immediate_task}`;
  }
  const best = pick<{ agent_does: string; anchor: string }>(result);
  devEvent({
    kind: 'assist',
    ok: true,
    title: `chose #${result.best_index}: ${result.title}`,
    detail: `${result.best_reason}\nother candidates:\n${result.candidates
      .filter((_, i) => i !== result.best_index)
      .map((c) => `- ${c.summary}`)
      .join('\n')}`,
  });

  const observationId =
    opts.observationId ??
    repo.insertObservation({
      imagePath: ctx.screenshotPath,
      app: ctx.app ?? 'assist',
      windowTitle: ctx.windowTitle ?? `assist (${opts.source})`,
      hash: null,
    });
  const detectionId = repo.insertDetection({
    observationId,
    shouldIntervene: true,
    objectiveIds,
    rationale: `assist (${opts.source}): ${m.match ? `project ${m.project}` : 'no project match'}: ${m.reason}`,
    output: {
      kind: 'assist',
      source: opts.source,
      reason: opts.reason,
      contextMinutes: minutes,
      captureCount: ctx.captureCount,
      context: ctx.text,
      search: {
        ...m,
        trace: search.trace,
        promptVersion: assistSearchPrompt.version,
      },
      result,
    },
    model: c.models.assist,
    promptVersion,
    latencyMs: Date.now() - t0,
    usage: { search: search.usage, propose: usage },
  });
  const proposal = repo.insertProposal({
    detectionId,
    objectiveIds,
    title: result.title,
    description: result.description,
    executor: 'none',
    taskPrompt: `${best.agent_does}\n\nContext: the user was ${m.immediate_task}. Anchor: ${best.anchor}`,
    cwd: null,
    model: c.models.assist,
    promptVersion,
    usage,
  });
  return { proposal, chips, subtitle, ctx, match: m, objectives, result };
}

function pick<C>(r: { candidates: C[]; best_index: number }): C {
  if (!r.candidates.length) throw new Error('assist: no candidates returned');
  const i = Math.min(
    Math.max(0, Math.round(r.best_index)),
    r.candidates.length - 1,
  );
  return r.candidates[i];
}
