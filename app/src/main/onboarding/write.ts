// Onboarding step 3: kept projects → project folders with an overview.md.
import type { InferredProject } from '../../shared/types';
import * as repo from '../db/repo';
import { ensureProject, readFile, writeFile } from '../projects/store';
import { syncObjectives } from '../projects/sync';

export const OVERVIEW = 'overview.md';
const MARKER = '<!-- Written by Gray Zone onboarding. Edit freely. -->';

/** Returns the folder names used. */
export function writeProjects(
  projects: InferredProject[],
  runId: number | null,
): string[] {
  const names: string[] = [];
  for (const p of projects) {
    const name = ensureProject(folderName(p.title || p.slug));
    // Never clobber a user's own overview.md in an existing project.
    const existing = readFile(name, OVERVIEW);
    const file =
      existing && !existing.includes(MARKER) ? 'onboarding.md' : OVERVIEW;
    writeFile(name, file, renderOverview(p));
    names.push(name);
  }
  if (runId != null) repo.setOnboardingKept(runId, names);
  syncObjectives();
  return names;
}

/** A title usable as a single path segment (see store.safeName). */
export function folderName(title: string): string {
  return (
    title
      .replace(/[/\\:\0]/g, '-')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 120) || 'Untitled project'
  );
}

/** Port of elicitation/common.py render_md (trace-derived sections only). */
export function renderOverview(p: InferredProject): string {
  const list = (xs: string[]) =>
    xs.length ? xs.map((x) => `- ${x}`) : ['- (none noted)'];
  return [
    `# ${p.title}`,
    '',
    MARKER,
    '',
    `*Seen ${p.first_seen} → ${p.last_seen}; approx. time: ${p.time_spent_estimate}*`,
    '',
    '## Summary',
    '',
    p.summary,
    '',
    '## Activities',
    '',
    ...list(p.activities),
    '',
    '## Evidence',
    '',
    ...(p.evidence.length
      ? p.evidence.map((e) => `- **${e.time}** — ${e.observation}`)
      : ['- (none noted)']),
    '',
    '## Artifacts & tools',
    '',
    ...list(p.artifacts),
    '',
    '## People',
    '',
    ...list(p.collaborators),
    '',
    '## Open questions',
    '',
    ...list(p.open_questions),
    '',
  ].join('\n');
}
