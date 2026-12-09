// Research timeline: observation → detection → proposal → decision → execution.
import { useEffect, useState } from 'react';
import type { TimelineEntry } from '../../shared/types';

export function Log() {
  const [rows, setRows] = useState<TimelineEntry[]>([]);
  const [onlyInterventions, setOnly] = useState(true);
  useEffect(() => {
    const load = () => void window.grayzone.listTimeline(200).then(setRows);
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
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
            <th>Detector</th>
            <th>Proposal</th>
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
                {r.shouldIntervene == null
                  ? '—'
                  : r.shouldIntervene
                    ? 'yes'
                    : 'no'}
                <div className="muted">{r.rationale}</div>
              </td>
              <td>{r.proposalTitle ?? '—'}</td>
              <td>
                {r.decision ?? '—'}
                <div className="muted">{r.decisionReason}</div>
              </td>
              <td>{r.executionStatus ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
