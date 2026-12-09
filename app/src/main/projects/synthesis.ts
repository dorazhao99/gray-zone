// End-of-day synthesis: route a day's stage-2 actions into project folders and
// write what was notable into each project's activities.md (plus suggested
// objectives). Runs once a day rather than live, to keep model cost down.
import { getConfig } from '../config';
import * as activity from '../db/activity';
import { structured, text } from '../llm/client';
import { synthesisPrompt } from '../llm/prompts';
import { DaySynthesis } from '../llm/schemas';
import {
  localDate,
  parseExpiry,
  parseObjectives,
} from '../../shared/objectivesMd';
import {
  ACTIVITIES,
  OBJECTIVES,
  UNSORTED,
  appendBlock,
  ensureProject,
  listProjects,
  projectExists,
  readFile,
  safeName,
} from './store';
import { appendSuggestedObjectives, syncObjectives } from './sync';

export type SynthesisTrigger = 'scheduled' | 'catch_up' | 'manual';

export interface SynthesisResult {
  day: string;
  actions: number;
  projects: string[];
}

/** Last part of a project's activities.md given to the model as context. */
const RECENT_NOTES_CHARS = 1500;
const MAX_OPS_PER_ACTION = 6;

const clock = (ts: string) => ts.slice(11, 16);

export async function synthesizeDay(
  day: string,
  trigger: SynthesisTrigger,
): Promise<SynthesisResult> {
  const actions = activity.unsynthesizedActions(day);
  if (!actions.length) {
    // Recorded anyway so the scheduler knows today's run happened.
    activity.insertSynthesis({
      day,
      trigger,
      actionIds: [],
      output: null,
      filesWritten: [],
      model: null,
      promptVersion: null,
      usage: null,
    });
    return { day, actions: 0, projects: [] };
  }

  const ops = activity.operationsByAction(actions.map((a) => a.id));
  const actionText = actions
    .map((a) => {
      const span = `${clock(a.ts_start)}${a.ts_end ? `–${clock(a.ts_end)}` : ''}`;
      const sub = (ops.get(a.id) ?? [])
        .slice(0, MAX_OPS_PER_ACTION)
        .map((o) => `    - ${o}`)
        .join('\n');
      return `[action ${a.id}] ${span} ${a.text}${sub ? `\n${sub}` : ''}`;
    })
    .join('\n');

  const projects = listProjects().filter((p) => p.name !== UNSORTED);
  const projectText = projects.length
    ? projects
        .map((p) => {
          const objectives = parseObjectives(readFile(p.name, OBJECTIVES))
            .filter((o) => o.status !== 'done')
            .map(
              (o) =>
                `  - ${o.title}: ${o.statement} (${o.status}, ${o.expires ? `due ${o.expires}` : 'ongoing'})`,
            )
            .join('\n');
          const notes = readFile(p.name, ACTIVITIES)
            .replace(/<!--[\s\S]*?-->/g, '')
            .trim()
            .slice(-RECENT_NOTES_CHARS);
          return `### ${p.name}\nObjectives:\n${objectives || '  (none)'}\nRecent notes:\n${notes || '(none)'}`;
        })
        .join('\n\n')
    : '(no projects yet)';

  const model = getConfig().models.synthesizer;
  const { output, usage } = await structured({
    model,
    schema: DaySynthesis,
    system: synthesisPrompt.system,
    content: [
      text(`Day: ${day}`),
      text(`Existing projects:\n\n${projectText}`),
      text(`Actions:\n${actionText}`),
    ],
    effort: 'medium',
  });

  const written = applySynthesis(day, actions, output);
  activity.insertSynthesis({
    day,
    trigger,
    actionIds: actions.map((a) => a.id),
    output,
    filesWritten: written.files,
    model,
    promptVersion: synthesisPrompt.version,
    usage,
  });
  return { day, actions: actions.length, projects: written.projects };
}

/**
 * Write a synthesis into the folders. Separate from the model call so it can
 * be tested with a canned output. Actions the model didn't route (or routed
 * twice) end up in Unsorted, listed verbatim.
 */
