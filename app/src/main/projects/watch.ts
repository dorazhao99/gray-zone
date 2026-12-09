// Watches the projects folder: tells the renderer something changed (so open
// files reload) and re-syncs objectives when an objectives.md is edited, from
// the app's editor or any other.
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectsChange } from '../../shared/types';
import { OBJECTIVES, ensureRoot, projectsRoot } from './store';
import { syncObjectives } from './sync';

const DEBOUNCE_MS = 300;

export class ProjectsWatcher {
  private watcher: fs.FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private pending = new Map<string, ProjectsChange>();

  constructor(private readonly onChange: (changes: ProjectsChange[]) => void) {}

  start() {
    this.stop();
    ensureRoot();
    this.watcher = fs.watch(
      projectsRoot(),
      { recursive: true },
      (_event, filename) => {
        const rel = filename ? String(filename) : '';
        // Temp files from atomic writes are noise.
        if (rel.split(path.sep).some((s) => s.startsWith('.'))) return;
        const [project = null, file = null] = rel ? rel.split(path.sep) : [];
        this.pending.set(rel, { project, file });
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), DEBOUNCE_MS);
      },
    );
    this.watcher.on('error', (err) =>
      console.warn('[projects] watcher error', err),
    );
  }

  private flush() {
    const changes = [...this.pending.values()];
    this.pending.clear();
    if (changes.some((c) => c.file === OBJECTIVES || c.file === null)) {
      try {
        syncObjectives();
      } catch (err) {
        console.warn('[projects] objective sync failed', err);
      }
    }
    this.onChange(changes);
  }

  stop() {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearTimeout(this.timer);
  }
}
