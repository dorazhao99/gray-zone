// Projects are folders of markdown files under config.projectsDir (default
// ~/Library/Application Support/Gray Zone/projects). The files are the source
// of truth for objectives; activities and interventions are appended by the
// app and freely editable by the user. Each project also has a deliverables/
// folder where agent-produced artifacts are saved.
import { shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config';
import { OBJECTIVES_HEADER } from '../../shared/objectivesMd';
import type { ProjectTree } from '../../shared/types';

export const UNSORTED = 'Unsorted';
export const OBJECTIVES = 'objectives.md';
export const ACTIVITIES = 'activities.md';
export const INTERVENTIONS = 'interventions.md';
/** Subfolder for artifacts the agent produces. */
export const DELIVERABLES = 'deliverables';
const STANDARD = [OBJECTIVES, ACTIVITIES, INTERVENTIONS];

const HEADERS: Record<string, string> = {
  [OBJECTIVES]: OBJECTIVES_HEADER,
  [ACTIVITIES]: `# Activities

<!-- Written by Gray Zone's end-of-day synthesis: one "## YYYY-MM-DD" section per day. Edit freely. -->
`,
  [INTERVENTIONS]: `# Interventions

<!-- One entry per intervention Gray Zone offered, with your decision and feedback. Add your own notes under any entry. -->
`,
};

export const projectsRoot = () => getConfig().projectsDir;

/** A single path segment that can't escape its parent. */
export function safeName(name: string): string {
  const n = name.trim();
  if (
    !n ||
    n === '.' ||
    n === '..' ||
    n.startsWith('.') ||
    /[/\\:\0]/.test(n) ||
    n.length > 120
  ) {
    throw new Error(`Invalid name: ${JSON.stringify(name)}`);
  }
  return n;
}

function within(...segments: string[]): string {
  const root = path.resolve(projectsRoot());
  const p = path.resolve(root, ...segments);
  if (p !== root && !p.startsWith(root + path.sep)) {
    throw new Error('Path escapes the projects folder');
  }
  return p;
}

const projectDir = (project: string) => within(safeName(project));

function filePath(project: string, file: string): string {
  const f = safeName(file);
  if (!f.toLowerCase().endsWith('.md')) throw new Error('Only .md files');
  return within(safeName(project), f);
}

export function ensureRoot() {
  fs.mkdirSync(projectsRoot(), { recursive: true });
}

export function projectExists(project: string): boolean {
  try {
    return fs.statSync(projectDir(project)).isDirectory();
  } catch {
    return false;
  }
}

/** Create the folder and any missing standard files. Returns the name used. */
export function ensureProject(project: string): string {
  const name = safeName(project);
  fs.mkdirSync(within(name, DELIVERABLES), { recursive: true });
  for (const f of STANDARD) {
    const p = filePath(name, f);
    if (!fs.existsSync(p)) writeAtomic(p, HEADERS[f]);
  }
  return name;
}

export function listProjects(): ProjectTree {
  ensureRoot();
  const dirs = fs
    .readdirSync(projectsRoot(), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort((a, b) =>
      a === UNSORTED ? 1 : b === UNSORTED ? -1 : a.localeCompare(b),
    );
  // Backfill deliverables/ for projects created before it existed.
  for (const name of dirs)
    fs.mkdirSync(within(name, DELIVERABLES), { recursive: true });
  return dirs.map((name) => ({
    name,
    files: fs
      .readdirSync(projectDir(name))
      .filter((f) => f.toLowerCase().endsWith('.md') && !f.startsWith('.'))
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)),
  }));
}

const rank = (f: string) => {
  const i = STANDARD.indexOf(f);
  return i === -1 ? STANDARD.length : i;
};

export function readFile(project: string, file: string): string {
  try {
    return fs.readFileSync(filePath(project, file), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

export function writeFile(project: string, file: string, content: string) {
  const p = filePath(project, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeAtomic(p, content);
}

/** Append a block at the end of the file, separated by a blank line. */
export function appendBlock(project: string, file: string, md: string) {
  const name = ensureProject(project);
  const current = readFile(name, file) || HEADERS[file] || '';
  writeFile(
    name,
    file,
    `${current.replace(/\s*$/, '')}\n\n${md.replace(/\s*$/, '')}\n`,
  );
}

/** Absolute path of the project's deliverables folder (created if missing). */
export function deliverablesDir(project: string): string {
  const name = ensureProject(project);
  return within(name, DELIVERABLES);
}

/**
 * Write a new markdown file into the project's deliverables folder, never
 * overwriting. Returns its absolute path.
 */
export function writeDeliverable(
  project: string,
  baseName: string,
  content: string,
): string {
  const dir = deliverablesDir(project);
  const slug =
    baseName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'report';
  let p = path.join(dir, `${slug}.md`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${slug}-${i}.md`);
  writeAtomic(p, content);
  return p;
}

/** True if `p` resolves to somewhere inside the projects folder. */
export function isInProjects(p: string): boolean {
  const root = path.resolve(projectsRoot());
  const r = path.resolve(p);
  return r.startsWith(root + path.sep);
}

export function createProject(name: string): string {
  if (projectExists(name)) throw new Error(`"${name}" already exists`);
  return ensureProject(name);
}

export function renameProject(from: string, to: string) {
  const target = safeName(to);
  if (projectExists(target)) throw new Error(`"${target}" already exists`);
  fs.renameSync(projectDir(from), projectDir(target));
}

export async function deleteProject(name: string) {
  await shell.trashItem(projectDir(name));
}

function writeAtomic(p: string, content: string) {
  const tmp = path.join(
    path.dirname(p),
    `.${path.basename(p)}.${process.pid}.tmp`,
  );
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, p);
}
