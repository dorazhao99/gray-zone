// Stage 1b: infer candidate objectives from episode summaries (imported
// history) and recent live-capture actions, and write them into the matching
// project's objectives.md as `status: suggested` for the user to accept.
import { getConfig } from '../config';
import * as activity from '../db/activity';
import * as repo from '../db/repo';
import { structured, text } from '../llm/client';
import { learnerPrompt } from '../llm/prompts';
import { CandidateObjectives } from '../llm/schemas';
import { parseExpiry, parseObjectives } from '../../shared/objectivesMd';
import {
  OBJECTIVES,
  UNSORTED,
  ensureProject,
  listProjects,
  readFile,
  safeName,
} from '../projects/store';
import { appendSuggestedObjectives, syncObjectives } from '../projects/sync';

/** Most recent live-capture actions given to the learner. */
const MAX_ACTIONS = 300;

export async function learnObjectives(): Promise<{ candidates: number }> {
  const model = getConfig().models.learner;
  const episodes = repo.listEpisodes();
  const actions = activity.recentActions(MAX_ACTIONS).reverse();
  if (!episodes.length && !actions.length) return { candidates: 0 };

  // TODO(research): for long histories, do this hierarchically (per day/week,
  // then merge).
  const body = episodes
    .map((e) => `[episode ${e.id}] ${e.start_ts} – ${e.end_ts}\n${e.summary}`)
    .join('\n\n');
  const actionLines = actions
    .map(
      (a) =>
        `- ${a.ts_start.slice(0, 16)}${a.ts_end ? `–${a.ts_end.slice(11, 16)}` : ''} ${a.text}`,
    )
    .join('\n');
  const projects = listProjects()
    .filter((p) => p.name !== UNSORTED)
    .map((p) => {
      const titles = parseObjectives(readFile(p.name, OBJECTIVES))
        .map((o) => `  - (${o.status}) ${o.title}: ${o.statement}`)
        .join('\n');
      return `- ${p.name}\n${titles || '  (no objectives yet)'}`;
    })
    .join('\n');

  const { output } = await structured({
    model,
    schema: CandidateObjectives,
    system: learnerPrompt.system,
    content: [
      text(`Today is ${new Date().toDateString()}.`),
      text(episodes.length ? `Episodes:\n\n${body}` : 'No episodes.'),
      text(
        actions.length
          ? `Recently observed actions (from live activity capture; no episode ids — cite none for these):\n${actionLines}`
          : 'No live activity actions yet.',
      ),
      text(
        projects
          ? `Existing projects and their objectives (do not repeat these):\n${projects}`
          : 'No projects exist yet.',
      ),
    ],
    effort: 'high',
  });

  // Group by project; unusable names go to Unsorted.
  const byProject = new Map<string, CandidateObjectives['objectives']>();
  for (const o of output.objectives) {
    let name = UNSORTED;
    try {
      name = safeName(o.project);
    } catch {
      // keep Unsorted
    }
    byProject.set(name, [...(byProject.get(name) ?? []), o]);
  }
  let added = 0;
  for (const [project, list] of byProject) {
    added += appendSuggestedObjectives(
      ensureProject(project),
      list.map((o) => ({
        title: o.title,
        statement: o.statement,
        context: o.context,
        expires: parseExpiry(o.expires),
      })),
    );
  }
  syncObjectives();
  return { candidates: added };
}
