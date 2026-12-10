// Assist, run from the hotkey (Cmd+G) or the dwell trigger: last N minutes of
// activity → project-search agent → (project) weighted objectives + background
// proposal, or (no project) a plain proactive suggestion. Logged as
// observation → detection (full output) → proposal. The model picks the
// capabilities each task needs (see Capability in shared/types);
// resolveCapabilities() keeps only those that are enabled and reachable. Any left → executor 'agent',
// none → suggestion only. The live loop then scores the proposal (score.ts).
import { getConfig } from '../config';
import * as repo from '../db/repo';
import { assistPrompts, assistSearchPrompt } from '../llm/prompts';
import type { AssistBaseline, AssistMatch } from '../llm/schemas';
import {
  BROWSER_CAPABILITIES,
  capabilityLabel,
  type Capability,
  type Objective,
  type Proposal,
} from '../../shared/types';
import { pingBrowser } from '../executor/agentExecutor';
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
  const best = pick<{
    agent_does: string;
    anchor: string;
    background_feasible: boolean;
    capabilities: Capability[];
    capabilities_reason: string;
  }>(result);
  const capabilities = await resolveCapabilities(best);
  const executor = capabilities.length ? 'agent' : 'none';
  chips.push(
    ...(capabilities.length
      ? capabilities.map(capabilityLabel)
      : ['suggestion only']),
  );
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
    executor,
    capabilities,
    taskPrompt: agentTask(
      capabilities,
      best.agent_does,
      m.immediate_task,
      best.anchor,
    ),
    cwd: null,
    model: c.models.assist,
    promptVersion,
    usage,
  });
  return { proposal, chips, subtitle, ctx, match: m, objectives, result };
}

/**
 * The model's capability choice, minus anything disabled in config or not
 * reachable right now. Every dropped capability is reported to the dev panel.
 */
async function resolveCapabilities(best: {
  background_feasible: boolean;
  capabilities: Capability[];
  capabilities_reason: string;
}): Promise<Capability[]> {
  const asked = [...new Set(best.capabilities)];
  if (!asked.length) return [];
  const drop = (cap: Capability | 'all', reason: string) =>
    devEvent({
      kind: 'assist',
      ok: false,
      title: `dropped ${cap}: ${reason}`,
      detail: best.capabilities_reason,
    });
  if (!best.background_feasible) {
    drop('all', 'not background-feasible');
    return [];
  }
  const enabled = getConfig().assist.capabilities;
  let caps = asked.filter((cap) => {
    if (enabled.includes(cap)) return true;
    drop(cap, 'disabled in config (assist.capabilities)');
    return false;
  });
  if (caps.some((cap) => BROWSER_CAPABILITIES.includes(cap))) {
    try {
      await pingBrowser();
    } catch (err) {
      // web is browser-only; the others still work on local files.
      const why = err instanceof Error ? err.message : String(err);
      if (caps.includes('web')) drop('web', why);
      caps = caps.filter((cap) => cap !== 'web');
      const localOnly = caps.filter((cap) =>
        BROWSER_CAPABILITIES.includes(cap),
      );
      if (localOnly.length)
        devEvent({
          kind: 'assist',
          ok: false,
          title: `browser unreachable: ${localOnly.join(', ')} limited to local files`,
          detail: why,
        });
    }
  }
  devEvent({
    kind: 'assist',
    ok: caps.length > 0,
    title: caps.length
      ? `capabilities: ${caps.join(', ')}`
      : 'capabilities: none (suggestion only)',
    detail: best.capabilities_reason,
  });
  return caps;
}

/** Prompt handed to the agent executor (or kept as the suggestion text). */
function agentTask(
  caps: Capability[],
  agentDoes: string,
  immediate: string,
  anchor: string,
) {
  const context = `Context: while you work, the user is ${immediate}. This task was suggested because of: ${anchor}`;
  if (!caps.length) return `${agentDoes}\n\n${context}`;
  const makesArtifacts = caps.some(
    (c) => c !== 'web' && c !== 'read_workspace',
  );
  const output = makesArtifacts
    ? 'Put what you produce where the instructions say (new local files go in the deliverables folder, your working directory), then finish with a concise markdown report that lists every file, artifact link, or staged suggestion you created.'
    : 'Finish with a concise markdown report: a one-line answer first, then the key findings as bullets, with a link for every source.';
  return `${agentDoes}\n\n${context}\n\n${output} The report is saved to the project's deliverables folder and shown to the user.`;
}

function pick<C>(r: { candidates: C[]; best_index: number }): C {
  if (!r.candidates.length) throw new Error('assist: no candidates returned');
  const i = Math.min(
    Math.max(0, Math.round(r.best_index)),
    r.candidates.length - 1,
  );
  return r.candidates[i];
}
