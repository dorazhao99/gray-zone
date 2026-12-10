// Wires the live loop:
//   activity pipeline (input → captures → captions → observation window →
//   operations) → dwell trigger → assist (project search + proposal) →
//   score (worth showing?) → policy.gate → overlay → decision
//   → executor → (optional) post-rating
// The hotkey (Cmd+G) runs the same assist on demand and always shows it.
// and owns the app state shown on the dashboard.
import { EventEmitter } from 'node:events';
import { ActivityService, type AnnotatedObservation } from './activity';
import { errorMessage } from './capture/util';
import { getConfig } from './config';
import * as repo from './db/repo';
import { pingBrowser } from './executor/agentExecutor';
import { execute } from './executor/router';
import { gate } from './intervention/policy';
import { trigger, triggerSkipReason } from './intervention/trigger';
import { devEvent } from './notify/devHud';
import { RESULT_SIZE, openOverlay, showOverlay } from './notify/overlayWindow';
import { runAssist } from './assist';
import { scoreDetail, scoreProposal } from './assist/score';
import * as interventionsLog from './projects/interventionsLog';
import { SynthesisScheduler, type SynthesisResult } from './projects/synthesis';
import { checkPermissions } from './permissions';
import type {
  AppStatus,
  OrchestratorState,
  Proposal,
  Trigger,
} from '../shared/types';

export class Orchestrator extends EventEmitter {
  private state: OrchestratorState = 'paused';
  private lastObservationAt: string | null = null;
  private lastError: string | null = null;
  private assisting = false;
  private activity = new ActivityService();
  readonly synthesis = new SynthesisScheduler(
    () => this.activity.flush(),
    (r) => this.emit('synthesis', r),
  );

  constructor() {
    super();
    this.activity.on('observation', (o) => void this.handleObservation(o));
    this.activity.on('status', () => this.emit('status', this.status()));
    void this.activity.refreshPermissions();
  }

  status(): AppStatus {
    return {
      state: this.state,
      dryRun: getConfig().dryRun,
      lastObservationAt: this.lastObservationAt,
      lastError: this.lastError,
      permissions: checkPermissions(),
      activity: this.activity.status(),
    };
  }

  async start() {
    try {
      await this.activity.start();
      this.lastError = null;
      this.setState('idle');
    } catch (err) {
      this.lastError = errorMessage(err);
      this.setState('paused');
    }
  }

  async pause() {
    this.setState('paused');
    await this.activity.stop();
  }

  requestPermission(kind: 'accessibility' | 'screen') {
    return this.activity.requestPermission(kind);
  }

  /** Re-read settings (app blocklist) after a config change. */
  applyConfig() {
    this.activity.applySettings();
  }

  dispose() {
    this.synthesis.stop();
    this.activity.dispose();
  }

  runSynthesis(): Promise<SynthesisResult> {
    return this.synthesis.runNow();
  }

  private setState(s: OrchestratorState) {
    this.state = s;
    this.emit('status', this.status());
  }

