import type { Capabilities } from '@transcoda/contract';
import { type FinishContext, nodeMetadata, parseSettings } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { modelFromProbe } from '../../engine/model/model.ts';
import { probeOf } from '../../engine/testing/builders.ts';
import { isGateType, nodeAvailability, QUALITY_GATE_TYPE } from '../availability.ts';
import { coreOnlyActions } from './approval.ts';
import { qualityGate, qualityGateActionOf } from './quality-gate.ts';
import { decideCtx, finish } from './testing.ts';

describe('quality gate node', () => {
  it('is a gate-phase finish step whose file leaves by Yes (pass) or No (else)', () => {
    expect(qualityGate).toMatchObject({
      type: QUALITY_GATE_TYPE,
      kind: 'finish',
      finishPhase: 'gate',
      version: 1,
      icon: 'eye',
    });
    expect(qualityGate.outputs.map((p) => [p.id, p.label])).toEqual([
      ['pass', 'Yes'],
      ['else', 'No'],
    ]);
    expect(nodeMetadata(qualityGate).finishPhase).toBe('gate');
    expect(isGateType(QUALITY_GATE_TYPE)).toBe(true);
  });

  it('needs VMAF 93 by default, sampled; 0 to 100', () => {
    expect(parseSettings(qualityGate, {})).toEqual({
      ok: true,
      value: { minVmaf: 93, minVmafUpscaled: 90, measure: 'sampled' },
    });
    expect(parseSettings(qualityGate, { minVmaf: 95.5, measure: 'full' }).ok).toBe(true);
    for (const bad of [-1, 101, 'high']) {
      expect(parseSettings(qualityGate, { minVmaf: bad }).ok, String(bad)).toBe(false);
    }
    expect(parseSettings(qualityGate, { measure: 'some' }).ok).toBe(false);
  });

  it('returns no SDK action: the walk adds its core-only action', async () => {
    const probe = probeOf([{}]);
    const ctx: FinishContext = { ...decideCtx(probe), model: modelFromProbe(probe) };
    expect(await finish(qualityGate, ctx, { minVmaf: 95, measure: 'full' })).toEqual({
      actions: [],
      reason: 'quality gate: VMAF at least 95 (every frame)',
    });
    expect(coreOnlyActions(QUALITY_GATE_TYPE, 'qg', ['run'], { minVmaf: 95 })).toEqual([
      {
        kind: 'quality-gate',
        minVmaf: 95,
        minVmafUpscaled: 90,
        measure: 'sampled',
        nodeId: 'qg',
        workflowPath: ['run'],
      },
    ]);
    // A setting the walk could not read takes the defaults.
    expect(qualityGateActionOf('qg', [], { minVmaf: 'x' })).toMatchObject({
      minVmaf: 93,
      measure: 'sampled',
    });
    expect(coreOnlyActions('core:size-gate', 'sg', [], {})).toEqual([]);
  });

  it('is unavailable, with the reason, when VMAF scoring is not', () => {
    const entry = { def: qualityGate, source: { kind: 'core' } } as const;
    const caps: Capabilities = {
      available: true,
      path: 'ffmpeg',
      version: '8.1',
      encoders: [],
      hwaccels: [],
      filters: [],
    };
    const env = { outputRoots: [] };
    expect(nodeAvailability(entry, caps, env)).toEqual({
      available: false,
      reason: 'needs VMAF scoring, which is not available',
    });
    expect(
      nodeAvailability(
        entry,
        {
          ...caps,
          vmaf: { available: false, path: 'ffmpeg', error: 'this ffmpeg has no libvmaf filter' },
        },
        env,
      ),
    ).toEqual({
      available: false,
      reason: 'needs VMAF scoring, which is not available: this ffmpeg has no libvmaf filter',
    });
    expect(
      nodeAvailability(
        entry,
        { ...caps, vmaf: { available: true, path: 'v', version: 'n8.1', models: [] } },
        env,
      ),
    ).toEqual({ available: true });
  });
});
