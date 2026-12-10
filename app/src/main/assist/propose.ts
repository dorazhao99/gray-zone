// Second step of the on-demand assist: with a project, weight its objectives
// against the current activity and propose background help for the dormant /
// hidden ones; without one, a plain proactive suggestion.
import type Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../config';
import { structured, text } from '../llm/client';
import type { TaskPrompt } from '../llm/prompts';
import { AssistBaseline, AssistMatch } from '../llm/schemas';
import { activeObjectives, objectiveText } from '../objectives/elicitation';
import type { Objective } from '../../shared/types';
import type { RecentContext } from './context';
import type { ProjectMatch } from './fsAgent';

export function contextBlocks(
  ctx: RecentContext,
): Anthropic.Beta.BetaContentBlockParam[] {
  return [
    {
      ...text(`<recent_activity>\n${ctx.text}\n</recent_activity>`),
      cache_control: { type: 'ephemeral' },
    },
    ...(ctx.screenshot ? [text('Current screen:'), ctx.screenshot] : []),
  ];
}

export const task = (m: ProjectMatch) =>
  text(
    `Immediate task: ${m.immediate_task}\nEvidence: ${m.immediate_task_evidence}`,
  );

export function projectObjectives(project: string): Objective[] {
  return activeObjectives().filter((o) => o.project === project);
}

export async function proposeForProject(
  ctx: RecentContext,
  m: ProjectMatch,
  objectives: Objective[],
  prompt: TaskPrompt,
) {
  const c = getConfig();
  return structured({
    model: c.models.assist,
    schema: AssistMatch,
    system: prompt.system,
    content: [
      ...contextBlocks(ctx),
      task(m),
      text(
        `Project: ${m.project}\nWhy this project: ${m.reason}\n\nThe project's active objectives (in the user's priority order):\n${objectives.map(objectiveText).join('\n')}`,
      ),
      text(prompt.task),
    ],
    effort: 'medium',
  });
}

export async function proposeBaseline(
  ctx: RecentContext,
  m: ProjectMatch,
  prompt: TaskPrompt,
) {
  const c = getConfig();
  return structured({
    model: c.models.assist,
    schema: AssistBaseline,
    system: prompt.system,
    content: [...contextBlocks(ctx), task(m), text(prompt.task)],
    effort: 'medium',
  });
}
