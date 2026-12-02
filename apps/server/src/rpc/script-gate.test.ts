import type { WorkflowGraph } from '@transcoda/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  login,
  type Session,
  secondUser,
  send,
} from '../app/testing/http.ts';
import { mcpClient } from '../mcp/testing.ts';
import { workflowReadTools } from '../mcp/tools/workflows-read.ts';
import { workflowWriteTools } from '../mcp/tools/workflows-write.ts';
import { bareGraph, edge, mainGraph, node } from '../workflows/testing.ts';

// The Script node gate (docs/script-node.md): who may add or change code, what is recorded, and
// the acceptance an import needs before activation.

const CODE = `// @output big Big
// @output small Small
function decide(facts) {
  return facts.file.sizeBytes > 1e9 ? 'big' : 'small';
}
`;
const OTHER = CODE.replace('1e9', '2e9');

function graphWith(script: string, label = 'Size check'): WorkflowGraph {
  return bareGraph(
    [
      node('in', 'core:input-manual'),
      node('s', 'core:script', { script, params: {} }, { label }),
      node('r', 'core:render'),
      node('ro', 'core:replace-original'),
    ],
    [
      edge('in', 's'),
      edge('s', 'r', { from: 'big' }),
      { ...edge('s', 'r', { from: 'small' }), id: 's-r-small' },
      edge('r', 'ro', { from: 'done' }),
    ],
  );
}

const plain = (): WorkflowGraph =>
  mainGraph(
    [node('in', 'core:input-manual'), node('ro', 'core:replace-original')],
    [edge('in', 'ro')],
  );

const json = (res: Response) => res.json() as Promise<Record<string, unknown>>;

let t: TestApp;
afterEach(() => t.close());

async function create(headers: Record<string, string>, graph?: WorkflowGraph): Promise<Response> {
  return send(t, 'POST', '/workflows', {
    body: { name: 'Shrink', kind: 'workflow', ...(graph ? { graph } : {}) },
    headers,
  });
}

async function save(
  headers: Record<string, string>,
  id: string,
  baseVersion: number,
  graph: WorkflowGraph,
): Promise<Response> {
  return send(t, 'PUT', `/workflows/${id}`, { body: { baseVersion, graph }, headers });
}

/** A workflow whose v2 holds CODE, written by the admin in the editor (so accepted). */
async function withScript(admin: Session): Promise<string> {
  const created = await json(await create(asSession(admin, true)));
  const id = created.id as string;
  expect((await save(asSession(admin, true), id, 1, graphWith(CODE))).status).toBe(200);
  return id;
}

function auditOf(action: string) {
  return t.db
    .prepare('SELECT actor_name, token_name, via, details FROM audit_log WHERE action = ?')
    .all(action) as {
    actor_name: string;
    token_name: string | null;
    via: string;
    details: string;
  }[];
}

