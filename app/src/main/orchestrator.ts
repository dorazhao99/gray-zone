// Wires the live loop:
//   activity pipeline (input → captures → captions → observation window →
//   operations) → detector → proposer → policy.gate → overlay → decision
//   → executor → (optional) post-rating
// and owns the app state shown on the dashboard.
import { EventEmitter } from 'node:events';
import { ActivityService, type AnnotatedObservation } from './activity';
import { errorMessage } from './capture/util';
import { getConfig } from './config';
import * as repo from './db/repo';
import { execute } from './executor/router';
import { detect } from './intervention/detector';
import { gate, shouldDetect } from './intervention/policy';
import { propose } from './intervention/proposer';
import { showOverlay } from './notify/overlayWindow';
import * as interventionsLog from './projects/interventionsLog';
import { SynthesisScheduler, type SynthesisResult } from './projects/synthesis';
import type { Observation } from './intervention/observation';
import { observationText } from './pipeline/observations';
import { checkPermissions } from './permissions';
import type { AppStatus, OrchestratorState, Proposal } from '../shared/types';

export class Orchestrator extends EventEmitter {
  private state: OrchestratorState = 'paused';
  private lastObservationAt: string | null = null;
  private lastError: string | null = null;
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
    // while a proposal is in flight are logged, not detected on.
    const skippedReason =
      this.state === 'paused'
        ? 'paused'
        : ageSec > getConfig().activity.maxDetectAgeSec
          ? 'stale_window'
          : this.state !== 'idle'
            ? 'busy'
            : undefined;
    const obs: Observation = {
      id: repo.insertObservation({
        imagePath: win.screenshotPath ?? null,
        app: win.appName || null,
        windowTitle: win.windowTitle || null,
        hash: null,
        skippedReason,
        observationWindowId: win.id,
      }),
      imagePath: win.screenshotPath ?? null,
      app: win.appName || null,
      windowTitle: win.windowTitle || null,
      observationWindowId: win.id,
      operations: win.operations,
      windowText: observationText(win),
    };
    if (skippedReason) return;
    this.lastObservationAt = new Date().toISOString();
    try {
      if (!shouldDetect()) return;
      this.setState('observing');
      const det = await detect(obs);
      if (!det.shouldIntervene) return;

      this.setState('proposing');
      const proposal = await propose(obs, det);
      const gated = gate(proposal);
      if (gated) {
        repo.markProposalGated(proposal.id, gated);
        return;
      }
      await this.offer(proposal);
    } catch (err) {
      this.lastError = String(err);
      console.error('[orchestrator]', err);
    } finally {
      if (this.state !== 'paused') this.setState('idle');
    }
  }

  /** Show a proposal, record the decision, execute if accepted. */
  async offer(proposal: Proposal) {
    const c = getConfig();
    this.setState('awaiting_decision');
    const t0 = Date.now();
    logSafely(() => interventionsLog.logShown(proposal));
    const resp = await showOverlay({
      mode: 'proposal',
      proposal,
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
    if (decision.kind !== 'accept') return;

    this.setState('executing');
    const result = await execute(proposal);
    logSafely(() => interventionsLog.logExecution(proposal, result.status));

    if (c.policy.askPostRating && result.status !== 'dry_run') {
      const rating = await showOverlay({
        mode: 'rating',
        proposal,
        executionId: result.executionId,
        timeoutSec: c.policy.overlayTimeoutSec * 2,
      });
      if (rating?.mode === 'rating') {
        repo.insertPostRating(
          result.executionId,
          rating.rating,
          rating.comment,
        );
        logSafely(() =>
          interventionsLog.logRating(proposal, rating.rating, rating.comment),
        );
      }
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
      objectiveId: null,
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
      objectiveId: null,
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

/** The markdown log is a convenience copy; never let it break the loop. */
function logSafely(fn: () => void) {
  try {
    fn();
  } catch (err) {
    console.warn('[interventions.md]', err);
  }
}
