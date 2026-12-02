import type { AuditTarget } from '@transcoda/contract';
import type { Database } from '../../db/open.ts';
import { acceptScripts as acceptScriptHashes } from '../../db/repos/scripts.ts';
import { findWorkflow, NotFoundError, VersionConflictError } from '../../db/repos/workflows.ts';
import { type ResolveChild, scriptHash, scriptsIn, unaccepted } from '../../workflows/scripts.ts';
import { KindMismatchError } from '../../workflows/service.ts';
import { recordAudit } from '../audit.ts';
import type { ServerContext } from '../context.ts';
import { tokenIdOf } from '../context.ts';
import {
  os,
  requireHumanPermission,
  requireHumanSession,
  requirePermission,
} from '../middleware.ts';
import { redactGraph, redactSettings, restoreRedacted } from '../redact.ts';
import { acceptsOnSave, gateStoredScripts, recordScriptChanges } from '../script-gate.ts';

// Reads (and validate, which stores nothing) need `read`; changes need `workflows:write`.
// A CorruptGraphError from the service is not mapped: it surfaces as a 500 (logged once by the handlers).
// Webhook URLs are write-only (redact.ts): get shows them as `scheme://host/…`; save accepts that
// form back for the stored value it stands for (any version of the same node), and refuses one
// that matches none (HIDDEN_URL_UNKNOWN) rather than storing the literal. create and duplicate
// return a redacted graph like get (every graph returned is redacted); list, versions and save
// return no graph.

/** A workflow as an audit entry's target, named as it is now (deleted ones too). */
function workflowTarget(db: Database, id: string): AuditTarget {
  return {
    kind: 'workflow',
    id,
    name: findWorkflow(db, id, { includeDeleted: true })?.name ?? null,
  };
}

export const list = os.workflows.list
  .use(requirePermission('read'))
  .handler(({ context }) => ({ workflows: context.deps.workflows.list() }));

export const get = os.workflows.get
  .use(requirePermission('read'))
  .handler(({ context, input, errors }) => {
    const detail = context.deps.workflows.get(input.id, input.version);
    if (!detail) throw errors.NOT_FOUND();
    return {
      ...detail,
      graph: redactGraph(detail.graph),
      settings: redactSettings(detail.settings, detail.graph),
    };
  });

export const create = os.workflows.create
  .use(requirePermission('workflows:write'))
  .handler(({ context, input, errors }) => {
    // A redacted URL in a brand-new graph matches nothing stored: refused, never kept as a literal.
    let graph = input.graph && context.deps.workflows.upgradeInput(input.graph);
    if (graph) {
      const restored = restoreRedacted(graph, []);
      if (restored.unresolved.length > 0) {
        throw errors.HIDDEN_URL_UNKNOWN({ data: { nodeIds: restored.unresolved } });
      }
      graph = restored.graph;
    }
    try {
      const detail = context.deps.db.transaction(() => {
        const made = context.deps.workflows.create(
          { ...input, graph },
          context.auth.user.id,
          tokenIdOf(context.auth),
        );
        // The gate reads what was stored; a refusal rolls the create back.
        const { changes, refusal } = gateStoredScripts(context.auth, null, made.graph);
        if (refusal !== null) throw errors.FORBIDDEN({ message: refusal });
        const target: AuditTarget = { kind: 'workflow', id: made.id, name: made.name };
        recordAudit(context, 'workflow.created', {
          target,
          details: { kind: made.kind, version: made.version },
        });
        // A graph sent whole (an import) waits for an admin to accept its code before activation.
        recordScriptChanges(context, { ...made, target }, changes, { accept: false });
        return made;
      })();
      return {
        ...detail,
        graph: redactGraph(detail.graph),
        settings: redactSettings(detail.settings, detail.graph),
      };
    } catch (e) {
      if (e instanceof KindMismatchError) throw errors.KIND_MISMATCH({ message: e.message });
      throw e;
    }
  });

export const duplicate = os.workflows.duplicate
  .use(requirePermission('workflows:write'))
  .handler(({ context, input, errors }) => {
    const result = context.deps.workflows.duplicate(
      input.id,
      input.name,
      context.auth.user.id,
      input.note,
      tokenIdOf(context.auth),
    );
    if (result.kind === 'not-found') throw errors.NOT_FOUND();
    const { detail } = result;
    recordAudit(context, 'workflow.duplicated', {
      target: { kind: 'workflow', id: detail.id, name: detail.name },
      details: { from: input.id, fromVersion: result.sourceVersion },
    });
    return {
      ...detail,
      graph: redactGraph(detail.graph),
      settings: redactSettings(detail.settings, detail.graph),
      sourceVersion: result.sourceVersion,
      droppedWebhookUrls: result.droppedNodeIds,
    };
  });

