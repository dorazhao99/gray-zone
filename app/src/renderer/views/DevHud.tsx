// Developer-mode HUD: every live-loop decision, newest first.
import { useEffect, useState } from 'react';
import type { DevEvent } from '../../shared/types';

const api = window.grayzone;

export function DevHud() {
  const [events, setEvents] = useState<DevEvent[]>([]);
  useEffect(() => api.onDevEvents(setEvents), []);
  return (
    <div className="devhud">
      <div className="devhud-head">Gray Zone · developer mode</div>
      <div className="devhud-list">
        {events.length === 0 && (
          <div className="muted">Waiting for the next decision…</div>
        )}
        {events.map((e, i) => (
          <div
            key={`${e.ts}-${i}`}
            className={`devhud-row ${e.ok === true ? 'ok' : e.ok === false ? 'no' : ''} kind-${e.kind}`}
          >
            <span className="devhud-time">
              {new Date(e.ts).toLocaleTimeString([], { hour12: false })}
            </span>
            <span className="devhud-kind">{e.kind}</span>
            <span className="devhud-title">{e.title}</span>
            {e.detail && <div className="devhud-detail">{e.detail}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
