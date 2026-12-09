// Anthropic + Gemini keys, saved encrypted in the app (main/secrets.ts)
// instead of app/.env. Shows where each key currently comes from.
import { useEffect, useState } from 'react';
import type { ApiKeyName, ApiKeyStatus } from '../../shared/types';

const api = window.grayzone;

const INFO: Record<
  ApiKeyName,
  { label: string; use: string; placeholder: string }
> = {
  anthropic: {
    label: 'Anthropic API key',
    use: 'Needed to find your projects, and for detection and interventions.',
    placeholder: 'sk-ant-…',
  },
  gemini: {
    label: 'Gemini API key',
    use: 'Used to caption live screen activity. Optional for onboarding.',
    placeholder: 'AIza…',
  },
};

const describe = (s: ApiKeyStatus) =>
  s.source === 'app'
    ? `Saved in Gray Zone (${s.hint})`
    : s.source === 'env'
      ? `From the environment / .env (${s.hint})`
      : 'Not set';

export function ApiKeys({
  onChange,
}: {
  onChange?: (s: Record<ApiKeyName, ApiKeyStatus>) => void;
}) {
  const [status, setStatus] = useState<Record<ApiKeyName, ApiKeyStatus> | null>(
    null,
  );
  const [draft, setDraft] = useState<Record<ApiKeyName, string>>({
    anthropic: '',
    gemini: '',
  });
  const [msg, setMsg] = useState<
    Partial<Record<ApiKeyName, { ok: boolean; text: string }>>
  >({});
  const [busy, setBusy] = useState<ApiKeyName | null>(null);
  const [geminiChanged, setGeminiChanged] = useState(false);

  useEffect(() => {
    void api.getApiKeys().then((s) => {
      setStatus(s);
      onChange?.(s);
    });
  }, []);

  const save = async (name: ApiKeyName, value: string | null) => {
    setBusy(name);
    try {
      const r = await api.setApiKey(name, value);
      setStatus(r.status);
      onChange?.(r.status);
      setDraft((d) => ({ ...d, [name]: '' }));
      setMsg((m) => ({
        ...m,
        [name]: r.error
          ? { ok: false, text: r.error }
          : { ok: true, text: value ? 'Saved and verified.' : 'Removed.' },
      }));
      if (name === 'gemini') setGeminiChanged(true);
    } catch (e) {
      setMsg((m) => ({ ...m, [name]: { ok: false, text: String(e) } }));
    } finally {
      setBusy(null);
    }
  };

  if (!status) return null;
  return (
    <div className="api-keys">
      {(Object.keys(INFO) as ApiKeyName[]).map((name) => (
        <div key={name} className="card">
          <b>{INFO[name].label}</b>{' '}
          <span className="muted">{describe(status[name])}</span>
          <p className="muted">{INFO[name].use}</p>
          <span className="path-field">
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                status[name].source === 'none'
                  ? INFO[name].placeholder
                  : 'Replace key…'
              }
              value={draft[name]}
              onChange={(e) =>
                setDraft((d) => ({ ...d, [name]: e.target.value }))
              }
              onKeyDown={(e) =>
                e.key === 'Enter' &&
                draft[name].trim() &&
                void save(name, draft[name])
              }
            />
            <button
              type="button"
              disabled={!draft[name].trim() || busy === name}
              onClick={() => void save(name, draft[name])}
            >
              {busy === name ? 'Checking…' : 'Save'}
            </button>
            {status[name].source === 'app' && (
              <button
                type="button"
                className="link"
                disabled={busy === name}
                onClick={() => void save(name, null)}
              >
                Remove
              </button>
            )}
          </span>
          {msg[name] && (
            <p className={msg[name]!.ok ? 'muted' : 'error'}>
              {msg[name]!.text}
            </p>
          )}
        </div>
      ))}
      <p className="muted">
        Keys are encrypted with your macOS Keychain and stored in Gray Zone's
        app data, not in .env. A key saved here takes precedence over .env.
      </p>
      {geminiChanged && (
        <p>
          The Gemini key takes effect after a restart.{' '}
          <button type="button" onClick={() => void api.relaunch()}>
            Restart Gray Zone
          </button>
        </p>
      )}
    </div>
  );
}
