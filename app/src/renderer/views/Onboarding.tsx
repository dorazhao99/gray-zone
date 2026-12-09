// First-run onboarding: pick data sources → infer personal projects →
// review them → objectives checklist + context. See main/onboarding/.
import { useEffect, useState } from 'react';
import type { OnboardingInferResult } from '../../shared/ipc';
import type {
  ContextRecording,
  InferredProject,
  OnboardingProgress,
  ScreenshotMode,
  SourceInfo,
  SourceSelection,
  UiConfig,
} from '../../shared/types';

import { ApiKeys } from '../components/ApiKeys';
import { PathField } from '../components/PathField';
import { type Recorder, startRecording } from '../lib/wav';

const api = window.grayzone;

type Step = 'keys' | 'sources' | 'analyzing' | 'projects' | 'objectives';

interface Pick {
  checked: boolean;
  path: string;
  mode?: ScreenshotMode;
}

const selectionFor = (s: SourceInfo, p: Pick): SourceSelection => ({
  kind: s.kind,
  path: p.path || null,
  mode: s.kind === 'screenshots' ? (p.mode ?? 'auto') : undefined,
});

/** One project's objective elicitation state. */
interface Elicit {
  loading: boolean;
  setId: number;
  shown: string[];
  checked: string[];
  context: string;
  audio: ContextRecording[];
  status: string;
}

type ElicitPatch = Partial<Elicit> | ((cur: Elicit) => Partial<Elicit>);

const emptyElicit: Elicit = {
  loading: true,
  setId: 0,
  shown: [],
  checked: [],
  context: '',
  audio: [],
  status: '',
};

const fmt = (ts: string | null) =>
  ts
    ? new Date(ts).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      })
    : '';