export function applySynthesis(
  day: string,
  actions: activity.EntityRow[],
  output: DaySynthesis,
): { files: string[]; projects: string[] } {
  const valid = new Map(actions.map((a) => [a.id, a]));
  const routed = new Set<number>();
  const files: string[] = [];
  const projects: string[] = [];

  for (const entry of output.projects) {
    let name: string;
    try {
      name = safeName(entry.project);
    } catch {
      continue; // unusable name: its actions fall through to Unsorted
    }
    const ids = entry.actionIds.filter(
      (id) => valid.has(id) && !routed.has(id),
    );
    const notes = entry.notes.trim();
    if (!ids.length && !notes && !entry.suggestedObjectives.length) continue;
    if (!projectExists(name)) {
      // Only create a folder the model meant to create, and only with content.
      if (!ids.length) continue;
      name = ensureProject(name);
    }
    ids.forEach((id) => routed.add(id));
    if (notes) {
      appendDayNotes(name, day, notes);
      files.push(`${name}/${ACTIVITIES}`);
    }
    const added = appendSuggestedObjectives(
      name,
      entry.suggestedObjectives.map((s) => ({
        title: s.title,
        statement: s.statement,
        context: s.context,
        expires: parseExpiry(s.expires),
      })),
    );
    if (added) files.push(`${name}/${OBJECTIVES}`);
    if (ids.length) activity.setActionsProject(ids, name);
    projects.push(name);
  }

  const leftover = actions.filter((a) => !routed.has(a.id));
  if (leftover.length) {
    appendDayNotes(
      UNSORTED,
      day,
      leftover
        .map(
          (a) =>
            `- ${clock(a.ts_start)}${a.ts_end ? `–${clock(a.ts_end)}` : ''} ${a.text}`,
        )
        .join('\n'),
    );
    activity.setActionsProject(
      leftover.map((a) => a.id),
      UNSORTED,
    );
    files.push(`${UNSORTED}/${ACTIVITIES}`);
    projects.push(UNSORTED);
  }

  syncObjectives();
  return { files: [...new Set(files)], projects: [...new Set(projects)] };
}

/** Under the day's `## YYYY-MM-DD` heading; a later run the same day continues it. */
function appendDayNotes(project: string, day: string, notes: string) {
  const md = readFile(project, ACTIVITIES);
  const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  const continuing = headings[headings.length - 1] === day;
  appendBlock(
    project,
    ACTIVITIES,
    continuing ? notes : `## ${day}\n\n${notes}`,
  );
}

/**
 * Runs the synthesis once a day at config.synthesisTime, and catches up on
 * earlier days that still have unrouted actions (e.g. the app was closed).
 */
export class SynthesisScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  /** After a failure (offline, API error), wait before trying again. */
  private retryAfter = 0;

  constructor(
    /** Groups pending operations into actions before today's run. */
    private readonly flushPipeline: () => Promise<void>,
    private readonly onDone: (r: SynthesisResult) => void,
  ) {}

  start() {
    this.stop();
    void this.check();
    this.timer = setInterval(() => void this.check(), 60_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** "Synthesize today now". */
  async runNow(): Promise<SynthesisResult> {
    await this.running;
    return this.exclusive(async () => {
      await this.flushPipeline();
      return synthesizeDay(localDate(), 'manual');
    });
  }

  private async check() {
    if (this.running || Date.now() < this.retryAfter) return;
    try {
      const today = localDate();
      for (const day of activity.unsynthesizedDays()) {
        if (day >= today) continue;
        this.onDone(await this.exclusive(() => synthesizeDay(day, 'catch_up')));
      }
      if (
        currentClock() >= getConfig().synthesisTime &&
        !activity.scheduledSynthesisRan(today)
      ) {
        this.onDone(
          await this.exclusive(async () => {
            await this.flushPipeline();
            return synthesizeDay(today, 'scheduled');
          }),
        );
      }
    } catch (err) {
      console.warn('[synthesis] failed', err);
      this.retryAfter = Date.now() + 15 * 60_000;
    }
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = fn();
    this.running = p;
    try {
      return await p;
    } finally {
      this.running = null;
    }
  }
}

function currentClock(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
