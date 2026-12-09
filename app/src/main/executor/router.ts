// Stage 6: run an accepted proposal with the right executor and log every event.
import { getConfig } from '../config';
import * as repo from '../db/repo';
import type { ExecutorKind, Proposal } from '../../shared/types';
import { ClaudeCodeExecutor } from './claudeCodeExecutor';
import { ComputerUseExecutor } from './computerUseExecutor';
import type { ExecutionResult, Executor } from './types';

const executors: Record<Exclude<ExecutorKind, 'none'>, Executor> = {
  claude_code: new ClaudeCodeExecutor(),
  computer_use: new ComputerUseExecutor(),
};

let current: AbortController | null = null;

export function abortCurrentExecution() {
  current?.abort();
}

export async function execute(
  p: Proposal,
): Promise<{ executionId: number } & ExecutionResult> {
  if (getConfig().dryRun || p.executor === 'none') {
    const status = getConfig().dryRun ? 'dry_run' : 'succeeded';
    const executionId = repo.startExecution(p.id, p.executor, status);
    const summary = getConfig().dryRun
      ? 'dry run: not executed'
      : 'suggestion only';
    repo.finishExecution(executionId, status, summary);
    return { executionId, status, summary };
  }

  const executionId = repo.startExecution(p.id, p.executor);
  let seq = 0;
  const onEvent = (payload: unknown) =>
    repo.insertExecutionEvent(executionId, seq++, payload);
  current = new AbortController();
  let result: ExecutionResult;
  try {
    result = await executors[p.executor].run(p, onEvent, current.signal);
  } catch (err) {
    onEvent({ type: 'error', message: String(err) });
    result = {
      status: current.signal.aborted ? 'aborted' : 'failed',
      summary: String(err),
    };
  } finally {
    current = null;
  }
  repo.finishExecution(executionId, result.status, result.summary);
  return { executionId, ...result };
}
