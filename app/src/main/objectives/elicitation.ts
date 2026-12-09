// Objectives are elicited by editing <project>/objectives.md (see
// projects/sync.ts, which logs each edit to elicitation_events). These helpers
// are what the live loop reads.
import * as repo from '../db/repo';
import { daysUntil, localDate } from '../../shared/objectivesMd';
import type { Objective } from '../../shared/types';

/** Active, unexpired objectives, by project then the file's priority order. */
export function activeObjectives(): Objective[] {
  return repo.listActiveObjectives(localDate());
}

/** How an objective is described to the model. */
export function objectiveText(o: Objective): string {
  const due = o.expiresAt
    ? ` (due ${o.expiresAt}, ${daysUntil(o.expiresAt)} days left)`
    : ' (ongoing)';
  const context = o.context
    ? `\n  Context: ${o.context.replace(/\n/g, ' ')}`
    : '';
  return `[objective ${o.id}] [project: ${o.project ?? 'none'}] ${o.title}: ${o.description}${due}${context}`;
}
