// Dump every research table to CSV + JSONL.
// Run with `pnpm db:export [dbPath] [outDir]` (runs under Electron's Node so the
// native better-sqlite3 build matches).
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const defaultDb = path.join(
  os.homedir(),
  'Library/Application Support/Gray Zone/data/grayzone.db',
);
const dbPath = process.argv[2] ?? defaultDb;
const outDir =
  process.argv[3] ??
  path.join(
    process.cwd(),
    'export',
    new Date().toISOString().replace(/[:.]/g, '-'),
  );

const db = new Database(dbPath, { readonly: true });
fs.mkdirSync(outDir, { recursive: true });

const tables = db
  .prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
  )
  .all()
  .map((r) => r.name);

const csvCell = (v) => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

for (const t of tables) {
  const rows = db.prepare(`SELECT * FROM ${t}`).all();
  fs.writeFileSync(
    path.join(outDir, `${t}.jsonl`),
    rows.map((r) => JSON.stringify(r)).join('\n'),
  );
  const cols = rows[0]
    ? Object.keys(rows[0])
    : db
        .prepare(`PRAGMA table_info(${t})`)
        .all()
        .map((c) => c.name);
  const csv = [
    cols.join(','),
    ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, `${t}.csv`), csv);
  console.log(`${t}: ${rows.length} rows`);
}
console.log(`exported to ${outDir}`);
