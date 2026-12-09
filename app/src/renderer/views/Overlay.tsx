// The notification card shown in the always-on-top overlay window.
import { useEffect, useState } from 'react';
import type { OverlayPayload } from '../../shared/types';

const api = window.grayzone;

export function Overlay() {
  const [p, setP] = useState<OverlayPayload | null>(null);
  const [reason, setReason] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  useEffect(() => api.onOverlayShow(setP), []);
  if (!p) return null;

  if (p.mode === 'rating') {
    return (
      <div className="overlay">
        <div className="title">Was “{p.proposal.title}” worth it?</div>
        <div>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              onClick={() => setRating(n)}
              style={{ fontWeight: rating === n ? 700 : 400 }}
            >
              {n}
            </button>
          ))}
        </div>
        <textarea
          placeholder="Comment (optional)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div className="actions">
          <button
            onClick={() =>
              api.overlayRespond({
                mode: 'rating',
                rating: null,
                comment: null,
              })
            }
          >
            Skip
          </button>
          <button
            onClick={() =>
              api.overlayRespond({
                mode: 'rating',
                rating,
                comment: reason || null,
              })
            }
          >
            Submit
          </button>
        </div>
      </div>
    );
  }

  const respond = (kind: 'accept' | 'reject' | 'dismissed') =>
    api.overlayRespond({
      mode: 'proposal',
      decision: { kind, reason: reason || null },
    });

  return (
    <div className="overlay">
      <div className="title">{p.proposal.title}</div>
      <div>{p.proposal.description}</div>
      <div className="muted">
        via {p.proposal.executor}
        {p.proposal.cwd ? ` in ${p.proposal.cwd}` : ''}
      </div>
      <textarea
        placeholder="Why? (optional)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="actions">
        <button onClick={() => respond('dismissed')}>Later</button>
        <button onClick={() => respond('reject')}>Reject</button>
        <button onClick={() => respond('accept')}>Accept</button>
      </div>
    </div>
  );
}
