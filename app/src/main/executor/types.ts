import type { ExecutionStatus, Proposal } from '../../shared/types';

export interface ExecutionResult {
  status: Exclude<ExecutionStatus, 'running'>;
  summary: string | null;
}

/** Called for every intermediate step; persisted to execution_events. */
export type OnEvent = (payload: unknown) => void;

export interface Executor {
  run(
    proposal: Proposal,
    onEvent: OnEvent,
    signal: AbortSignal,
  ): Promise<ExecutionResult>;
}
