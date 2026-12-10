// Project-search agent for the on-demand assist. A TypeScript port of
// `fs_agent` in missed-opps-cutoffs/oracle.py: a tool-use loop where the model
// searches the user's project folders (list / read / grep, read-only) and
// finishes by calling `submit` with the project the current activity belongs
// to, or match=false.
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { getConfig } from '../config';
import { anthropic, FALLBACK_BETA, text } from '../llm/client';
import { assistSearchPrompt } from '../llm/prompts';
import { activeObjectives } from '../objectives/elicitation';
import * as store from '../projects/store';
import type { RecentContext } from './context';

export const ProjectMatch = z.object({
  immediate_task: z.string(),
  immediate_task_evidence: z.string(),
  match: z.boolean(),
  project: z.string().nullable(),
  reason: z.string(),
});
export type ProjectMatch = z.infer<typeof ProjectMatch>;

export interface ToolCall {
  tool: string;
  input: unknown;
}

const MAX_FILE_CHARS = 30_000;
const MAX_HITS = 100;

const S = { type: 'string' } as const;
const TOOLS: Anthropic.Beta.BetaToolUnion[] = [
  {
    name: 'list_projects',
    description:
      "List the user's project folders, each with its files and active objectives.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'read_file',
    description:
      'Read one markdown file in a project folder (e.g. objectives.md, activities.md, interventions.md).',
    input_schema: {
      type: 'object',
      properties: { project: S, file: S },
      required: ['project', 'file'],
    },
  },
  {
    name: 'grep',
    description:
      'Case-insensitive regex search over every project file; returns project/file:line: text.',
    input_schema: {
      type: 'object',
      properties: { pattern: S },
      required: ['pattern'],
    },
  },
  {
    name: 'submit',
    description: 'Submit the final answer. Call exactly once, after searching.',
    input_schema: {
      type: 'object',
      properties: {
        immediate_task: {
          type: 'string',
          description: 'what the user is doing right now, in one sentence',
        },
        immediate_task_evidence: {
          type: 'string',
          description: 'the on-screen / recent-activity details that show it',
        },
        match: {
          type: 'boolean',
          description: 'true only if the activity clearly belongs to a project',
        },
        project: {
          type: ['string', 'null'],
          description:
            'exact project folder name when match is true, else null',
        },
        reason: { type: 'string' },
      },
      required: [
        'immediate_task',
        'immediate_task_evidence',
        'match',
        'project',
        'reason',
      ],
    },
  },
];

function runTool(name: string, input: Record<string, unknown>): string {
  const projects = store.listProjects();
  if (name === 'list_projects') {
    const objs = activeObjectives();
    return (
      projects
        .map((p) => {
          const mine = objs
            .filter((o) => o.project === p.name)
            .map((o) => `    - ${o.title}`);
          return [
            `${p.name}/  files: ${p.files.join(', ') || '(none)'}`,
            mine.length
              ? `  active objectives:\n${mine.join('\n')}`
              : '  (no active objectives)',
          ].join('\n');
        })
        .join('\n') || '(no projects)'
    );
  }
  if (name === 'read_file') {
    const project = String(input.project ?? '');
    const file = String(input.file ?? '');
    if (!store.projectExists(project)) return `no such project: ${project}`;
    const body = store.readFile(project, file);
    if (!body) return `empty or missing: ${project}/${file}`;
    return body.length > MAX_FILE_CHARS
      ? body.slice(0, MAX_FILE_CHARS) + '\n…(truncated)'
      : body;
  }
  if (name === 'grep') {
    let rx: RegExp;
    try {
      rx = new RegExp(String(input.pattern ?? ''), 'i');
    } catch (err) {
      return `bad pattern: ${String(err)}`;
    }
    const hits: string[] = [];
    for (const p of projects) {
      for (const f of p.files) {
        store
          .readFile(p.name, f)
          .split('\n')
          .forEach((line, i) => {
            if (hits.length < MAX_HITS && rx.test(line))
              hits.push(`${p.name}/${f}:${i + 1}: ${line}`);
          });
      }
    }
    return hits.join('\n') || 'no matches';
  }
  return `unknown tool: ${name}`;
}

export interface SearchResult {
  match: ProjectMatch;
  trace: ToolCall[];
  usage: Anthropic.Beta.BetaUsage[];
}

export async function searchProjects(
  ctx: RecentContext,
): Promise<SearchResult> {
  const c = getConfig();
  const maxTurns = c.assist.maxAgentTurns;
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    {
      ...text(`<recent_activity>\n${ctx.text}\n</recent_activity>`),
      cache_control: { type: 'ephemeral' },
    },
    ...(ctx.screenshot ? [text('Current screen:'), ctx.screenshot] : []),
    text(assistSearchPrompt.task),
  ];
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: 'user', content },
  ];
  const trace: ToolCall[] = [];
  const usage: Anthropic.Beta.BetaUsage[] = [];

  for (let turn = 0; turn < maxTurns; turn++) {
    const resp = await anthropic().beta.messages.create({
      model: c.models.assist,
      max_tokens: 16000,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      system: assistSearchPrompt.system,
      tools: TOOLS,
      messages,
    });
    usage.push(resp.usage);
    if (resp.stop_reason === 'refusal') {
      throw new Error(
        `model refused (${resp.stop_details?.category ?? 'unknown'})`,
      );
    }
    messages.push({
      role: 'assistant',
      content: resp.content as Anthropic.Beta.BetaContentBlockParam[],
    });

    const uses = resp.content.filter(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use',
    );
    const results: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const b of uses) {
      const input = (b.input ?? {}) as Record<string, unknown>;
      if (b.name === 'submit') {
        const parsed = ProjectMatch.safeParse(input);
        if (parsed.success)
          return { match: validate(parsed.data), trace, usage };
        results.push({
          type: 'tool_result',
          tool_use_id: b.id,
          is_error: true,
          content: `Invalid submission: ${parsed.error.message}. Call submit again.`,
        });
        continue;
      }
      trace.push({ tool: b.name, input });
      let out: string;
      try {
        out = runTool(b.name, input);
      } catch (err) {
        out = `error: ${String(err)}`;
      }
      results.push({ type: 'tool_result', tool_use_id: b.id, content: out });
    }
    if (turn >= maxTurns - 2 || !uses.length)
      results.push(text('Call submit now with your final answer.'));
    messages.push({ role: 'user', content: results });
  }
  throw new Error('project search: no submit within the turn limit');
}

/** A project the model named that does not exist is treated as no match. */
function validate(m: ProjectMatch): ProjectMatch {
  if (!m.match) return { ...m, project: null };
  if (!m.project || !store.projectExists(m.project)) {
    return {
      ...m,
      match: false,
      project: null,
      reason: `${m.reason} [model named unknown project "${m.project ?? ''}"]`,
    };
  }
  return m;
}
