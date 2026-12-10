// Projects are folders of markdown files (objectives, activities,
// interventions). Sidebar tree + an editor that autosaves to disk and reloads
// when the app (or anything else) changes the open file.
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useCallback, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  daysUntil,
  isExpired,
  parseObjectives,
} from '../../shared/objectivesMd';
import type { ProjectTree } from '../../shared/types';

const api = window.grayzone;
const SAVE_DELAY_MS = 800;
const extensions = [markdown(), EditorView.lineWrapping];

interface Open {
  project: string;
  file: string;
}
type SaveState = 'saved' | 'unsaved' | 'saving' | 'error';

const sameFile = (a: Open | null, b: Open | null) =>
  !!a && !!b && a.project === b.project && a.file === b.file;

function useDarkMode() {
  const q = window.matchMedia('(prefers-color-scheme: dark)');
  const [dark, setDark] = useState(q.matches);
  useEffect(() => {
    const h = (e: MediaQueryListEvent) => setDark(e.matches);
    q.addEventListener('change', h);
    return () => q.removeEventListener('change', h);
  }, [q]);
  return dark;
}

export function Projects() {
  const [tree, setTree] = useState<ProjectTree>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview'>('preview');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [diskChanged, setDiskChanged] = useState(false);
  const [error, setError] = useState('');
  const dark = useDarkMode();

  // Refs so async callbacks (timers, IPC events) see current values.
  const openRef = useRef<Open | null>(null);
  const contentRef = useRef('');
  const savedRef = useRef(''); // what we last read from / wrote to disk
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshTree = useCallback(async () => {
    const t = await api.listProjects();
    setTree(t);
    return t;
  }, []);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const target = openRef.current;
    const text = contentRef.current;
    if (!target || text === savedRef.current) return;
    setSaveState('saving');
    try {
      await api.writeProjectFile(target.project, target.file, text);
      if (sameFile(target, openRef.current)) {
        savedRef.current = text;
        setSaveState(contentRef.current === text ? 'saved' : 'unsaved');
      }
    } catch (e) {
      setSaveState('error');
      setError(String(e));
    }
  }, []);

  const load = useCallback(
    async (target: Open | null) => {
      await save(); // never drop edits when switching files
      openRef.current = target;
      setOpen(target);
      setDiskChanged(false);
      setError('');
      const text = target
        ? await api.readProjectFile(target.project, target.file)
        : '';
      savedRef.current = text;
      contentRef.current = text;
      setContent(text);
      setSaveState('saved');
    },
    [save],
  );

  // Initial load: first project's objectives.
  useEffect(() => {
    void refreshTree().then((t) => {
      const first = t[0];
      if (first && first.files.length)
        void load({ project: first.name, file: first.files[0] });
    });
  }, [refreshTree, load]);

  // Disk changes: refresh the tree; reload the open file unless the user has
  // unsaved edits, in which case ask.
  useEffect(
    () =>
      api.onProjectsChanged(async () => {
        const t = await refreshTree();
        const cur = openRef.current;
        if (!cur) return;
        const stillThere = t.some(
          (p) => p.name === cur.project && p.files.includes(cur.file),
        );
        if (!stillThere) return void load(null);
        const disk = await api.readProjectFile(cur.project, cur.file);
        if (disk === savedRef.current) return; // our own write
        if (contentRef.current === savedRef.current) {
          savedRef.current = disk;
          contentRef.current = disk;
          setContent(disk);
        } else {
          setDiskChanged(true);
        }
      }),
    [refreshTree, load],
  );

  // Save when the window closes or the view unmounts.
  useEffect(() => {
    const h = () => void save();
    window.addEventListener('beforeunload', h);
    return () => {
      window.removeEventListener('beforeunload', h);
      h();
    };
  }, [save]);

  const onEdit = (text: string) => {
    contentRef.current = text;
    setContent(text);
    setSaveState(text === savedRef.current ? 'saved' : 'unsaved');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_DELAY_MS);
  };

  const reloadFromDisk = () => void load(openRef.current);
  const keepMine = async () => {
    // Overwrite disk with the editor's version.
    savedRef.current = '\0'; // force the write
    setDiskChanged(false);
    await save();
  };

  return (
    <div className="projects">
      <Sidebar
        tree={tree}
        open={open}
        onOpen={(o) => void load(o)}
        onChanged={async (select) => {
          const t = await refreshTree();
          if (select) {
            const p = t.find((x) => x.name === select);
            if (p?.files.length)
              void load({ project: p.name, file: p.files[0] });
          } else if (
            openRef.current &&
            !t.some((p) => p.name === openRef.current!.project)
          ) {
            void load(null);
          }
        }}
        onError={setError}
      />
      <div className="editor-pane">
        {error && <p className="error">{error}</p>}
        {!open ? (
          <div className="empty muted">
            {tree.length
              ? 'Pick a file on the left.'
              : 'No projects yet. Create one on the left, or let the end-of-day synthesis create them from your activity.'}
          </div>
        ) : (
          <>
            <div className="editor-header">
              <span className="path">
                {open.project} / <b>{open.file}</b>
              </span>
              <span className={`save-state ${saveState}`}>
                {
                  {
                    saved: 'Saved',
                    unsaved: 'Unsaved',
                    saving: 'Saving…',
                    error: 'Save failed',
                  }[saveState]
                }
              </span>
              <div className="toggle">
                <button
                  className={mode === 'preview' ? 'on' : ''}
                  onClick={() => setMode('preview')}
                >
                  Preview
                </button>
                <button
                  className={mode === 'edit' ? 'on' : ''}
                  onClick={() => setMode('edit')}
                >
                  Edit
                </button>
              </div>
            </div>
            {diskChanged && (
              <div className="banner">
                This file changed on disk while you were editing.
                <button onClick={reloadFromDisk}>Reload from disk</button>
                <button onClick={() => void keepMine()}>Keep mine</button>
              </div>
            )}
            {mode === 'edit' ? (
              <CodeMirror
                className="cm"
                value={content}
                onChange={onEdit}
                extensions={extensions}
                theme={dark ? 'dark' : 'light'}
                basicSetup={{ foldGutter: false, highlightActiveLine: false }}
                height="100%"
              />
            ) : (
              <div
                className="preview"
                onDoubleClick={() => setMode('edit')}
                title="Double-click to edit"
              >
                {open.file === 'objectives.md' ? (
                  <ObjectivesPreview md={content} />
                ) : (
                  <MarkdownView md={content} />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function MarkdownView({ md }: { md: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]}>
      {md.replace(/<!--[\s\S]*?-->/g, '')}
    </Markdown>
  );
}

/** objectives.md as cards, with status and expiry badges. */
function ObjectivesPreview({ md }: { md: string }) {
  const objectives = parseObjectives(md);
  if (!objectives.length)
    return (
      <p className="muted">
        No objectives yet. Switch to Edit and add one: a <code>## Title</code>{' '}
        heading, then <code>expires:</code>, <code>status:</code>,{' '}
        <code>**Objective:**</code> and <code>**Context:**</code> lines.
      </p>
    );
  return (
    <>
      <h1>Objectives</h1>
      {objectives.map((o, i) => {
        const expired = isExpired(o);
        const days = o.expires ? daysUntil(o.expires) : null;
        return (
          <div
            key={`${i}-${o.title}`}
            className={`card objective ${expired || o.status !== 'active' ? 'dim' : ''}`}
          >
            <div className="objective-head">
              <span className="title">{o.title}</span>
              <span className={`badge ${o.status}`}>{o.status}</span>
              {o.expires === null ? (
                <span className="badge">indefinite</span>
              ) : expired ? (
                <span className="badge expired">expired {o.expires}</span>
              ) : (
                <span className="badge due">
                  due {o.expires}
                  {days !== null &&
                    ` · ${days === 0 ? 'today' : `${days}d left`}`}
                </span>
              )}
            </div>
            <p>{o.statement}</p>
            {o.context && (
              <div className="muted">
                <MarkdownView md={o.context} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function Sidebar(props: {
  tree: ProjectTree;
  open: Open | null;
  onOpen: (o: Open) => void;
  /** After create/rename/delete; `select` = project to open. */
  onChanged: (select?: string) => void;
  onError: (msg: string) => void;
}) {
  const { tree, open, onOpen, onChanged, onError } = props;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);

  const attempt = async (fn: () => Promise<unknown>, select?: string) => {
    try {
      await fn();
      onError('');
      onChanged(select);
    } catch (e) {
      onError(
        String(e).replace(
          /^Error: (Error invoking remote method '[^']+': )?(Error: )?/,
          '',
        ),
      );
    }
  };

  const toggle = (name: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <span>Projects</span>
        <button title="New project" onClick={() => setCreating(true)}>
          +
        </button>
      </div>
      {creating && (
        <NameInput
          placeholder="Project name"
          onCancel={() => setCreating(false)}
          onSubmit={(name) => {
            setCreating(false);
            void attempt(() => api.createProject(name), name);
          }}
        />
      )}
      {tree.map((p) => (
        <div key={p.name} className="folder">
          {renaming === p.name ? (
            <NameInput
              initial={p.name}
              onCancel={() => setRenaming(null)}
              onSubmit={(to) => {
                setRenaming(null);
                if (to !== p.name)
                  void attempt(() => api.renameProject(p.name, to), to);
              }}
            />
          ) : (
            <div className="folder-row" onClick={() => toggle(p.name)}>
              <span className="chevron">
                {collapsed.has(p.name) ? '▸' : '▾'}
              </span>
              <span className="folder-name">{p.name}</span>
              <span className="row-actions">
                <button
                  title="Rename"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenaming(p.name);
                  }}
                >
                  ✎
                </button>
                <button
                  title="Move to Trash"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (
                      window.confirm(
                        `Move "${p.name}" and its files to the Trash?`,
                      )
                    )
                      void attempt(() => api.deleteProject(p.name));
                  }}
                >
                  🗑
                </button>
              </span>
            </div>
          )}
          {!collapsed.has(p.name) &&
            p.files.map((f) => (
              <div
                key={f}
                className={`file-row ${sameFile(open, { project: p.name, file: f }) ? 'active' : ''}`}
                onClick={() => onOpen({ project: p.name, file: f })}
              >
                {f.replace(/\.md$/, '')}
              </div>
            ))}
          {!collapsed.has(p.name) && (
            <div
              className="file-row deliverables-row"
              title="Open in Finder"
              onClick={() => void attempt(() => api.openDeliverables(p.name))}
            >
              deliverables ↗
            </div>
          )}
        </div>
      ))}
    </aside>
  );
}

function NameInput(props: {
  initial?: string;
  placeholder?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(props.initial ?? '');
  return (
    <input
      className="name-input"
      autoFocus
      value={value}
      placeholder={props.placeholder}
      onChange={(e) => setValue(e.target.value)}
      onBlur={props.onCancel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') props.onCancel();
        if (e.key === 'Enter' && value.trim()) props.onSubmit(value.trim());
      }}
    />
  );
}
