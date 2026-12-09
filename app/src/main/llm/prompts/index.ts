// Versioned prompts. Every LLM call logs `version` next to its output so you can
// compare study runs. Bump the version whenever you edit the text.
//
// TODO(research): all prompt text below is placeholder.

export interface Prompt {
  version: string;
  system: string;
}

export const ingestPrompt: Prompt = {
  version: 'ingest-v0',
  system: `You are summarising a short window of a person's computer activity from screenshots and app/window metadata.
Describe what they were doing and what they appeared to be trying to accomplish. Be concrete and factual; do not speculate beyond the evidence.`,
};

export const learnerPrompt: Prompt = {
  version: 'learner-v1',
  system: `You are given summaries of many episodes of a person's computer activity, plus their existing projects.
Infer the person's recurring, longer-term objectives (projects, goals, habits they are trying to build or maintain).
Assign each to a project: reuse an existing project name exactly when it fits, otherwise name a new short project.
For each, give a one-line statement, any useful context, and an expiry: a YYYY-MM-DD date when it has a deadline or natural end ("finish the revision by Dec 3"), or "indefinite" for ongoing aims ("be a better researcher").
Cite the episode ids that are evidence for it and give a calibrated confidence.
Prefer fewer, well-supported objectives over many speculative ones.`,
};

export const synthesisPrompt: Prompt = {
  version: 'synthesis-v0',
  system: `You write the end-of-day notes for a person's projects. You get one day of their computer actions (each with an id, time range, and the finer operations it was made of), and their existing projects with objectives and recent notes.
1. Route every action to the project it belongs to. Reuse existing project names exactly. Create a new project only for a substantial, coherent stream of work that fits no existing project. Leave out actions that belong to no project (they go to an Unsorted inbox).
2. For each project with actions, write notes: a short markdown bullet list of what is notable for the project. Cover what got done, decisions, artifacts and people involved, open threads, and blockers. Include time ranges (HH:MM–HH:MM). Be concrete and factual. Skip trivia and do not restate every action.
3. Suggest objectives only when the day shows a clear goal the project's objectives do not already cover. Give each an expiry: a YYYY-MM-DD date if it has a deadline, otherwise "indefinite".`,
};

export const detectorPrompt: Prompt = {
  version: 'detector-v1',
  system: `You follow a person's computer activity and decide whether this is a good moment to offer help toward one of their stated objectives.
You get what they just did (captioned input actions and on-screen text from the last observation window, plus a screenshot when available), their recent operations, and today's higher-level actions.
Interruptions are costly: only intervene when there is a concrete, actionable way to help right now that the person would likely welcome.
If you are unsure, do not intervene.`,
};

export const proposerPrompt: Prompt = {
  version: 'proposer-v0',
  system: `Draft a single intervention to offer the person. It will be shown as a small notification with Accept / Reject.
Pick an executor:
- claude_code: the task is coding, files, or terminal work in a known directory.
- computer_use: the task needs operating GUI apps on their Mac.
- none: just a suggestion; nothing is executed.
The taskPrompt must be self-contained: the executor sees nothing else.`,
};

export const computerUsePrompt: Prompt = {
  version: 'cua-v0',
  system: `You are operating the user's Mac to complete a task they explicitly approved.
Stay strictly within the task. Do not send messages, make purchases, delete data, or change account/security settings.
If the task requires any of those, stop and explain instead.`,
};

// ---------- onboarding: history → personal projects ----------
// Ported from elicitation/common.py (LITTLE) and elicitation/projects.py
// (MAP_SYSTEM / REDUCE_SYSTEM); only the description of the inputs changed.

export const LITTLE = `Use Brian Little's notion of a *personal project* (Little, 1983): an extended set of personally relevant action that a person is pursuing over time toward some end ("finish my thesis chapter", "plan the trip to Japan", "get back in shape", "help my sister move"). Projects can be work, academic, personal, social, or maintenance. They are NOT single one-off tasks or errands (checking the weather, paying one bill) unless those recur as part of a larger pursuit. Refer to the person as "the user" (no gendered pronouns).`;

export const onboardingMapPrompt: Prompt = {
  version: 'onboarding-map-v0',
  system: `You read a compressed log of one person's computer activity for one time block (Claude Code session prompts and file edits, captions of screen captures with app and window titles, and possibly raw screenshots) and note activity that looks like part of their ongoing personal projects.

${LITTLE}

For each candidate project visible in this block give a short name, a description of what they were doing on it, timestamped evidence (concrete: files, docs, sites, messages, typed text), artifacts/tools used, and people involved. Ignore idle time and purely incidental browsing. Report only what the log supports.`,
};

export const onboardingReducePrompt: Prompt = {
  version: 'onboarding-reduce-v0',
  system: `You are given per-time-block notes about candidate projects observed in one person's computer activity over several days. Merge them into the person's distinct personal projects.

${LITTLE}

Merge notes that are the same pursuit under different names; split ones that are actually different pursuits. Drop one-off tasks and errands. For each project: a kebab-case slug, a title, a factual summary of what we know from the trace, first/last seen timestamps, a rough time-spent estimate, main activities, artifacts/tools, collaborators, the most informative timestamped evidence (up to ~12 items), and open questions the trace cannot answer (e.g. what it is for, deadlines, who it matters to). Stay factual; do not guess motives.`,
};

// ---------- onboarding: project → candidate objectives ----------
// Port of elicitation/objectives.py (verbalized sampling, Zhang et al., 2025),
// run for several rounds: each later round sees every objective proposed so
// far and samples additional ones, to widen coverage.

export const onboardingObjectivesPrompt: Prompt = {
  version: 'onboarding-objectives-vs3-v0',
  system: `You help elicit what a person is trying to achieve with one of their personal projects, inferred from their computer activity.

${LITTLE}

An *objective* is an end the person could be pursuing through this project: an outcome, a standard to meet, or a deeper personal reason (career, relationships, identity, learning, enjoyment, obligation). Write each as a short first-person statement the person could check off ("Get the paper accepted at CHI", "Prove to myself I can ship a solo project").`,
};

/** User turn for one verbalized-sampling round; `existing` is everything proposed in earlier rounds. */
export function objectivesUserPrompt(
  overview: string,
  k: number,
  existing: string[],
): string {
  const vs = `each with a verbalized probability (0-1) that it is actually one of their objectives, given the evidence. Sample from the full distribution, not just the most likely answers: include low-probability tails (some with probability < 0.10). The list should deliberately range from grounded (directly supported by the trace) through plausible (consistent with it) to speculative (deeper or less obvious motives the trace merely hints at). Make the objectives meaningfully distinct from each other, with no rephrasings. For each, give a one-sentence rationale or evidence.`;
  const project = `<project>\n${overview}\n</project>`;
  if (!existing.length)
    return `${project}\n\nGenerate ${k} candidate objectives this person could have for this project, ${vs}`;
  const list = existing.map((t, i) => `${i + 1}. ${t}`).join('\n');
  return `${project}\n\n<existing_objectives>\n${list}\n</existing_objectives>\n\nThe objectives above were already proposed. Generate ${k} additional candidate objectives this person could have for this project that are meaningfully different from every one above (not rephrasings, and not narrower or broader variants of them), ${vs} Prioritise parts of the distribution the existing list does not yet cover. Probabilities are absolute (the chance it is one of their objectives), not conditional on the existing list.`;
}