export const save = os.workflows.save
  .use(requirePermission('workflows:write'))
  .handler(({ context, input, errors }) => {
    // Redacted URLs sent back are the stored values they stand for: looked up in the restored-from
    // version, the base version, then every other version newest first.
    const first = [input.restoredFrom, input.baseVersion].filter((v) => v !== undefined);
    const { graph, unresolved } = restoreRedacted(
      context.deps.workflows.upgradeInput(input.graph),
      context.deps.workflows.storedGraphs(input.id, first),
    );
    if (unresolved.length > 0) {
      // An unknown workflow has no versions to match against: that is the error to report.
      if (context.deps.workflows.versions(input.id) === null) throw errors.NOT_FOUND();
      throw errors.HIDDEN_URL_UNKNOWN({ data: { nodeIds: unresolved } });
    }
    // Compared with the base version; one that cannot be read counts every script as new.
    const before = context.deps.workflows.get(input.id, input.baseVersion)?.graph ?? null;
    try {
      const saved = context.deps.db.transaction(() => {
        const out = context.deps.workflows.save(
          { ...input, graph },
          context.auth.user.id,
          tokenIdOf(context.auth),
        );
        // The gate reads the version as stored (linked values copied in, a restore upgraded); a
        // refusal rolls the save back.
        const [stored] = context.deps.workflows.storedGraphs(input.id, [out.version]);
        if (!stored) throw new Error(`version ${out.version} of ${input.id} was not stored`);
        const { changes, refusal } = gateStoredScripts(context.auth, before, stored);
        if (refusal !== null) throw errors.FORBIDDEN({ message: refusal });
        const target = workflowTarget(context.deps.db, input.id);
        recordAudit(context, 'workflow.saved', {
          target,
          details: { version: out.version, baseVersion: input.baseVersion },
        });
        const at = { id: input.id, version: out.version, graph: stored, target };
        recordScriptChanges(context, at, changes, { accept: acceptsOnSave(context.auth) });
        return out;
      })();
      return saved;
    } catch (e) {
      if (e instanceof NotFoundError) throw errors.NOT_FOUND();
      if (e instanceof VersionConflictError) {
        throw errors.VERSION_CONFLICT({ data: { currentVersion: e.currentVersion } });
      }
      if (e instanceof KindMismatchError) throw errors.KIND_MISMATCH({ message: e.message });
      throw e;
    }
  });

export const validate = os.workflows.validate
  .use(requirePermission('read'))
  .handler(({ context, input }) => context.deps.workflows.validate(input.graph, input.id));

// Session-only: any API token is refused (requireHumanSession); no MCP tool wraps these.
export const activate = os.workflows.activate
  .use(requireHumanSession)
  .handler(({ context, input, errors }) => {
    // Code no admin accepted (an import's) keeps the version from running for real. With Script
    // nodes turned off, validation refuses the version anyway.
    const waiting = context.deps.config.scripts === false ? [] : scriptsToAccept(context, input);
    if (waiting.length > 0) throw errors.SCRIPTS_NOT_ACCEPTED({ data: { scripts: waiting } });
    const result = context.deps.workflows.activate(input.id, input.version, context.auth.user.id);
    if (result.kind === 'not-found') {
      throw errors.NOT_FOUND({
        message: result.what === 'version' ? 'Workflow version not found' : 'Workflow not found',
      });
    }
    if (result.kind === 'kind-mismatch') {
      throw errors.KIND_MISMATCH({
        message: 'A sub-workflow is never active; it runs as part of a workflow',
      });
    }
    if (result.kind === 'invalid')
      throw errors.WORKFLOW_INVALID({ data: { issues: result.issues } });
    if (result.kind === 'library-missing') {
      throw errors.LIBRARY_MISSING({ data: { libraryId: result.libraryId } });
    }
    if (result.kind === 'library-taken') {
      const { library, workflow } = result;
      throw errors.LIBRARY_TAKEN({
        message: `${library.name} is fed by ${workflow.name} v${workflow.version}. Deactivate it or point this Library input elsewhere.`,
        data: { library, workflow },
      });
    }
    // Jobs held for approval room under the old version are prepared again under the new one.
    context.deps.engine.scheduler.releaseRoomHolds();
    recordAudit(context, 'workflow.activated', {
      target: { kind: 'workflow', id: input.id, name: result.summary.name },
      details: { version: input.version },
    });
    return result.summary;
  });

