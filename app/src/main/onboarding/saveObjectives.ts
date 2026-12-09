// Onboarding step 4 (save): the user's checklist and free-text context.
//   checked   → objectives.md, status: active
//   unchecked → objectives.md, status: not (confirmed NOT an objective)
//   context   → elicitation.md
// Everything, including recordings, is also stored on the onboarding_objectives row.
import type { ContextRecording } from '../../shared/types';
import {
  localDate,
  parseObjectives,
  serializeObjective,
} from '../../shared/objectivesMd';
import * as repo from '../db/repo';
import {
  OBJECTIVES,
  appendBlock,
  readFile,
  writeFile,
} from '../projects/store';
import { syncObjectives } from '../projects/sync';

export const ELICITATION = 'elicitation.md';

export function saveObjectiveResponse(
  project: string,
  setId: number,
  shown: string[],
  selected: string[],
  context: string,
  audio: ContextRecording[],
) {
  const have = new Set(
    parseObjectives(readFile(project, OBJECTIVES)).map((o) =>
      o.title.trim().toLowerCase(),
    ),
  );
  const picked = new Set(selected);
  const ordered = [
    ...shown.filter((t) => picked.has(t)),
    ...shown.filter((t) => !picked.has(t)),
  ];
  const blocks = ordered
    .filter((t) => t.trim() && !have.has(t.trim().toLowerCase()))
    .map((t) =>
      serializeObjective({
        title: t.trim(),
        statement: t.trim(),
        context: '',
        expires: null,
        status: picked.has(t) ? 'active' : 'not',
      }),
    );
  if (blocks.length) appendBlock(project, OBJECTIVES, blocks.join('\n'));

  const text = context.trim();
  if (text) {
    const prev = readFile(project, ELICITATION).trim();
    const entry = `## ${localDate()}\n\n${text}\n`;
    writeFile(
      project,
      ELICITATION,
      prev ? `${prev}\n\n${entry}` : `# Your context\n\n${entry}`,
    );
  }

  if (setId)
    repo.saveOnboardingObjectiveResponse(setId, {
      selected,
      context: text,
      audio,
    });
  syncObjectives();
}
