// objectives.md files → `objectives` table. The files are the source of
// truth; the table gives detections/proposals stable numeric ids. Every change
// the user makes in a file is logged to elicitation_events, keeping the
// research record of how people revise their objectives.
import * as repo from '../db/repo';
import {
  parseObjectives,
  serializeObjective,
  type MdObjective,
  type MdObjectiveStatus,
} from '../../shared/objectivesMd';
import type { Objective, ObjectiveStatus } from '../../shared/types';
import {
  OBJECTIVES,
  UNSORTED,
  appendBlock,
  listProjects,
  readFile,
} from './store';

const toDbStatus = (s: MdObjectiveStatus): ObjectiveStatus =>
  s === 'suggested' ? 'candidate' : s === 'not' ? 'rejected' : s;

/** Sync every project; returns how many rows changed. */
export function syncObjectives(): number {
  let changed = 0;
  const present = new Set<string>();
  for (const { name, files } of listProjects()) {
    present.add(name);
    const md = files.includes(OBJECTIVES) ? readFile(name, OBJECTIVES) : '';
    changed += syncProject(name, parseObjectives(md));
  }
  // A project folder that is gone (deleted, or a different projects folder)
  // takes its objectives out of the live loop.
  for (const name of repo.projectsWithLiveObjectives())
    if (!present.has(name)) changed += syncProject(name, []);
  return changed;
}

export function syncProject(project: string, parsed: MdObjective[]): number {
  const existing = repo.listProjectObjectives(project);
  const byTitle = new Map<string, Objective>();
  for (const o of existing) {
    const key = o.title.toLowerCase();
    // Prefer a live row over a previously removed one with the same title.
    if (!byTitle.has(key) || byTitle.get(key)!.status === 'rejected')
      byTitle.set(key, o);
  }
  const seen = new Set<number>();
  let changed = 0;

  parsed.forEach((o, i) => {
    const rank = i + 1;
    const status = toDbStatus(o.status);
    const context = o.context || null;
    const row = byTitle.get(o.title.toLowerCase());
    if (!row) {
      const id = repo.insertObjective({
        title: o.title,
        description: o.statement,
        project,
        context,
        expiresAt: o.expires,
        rank,
        status,
        source: o.status === 'suggested' ? 'learned' : 'user_added',
      });
      repo.insertElicitationEvent(id, 'add', { project, ...o });
      seen.add(id);
      changed++;
      return;
    }
    seen.add(row.id);
    const diffs: [string, unknown, unknown][] = [];
    if (row.description !== o.statement)
      diffs.push(['edit', row.description, o.statement]);
    if ((row.context ?? null) !== context)
      diffs.push(['edit_context', row.context, context]);
    if (row.status !== status) diffs.push(['status', row.status, status]);
    if ((row.expiresAt ?? null) !== o.expires)
      diffs.push(['expiry', row.expiresAt, o.expires]);
    if (row.rank !== rank) diffs.push(['rank', row.rank, rank]);
    if (!diffs.length) return;
    repo.updateObjective(row.id, {
      description: o.statement,
      context,
      status,
      expiresAt: o.expires,
      rank,
    });
    for (const [action, from, to] of diffs) {
      // First sync of a row has no meaningful rank history; skip that noise.
      if (action === 'rank' && from === null) continue;
      repo.insertElicitationEvent(row.id, action, { project, from, to });
    }
    changed++;
  });

  for (const row of existing) {
    if (seen.has(row.id) || row.status === 'rejected') continue;
    repo.updateObjective(row.id, { status: 'rejected' });
    repo.insertElicitationEvent(row.id, 'remove', {
      project,
      title: row.title,
    });
    changed++;
  }
  return changed;
}

/**
 * One-time move of objectives from before projects existed into
 * Unsorted/objectives.md, keeping their ids (the sync matches them by title).
 */
export function migrateLegacyObjectives() {
  const legacy = repo.legacyObjectives();
  if (!legacy.length) return;
  const md = legacy
    .map((o) =>
      serializeObjective({
        title: o.title,
        statement: o.userEditedText ?? o.description,
        context: '',
        expires: null,
        status:
          o.status === 'candidate'
            ? 'suggested'
            : (o.status as MdObjectiveStatus),
      }),
    )
    .join('\n');
  appendBlock(UNSORTED, OBJECTIVES, md);
  for (const o of legacy) repo.updateObjective(o.id, { project: UNSORTED });
}

/** Append suggested objectives to a project, skipping titles it already has. */
export function appendSuggestedObjectives(
  project: string,
  suggestions: Omit<MdObjective, 'status'>[],
): number {
  const have = new Set(
    parseObjectives(readFile(project, OBJECTIVES)).map((o) =>
      o.title.toLowerCase(),
    ),
  );
  const fresh = suggestions.filter(
    (s) => s.title.trim() && !have.has(s.title.trim().toLowerCase()),
  );
  if (!fresh.length) return 0;
  appendBlock(
    project,
    OBJECTIVES,
    fresh
      .map((s) =>
        serializeObjective({
          ...s,
          title: s.title.trim(),
          status: 'suggested',
        }),
      )
      .join('\n'),
  );
  return fresh.length;
}