describe('saving Script node code', () => {
  it('an editor may not add or change code, but may save around it and remove it', async () => {
    t = createTestApp();
    const admin = await login(t);
    const editor = await secondUser(t, 'editor', 'finch');
    const asEditor = asSession(editor, true);

    const refused = await create(asEditor, graphWith(CODE));
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({
      code: 'FORBIDDEN',
      message:
        'Adding or changing Script node code needs an admin (the "workflows:scripts" permission)',
    });

    const id = await withScript(admin);
    // The same code, byte for byte, under a new label: allowed.
    expect((await save(asEditor, id, 2, graphWith(CODE, 'Renamed'))).status).toBe(200);
    const changed = await save(asEditor, id, 3, graphWith(OTHER));
    expect(changed.status).toBe(403);
    // One trailing space is a change too.
    expect((await save(asEditor, id, 3, graphWith(`${CODE} `))).status).toBe(403);
    // Removing the code needs no more than workflows:write.
    expect((await save(asEditor, id, 3, plain())).status).toBe(200);
  });

  it('records each change on the version and in the audit log, with who made it', async () => {
    t = createTestApp();
    const admin = await login(t);
    const id = await withScript(admin);
    expect((await save(asSession(admin, true), id, 2, graphWith(OTHER))).status).toBe(200);
    expect((await save(asSession(admin, true), id, 3, graphWith(OTHER, 'x'))).status).toBe(200);
    const res = await send(t, 'GET', `/workflows/${id}/versions`, {
      headers: asSession(admin, false),
    });
    const { versions } = (await json(res)) as {
      versions: { version: number; scriptChanges: unknown }[];
    };
    expect(versions.map((v) => [v.version, v.scriptChanges])).toEqual([
      [4, null],
      [3, { added: [], changed: ['s'], removed: [] }],
      [2, { added: ['s'], changed: [], removed: [] }],
      [1, null],
    ]);
    const entries = auditOf('workflow.script_changed');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ actor_name: 'admin', token_name: null, via: 'session' });
    expect(JSON.parse(entries[1]?.details ?? '{}')).toEqual({
      version: 3,
      added: [],
      changed: ['s'],
      removed: [],
    });
  });

  it('a token needs the workflows:scripts scope, which only an admin can give it', async () => {
    t = createTestApp();
    const admin = await login(t);
    const editor = await secondUser(t, 'editor', 'finch');
    const id = await withScript(admin);

    const writer = await createToken(t, admin, {
      name: 'writer',
      scopes: ['read', 'workflows:write'],
    });
    const refused = await save(bearer(writer.token), id, 2, graphWith(OTHER));
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({
      message: 'Adding or changing Script node code: the token needs the "workflows:scripts" scope',
    });

    const scripted = await createToken(t, admin, {
      name: 'scripter',
      scopes: ['read', 'workflows:write', 'workflows:scripts'],
    });
    expect((await save(bearer(scripted.token), id, 2, graphWith(OTHER))).status).toBe(200);
    expect(auditOf('workflow.script_changed').at(-1)).toMatchObject({
      token_name: 'scripter',
      via: 'api',
    });

    const denied = await send(t, 'POST', '/tokens', {
      body: { name: 'mine', scopes: ['read', 'workflows:scripts'] },
      headers: asSession(editor, true),
    });
    expect(denied.status).toBe(403);
  });

  it('save_workflow over MCP follows the same gate', async () => {
    t = createTestApp({ mcpTools: [...workflowReadTools, ...workflowWriteTools] });
    const admin = await login(t);
    const id = await withScript(admin);
    const { token } = await createToken(t, admin, {
      name: 'agent',
      scopes: ['read', 'workflows:write'],
    });
    const client = await mcpClient(t, token);
    const res = await client.callTool({
      name: 'save_workflow',
      arguments: { id, baseVersion: 2, graph: graphWith(OTHER) },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain(
      'the token needs the \\"workflows:scripts\\" scope',
    );
    const same = await client.callTool({
      name: 'save_workflow',
      arguments: { id, baseVersion: 2, graph: graphWith(CODE, 'Renamed') },
    });
    expect(same.isError).toBeFalsy();
  });
});

describe('code through a shared value', () => {
  /** graphWith(script), its Script node following the shared value `v`, which holds `value`. */
  const linked = (script: string, value: string): WorkflowGraph => {
    const g = graphWith(script);
    return {
      ...g,
      nodes: g.nodes.map((n) => (n.id === 's' ? { ...n, links: { script: 'v' } } : n)),
      values: {
        position: { x: 0, y: 0 },
        entries: [{ name: 'v', schema: { type: 'string' }, value }],
      },
    };
  };

  it('an editor cannot change code by linking it to a shared value, then dropping the link', async () => {
    t = createTestApp();
    const admin = await login(t);
    const editor = await secondUser(t, 'editor', 'finch');
    const asEditor = asSession(editor, true);
    const id = await withScript(admin);

    // The node's own text is unchanged; the save would copy OTHER into it from the value.
    const step1 = await save(asEditor, id, 2, linked(CODE, OTHER));
    expect(step1.status).toBe(403);
    expect(await json(step1)).toMatchObject({
      code: 'FORBIDDEN',
      message: "A Script node's code can't follow a shared value: write the code in the node",
    });
    // Nothing was stored: the next save still bases on v2, whose code is CODE.
    expect((await save(asEditor, id, 2, graphWith(OTHER))).status).toBe(403);
    expect((await save(asEditor, id, 2, graphWith(CODE, 'Renamed'))).status).toBe(200);
    const stored = await json(
      await send(t, 'GET', `/workflows/${id}?version=3`, { headers: asSession(admin, false) }),
    );
    const graph = stored.graph as WorkflowGraph;
    expect(graph.nodes.find((n) => n.id === 's')?.settings).toMatchObject({ script: CODE });
    expect(auditOf('workflow.script_changed')).toHaveLength(1);
  });

  it('is refused to an admin too', async () => {
    t = createTestApp();
    const admin = await login(t);
    const id = await withScript(admin);
    expect((await save(asSession(admin, true), id, 2, linked(CODE, OTHER))).status).toBe(403);
    expect((await create(asSession(admin, true), linked(CODE, OTHER))).status).toBe(403);
  });
});

