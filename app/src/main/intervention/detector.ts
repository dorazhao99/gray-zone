// Stage 4a: given the latest observation window (what the user just did),
// recent operations/actions from the activity pipeline, and the user's active
// objectives, decide whether this is a moment to intervene.
import type Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../config';
import { naiveLocal } from '../capture/util';
import * as activity from '../db/activity';
import * as repo from '../db/repo';
import { imageBlock, structured, text } from '../llm/client';
import { detectorPrompt } from '../llm/prompts';
import { Detection } from '../llm/schemas';
import { activeObjectives, objectiveText } from '../objectives/elicitation';
import type { Observation } from './observation';

export interface DetectionResult extends Detection {
  detectionId: number;
}

export async function detect(obs: Observation): Promise<DetectionResult> {
  const c = getConfig();
  const objectives = activeObjectives();

  // TODO(research): cheap pre-filter before the LLM call (e.g. a smaller
  // model, or heuristics on app/title) once you know what moments matter.
  if (!objectives.length) {
    return log(
      obs,
      {
        shouldIntervene: false,
        objectiveId: null,
        rationale: 'no active objectives',
      },
      0,
      null,
      'none',
    );
  }

  // Recent context from the activity pipeline (text only, to keep cost down):
  // stage-1 operations over the last few minutes, and today's stage-2 actions.
  const since = naiveLocal(
    new Date(Date.now() - c.activity.detectorContextMinutes * 60_000),
  );
  const recent = activity
    .operationsSince(since)
    .map((o) => `- ${clock(o.ts_start)} ${o.text}`)
    .join('\n');
  const today = naiveLocal(new Date()).slice(0, 10);
  const actions = activity
    .recentActions(c.activity.detectorRecentActions)
    .filter((a) => a.ts_start.startsWith(today))
    .reverse()
    .map(
      (a) =>
        `- ${clock(a.ts_start)}${a.ts_end ? `–${clock(a.ts_end)}` : ''} ${a.text}`,
    )
    .join('\n');
  const rejected = repo
    .recentRejectedProposals(10)
    .map((r) => `- ${r.title}${r.reason ? ` (reason: ${r.reason})` : ''}`)
    .join('\n');

  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    text(
      `Active objectives (in priority order):\n${objectives.map(objectiveText).join('\n')}`,
    ),
    text(`Earlier today (actions):\n${actions || '(none yet)'}`),
    text(
      `Last ${c.activity.detectorContextMinutes} minutes (operations):\n${recent || '(none)'}`,
    ),
    text(`Recently rejected interventions:\n${rejected || '(none)'}`),
    text(
      `Current app: ${obs.app ?? 'unknown'} — window: ${obs.windowTitle ?? 'unknown'}`,
    ),
    text(
      `Just now:\n${obs.operations.map((o) => `- ${o}`).join('\n') || '(no operation extracted)'}\n\n${obs.windowText}`,
    ),
    ...(obs.imagePath
      ? [imageBlock(obs.imagePath, c.observer.maxCaptureEdge)]
      : []),
  ];

  const { output, usage, latencyMs } = await structured({
    model: c.models.detector,
    schema: Detection,
    system: detectorPrompt.system,
    content,
    effort: 'low',
    maxTokens: 4000,
  });
  return log(obs, output, latencyMs, usage, c.models.detector);
}

function log(
  obs: Observation,
  out: Detection,
  latencyMs: number,
  usage: unknown,
  model: string,
): DetectionResult {
  const detectionId = repo.insertDetection({
    observationId: obs.id,
    shouldIntervene: out.shouldIntervene,
    objectiveId: out.objectiveId,
    rationale: out.rationale,
    output: out,
    model,
    promptVersion: detectorPrompt.version,
    latencyMs,
    usage,
  });
  return { ...out, detectionId };
}

/** "2026-08-17 20:31:24.057000" -> "20:31". */
const clock = (ts: string) => ts.slice(11, 16);