  /** One closed observation window, with its stage-1 operations. */
  private async handleObservation(win: AnnotatedObservation) {
    const ageSec = Date.now() / 1000 - win.endTs;
    // Backlog windows (from a restart, or while offline) and windows that land
    // while a proposal is in flight are logged, never trigger.
    let skippedReason =
      this.state === 'paused'
        ? 'paused'
        : ageSec > getConfig().activity.maxDetectAgeSec
          ? 'stale_window'
          : this.state !== 'idle' || this.assisting
            ? 'busy'
            : undefined;
    // Dwell trigger: cooldown since the last suggestion + same task for the
    // last few minutes (embedding similarity of observation windows).
    let dwell: Trigger | null = null;
    const where = `${win.appName || '?'} — ${win.windowTitle || '?'}`;
    if (skippedReason) {
      devEvent({
        kind: 'skip',
        ok: false,
        title: skippedReason,
        detail: where,
      });
    } else {
      try {
        dwell = await trigger();
      } catch (err) {
        dwell = {
          ok: false,
          reason: 'embedding_error',
          taskLabel: null,
          taskSince: null,
          similarity: null,
          error: errorMessage(err),
        };
      }
      if (!dwell.ok) skippedReason = triggerSkipReason(dwell);
      devEvent(triggerEvent(dwell, where));
    }
    const observationId = repo.insertObservation({
      imagePath: win.screenshotPath ?? null,
      app: win.appName || null,
      windowTitle: win.windowTitle || null,
      hash: null,
      skippedReason,
      observationWindowId: win.id,
    });
    if (skippedReason || !dwell?.ok) return;
    this.lastObservationAt = new Date().toISOString();
    try {
      // Draft first, then decide whether it is worth showing.
      this.setState('proposing');
      const mins =
        dwell.taskSince != null
          ? Math.round((Date.now() - dwell.taskSince) / 60_000)
          : getConfig().policy.dwell.windowMinutes;
      const out = await runAssist({
        source: 'dwell',
        reason: `Triggered automatically: the user has been on the same task for about ${mins} minutes and did not ask for help.`,
        observationId,
      });
      devEvent({
        kind: 'proposal',
        title: out.proposal.title,
        detail: `${out.proposal.description}\n${out.chips.join(' · ')}`,
      });

      const s = await scoreProposal(out, 'dwell');
      devEvent({
        kind: 'score',
        ok: s.pass,
        title: `${s.pass ? 'show' : 'hold'}: score ${s.score.toFixed(2)} (min ${s.threshold.toFixed(2)})`,
        detail: scoreDetail(s),
      });
      const gated = !s.pass
        ? `low_score(${s.score.toFixed(2)})`
        : this.assisting
          ? 'hotkey_in_progress'
          : gate(out.proposal);
      if (gated) {
        repo.markProposalGated(out.proposal.id, gated);
        if (s.pass)
          devEvent({
            kind: 'gated',
            ok: false,
            title: `suppressed: ${gated}`,
            detail: out.proposal.title,
          });
        return;
      }
      await this.offer(out.proposal, {
        chips: [...out.chips, `score ${s.score.toFixed(2)}`],
        subtitle: out.subtitle,
      });
    } catch (err) {
      this.lastError = String(err);
      console.error('[orchestrator]', err);
      devEvent({
        kind: 'error',
        ok: false,
        title: 'live loop failed',
        detail: errorMessage(err),
      });
    } finally {
      if (this.state !== 'paused') this.setState('idle');
    }
  }

  /** Show a proposal, record the decision, execute if accepted. */
  async offer(
    proposal: Proposal,
    extra: { chips?: string[]; subtitle?: string } = {},
  ) {
    const c = getConfig();
    this.setState('awaiting_decision');
    const t0 = Date.now();
    logSafely(() => interventionsLog.logShown(proposal));
    const resp = await showOverlay({
      mode: 'proposal',
      proposal,
      ...extra,
      timeoutSec: c.policy.overlayTimeoutSec,
    });
    const decision =
      resp?.mode === 'proposal'
        ? resp.decision
        : { kind: 'timeout' as const, reason: null };
    repo.insertDecision(
      proposal.id,
      decision.kind,
      decision.reason,
      Date.now() - t0,
    );
    logSafely(() =>
      interventionsLog.logDecision(proposal, decision.kind, decision.reason),
    );
    devEvent({
      kind: 'decision',
      ok: decision.kind === 'accept',
      title: `${decision.kind}: ${proposal.title}`,
      detail: decision.reason ?? undefined,
    });
    if (decision.kind === 'accept') await this.runAccepted(proposal);
  }