/** The Script node code in a version (and the sub-workflows it pins) that waits for an admin. */
function scriptsToAccept(context: ServerContext, at: { id: string; version: number }) {
  const { workflows, db } = context.deps;
  const detail = workflows.get(at.id, at.version);
  if (!detail) return [];
  const resolve: ResolveChild = (id, v) => workflows.resolvePinnedChild(id, v, {});
  return unaccepted(db, scriptsIn({ ...detail, version: at.version }, resolve));
}

// An admin's session only: accepting code is a decision to read it first, never a token's.
export const acceptScripts = os.workflows.acceptScripts
  .use(requireHumanPermission('workflows:scripts', 'Accepting Script node code is a UI action'))
  .handler(({ context, input, errors }) => {
    const { workflows, db } = context.deps;
    const detail = workflows.get(input.id, input.version);
    if (!detail) throw errors.NOT_FOUND();
    const resolve: ResolveChild = (id, v) => workflows.resolvePinnedChild(id, v, {});
    const refs = scriptsIn({ ...detail, version: input.version }, resolve);
    const accepted = acceptScriptHashes(
      db,
      refs.map((r) => scriptHash(r.script)),
      { userId: context.auth.user.id, tokenId: null },
      context.deps.now(),
    );
    recordAudit(context, 'workflow.scripts_accepted', {
      target: { kind: 'workflow', id: detail.id, name: detail.name },
      details: {
        version: input.version,
        accepted,
        nodes: refs.map((r) =>
          r.workflowId === detail.id ? r.nodeId : `${r.workflowName} v${r.version}: ${r.nodeId}`,
        ),
      },
    });
    return { accepted };
  });

export const deactivate = os.workflows.deactivate
  .use(requireHumanSession)
  .handler(({ context, input, errors }) => {
    const was = findWorkflow(context.deps.db, input.id)?.activeVersion ?? null;
    const result = context.deps.workflows.deactivate(input.id);
    if (result.kind === 'not-found') throw errors.NOT_FOUND();
    if (result.kind === 'kind-mismatch') {
      throw errors.KIND_MISMATCH({
        message: 'A sub-workflow is never active; it runs as part of a workflow',
      });
    }
    // Its held jobs no longer wait for room: prepared again, they are skipped.
    context.deps.engine.scheduler.releaseRoomHolds();
    recordAudit(context, 'workflow.deactivated', {
      target: { kind: 'workflow', id: input.id, name: result.summary.name },
      details: { version: was },
    });
    return result.summary;
  });

export const rename = os.workflows.rename
  .use(requirePermission('workflows:write'))
  .handler(({ context, input, errors }) => {
    const before = findWorkflow(context.deps.db, input.id)?.name ?? null;
    const summary = context.deps.workflows.rename(input.id, input.name);
    if (!summary) throw errors.NOT_FOUND();
    recordAudit(context, 'workflow.renamed', {
      target: { kind: 'workflow', id: input.id, name: summary.name },
      details: { from: before },
    });
    return summary;
  });

export const remove = os.workflows.delete
  .use(requirePermission('workflows:write'))
  .handler(({ context, input, errors }) => {
    // Deleting an active workflow stops it like deactivating does: an admin's session only.
    const auth = context.auth;
    const mayDeactivate =
      auth.kind === 'session' && auth.permissions.includes('workflows:activate');
    const result = context.deps.workflows.delete(input.id, { mayDeactivate });
    if (result.kind === 'not-found') throw errors.NOT_FOUND();
    if (result.kind === 'active') {
      throw errors.FORBIDDEN({
        message: 'This workflow is active. Deactivate it first, or ask an admin',
      });
    }
    if (result.kind === 'in-use') throw errors.IN_USE({ data: { usedBy: result.usedBy } });
    // Its held jobs no longer wait for room: prepared again, they fail (the workflow is gone).
    context.deps.engine.scheduler.releaseRoomHolds();
    recordAudit(context, 'workflow.deleted', { target: workflowTarget(context.deps.db, input.id) });
    return { ok: true as const };
  });

export const versions = os.workflows.versions
  .use(requirePermission('read'))
  .handler(({ context, input, errors }) => {
    const list = context.deps.workflows.versions(input.id);
    if (!list) throw errors.NOT_FOUND();
    return { versions: list };
  });
