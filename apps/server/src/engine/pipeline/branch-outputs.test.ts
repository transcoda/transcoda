import { describe, expect, it } from 'vitest';
import { outputTaken, prunedWalk } from './branch-outputs.ts';

const OUTS = ['listed', 'missing'];

describe('outputTaken', () => {
  it('the named output, else the first on success and none on failure', () => {
    expect(outputTaken(OUTS, { ok: true, message: 'm', output: 'missing' })).toEqual({
      port: 'missing',
      unknown: null,
    });
    expect(outputTaken(OUTS, { ok: true, message: 'm' })).toEqual({
      port: 'listed',
      unknown: null,
    });
    expect(outputTaken(OUTS, { ok: false, message: 'm' })).toEqual({ port: null, unknown: null });
    expect(outputTaken(OUTS, { ok: false, message: 'm', output: 'listed' }).port).toBe('listed');
  });

  it('an output the step does not have takes none; a step with nothing to pick never branches', () => {
    expect(outputTaken(OUTS, { ok: true, message: 'm', output: 'maybe' })).toEqual({
      port: null,
      unknown: 'maybe',
    });
    expect(outputTaken(undefined, { ok: true, message: 'm', output: 'listed' })).toEqual({
      port: null,
      unknown: null,
    });
  });
});

describe('prunedWalk', () => {
  const take = (nodeId: string, port: string) => [[{ workflowPath: [], nodeId, port }]];
  const walk = [
    { workflowPath: [], nodeId: 'ro', port: 'file' },
    { workflowPath: [], nodeId: 'scan', port: null },
    { workflowPath: [], nodeId: 'yes', port: null, when: take('scan', 'listed') },
    { workflowPath: [], nodeId: 'no', port: null, when: take('scan', 'missing') },
    { workflowPath: [], nodeId: 'also', port: null },
  ];

  it('the step leaves by the output it took; the steps behind the others leave the walk', () => {
    const out = prunedWalk(walk, new Map([['#scan', 'missing']]));
    expect(out.map((s) => `${s.nodeId}:${s.port}`)).toEqual([
      'ro:file',
      'scan:missing',
      'no:null',
      'also:null',
    ]);
  });

  it('took none: every step behind it leaves, the step stays without a port', () => {
    const out = prunedWalk(walk, new Map([['#scan', null]]));
    expect(out.map((s) => `${s.nodeId}:${s.port}`)).toEqual(['ro:file', 'scan:null', 'also:null']);
  });

  it('nothing decided yet: the walk stays as it is', () => {
    expect(prunedWalk(walk, new Map())).toEqual(walk);
  });
});