  /** Run an accepted proposal, log it, and show the results card. */
  private async runAccepted(proposal: Proposal) {
    // Suggestion-only proposals have nothing to run or rate.
    if (proposal.executor === 'none') return;
    this.setState('executing');
    const result = await execute(proposal);
    logSafely(() =>
      interventionsLog.logExecution(
        proposal,
        result.status,
        result.reportPath,
      ),
    );
    if (result.status === 'dry_run') return;
    // Always show what happened; the rating controls ride along on the card.
    await this.showResult(proposal, result);
  }

  /** Results card after an execution: summary, link to the report, rating. */
  private async showResult(
    proposal: Proposal,
    result: Awaited<ReturnType<typeof execute>>,
  ) {
    const c = getConfig();
    const rating = await showOverlay(
      {
        mode: 'rating',
        proposal,
        executionId: result.executionId,
        result: {
          status: result.status,
          summary: result.summary,
          reportPath: result.reportPath,
        },
        // Results stay up until dismissed.
        timeoutSec: 0,
      },
      RESULT_SIZE,
    );
    if (rating?.mode === 'rating' && c.policy.askPostRating) {
      repo.insertPostRating(result.executionId, rating.rating, rating.comment);
      logSafely(() =>
        interventionsLog.logRating(proposal, rating.rating, rating.comment),
      );
    }
  }

  /**
   * On-demand assist (hotkey): look at the last few minutes, find the project,
   * and show one background suggestion. Always shown (scored only for the
   * log). Suggestion only: never executes.
   */
  async assist() {
    if (this.assisting) return;
    this.assisting = true;
    const prev = this.state;
    // Anything but 'idle' makes handleObservation skip auto-detection.
    if (prev !== 'paused') this.setState('proposing');
    const c = getConfig();
    const card = openOverlay(
      {
        mode: 'working',
        message: 'Looking at what you are doing…',
        timeoutSec: 0,
      },
      { width: 420, height: 340 },
    );
    try {
      const out = await runAssist({
        source: 'hotkey',
        reason: 'The user just pressed the "help me" hotkey.',
        onProgress: (message, chips) =>
          card.update({ mode: 'working', message, chips, timeoutSec: 0 }),
      });
      // Scored for analysis only (the user asked, so it is always shown);
      // runs while the card is up.
      void scoreProposal(out, 'hotkey')
        .then((s) =>
          devEvent({
            kind: 'score',
            ok: s.pass,
            title: `hotkey score ${s.score.toFixed(2)} (min ${s.threshold.toFixed(2)}; shown anyway)`,
            detail: scoreDetail(s),
          }),
        )
        .catch((err) =>
          devEvent({
            kind: 'error',
            ok: false,
            title: 'hotkey scoring failed',
            detail: errorMessage(err),
          }),
        );
      if (card.closed) {
        repo.markProposalGated(out.proposal.id, 'closed_before_ready');
        devEvent({
          kind: 'gated',
          ok: false,
          title: 'assist: card closed before ready',
          detail: out.proposal.title,
        });
        return;
      }
      const t0 = Date.now();
      logSafely(() => interventionsLog.logShown(out.proposal));
      card.update({
        mode: 'proposal',
        proposal: out.proposal,
        chips: out.chips,
        subtitle: out.subtitle,
        timeoutSec: c.assist.overlayTimeoutSec,
      });
      const resp = await card.result;
      const decision =
        resp?.mode === 'proposal'
          ? resp.decision
          : { kind: 'timeout' as const, reason: null };
      repo.insertDecision(
        out.proposal.id,
        decision.kind,
        decision.reason,
        Date.now() - t0,
      );
      logSafely(() =>
        interventionsLog.logDecision(
          out.proposal,
          decision.kind,
          decision.reason,
        ),
      );
      devEvent({
        kind: 'decision',
        ok: decision.kind === 'accept',
        title: `assist ${decision.kind}: ${out.proposal.title}`,
        detail: decision.reason ?? undefined,
      });
      if (decision.kind === 'accept') await this.runAccepted(out.proposal);
    } catch (err) {
      this.lastError = `assist: ${errorMessage(err)}`;
      console.error('[assist]', err);
      devEvent({
        kind: 'error',
        ok: false,
        title: 'assist failed',
        detail: errorMessage(err),
      });
      card.update({
        mode: 'working',
        message: `Assist failed: ${errorMessage(err)}`,
        error: true,
        timeoutSec: 20,
      });
    } finally {
      this.assisting = false;
      if (this.state === 'proposing' || this.state === 'executing')
        this.setState(prev);
    }
  }

