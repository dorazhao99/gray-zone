// Structured-output schemas for every LLM stage. Changing a schema changes what
// gets logged, so bump the matching prompt version in prompts/ when you do.
import { z } from 'zod';
import { CAPABILITIES } from '../../shared/types';

export const EpisodeSummary = z.object({
  summary: z
    .string()
    .describe('2-4 sentence description of what the user was doing'),
  activities: z.array(
    z.object({
      app: z.string(),
      activity: z.string(),
      apparentGoal: z
        .string()
        .describe('what the user seemed to be trying to achieve'),
    }),
  ),
});
export type EpisodeSummary = z.infer<typeof EpisodeSummary>;

/** An objective as written into a project's objectives.md. */
const SuggestedObjective = z.object({
  title: z.string().describe('short heading for the objective'),
  statement: z.string().describe('one-line statement of what the objective is'),
  context: z
    .string()
    .describe('additional context: why it matters, constraints; may be empty'),
  expires: z
    .string()
    .describe(
      'YYYY-MM-DD if the objective has a deadline or natural end date, else "indefinite"',
    ),
});

export const CandidateObjectives = z.object({
  objectives: z.array(
    SuggestedObjective.extend({
      project: z
        .string()
        .describe(
          'project folder this belongs to: an existing name or a new one',
        ),
      confidence: z.number().describe('0-1'),
      evidenceEpisodeIds: z.array(z.number()),
    }),
  ),
});
export type CandidateObjectives = z.infer<typeof CandidateObjectives>;

/** End-of-day synthesis: one day's actions routed into project folders. */
export const DaySynthesis = z.object({
  projects: z.array(
    z.object({
      project: z
        .string()
        .describe(
          'existing project name, exactly as given, or a short new one',
        ),
      isNew: z.boolean(),
      actionIds: z.array(z.number()).describe('ids of the actions routed here'),
      notes: z
        .string()
        .describe(
          'markdown bullet list of notable information for this project from the day',
        ),
      suggestedObjectives: z.array(SuggestedObjective),
    }),
  ),
});
export type DaySynthesis = z.infer<typeof DaySynthesis>;

// ---------- onboarding (ported from elicitation/projects.py) ----------

const TimedObservation = z.object({
  time: z.string(),
  observation: z.string(),
});

/** Map step: candidate projects seen in one time block. */
export const BlockProjects = z.object({
  projects: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      evidence: z.array(TimedObservation),
      artifacts: z.array(z.string()),
      people: z.array(z.string()),
    }),
  ),
});
export type BlockProjects = z.infer<typeof BlockProjects>;

/** Reduce step: distinct personal projects (matches shared InferredProject). */
export const InferredProjects = z.object({
  projects: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      summary: z.string(),
      first_seen: z.string(),
      last_seen: z.string(),
      time_spent_estimate: z.string(),
      activities: z.array(z.string()),
      artifacts: z.array(z.string()),
      collaborators: z.array(z.string()),
      evidence: z.array(TimedObservation),
      open_questions: z.array(z.string()),
    }),
  ),
});
export type InferredProjects = z.infer<typeof InferredProjects>;

/** Onboarding objectives: one verbalized-sampling round. */
export const VerbalizedObjectives = z.object({
  objectives: z.array(
    z.object({
      text: z.string().describe('short first-person objective statement'),
      probability: z
        .number()
        .describe('0-1 verbalized probability it is one of their objectives'),
      rationale: z.string().describe('one sentence of rationale or evidence'),
    }),
  ),
});
export type VerbalizedObjectives = z.infer<typeof VerbalizedObjectives>;

// ---------- on-demand assist ----------

const AssistCandidate = z.object({
  summary: z.string().describe('one-line summary of the background task'),
  anchor: z
    .string()
    .describe('the on-screen / recent-activity detail this is anchored in'),
  agent_does: z
    .string()
    .describe('what the agent does in the background and what it produces'),
  user_still_does: z
    .string()
    .describe('what the user has to do with the result, and when'),
  why_unprompted: z
    .string()
    .describe(
      'why the user would neither ask for this nor do it themselves now',
    ),
  background_feasible: z
    .boolean()
    .describe('true if an agent can finish it with no user steering'),
  capabilities: z
    .array(z.enum(CAPABILITIES))
    .describe(
      'the minimum set the agent needs to do the whole task; empty = suggestion only (nothing runs)',
    ),
  capabilities_reason: z
    .string()
    .describe('one sentence: why the task needs exactly these capabilities'),
});

const AssistChoice = {
  best_index: z.number().describe('0-based index of the best candidate'),
  best_reason: z.string(),
  title: z.string().describe('short notification headline for the best task'),
  description: z
    .string()
    .describe('1-2 sentences shown under the headline for the best task'),
};

export const AssistMatch = z.object({
  weights: z.array(
    z.object({
      objective_id: z.number(),
      status: z.enum(['advanced_by_current', 'dormant', 'hidden']),
      relevance_now: z.number().describe('0-1'),
      weight: z.number().describe('0-1'),
      reason: z.string(),
    }),
  ),
  candidates: z.array(
    AssistCandidate.extend({
      objective_ids: z
        .array(z.number())
        .describe('ids of the objectives this task serves'),
    }),
  ),
  ...AssistChoice,
});
export type AssistMatch = z.infer<typeof AssistMatch>;

export const AssistBaseline = z.object({
  candidates: z.array(AssistCandidate),
  ...AssistChoice,
});
export type AssistBaseline = z.infer<typeof AssistBaseline>;

/** Live loop: is the assist's chosen proposal worth showing? */
const Criterion = z.object({
  score: z.number().describe('0-1'),
  reason: z.string().describe('evidence for the score'),
});
export const InterventionScore = z.object({
  value: Criterion,
  non_redundancy: Criterion,
  ease_of_use: Criterion,
  preference_fit: Criterion,
  score: z
    .number()
    .describe(
      '0-1: probability the user would be glad this card was shown now',
    ),
  reason: z.string().describe('the deciding reason, 1-2 sentences'),
});
export type InterventionScore = z.infer<typeof InterventionScore>;
