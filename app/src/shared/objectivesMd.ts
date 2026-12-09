// The objectives.md format (one file per project, holding all its objectives).
// Shared by main (sync into SQLite) and renderer (preview cards).
//
//   ## Finish the CHI revision
//   expires: 2026-12-03          (or: indefinite; missing = indefinite)
//   status: active               (active | suggested | paused | done | not; missing = active)
//   **Objective:** Submit the revised paper addressing all R2 comments.
//   **Context:** Any additional context, possibly several paragraphs.
//
// Headings are titles; their order is the priority. Parsing is lenient:
// unknown lines become context, and without an **Objective:** line the first
// paragraph is the statement.

export type MdObjectiveStatus =
  | 'active'
  | 'suggested'
  | 'paused'
  | 'done'
  | 'not';

export interface MdObjective {
  title: string;
  statement: string;
  context: string;
  /** Local date YYYY-MM-DD, or null for indefinite. */
  expires: string | null;
  status: MdObjectiveStatus;
}

const STATUSES: MdObjectiveStatus[] = [
  'active',
  'suggested',
  'paused',
  'done',
  'not',
];

export const OBJECTIVES_HEADER = `# Objectives

<!--
One "## " heading per objective; order = priority. Under each heading:
  expires: YYYY-MM-DD   (or "indefinite")
  status: active        (active | suggested | paused | done | not)
  **Objective:** one-line statement of the objective
  **Context:** any additional context
Suggested objectives come from Gray Zone: change "suggested" to "active" to accept one.
"not" marks something you confirmed is NOT an objective (kept so it isn't suggested again).
-->
`;

export function parseObjectives(md: string): MdObjective[] {
  const out: MdObjective[] = [];
  // Comments (like the header help text) are not content.
  const lines = md.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  let cur: {
    title: string;
    statement: string | null;
    context: string[];
    loose: string[];
    expires: string | null;
    status: MdObjectiveStatus;
    inContext: boolean;
  } | null = null;

  const flush = () => {
    if (!cur) return;
    let statement = cur.statement;
    let context = cur.context;
    if (statement === null) {
      // No **Objective:** line: first paragraph of loose text is the statement.
      const text = cur.loose.join('\n').trim();
      const [first, ...rest] = text.split(/\n\s*\n/);
      statement = (first ?? '').replace(/\s*\n\s*/g, ' ').trim();
      context = [rest.join('\n\n'), ...context];
    } else if (cur.loose.join('').trim()) {
      context = [cur.loose.join('\n'), ...context];
    }
    out.push({
      title: cur.title,
      statement,
      context: context.join('\n').trim(),
      expires: cur.expires,
      status: cur.status,
    });
    cur = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^##\s+(.+?)\s*#*$/.exec(line);
    if (heading && !line.startsWith('###')) {
      flush();
      cur = {
        title: heading[1].trim(),
        statement: null,
        context: [],
        loose: [],
        expires: null,
        status: 'active',
        inContext: false,
      };
      continue;
    }
    if (!cur) continue; // "# Objectives" title and preamble
    const tag = /^(expires|status)\s*:\s*(.*)$/i.exec(line.trim());
    if (tag && !cur.inContext) {
      if (tag[1].toLowerCase() === 'expires') cur.expires = parseExpiry(tag[2]);
      else {
        const s = tag[2].trim().toLowerCase() as MdObjectiveStatus;
        cur.status = STATUSES.includes(s) ? s : 'active';
      }
      continue;
    }
    const stmt = /^\*\*Objective:?\*\*:?\s*(.*)$/i.exec(line.trim());
    if (stmt && !cur.inContext) {
      cur.statement = stmt[1].trim();
      continue;
    }
    const ctx = /^\*\*Context:?\*\*:?\s*(.*)$/i.exec(line.trim());
    if (ctx) {
      cur.inContext = true;
      cur.context.push(ctx[1]);
      continue;
    }
    if (cur.inContext) cur.context.push(line);
    else cur.loose.push(line);
  }
  flush();
  return out;
}

/** "2026-12-03" | "Dec 3, 2026" | "indefinite" → local YYYY-MM-DD or null. */
export function parseExpiry(value: string): string | null {
  const v = value.trim();
  if (!v || /^(indefinite|none|never|ongoing|n\/a|-)$/i.test(v)) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? localDate(new Date(t)) : null;
}

export function serializeObjective(o: MdObjective): string {
  const lines = [
    `## ${o.title}`,
    `expires: ${o.expires ?? 'indefinite'}`,
    `status: ${o.status}`,
    `**Objective:** ${o.statement}`,
  ];
  if (o.context.trim()) lines.push(`**Context:** ${o.context.trim()}`);
  return `${lines.join('\n')}\n`;
}

/** Local calendar date, YYYY-MM-DD. */
export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function isExpired(o: { expires: string | null }, today = localDate()) {
  return o.expires !== null && o.expires < today;
}

/** Whole days from today until `date` (negative once past). */
export function daysUntil(date: string, today = localDate()): number {
  return Math.round(
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
      86_400_000,
  );
}