export function Onboarding() {
  const [config, setConfig] = useState<UiConfig | null>(null);
  const [step, setStep] = useState<Step>('keys');
  const [hasAnthropic, setHasAnthropic] = useState(false);
  const [days, setDays] = useState(14);
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [progress, setProgress] = useState<OnboardingProgress | null>(null);
  const [result, setResult] = useState<OnboardingInferResult | null>(null);
  const [drafts, setDrafts] = useState<(InferredProject & { keep: boolean })[]>(
    [],
  );
  const [open, setOpen] = useState<string | null>(null);
  const [created, setCreated] = useState<string[]>([]);
  const [elicit, setElicit] = useState<Record<string, Elicit>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void api.getConfig().then((c) => {
      setConfig(c);
      setDays(c.onboardingDays);
      void detect(c.onboardingDays);
    });
    return api.onOnboardingProgress(setProgress);
  }, []);

  const detect = async (d: number) => {
    const found = await api.detectSources(d);
    setSources(found);
    setPicks((prev) =>
      Object.fromEntries(
        found.map((s) => [
          s.id,
          prev[s.id] ?? {
            checked: s.available,
            path: s.path ?? '',
            mode: s.kind === 'screenshots' ? s.detectedMode : undefined,
          },
        ]),
      ),
    );
  };

  const updatePick = async (s: SourceInfo, patch: Partial<Pick>) => {
    const next = { ...picks[s.id], ...patch };
    setPicks((p) => ({ ...p, [s.id]: next }));
    if ('path' in patch || 'mode' in patch) {
      const info = await api.describeSource(s.id, selectionFor(s, next), days);
      setSources((list) => list.map((x) => (x.id === s.id ? info : x)));
    }
  };

  const chosen = sources.filter(
    (s) => s.kind !== 'imessage' && picks[s.id]?.checked,
  );

  const analyze = async () => {
    setError('');
    setProgress(null);
    setStep('analyzing');
    try {
      const r = await api.inferProjects(
        chosen.map((s) => selectionFor(s, picks[s.id])),
        days,
      );
      setResult(r);
      setDrafts(r.projects.map((p) => ({ ...p, keep: true })));
      setStep('projects');
    } catch (e) {
      setError(String(e));
    }
  };

  const createProjects = async () => {
    setError('');
    try {
      const kept: InferredProject[] = drafts.filter((d) => d.keep);
      const names = await api.writeOnboardingProjects(
        kept,
        result?.runId ?? null,
      );
      setCreated(names);
      setElicit(Object.fromEntries(names.map((n) => [n, emptyElicit])));
      setStep('objectives');
      for (const n of names)
        void api
          .suggestOnboardingObjectives(n, result?.runId ?? null)
          .then((s) =>
            updateElicit(n, {
              loading: false,
              setId: s.setId,
              shown: s.objectives.map((o) => o.text),
            }),
          )
          .catch((e) =>
            updateElicit(n, {
              loading: false,
              status: `Could not generate suggestions: ${String(e)}`,
            }),
          );
    } catch (e) {
      setError(String(e));
    }
  };

  const updateElicit = (name: string, patch: ElicitPatch) =>
    setElicit((m) => {
      const cur = m[name] ?? emptyElicit;
      return {
        ...m,
        [name]: {
          ...cur,
          ...(typeof patch === 'function' ? patch(cur) : patch),
        },
      };
    });

  const saveAndFinish = async () => {
    setError('');
    setSaving(true);
    try {
      for (const name of created) {
        const e = elicit[name];
        if (!e || (!e.setId && !e.context.trim())) continue;
        await api.saveOnboardingObjectives(
          name,
          e.setId,
          e.shown,
          e.checked,
          e.context,
          e.audio,
        );
      }
      await finish();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const finish = async () => {
    const patch: Partial<UiConfig> = { onboarded: true, onboardingDays: days };
    const cc = chosen.find((s) => s.kind === 'claude_code');
    if (cc) patch.historyClaudeCodeDir = picks[cc.id].path || null;
    const shot = chosen.find((s) => s.kind === 'screenshots');
    if (shot) {
      patch.historyScreenshotDir = picks[shot.id].path || null;
      patch.historyScreenshotMode = picks[shot.id].mode ?? 'auto';
    }
    await api.setConfig(patch);
    window.location.hash = '#/';
  };

  const skip = async () => {
    await api.setConfig({ onboarded: true });
    window.location.hash = '#/';
  };

  if (!config) return null;

  return (
    <main className="onboarding">
      <ol className="steps">
        {(
          ['keys', 'sources', 'analyzing', 'projects', 'objectives'] as Step[]
        ).map((s, i) => (
          <li key={s} className={s === step ? 'on' : ''}>
            {i + 1}.{' '}
            {
              {
                keys: 'API keys',
                sources: 'Data sources',
                analyzing: 'Analyze',
                projects: 'Projects',
                objectives: 'Objectives',
              }[s]
            }
          </li>
        ))}
      </ol>

      {step === 'keys' && (
        <section>
          <h2>Connect your API keys</h2>
          <p className="muted">
            Gray Zone uses Claude to find your projects and Gemini to caption
            live activity. You can skip a key that is already in .env.
          </p>
          <ApiKeys
            onChange={(s) => setHasAnthropic(s.anthropic.source !== 'none')}
          />
          <button onClick={() => setStep('sources')}>Continue</button>
          {!hasAnthropic && (
            <span className="muted">
              {' '}
              No Anthropic key found; finding projects will fail unless you are
              signed in with <code>ant auth login</code>.
            </span>
          )}
        </section>
      )}

      {step === 'sources' && (
        <section>
          <h2>Help Gray Zone learn about your projects</h2>
          <label>
            Look at the last{' '}
            <input
              type="number"
              min={1}
              max={365}
              value={days}
              style={{ width: 60 }}
              onChange={(e) => setDays(Math.max(1, +e.target.value || 1))}
              onBlur={() => void detect(days)}
            />{' '}
            days
          </label>
          {sources.map((s) => {
            const pick = picks[s.id];
            if (!pick) return null;
            const disabled = s.kind === 'imessage';
            return (
              <div
                key={s.id}
                className={`card source${disabled ? ' dim' : ''}`}
              >
                <label className="source-head">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={pick.checked && !disabled}
                    onChange={(e) =>
                      void updatePick(s, { checked: e.target.checked })
                    }
                  />{' '}
                  <b>{s.label}</b>{' '}
                  <span className="muted">
                    {s.note}
                    {s.firstTs || s.lastTs
                      ? ` · ${fmt(s.firstTs)}${s.firstTs && s.lastTs ? '–' : ''}${fmt(s.lastTs)}`
                      : ''}
                  </span>
                </label>
                {s.kind !== 'grayzone_captures' && !disabled && (
                  <PathField
                    value={pick.path}
                    title={`Choose the folder for ${s.label}`}
                    onChange={(v) => void updatePick(s, { path: v ?? '' })}
                  />
                )}
                {s.kind === 'screenshots' && (
                  <span className="toggle">
                    {' '}
                    {(['raw', 'transcribed'] as const).map((m) => (
                      <button
                        key={m}
                        className={
                          (pick.mode ?? s.detectedMode) === m ? 'on' : ''
                        }
                        onClick={() => void updatePick(s, { mode: m })}
                      >
                        {m === 'raw'
                          ? 'Raw screenshots'
                          : 'Transcribed actions'}
                      </button>
                    ))}
                  </span>
                )}
              </div>
            );
          })}
          <button onClick={() => setStep('keys')}>Back</button>
          <button disabled={!chosen.length} onClick={() => void analyze()}>
            Find my projects ({chosen.length} source
            {chosen.length === 1 ? '' : 's'})
          </button>
          <button className="link" onClick={() => void skip()}>
            Skip onboarding
          </button>
        </section>
      )}

      {step === 'analyzing' && (
        <section>
          <h2>Reading your history…</h2>
          {progress && (
            <>
              <progress
                value={progress.total ? progress.done : undefined}
                max={progress.total || 1}
              />
              <p className="muted">{progress.message}</p>
            </>
          )}
          {error && (
            <>
              <p className="error">{error}</p>
              <button onClick={() => void analyze()}>Retry</button>
              <button onClick={() => setStep('sources')}>Back</button>
            </>
          )}
        </section>
      )}

      {step === 'projects' && result && (
        <section>
          <h2>Your projects</h2>
          <p className="muted">
            Found {drafts.length} projects in {result.itemCount} items (
            {result.blockCount} time blocks
            {result.failedBlocks.length
              ? `, ${result.failedBlocks.length} could not be read`
              : ''}
            {result.cachedBlocks
              ? `, ${result.cachedBlocks} reused from earlier runs`
              : ''}
            ). Keep the ones that are yours and fix their names.
          </p>
          {drafts.map((d, i) => {
            const set = (patch: Partial<typeof d>) =>
              setDrafts((list) =>
                list.map((x, j) => (j === i ? { ...x, ...patch } : x)),
              );
            return (
              <div key={d.slug + i} className={`card${d.keep ? '' : ' dim'}`}>
                <div className="source-head">
                  <input
                    type="checkbox"
                    checked={d.keep}
                    onChange={(e) => set({ keep: e.target.checked })}
                  />{' '}
                  <input
                    type="text"
                    value={d.title}
                    onChange={(e) => set({ title: e.target.value })}
                  />
                </div>
                <p>{d.summary}</p>
                <p className="muted">
                  {d.first_seen} → {d.last_seen} · {d.time_spent_estimate}
                </p>
                <button
                  className="link"
                  onClick={() => setOpen(open === d.slug ? null : d.slug)}
                >
                  {open === d.slug
                    ? 'Hide details'
                    : 'Evidence & open questions'}
                </button>
                {open === d.slug && (
                  <div className="details">
                    <ul>
                      {d.evidence.map((e, k) => (
                        <li key={k}>
                          <b>{e.time}</b> — {e.observation}
                        </li>
                      ))}
                    </ul>
                    {d.open_questions.length > 0 && (
                      <>
                        <b>Open questions</b>
                        <ul>
                          {d.open_questions.map((q, k) => (
                            <li key={k}>{q}</li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {error && <p className="error">{error}</p>}
          <button
            disabled={!drafts.some((d) => d.keep && d.title.trim())}
            onClick={() => void createProjects()}
          >
            Create {drafts.filter((d) => d.keep).length} projects
          </button>
          <button onClick={() => setStep('sources')}>Back to sources</button>
        </section>
      )}

      {step === 'objectives' && (
        <section>
          <h2>Objectives</h2>
          <p className="muted">
            Created {created.length} project folders. For each project, check
            the objectives that apply to you, then add any context in your own
            words. Unchecked ones are saved as not being your objectives.
          </p>
          {created.map((name) => (
            <ObjectivesCard
              key={name}
              name={name}
              state={elicit[name] ?? emptyElicit}
              update={(patch) => updateElicit(name, patch)}
            />
          ))}
          <button disabled={saving} onClick={() => void saveAndFinish()}>
            {saving ? 'Saving…' : 'Save and finish'}
          </button>
        </section>
      )}
    </main>
  );
}

function ObjectivesCard({
  name,
  state,
  update,
}: {
  name: string;
  state: Elicit;
  update: (patch: ElicitPatch) => void;
}) {
  const [rec, setRec] = useState<Recorder | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (text: string) =>
    update((cur) => ({
      checked: cur.checked.includes(text)
        ? cur.checked.filter((t) => t !== text)
        : [...cur.checked, text],
    }));

  const record = async () => {
    if (!rec) {
      try {
        setRec(await startRecording());
        update({ status: 'Recording…' });
      } catch (e) {
        update({ status: `Microphone unavailable: ${String(e)}` });
      }
      return;
    }
    setRec(null);
    setBusy(true);
    update({ status: 'Transcribing…' });
    try {
      const wav = await rec.stop();
      const r = await api.transcribeOnboardingAudio(name, wav);
      update((cur) => {
        const prev = cur.context.trim();
        return {
          context: prev ? `${prev}\n\n${r.transcript}` : r.transcript,
          audio: [...cur.audio, r],
          status: 'Transcribed; edit if needed.',
        };
      });
    } catch (e) {
      update({ status: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card elicit">
      <b>{name}</b>
      {state.loading ? (
        <p className="muted">Generating suggestions…</p>
      ) : state.shown.length ? (
        <>
          <p className="muted">
            Which of these are objectives for you in this project?
          </p>
          <ul className="checklist">
            {state.shown.map((t) => (
              <li key={t}>
                <label>
                  <input
                    type="checkbox"
                    checked={state.checked.includes(t)}
                    onChange={() => toggle(t)}
                  />{' '}
                  {t}
                </label>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="muted">No suggestions.</p>
      )}
      <p className="muted">
        Anything else? For example: which of these matter most and why, when
        they apply and when they don't, or objectives that are missing. Type or
        record.
      </p>
      <textarea
        rows={5}
        value={state.context}
        onChange={(e) => update({ context: e.target.value })}
      />
      <div className="rec-row">
        <button disabled={busy} onClick={() => void record()}>
          {rec ? '■ Stop' : '● Record'}
        </button>
        {state.status && <span className="muted"> {state.status}</span>}
      </div>
    </div>
  );
}
