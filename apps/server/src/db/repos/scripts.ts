import type { WorkflowScriptChanges } from '@transcoda/contract';
import type { Database } from '../open.ts';

// Script node code an admin accepted (by SHA-256 of its text), and what each saved version did to
// Script node code (docs/script-node.md).

/** The hashes among `hashes` that are accepted. */
export function acceptedScripts(db: Database, hashes: readonly string[]): Set<string> {
  const found = new Set<string>();
  const stmt = db.prepare('SELECT 1 FROM accepted_scripts WHERE sha256 = ?');
  for (const h of new Set(hashes)) if (stmt.get(h) !== undefined) found.add(h);
  return found;
}

/** Records `hashes` as accepted; an already accepted one keeps its first record. Returns how many were new. */
export function acceptScripts(
  db: Database,
  hashes: readonly string[],
  by: { userId: string; tokenId: string | null },
  at: Date,
): number {
  const stmt = db.prepare(
    `INSERT INTO accepted_scripts (sha256, accepted_by, accepted_by_token_id, accepted_at)
     VALUES (?, ?, ?, ?) ON CONFLICT (sha256) DO NOTHING`,
  );
  let added = 0;
  db.transaction(() => {
    for (const h of new Set(hashes)) {
      added += stmt.run(h, by.userId, by.tokenId, at.toISOString()).changes;
    }
  })();
  return added;
}

/** Notes on a saved version which Script nodes' code it added, changed or removed. */
export function setScriptChanges(
  db: Database,
  workflowId: string,
  version: number,
  changes: WorkflowScriptChanges,
): void {
  db.prepare(
    'UPDATE workflow_versions SET script_changes = ? WHERE workflow_id = ? AND version = ?',
  ).run(JSON.stringify(changes), workflowId, version);
}

/** The stored `script_changes`, or null for none or an unreadable value. */
export function parseScriptChanges(raw: string | null): WorkflowScriptChanges | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<WorkflowScriptChanges>;
    const ids = (x: unknown) =>
      Array.isArray(x) && x.every((i) => typeof i === 'string') ? (x as string[]) : [];
    return { added: ids(v.added), changed: ids(v.changed), removed: ids(v.removed) };
  } catch {
    return null;
  }
}
