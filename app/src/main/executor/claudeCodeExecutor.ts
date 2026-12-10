// Runs accepted coding/file/terminal tasks with the Claude Agent SDK
// (Claude Code as a library). Every SDK message is logged as an event.
import { getConfig } from '../config';
import { projectFor } from '../projects/interventionsLog';
import { deliverablesDir } from '../projects/store';
import type { Proposal } from '../../shared/types';
import type { ExecutionResult, Executor, OnEvent } from './types';

export class ClaudeCodeExecutor implements Executor {
  async run(
    p: Proposal,
    onEvent: OnEvent,
    signal: AbortSignal,
  ): Promise<ExecutionResult> {
    // Artifacts go in the project's deliverables/ folder; it is also the
    // working directory when the proposal names none.
    const deliverables = deliverablesDir(projectFor(p));
    const cwd = p.cwd ?? deliverables;
    // ESM-only package; loaded lazily so the app starts even if it's missing.
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const c = getConfig();

    const abortController = new AbortController();
    signal.addEventListener('abort', () => abortController.abort());

    // TODO(research): restrict tools (allowedTools / disallowedTools), add a
    // system prompt append describing the intervention context, hooks for
    // auditing, or a permission callback that routes to the overlay.
    const q = query({
      prompt: p.taskPrompt,
      options: {
        cwd,
        additionalDirectories: cwd === deliverables ? [] : [deliverables],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append:
            `Save any standalone artifacts you produce for the user (documents, drafts, reports, notes, data files, etc.) in ${deliverables} ` +
            'with descriptive filenames. Edits to existing files in the working directory stay where they are.',
        },
        model: c.models.claudeCode,
        permissionMode: c.executor.claudeCodePermissionMode,
        maxTurns: c.executor.claudeCodeMaxTurns,
        abortController,
      },
    });

    let summary: string | null = null;
    let ok = false;
    for await (const msg of q) {
      onEvent(msg);
      if (msg.type === 'result') {
        ok = msg.subtype === 'success';
        summary = 'result' in msg ? String(msg.result) : msg.subtype;
      }
    }
    return {
      status: ok ? 'succeeded' : signal.aborted ? 'aborted' : 'failed',
      summary,
    };
  }
}
