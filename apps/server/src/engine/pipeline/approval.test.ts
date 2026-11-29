import { describe, expect, it } from 'vitest';
import type { EngineFinishAction } from '../../nodes/core/approval.ts';
import { expectedParkedBytes, roomWaitReason } from './approval.ts';

const approval: EngineFinishAction = {
  kind: 'approval',
  expireAfterDays: 7,
  nodeId: 'ap',
  workflowPath: [],
};
const gate = (minSavingPercent: number): EngineFinishAction => ({
  kind: 'size-gate',
  minSavingPercent,
});
const replace: EngineFinishAction = { kind: 'replace', recycleFolder: null };

describe('expectedParkedBytes', () => {
  it('is the estimate, else the source size, for a job that reaches an Approval', () => {
    expect(expectedParkedBytes([approval, replace], 1000, 400)).toBe(400);
    expect(expectedParkedBytes([approval, replace], 1000, null)).toBe(1000);
  });

  it('is never more than a size gate before the Approval lets through', () => {
    expect(expectedParkedBytes([gate(30), approval, replace], 1000, null)).toBe(700);
    expect(expectedParkedBytes([gate(30), approval, replace], 1000, 500)).toBe(500);
    // The strictest gate bounds it.
    expect(expectedParkedBytes([gate(10), gate(50), approval, replace], 1000, 900)).toBe(500);
  });

  it('is null when nothing is parked: no Approval, or one only after a write', () => {
    expect(expectedParkedBytes([gate(10), replace], 1000, 500)).toBeNull();
    expect(expectedParkedBytes([replace, approval], 1000, 500)).toBeNull();
  });
});

describe('roomWaitReason', () => {
  it('says what the result needs or took, and what is free (never below nothing)', () => {
    expect(roomWaitReason(500, -20, 1000, 'expected')).toBe(
      'waiting for room for approval: the result needs about 500 B, 0 B of 1.00 kB free; it runs again once results waiting for approval are answered',
    );
    expect(roomWaitReason(500, 300, 1000, 'measured')).toMatch(
      /^waiting for room for approval: the result took 500 B and was discarded, 300 B of 1\.00 kB free;/,
    );
  });
});
