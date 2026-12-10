import { useEffect, useState } from 'react';
import type { AppStatus, UiConfig } from '../../shared/types';
import { ApiKeys } from '../components/ApiKeys';
import { PathField } from '../components/PathField';

const api = window.grayzone;

export function Status() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [config, setConfig] = useState<UiConfig | null>(null);
  const [msg, setMsg] = useState<string>('');

  useEffect(() => {
    void api.getStatus().then(setStatus);
    void api.getConfig().then(setConfig);
    return api.onStatus(setStatus);
  }, []);

  const save = async (patch: Partial<UiConfig>) => {
    setConfig(await api.setConfig(patch));
    setStatus(await api.getStatus());
  };
  const [agentPrompt, setAgentPrompt] = useState(
    'Open Google and search for events near me, then save a short list of the best ones to deliverables',
  );
  const run = async (label: string, fn: () => Promise<unknown>) => {
    setMsg(`${label}…`);
    try {
      setMsg(`${label}: ${JSON.stringify(await fn())}`);
    } catch (e) {
      setMsg(`${label} failed: ${String(e)}`);
    }
  };

  if (!status || !config) return null;
  const paused = status.state === 'paused';

  return (
    <>
      <section>
        <h2>Status</h2>
        <p>
          State: <b>{status.state}</b> · dry run: <b>{String(status.dryRun)}</b>{' '}
          · last observation: {status.lastObservationAt ?? '—'}
        </p>
        <p className="muted">
          Screen Recording: {status.permissions.screen} · Accessibility:{' '}
          {String(status.permissions.accessibility)}
        </p>
        {status.lastError && <p className="error">{status.lastError}</p>}
        <p className="muted">
          Recorder: {status.activity.recording ? 'recording' : 'stopped'} ·
          bridge Accessibility:{' '}
          {String(status.activity.bridgePermissions.accessibility)} · bridge
          Screen Recording: {status.activity.bridgePermissions.screen}
        </p>
        <p className="muted">
          Pipeline{status.activity.pipeline.enabled ? '' : ' (off)'}
          {status.activity.pipeline.offline ? ' (offline)' : ''}:{' '}
          {status.activity.pipeline.pendingCaptures} captures pending ·{' '}
          {status.activity.captionRetryQueue} captions to retry ·{' '}
          {status.activity.pipeline.observations} windows ·{' '}
          {status.activity.pipeline.operations} operations (
          {status.activity.pipeline.ungroupedOperations} ungrouped) ·{' '}
          {status.activity.pipeline.actions} actions · <a href="#/log">log</a>
        </p>
        {status.activity.lastError && (
          <p className="error">{status.activity.lastError}</p>
        )}
        {!status.activity.bridgePermissions.accessibility && (
          <button onClick={() => api.requestPermission('accessibility')}>
            Grant Accessibility
          </button>
        )}
        {status.activity.bridgePermissions.screen !== 'granted' && (
          <button onClick={() => api.requestPermission('screen')}>
            Grant Screen Recording
          </button>
        )}
        <button onClick={() => api.setPaused(!paused)}>
          {paused ? 'Start observing' : 'Pause'}
        </button>
        <button
          onClick={() => run('Force intervention', api.forceIntervention)}
        >
          Force intervention (debug)
        </button>
        <button onClick={() => run('Assist', api.runAssist)}>
          Run assist now (⌘G)
        </button>
      </section>

      <section>
        <h2>Projects</h2>
        <p className="muted">
          At {config.synthesisTime} each day, the day's activity is routed into
          project folders: notes go to activities.md, and suggested objectives
          go to objectives.md.
        </p>
        <button onClick={() => run('Synthesize today', api.runSynthesis)}>
          Synthesize today now
        </button>
        <button onClick={() => run('Suggest objectives', api.learnObjectives)}>
          Suggest objectives
        </button>
        <a href="#/onboarding">Re-run onboarding</a>
      </section>

      <section>
        <h2>Import history</h2>
        <label>
          Screenshot folder{' '}
          <PathField
            value={config.historyScreenshotDir}
            title="Choose a screenshot folder"
            clearable
            onChange={(v) => save({ historyScreenshotDir: v })}
          />
        </label>
        <label>
          Screenshot folder contains{' '}
          <select
            value={config.historyScreenshotMode}
            onChange={(e) =>
              save({
                historyScreenshotMode: e.target
                  .value as UiConfig['historyScreenshotMode'],
              })
            }
          >
            <option value="auto">auto-detect</option>
            <option value="raw">raw screenshots</option>
            <option value="transcribed">transcribed actions</option>
          </select>
        </label>
        <label>
          Claude Code logs{' '}
          <PathField
            value={config.historyClaudeCodeDir}
            title="Choose the Claude Code projects folder (~/.claude/projects)"
            clearable
            onChange={(v) => save({ historyClaudeCodeDir: v })}
          />
        </label>
        <label>
          Activity log (JSONL){' '}
          <PathField
            kind="file"
            value={config.historyActivityLogPath}
            title="Choose an activity log"
            filters={[
              { name: 'JSON Lines', extensions: ['jsonl', 'ndjson', 'json'] },
            ]}
            clearable
            onChange={(v) => save({ historyActivityLogPath: v })}
          />
        </label>
        <button onClick={() => run('Ingest history', api.runIngestion)}>
          Ingest history
        </button>
        <span className="muted">
          then "Suggest objectives" to turn it into objectives.
        </span>
      </section>

      <section>
        <h2>API keys</h2>
        <ApiKeys />
      </section>

      <section>
        <h2>Settings</h2>
        <label>
          <input
            type="checkbox"
            checked={config.dryRun}
            onChange={(e) => save({ dryRun: e.target.checked })}
          />{' '}
          Dry run (log decisions, never execute)
        </label>
        <label>
          <input
            type="checkbox"
            checked={config.devMode}
            onChange={(e) => save({ devMode: e.target.checked })}
          />{' '}
          Developer mode (floating panel showing every trigger, detection,
          proposal and error)
        </label>
        <label>
          Projects folder{' '}
          <PathField
            value={config.projectsDir}
            title="Choose the projects folder"
            onChange={(v) => v && save({ projectsDir: v })}
          />
        </label>
        <label>
          Daily synthesis at{' '}
          <input
            type="time"
            defaultValue={config.synthesisTime}
            onBlur={(e) =>
              e.target.value && save({ synthesisTime: e.target.value })
            }
          />
        </label>
        <label>
          Refer to the user as{' '}
          <input
            type="text"
            defaultValue={config.userName}
            onBlur={(e) => save({ userName: e.target.value || 'the user' })}
          />
        </label>
        <label>
          Default working dir for Claude Code{' '}
          <PathField
            value={config.defaultCwd}
            title="Choose a default working directory"
            clearable
            onChange={(v) => save({ defaultCwd: v })}
          />
        </label>
        <label>
          Agent test prompt (runs with web + writes to deliverables){' '}
          <input
            type="text"
            value={agentPrompt}
            onChange={(e) => setAgentPrompt(e.target.value)}
          />
        </label>
        <button
          onClick={() => run('Test agent', () => api.testAgent(agentPrompt))}
        >
          Test agent
        </button>
        <label>
          Never record these apps (names or bundle ids, comma-separated){' '}
          <input
            type="text"
            defaultValue={config.appBlocklist.join(', ')}
            onBlur={(e) =>
              save({
                appBlocklist: e.target.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </label>
      </section>

      {msg && <pre className="muted">{msg}</pre>}
    </>
  );
}
