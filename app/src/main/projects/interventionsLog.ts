// Writes each intervention that was shown into its project's interventions.md,
// then fills in the decision and rating. No LLM. Entries are found again by a
// hidden <!-- proposal:<id> --> marker, so the user can edit around them.
import * as repo from '../db/repo';
import type { DecisionKind, Proposal } from '../../shared/types';
import path from 'node:path';
import {
  DELIVERABLES,
  INTERVENTIONS,
  UNSORTED,
  appendBlock,
  readFile,
  writeFile,
} from './store';

const marker = (id: number) => `<!-- proposal:${id} -->`;

/** Project a proposal belongs to: its top objective's, else Unsorted. */
export function projectFor(p: Proposal): string {
  const o = p.objectiveIds.length
    ? repo.getObjective(p.objectiveIds[0])
    : undefined;
  return o?.project ?? UNSORTED;
}

function localStamp(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Proposal shown to the user: new entry with a pending decision. */
export function logShown(p: Proposal) {
  const titles = p.objectiveIds
    .map((id) => repo.getObjective(id)?.title)
    .filter((t) => t !== undefined);
  appendBlock(
    projectFor(p),
    INTERVENTIONS,
    [
      `## ${localStamp(p.createdAt)} — ${p.title}`,
      marker(p.id),
      p.description,
      '',
      titles.length
        ? `- Objective${titles.length > 1 ? 's' : ''}: ${titles.join('; ')}`
        : null,
      `- Executor: ${p.executor}${p.capabilities.length ? ` (${p.capabilities.join(', ')})` : ''}`,
      `- Decision: _pending_`,
    ]
      .filter((l) => l !== null)
      .join('\n'),
  );
}

export function logDecision(
  p: Proposal,
  kind: DecisionKind,
  reason: string | null,
) {
  const label = {
    accept: 'accepted',
    reject: 'rejected',
    timeout: 'no response (timed out)',
    dismissed: 'dismissed',
  }[kind];
  setLine(p, 'Decision', `${label}${reason ? ` — "${reason}"` : ''}`);
}

export function logExecution(
  p: Proposal,
  status: string,
  reportPath: string | null = null,
) {
  const link = reportPath
    ? ` — [report](${DELIVERABLES}/${encodeURIComponent(path.basename(reportPath))})`
    : '';
  setLine(p, 'Execution', `${status}${link}`);
}

export function logRating(
  p: Proposal,
  rating: number | null,
  comment: string | null,
) {
  if (rating == null && !comment) return;
  setLine(
    p,
    'Feedback',
    [rating != null ? `${rating}/5` : null, comment ? `"${comment}"` : null]
      .filter(Boolean)
      .join(' — '),
  );
}

/**
 * Set `- <key>: value` inside the proposal's entry, replacing an existing
 * line or adding one at the end of the entry. A missing entry (the user
 * deleted it) is left alone.
 */
function setLine(p: Proposal, key: string, value: string) {
  const project = projectFor(p);
  const md = readFile(project, INTERVENTIONS);
  const at = md.indexOf(marker(p.id));
  if (at === -1) return;
  const next = md.indexOf('\n## ', at);
  const end = next === -1 ? md.length : next;
  let entry = md.slice(at, end);
  const line = `- ${key}: ${value}`;
  const re = new RegExp(`^- ${key}:.*$`, 'm');
  entry = re.test(entry)
    ? entry.replace(re, line)
    : `${entry.replace(/\s*$/, '')}\n${line}\n${next === -1 ? '' : '\n'}`;
  writeFile(project, INTERVENTIONS, md.slice(0, at) + entry + md.slice(end));
}
