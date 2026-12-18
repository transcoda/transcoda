import type { AuditTarget } from '@transcoda/contract';
import {
  SCRIPT_TYPE,
  type ScriptChanges,
  scriptChanges,
  scriptsOf,
  type WorkflowGraph,
  writesScript,
} from '@transcoda/shared';
import { acceptScripts, setScriptChanges } from '../db/repos/scripts.ts';
import { scriptHash } from '../workflows/scripts.ts';
import { recordAudit } from './audit.ts';
import type { AuthContext, ServerContext } from './context.ts';

// The Script node save gate (docs/script-node.md, "Who may write scripts"): code that a save adds
// or changes needs `workflows:scripts`, which `workflows:write` never implies. Byte-identical code
// passes, so a person without it can still move, rename or rewire around a script. Removing code
// needs nothing more. The version records what changed and the audit log who changed it.
//
// The gate looks at the graph as it was stored, inside the save's transaction, not at the graph
// that was sent: a save copies linked shared values into settings and may upgrade a restored
// graph, and either could otherwise put code past it.

const SCRIPTS = 'workflows:scripts';

/** Why the caller may not save `changes`; null when they may. */
function scriptWriteRefusal(
  auth: Exclude<AuthContext, { kind: 'none' }>,
  changes: ScriptChanges,
): string | null {
  if (!writesScript(changes) || auth.permissions.includes(SCRIPTS)) return null;
  return auth.kind === 'token'
    ? `Adding or changing Script node code: the token needs the "${SCRIPTS}" scope`
    : `Adding or changing Script node code needs an admin (the "${SCRIPTS}" permission)`;
}

/**
 * The gate on `stored` (the graph a create or save wrote, read back before its transaction
 * commits) against `before` (the base version; null for a create). A Script node's code that
 * follows a shared value is refused for everyone: code changes only on its own node.
 */
export function gateStoredScripts(
  auth: Exclude<AuthContext, { kind: 'none' }>,
  before: Pick<WorkflowGraph, 'nodes'> | null,
  stored: Pick<WorkflowGraph, 'nodes'>,
): { changes: ScriptChanges; refusal: string | null } {
  const changes = scriptChanges(before, stored);
  const linked = stored.nodes.some((n) => n.type === SCRIPT_TYPE && n.links?.script !== undefined);
  if (linked) {
    return {
      changes,
      refusal: "A Script node's code can't follow a shared value: write the code in the node",
    };
  }
  return { changes, refusal: scriptWriteRefusal(auth, changes) };
}

/**
 * Whether a save by `auth` counts as accepting the code it writes: only an admin's own session,
 * as `workflows.acceptScripts`. Code saved through a token (the REST API, MCP) waits for an admin.
 */
export function acceptsOnSave(auth: Exclude<AuthContext, { kind: 'none' }>): boolean {
  return auth.kind === 'session' && auth.permissions.includes(SCRIPTS);
}

/**
 * After a save went through: notes the changes on the version and in the audit log. With `accept`
 * (`acceptsOnSave`: an admin's save in the editor, never an import or a token), the code the
 * caller wrote counts as accepted.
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