describe('accepting imported code', () => {
  const activate = (s: Session, id: string, version: number) =>
    send(t, 'POST', `/workflows/${id}/activate`, {
      body: { version, confirm: true },
      headers: asSession(s, true),
    });

  it('an imported script waits for an admin to accept it before activation', async () => {
    t = createTestApp();
    const admin = await login(t);
    const created = await json(await create(asSession(admin, true), graphWith(CODE)));
    const id = created.id as string;

    const waiting = await activate(admin, id, 1);
    expect(waiting.status).toBe(409);
    expect(await json(waiting)).toMatchObject({
      code: 'SCRIPTS_NOT_ACCEPTED',
      data: {
        scripts: [
          {
            workflowId: id,
            workflowName: 'Shrink',
            version: 1,
            nodeId: 's',
            title: 'Size check',
            script: CODE,
          },
        ],
      },
    });

    const editor = await secondUser(t, 'editor', 'finch');
    const byEditor = await send(t, 'POST', `/workflows/${id}/accept-scripts`, {
      body: { version: 1 },
      headers: asSession(editor, true),
    });
    expect(byEditor.status).toBe(403);
    const { token } = await createToken(t, admin, {
      name: 'all',
      scopes: ['read', 'workflows:write', 'workflows:scripts'],
    });
    const byToken = await send(t, 'POST', `/workflows/${id}/accept-scripts`, {
      body: { version: 1 },
      headers: bearer(token),
    });
    expect(byToken.status).toBe(403);

    const accepted = await send(t, 'POST', `/workflows/${id}/accept-scripts`, {
      body: { version: 1 },
      headers: asSession(admin, true),
    });
    expect(await json(accepted)).toEqual({ accepted: 1 });
    expect(auditOf('workflow.scripts_accepted')).toHaveLength(1);
    expect((await activate(admin, id, 1)).status).toBe(200);
  });

  it('code saved through a token or MCP waits for an admin, even with the scope', async () => {
    t = createTestApp({ mcpTools: [...workflowReadTools, ...workflowWriteTools] });
    const admin = await login(t);
    const id = await withScript(admin);
    const { token } = await createToken(t, admin, {
      name: 'scripter',
      scopes: ['read', 'workflows:write', 'workflows:scripts'],
    });
    expect((await save(bearer(token), id, 2, graphWith(OTHER))).status).toBe(200);
    const waiting = await activate(admin, id, 3);
    expect(waiting.status).toBe(409);
    expect(await json(waiting)).toMatchObject({ code: 'SCRIPTS_NOT_ACCEPTED' });

    const third = OTHER.replace('2e9', '3e9');
    const client = await mcpClient(t, token);
    const res = await client.callTool({
      name: 'save_workflow',
      arguments: { id, baseVersion: 3, graph: graphWith(third) },
    });
    expect(res.isError).toBeFalsy();
    const viaMcp = await activate(admin, id, 4);
    expect(viaMcp.status).toBe(409);
    const scripts = ((await json(viaMcp)).data as { scripts: { script: string }[] }).scripts;
    expect(scripts.map((x) => x.script)).toEqual([third]);
  });

  it('code an admin wrote in the editor is accepted; the same code elsewhere is too', async () => {
    t = createTestApp();
    const admin = await login(t);
    const id = await withScript(admin);
    expect((await activate(admin, id, 2)).status).toBe(200);
    // An import of byte-identical code needs nothing more.
    const again = await json(await create(asSession(admin, true), graphWith(CODE)));
    expect((await activate(admin, again.id as string, 1)).status).toBe(200);
  });

  it('with TRANSCODA_SCRIPTS=false a version with a Script node does not activate', async () => {
    t = createTestApp({ config: { scripts: false } });
    const admin = await login(t);
    const id = await withScript(admin);
    const res = await activate(admin, id, 2);
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.code).toBe('WORKFLOW_INVALID');
    expect(JSON.stringify(body)).toContain('Script nodes are turned off on this server');
  });
});
