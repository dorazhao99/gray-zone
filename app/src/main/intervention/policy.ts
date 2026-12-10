// Gate between "the scorer says it is worth showing" and "show the user".
// Every suppression is recorded on the proposal row (gated_reason) so you can
// study what the policy filtered out.
import { getConfig } from '../config';
import * as repo from '../db/repo';
import type { Proposal } from '../../shared/types';

/** Returns null if the proposal may be shown, else the reason it is suppressed. */
export function gate(p: Proposal): string | null {
  const { policy } = getConfig();
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const shown = repo.shownProposalsSince(hourAgo).filter((s) => s.id !== p.id);

  if (shown.length >= policy.maxProposalsPerHour) return 'rate_limit_hour';
  const last = shown[0];
  if (
    last &&
    Date.now() - Date.parse(last.ts) < policy.minSecondsBetweenProposals * 1000
  ) {
    return 'cooldown';
  }
  // TODO(research): suppress near-duplicates of recently rejected proposals
  // (embedding / LLM similarity), quiet hours, focus modes, etc.
  if (repo.recentRejectedProposals(20).some((r) => r.title === p.title)) {
    return 'duplicate_of_rejected';
  }
  return null;
}

/** Cooldown since the last shown suggestion: checked before drafting one at all. */
export function outsideCooldown(): boolean {
  const { policy } = getConfig();
  const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
  return (
    repo.shownProposalsSince(ago(policy.minSecondsBetweenProposals)).length ===
      0 && repo.proposalsCreatedSince(ago(policy.minSecondsBetweenDrafts)) === 0
  );
}
