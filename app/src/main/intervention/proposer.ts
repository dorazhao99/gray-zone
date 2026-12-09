// Stage 4b: turn a positive detection into a concrete, executable proposal.
import { getConfig } from '../config';
import * as repo from '../db/repo';
import { imageBlock, structured, text } from '../llm/client';
import { proposerPrompt } from '../llm/prompts';
import { ProposalDraft } from '../llm/schemas';
import { activeObjectives, objectiveText } from '../objectives/elicitation';
import type { Observation } from './observation';
import type { Proposal } from '../../shared/types';
import type { DetectionResult } from './detector';

export async function propose(
  obs: Observation,
  det: DetectionResult,
): Promise<Proposal> {
  const c = getConfig();
  const objective = activeObjectives().find((o) => o.id === det.objectiveId);

  const { output, usage } = await structured({
    model: c.models.proposer,
    schema: ProposalDraft,
    system: proposerPrompt.system,
    content: [
      text(
        objective
          ? `Objective: ${objectiveText(objective)}`
          : 'Objective: (unspecified)',
      ),
      text(`Why now: ${det.rationale}`),
      text(
        c.defaultCwd
          ? `Default working directory for code tasks: ${c.defaultCwd}`
          : 'No default working directory is configured.',
      ),
      text(
        `Current app: ${obs.app ?? 'unknown'} — window: ${obs.windowTitle ?? 'unknown'}`,
      ),
      text(`What they are doing right now:\n${obs.windowText}`),
      ...(obs.imagePath
        ? [imageBlock(obs.imagePath, c.observer.maxCaptureEdge)]
        : []),
    ],
    effort: 'medium',
  });

  return repo.insertProposal({
    detectionId: det.detectionId,
    objectiveId: det.objectiveId,
    ...output,
    cwd: output.cwd ?? c.defaultCwd,
    model: c.models.proposer,
    promptVersion: proposerPrompt.version,
    usage,
  });
}
