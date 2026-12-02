import type { AuditTarget } from '@transcoda/contract';
import { type ScriptChanges, scriptsOf, type WorkflowGraph, writesScript } from '@transcoda/shared';
import { acceptScripts, setScriptChanges } from '../db/repos/scripts.ts';
import { scriptHash } from '../workflows/scripts.ts';
import { recordAudit } from './audit.ts';
import type { AuthContext, ServerContext } from './context.ts';

// The Script node save gate (docs/script-node.md, "Who may write scripts"): code that a save adds
// or changes needs `workflows:scripts`, which `workflows:write` never implies. Byte-identical code
// passes, so a person without it can still move, rename or rewire around a script. Removing code
// needs nothing more. The version records what changed and the audit log who changed it.

const SCRIPTS = 'workflows:scripts';

/** Why the caller may not save `changes`; null when they may. */
export function scriptWriteRefusal(
  auth: Exclude<AuthContext, { kind: 'none' }>,
  changes: ScriptChanges,
): string | null {
  if (!writesScript(changes) || auth.permissions.includes(SCRIPTS)) return null;
  return auth.kind === 'token'
    ? `Adding or changing Script node code: the token needs the "${SCRIPTS}" scope`
    : `Adding or changing Script node code needs an admin (the "${SCRIPTS}" permission)`;
}

/**
 * After a save went through: notes the changes on the version and in the audit log. With `accept`
 * (a save in the editor or through the API, not an import), the code the caller wrote counts as
 * accepted: they hold `workflows:scripts`, or the gate would have refused it.
 */
export function recordScriptChanges(
  context: ServerContext & { auth: Exclude<AuthContext, { kind: 'none' }> },
  saved: { id: string; version: number; graph: WorkflowGraph; target: AuditTarget },
  changes: ScriptChanges,
  { accept }: { accept: boolean },
): void {
  const { added, changed, removed } = changes;
  if (added.length + changed.length + removed.length === 0) return;
  const { db } = context.deps;
  setScriptChanges(db, saved.id, saved.version, changes);
  if (accept && writesScript(changes)) {
    const texts = scriptsOf(saved.graph);
    const hashes = [...added, ...changed].map((id) => scriptHash(texts.get(id) ?? ''));
    const { auth } = context;
    acceptScripts(
      db,
      hashes,
      { userId: auth.user.id, tokenId: auth.kind === 'token' ? auth.tokenId : null },
      context.deps.now(),
    );
  }
  recordAudit(context, 'workflow.script_changed', {
    target: saved.target,
    details: { version: saved.version, added, changed, removed },
  });
}
