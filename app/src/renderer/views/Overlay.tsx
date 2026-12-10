// The notification card shown in the always-on-top overlay window.
import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { OverlayPayload } from '../../shared/types';

const api = window.grayzone;

const THINKING = [
  'Thinking of ways to help…',
  'Dusting off your project folders…',
  'Weighing what matters right now…',
  'Looking for something to take off your plate…',
  'Brewing a suggestion…',
  'Connecting the dots…',
  'Scanning the horizon…',
];

/** Spinner + a rotating playful line, with the real pipeline stage underneath. */
function Thinking({ stage }: { stage: string }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % THINKING.length), 2800);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="thinking">
      <div className="spinner" aria-hidden />
      <div className="thinking-line" key={i}>
        {THINKING[i]}
      </div>
      <div className="muted small">{stage}</div>
    </div>
  );
}

export function Overlay() {
  const [p, setP] = useState<OverlayPayload | null>(null);
  const [reason, setReason] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(
    () =>
      api.onOverlayShow((next) => {
        setP(next);
        setExpanded(false);
      }),
    [],
  );
  if (!p) return null;

  const chips = p.chips?.length ? (
    <div className="chips">
      {p.chips.map((c) => (
        <span
          key={c}
          className={c === 'NO PROJECT MATCH' ? 'chip chip-warn' : 'chip'}
        >
          {c}
        </span>
      ))}
    </div>
  ) : null;

  if (p.mode === 'working') {
    return (
      <div className="overlay">
        <div className="overlay-scroll">
          {chips}
          {p.error ? (
            <div className="error">{p.message}</div>
          ) : (
            <Thinking stage={p.message} />
          )}
        </div>
        <div className="actions">
          <button
            onClick={() =>
              api.overlayRespond({
                mode: 'proposal',
                decision: { kind: 'dismissed', reason: null },
              })
            }
          >
            Close
          </button>
        </div>
      </div>
    );
  }

  if (p.mode === 'rating') {
    return (
      <div className="overlay">
        <div className="overlay-scroll">
          {p.result ? (
            <>
              <div className="title">{p.proposal.title}</div>
              <div
                className={`result-status ${p.result.status === 'succeeded' ? 'ok' : 'bad'}`}
              >
                {p.result.status}
              </div>
              <div className="result-body">
                {p.result.summary ? (
                  <Markdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      a: (props) => (
                        <a {...props} target="_blank" rel="noreferrer" />
                      ),
                    }}
                  >
                    {p.result.summary}
                  </Markdown>
                ) : (
                  <span className="muted">No summary was returned.</span>
                )}
              </div>
              {p.result.reportPath && (
                <button
                  className="details-toggle"
                  onClick={() => void api.openReport(p.result!.reportPath!)}
                >
                  Open saved report ↗
                </button>
              )}
              <div className="rating-divider muted small">
                Was this worth it?
              </div>
            </>
          ) : (
            <div className="title">Was “{p.proposal.title}” worth it?</div>
          )}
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
        </div>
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
            {p.result ? 'Close' : 'Skip'}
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
  const toggle = () => setExpanded((x) => !x);

  return (
    <div className="overlay">
      <div className="overlay-scroll">
        <div className="summary" onClick={toggle}>
          <div className="title">{p.proposal.title}</div>
          <div className="body">{p.proposal.description}</div>
        </div>
        <button className="details-toggle" onClick={toggle}>
          {expanded ? 'Hide details ▴' : 'Details ▾'}
        </button>
        {expanded && (
          <div className="details">
            {chips}
            {p.subtitle && <div className="muted small">{p.subtitle}</div>}
            <div className="muted small">
              {p.proposal.executor === 'none'
                ? 'Suggestion only (nothing will run)'
                : p.proposal.executor === 'agent'
                  ? `Agent · ${p.proposal.capabilities
                      .map((c) =>
                        c === 'web' ? 'web' : 'writes to deliverables',
                      )
                      .join(', ')}`
                  : `via ${p.proposal.executor}${p.proposal.cwd ? ` in ${p.proposal.cwd}` : ''}`}
            </div>
            <textarea
              placeholder="Why? (optional)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        )}
      </div>
      <div className="actions">
        <button onClick={() => respond('dismissed')}>Later</button>
        <button onClick={() => respond('reject')}>Reject</button>
        <button onClick={() => respond('accept')}>
          {p.proposal.executor === 'agent' ? 'Run' : 'Accept'}
        </button>
      </div>
    </div>
  );
}
