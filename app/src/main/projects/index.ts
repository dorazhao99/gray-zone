// Projects folder lifecycle: create root, migrate, sync objectives, watch.
import type { ProjectsChange } from '../../shared/types';
import { ensureRoot } from './store';
import { migrateLegacyObjectives, syncObjectives } from './sync';
import { ProjectsWatcher } from './watch';

let watcher: ProjectsWatcher | null = null;

export function initProjects(onChange: (changes: ProjectsChange[]) => void) {
  ensureRoot();
  migrateLegacyObjectives();
  syncObjectives();
  watcher = new ProjectsWatcher(onChange);
  watcher.start();
}

/** After config.projectsDir changes: watch the new folder and re-sync. */
export function reloadProjects() {
  ensureRoot();
  syncObjectives();
  watcher?.start();
}

export function stopProjects() {
  watcher?.stop();
}