  /**
   * Debug: run an agent task with every capability (web + write_deliverables)
   * straight away, no suggestion card, then show the results card.
   */
  async testAgent(prompt: string) {
    const obsId = repo.insertObservation({
      imagePath: null,
      app: 'debug',
      windowTitle: 'agent test',
      hash: null,
    });
    const detectionId = repo.insertDetection({
      observationId: obsId,
      shouldIntervene: true,
      objectiveIds: [],
      rationale: 'agent test from settings',
      output: null,
      model: 'none',
      promptVersion: 'debug',
      latencyMs: 0,
      usage: null,
    });
    const proposal = repo.insertProposal({
      detectionId,
      objectiveIds: [],
      title: 'Agent test',
      description: prompt,
      executor: 'agent',
      capabilities: ['web', 'write_deliverables'],
      taskPrompt: prompt,
      cwd: null,
    });
    const prev = this.state;
    this.setState('executing');
    try {
      if (!getConfig().dryRun) await pingBrowser();
      const result = await execute(proposal);
      const { status, summary, reportPath } = result;
      devEvent({
        kind: 'decision',
        ok: status === 'succeeded',
        title: `agent test: ${status}`,
        detail: summary ?? undefined,
      });
      if (status !== 'dry_run') void this.showResult(proposal, result);
      return { status, summary, reportPath };
    } finally {
      this.setState(prev === 'paused' ? 'paused' : 'idle');
    }
  }

  /** Debug: push a canned proposal through decision → execution. */
  async forceIntervention() {
    const obsId = repo.insertObservation({
      imagePath: null,
      app: 'debug',
      windowTitle: 'forced',
      hash: null,
    });
    const detectionId = repo.insertDetection({
      observationId: obsId,
      shouldIntervene: true,
      objectiveIds: [],
      rationale: 'forced from dashboard',
      output: null,
      model: 'none',
      promptVersion: 'debug',
      latencyMs: 0,
      usage: null,
    });
    const c = getConfig();
    const proposal = repo.insertProposal({
      detectionId,
      objectiveIds: [],
      title: 'Debug intervention',
      description: c.defaultCwd
        ? `List the files in ${c.defaultCwd} and summarise the project.`
        : 'Suggestion only (set defaultCwd to test Claude Code).',
      executor: c.defaultCwd ? 'claude_code' : 'none',
      taskPrompt:
        'List the files in the current directory and summarise what this project is. Do not modify anything.',
      cwd: c.defaultCwd,
    });
    try {
      await this.offer(proposal);
    } finally {
      this.setState(this.activity.recording ? 'idle' : 'paused');
    }
  }
}

/** HUD line for a dwell-trigger result. */
function triggerEvent(t: Trigger, where: string) {
  const sim = t.similarity != null ? ` · sim ${t.similarity.toFixed(2)}` : '';
  const since =
    t.taskSince != null
      ? ` · ${Math.round((Date.now() - t.taskSince) / 60_000)} min`
      : '';
  return {
    kind: 'trigger' as const,
    ok: t.ok,
    title: `${t.ok ? 'fire' : 'hold'}: ${t.reason}${sim}${since}`,
    detail: [t.taskLabel && `task: ${t.taskLabel}`, t.error, where]
      .filter(Boolean)
      .join('\n'),
  };
}

/** The markdown log is a convenience copy; never let it break the loop. */
function logSafely(fn: () => void) {
  try {
    fn();
  } catch (err) {
    console.warn('[interventions.md]', err);
  }
}
