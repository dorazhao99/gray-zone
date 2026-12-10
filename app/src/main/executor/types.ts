import type { ExecutionStatus, Proposal } from '../../shared/types';

export interface ExecutionResult {
  status: Exclude<ExecutionStatus, 'running'>;
  summary: string | null;
}

/** What execute() returns: the run, its DB row, and the saved report (if any). */
export interface ExecutionOutcome extends ExecutionResult {
  executionId: number;
  /** Absolute path of the markdown report in the project's deliverables/. */
  reportPath: string | null;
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
