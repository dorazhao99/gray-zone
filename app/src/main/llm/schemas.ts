// Structured-output schemas for every LLM stage. Changing a schema changes what
// gets logged, so bump the matching prompt version in prompts/ when you do.
import { z } from 'zod';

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

export const Detection = z.object({
  shouldIntervene: z.boolean(),
  objectiveId: z
    .number()
    .nullable()
    .describe('id of the objective this serves, or null'),
  rationale: z.string(),
  // TODO(research): add fields you want to analyse, e.g. interruptibility,
  // urgency, confidence, the "moment type" taxonomy you are testing.
});
export type Detection = z.infer<typeof Detection>;

export const ProposalDraft = z.object({
  title: z.string().describe('short, shown as the notification headline'),
  description: z.string().describe('1-2 sentences shown under the headline'),
  executor: z.enum(['claude_code', 'computer_use', 'none']),
  taskPrompt: z
    .string()
    .describe('full instructions for the executor if accepted'),
  cwd: z
    .string()
    .nullable()
    .describe('working directory for claude_code, else null'),
});
export type ProposalDraft = z.infer<typeof ProposalDraft>;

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
