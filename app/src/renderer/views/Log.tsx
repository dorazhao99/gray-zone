// Research timeline: observation → assist proposal → score → decision → execution.
import { useEffect, useState } from 'react';
import type { TimelineEntry } from '../../shared/types';

export function Log() {
  const [rows, setRows] = useState<TimelineEntry[]>([]);
  const [onlyInterventions, setOnly] = useState(true);
  /** Replay state per proposal id: running, or the last outcome / error. */
  const [replays, setReplays] = useState<Record<number, string>>({});
  const load = () => void window.grayzone.listTimeline(200).then(setRows);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const replay = async (proposalId: number) => {
    const set = (msg: string) =>
      setReplays((r) => ({ ...r, [proposalId]: msg }));
    set('running');
    load();
    try {
      const { status } = await window.grayzone.replayExecute(proposalId);
      set(`replay ${status}`);
    } catch (err) {
      // ipcRenderer.invoke wraps main-process errors; keep only the message.
      set(String(err).replace(/^.*Error: /, 'replay failed: '));
    }
    load();
  };
  const shown = onlyInterventions
    ? rows.filter((r) => r.proposalId != null)
    : rows;

  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={onlyInterventions}
          onChange={(e) => setOnly(e.target.checked)}
        />{' '}
        Only rows with a proposal
      </label>
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>App / window</th>
            <th>Proposal</th>
            <th>Score</th>
            <th>Decision</th>
            <th>Execution</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={`${r.observationId}-${r.proposalId}-${r.executionId}`}>
              <td>{new Date(r.ts).toLocaleString()}</td>
              <td>
                {r.app}
                <div className="muted">{r.windowTitle}</div>
              </td>
              <td>
                {r.proposalTitle ?? '—'}
                <br />
                {r.proposalDescription ?? '-'}
                <div className="muted">{r.rationale}</div>
              </td>
              <td>
                {r.score == null
                  ? '—'
                  : `${r.score.toFixed(2)} / ${r.scoreThreshold?.toFixed(2)}`}
                <div className="muted">
                  {r.gatedReason ? `not shown: ${r.gatedReason}` : ''}
                </div>
              </td>
              <td>
                {r.decision ?? '—'}
                <div className="muted">{r.decisionReason}</div>
              </td>
              <td>
                {r.executionStatus ?? '—'}
                {r.proposalId != null && (
                  <>
                    <br />
                    <button
                      disabled={replays[r.proposalId] === 'running'}
                      onClick={() => void replay(r.proposalId!)}
                      title="Run this proposal again (same task and capabilities)"
                    >
                      {replays[r.proposalId] === 'running'
                        ? 'Replaying…'
                        : 'Replay'}
                    </button>
                    {replays[r.proposalId] &&
                      replays[r.proposalId] !== 'running' && (
                        <div className="muted">{replays[r.proposalId]}</div>
                      )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
