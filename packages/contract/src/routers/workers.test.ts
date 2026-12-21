import { describe, expect, it } from 'vitest';
import { contract, WorkerSchema } from '../index.ts';
import { route } from './testing.ts';

describe('workers router', () => {
  it('lists the workers; adding one comes with the worker routes', () => {
    expect(Object.keys(contract.workers)).toEqual(['list']);
    expect(route(contract.workers.list)).toMatchObject({ method: 'GET', path: '/workers' });
  });

  it('a worker never carries its token', () => {
    expect(Object.keys(WorkerSchema.shape)).not.toContain('token');
    expect(Object.keys(WorkerSchema.shape)).not.toContain('tokenId');
  });
});
