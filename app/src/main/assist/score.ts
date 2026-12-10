// Live loop, after the assist has drafted a proposal: is it worth showing the
// user now? One LLM call scores it against a rubric (interventionDecisionPrompt);
// the dwell path shows it only if score >= policy.minScore. Hotkey proposals are
// scored too (for analysis) but always shown, since the user asked.
import { getConfig } from '../config';
import * as repo from '../db/repo';
import { structured, text } from '../llm/client';
import { interventionDecisionPrompt } from '../llm/prompts';
import { InterventionScore } from '../llm/schemas';
import { objectiveText } from '../objectives/elicitation';
import type { AssistOutcome, AssistSource } from '.';
import { contextBlocks, task } from './propose';

export interface ScoreResult extends InterventionScore {
  threshold: number;
  /** score >= threshold */
  pass: boolean;
}

export async function scoreProposal(
  out: AssistOutcome,
  source: AssistSource,
): Promise<ScoreResult> {
  const c = getConfig();
  const { result, match: m, objectives, proposal } = out;
  const best = result.candidates[pickIndex(result)];

  const objectiveBlock = (() => {
    if (!('weights' in result) || !objectives.length)
      return 'No project matched (or it has no active objectives): this is a generic proactive suggestion.';
    const byId = new Map(result.weights.map((w) => [w.objective_id, w]));
    const lines = objectives.map((o) => {
      const w = byId.get(o.id);
      const served = proposal.objectiveIds.includes(o.id) ? ' [SERVED]' : '';
      return `${objectiveText(o)}${w ? `\n  weight ${w.weight.toFixed(2)}, ${w.status}: ${w.reason}` : ''}${served}`;
    });
    return `Project: ${m.project}\nObjectives (weights from the drafting agent; [SERVED] = this task serves it):\n${lines.join('\n')}`;
  })();

  const history = repo
    .recentDecisions(15)
    .map(
      (d) => `- ${d.decision}: ${d.title}${d.reason ? ` (${d.reason})` : ''}`,
    )
    .join('\n');

  const { output, usage, latencyMs } = await structured({
    model: c.models.scorer,
    schema: InterventionScore,
    system: interventionDecisionPrompt.system,
    content: [
      ...contextBlocks(out.ctx),
      task(m),
      text(objectiveBlock),
      text(
        `<proposed_task>\nHeadline: ${proposal.title}\nDescription: ${proposal.description}\nAgent does: ${best.agent_does}\nUser still does: ${best.user_still_does}\nAnchored in: ${best.anchor}\nWhy the user would not do it unprompted: ${best.why_unprompted}\nFeasible in the background: ${best.background_feasible}\n</proposed_task>`,
      ),
      text(
        `Past decisions on suggestions (newest first):\n${history || '(none yet)'}`,
      ),
      text(interventionDecisionPrompt.task),
    ],
    effort: 'low',
    maxTokens: 8000,
  });

  const threshold = c.policy.minScore;
  repo.insertProposalScore({
    proposalId: proposal.id,
    source,
    score: output.score,
    threshold,
    output,
    model: c.models.scorer,
    promptVersion: interventionDecisionPrompt.version,
    latencyMs,
    usage,
  });
  return { ...output, threshold, pass: output.score >= threshold };
}

/** One HUD/detail line per criterion. */
export function scoreDetail(s: InterventionScore): string {
  const crit = [
    'value',
    'non_redundancy',
    'ease_of_use',
    'preference_fit',
  ] as const;
  return [
    s.reason,
    ...crit.map((k) => `${s[k].score.toFixed(2)}  ${k}: ${s[k].reason}`),
  ].join('\n');
}

function pickIndex(r: { candidates: unknown[]; best_index: number }): number {
  return Math.min(
    Math.max(0, Math.round(r.best_index)),
    r.candidates.length - 1,
  );
}
