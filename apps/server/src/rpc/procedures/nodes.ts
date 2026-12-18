import { os, requirePermission } from '../middleware.ts';

export const list = os.nodes.list
  .use(requirePermission('read'))
  .handler(({ context }) => ({ nodes: context.deps.workflows.listNodes() }));
