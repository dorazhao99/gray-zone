// Onboarding step 4: candidate objectives per project, by verbalized sampling
// (port of elicitation/objectives.py), repeated for coverage:
//   round 1:    sample K objectives, each with a verbalized probability
//   rounds 2-3: prepend every objective so far and sample K additional ones
// Each objective keeps the probability from the round that produced it.
// Candidates (text, probability, rationale, round) are saved to
// onboarding_objectives; the renderer only gets the text and the set id.
// Probabilities are hidden from the user; the list is shown in a
// deterministic shuffle so the UI isn't anchored on round order or ranking.
import { createHash } from 'node:crypto';
import type { ObjectiveSuggestions } from '../../shared/types';
import * as repo from '../db/repo';
import { getConfig } from '../config';
import { structured, text } from '../llm/client';
import {
  objectivesUserPrompt,
  onboardingObjectivesPrompt,
} from '../llm/prompts';
import { VerbalizedObjectives } from '../llm/schemas';
import { readFile } from '../projects/store';
import { OVERVIEW } from './write';

const K = 10;
const ROUNDS = 3;

type Scored = VerbalizedObjectives['objectives'][number] & { round: number };

export async function generateObjectives(
  project: string,
  runId: number | null,
): Promise<ObjectiveSuggestions> {
  // writeProjects puts the trace overview in onboarding.md when the folder
  // already had a user-written overview.md.
  const overview = (
    readFile(project, 'onboarding.md') || readFile(project, OVERVIEW)
  ).trim();
  if (!overview) return { setId: 0, objectives: [] };

  const model = getConfig().models.onboarding;
  const all: Scored[] = [];
  const seen = new Set<string>();
  const usage = { input_tokens: 0, output_tokens: 0 };

  for (let round = 1; round <= ROUNDS; round++) {
    try {
      const { output, usage: u } = await structured({
        model,
        schema: VerbalizedObjectives,
        system: onboardingObjectivesPrompt.system,
        content: [
          text(
            objectivesUserPrompt(
              overview,
              K,
              all.map((o) => o.text),
            ),
          ),
        ],
        effort: 'high',
      });
      usage.input_tokens += u.input_tokens;
      usage.output_tokens += u.output_tokens;
      for (const o of output.objectives) {
        const key = normalize(o.text);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        all.push({ ...o, round });
      }
    } catch (err) {
      if (round === 1) throw err;
      console.error(`objectives: ${project} round ${round} failed`, err);
      break;
    }
  }

  console.info(
    `objectives: ${project} (${onboardingObjectivesPrompt.version}, ${model})`,
    JSON.stringify({ usage, objectives: all }, null, 2),
  );

  const shown = all
    .map((o) => o.text)
    .sort((a, b) =>
      shuffleKey(project, a).localeCompare(shuffleKey(project, b)),
    );
  const setId = repo.insertOnboardingObjectives({
    runId,
    project,
    candidates: all,
    shown,
    model,
    promptVersion: onboardingObjectivesPrompt.version,
    usage,
  });
  return { setId, objectives: shown.map((text) => ({ text })) };
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

const shuffleKey = (project: string, t: string) =>
  createHash('sha256').update(`${project}\0${t}`).digest('hex');
