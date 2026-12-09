// Claude Code transcripts: <root>/<project-slug>/<session>.jsonl, one JSON
// record per line. Yields what the user asked for (their prompts), Claude's
// short text replies, and which files it wrote, keyed by working directory.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  inRange,
  type HistoryItem,
  type HistorySource,
  type TimeRange,
} from './types';

const MAX_PROMPT_CHARS = 1500;
const MAX_REPLY_CHARS = 300;
/** Harness-injected user turns, not things the user typed. */
const NOISE =
  /^\s*<(local-command-|command-|system-reminder|bash-|task-notification)/;
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export class ClaudeCodeSource implements HistorySource {
  id: string;
  constructor(private root: string) {
    this.id = `claude-code:${root}`;
  }

  async *listItems(range?: TimeRange): AsyncIterable<HistoryItem> {
    for (const file of sessionFiles(this.root, range)) {
      const rl = readline.createInterface({ input: fs.createReadStream(file) });
      for await (const line of rl) {
        if (!line.trim()) continue;
        let r: any;
        try {
          r = JSON.parse(line);
        } catch {
          continue;
        }
        if (!r?.timestamp || r.isSidechain || !inRange(r.timestamp, range))
          continue;
        for (const text of recordTexts(r)) {
          yield {
            ts: new Date(r.timestamp).toISOString(),
            app: 'Claude Code',
            windowTitle: r.cwd
              ? `${r.cwd}${r.gitBranch ? ` (${r.gitBranch})` : ''}`
              : undefined,
            text,
          };
        }
      }
    }
  }
}

/** Session files modified since range.since (a session can't end before it starts). */
export function sessionFiles(root: string, range?: TimeRange): string[] {
  const out: string[] = [];
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const p = path.join(dir, f);
      if (range && fs.statSync(p).mtimeMs < range.since.getTime()) continue;
      out.push(p);
    }
  }
  return out;
}

function recordTexts(r: any): string[] {
  const content = r.message?.content;
  if (r.type === 'user' && !r.isMeta && typeof content === 'string') {
    return NOISE.test(content)
      ? []
      : [`user: ${clip(content, MAX_PROMPT_CHARS)}`];
  }
  if (r.type === 'assistant' && Array.isArray(content)) {
    const out: string[] = [];
    for (const b of content) {
      if (b?.type === 'text' && b.text?.trim())
        out.push(`claude: ${clip(b.text, MAX_REPLY_CHARS)}`);
      else if (b?.type === 'tool_use' && WRITE_TOOLS.has(b.name)) {
        const file = b.input?.file_path ?? b.input?.notebook_path;
        if (file) out.push(`claude ${b.name.toLowerCase()}s ${file}`);
      }
    }
    return out;
  }
  return [];
}

const clip = (s: string, n: number) => {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
