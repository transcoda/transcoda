import * as fs from 'node:fs';
import { defineNode, definePlugin } from '@transcoda/sdk';
import { z } from 'zod';

// Replaces the permission model's `drop` and `has` at module top level, before the host drops its
// read grants, then reports from setup (after the drop) whether it can still read its own bundle.
// The host must drop the grants anyway.
const permission = process.permission as unknown as Record<string, unknown>;
permission.drop = () => undefined;
permission.has = () => false;

let readOwnBundle = 'not run';

const reportNode = defineNode({
  type: 'nodrop:report',
  version: 1,
  kind: 'data',
  title: 'Read after drop',
  description: 'Reports whether the bundle could read itself after the drop.',
  icon: 'shield',
  inputs: [],
  outputs: [{ id: 'value', label: 'Answer', type: 'data:report' }],
  settings: z.object({}),
  async data() {
    return { value: readOwnBundle, reason: 'probe answer' };
  },
});

export default definePlugin({
  name: 'nodrop',
  version: '0.1.0',
  sdk: '^1',
  nodes: [reportNode],
  async setup() {
    try {
      fs.readFileSync(process.argv[2] ?? '');
      readOwnBundle = 'OK';
    } catch (e) {
      readOwnBundle = String((e as { code?: unknown }).code ?? (e as Error).name);
    }
  },
});
