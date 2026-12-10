// Stage 6: run an accepted proposal with the right executor and log every event.
import { getConfig } from '../config';
import * as repo from '../db/repo';
import type { ExecutorKind, Proposal } from '../../shared/types';
import { AgentExecutor } from './agentExecutor';
import { ClaudeCodeExecutor } from './claudeCodeExecutor';
import { ComputerUseExecutor } from './computerUseExecutor';
import { projectFor } from '../projects/interventionsLog';
import { writeDeliverable } from '../projects/store';
import type { ExecutionOutcome, ExecutionResult, Executor } from './types';

const executors: Record<Exclude<ExecutorKind, 'none'>, Executor> = {
  claude_code: new ClaudeCodeExecutor(),
  computer_use: new ComputerUseExecutor(),
  agent: new AgentExecutor(),
};

let current: AbortController | null = null;

export function abortCurrentExecution() {
  current?.abort();
}

export async function execute(p: Proposal): Promise<ExecutionOutcome> {
  if (getConfig().dryRun || p.executor === 'none') {
    const status = getConfig().dryRun ? 'dry_run' : 'succeeded';
    const executionId = repo.startExecution(p.id, p.executor, status);
    const summary = getConfig().dryRun
      ? 'dry run: not executed'
      : 'suggestion only';
    repo.finishExecution(executionId, status, summary);
    return { executionId, status, summary, reportPath: null };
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
  return { executionId, ...result, reportPath: saveReport(p, result) };
}

/** Save the run's summary as markdown in the project's deliverables/. */
function saveReport(p: Proposal, r: ExecutionResult): string | null {
  if (!r.summary) return null;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  try {
    return writeDeliverable(
      projectFor(p),
      `${stamp} ${p.title}`,
      [
        `# ${p.title}`,
        '',
        `_${stamp} ${time} · ${p.executor}${p.capabilities.length ? ` (${p.capabilities.join(', ')})` : ''} · ${r.status}_`,
        '',
        '## Task',
        '',
        p.taskPrompt,
        '',
        '## Result',
        '',
        r.summary,
        '',
      ].join('\n'),
    );
  } catch (err) {
    console.warn('[deliverables] could not save report', err);
    return null;
  }
}
