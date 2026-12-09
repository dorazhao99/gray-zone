// A path input with a native "Choose…" picker. Typing still works (for
// pasting); the value is committed on blur, Enter, or after picking.
import { useEffect, useState } from 'react';
import type { PickPathOptions } from '../../shared/ipc';

export function PathField({
  value,
  onChange,
  kind = 'folder',
  placeholder,
  title,
  filters,
  clearable = false,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  kind?: PickPathOptions['kind'];
  placeholder?: string;
  title?: string;
  filters?: PickPathOptions['filters'];
  clearable?: boolean;
}) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);

  const commit = (v: string) => {
    const next = v.trim() || null;
    if (next !== (value ?? null)) onChange(next);
  };
  const pick = async () => {
    const p = await window.grayzone.pickPath({
      kind,
      defaultPath: text || value,
      title,
      filters,
    });
    if (p) {
      setText(p);
      commit(p);
    }
  };

  return (
    <span className="path-field">
      <input
        type="text"
        value={text}
        title={text}
        placeholder={placeholder ?? (kind === 'folder' ? 'Folder' : 'File')}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && commit(text)}
      />
      <button type="button" onClick={() => void pick()}>
        Choose…
      </button>
      {clearable && value && (
        <button
          type="button"
          className="link"
          onClick={() => {
            setText('');
            onChange(null);
          }}
        >
          Clear
        </button>
      )}
    </span>
  );
}
