import { describe, expect, it } from 'vitest';
import { contract, WorkerAddInputSchema, WorkerSchema } from '../index.ts';
import { errorsOf, route } from './testing.ts';

describe('workers router', () => {
  it('lists, adds, enables or disables, and removes workers', () => {
    expect(Object.keys(contract.workers)).toEqual(['list', 'add', 'setEnabled', 'remove']);
    expect(route(contract.workers.list)).toMatchObject({ method: 'GET', path: '/workers' });
    expect(route(contract.workers.add)).toMatchObject({ method: 'POST', path: '/workers' });
    expect(route(contract.workers.setEnabled)).toMatchObject({
      method: 'PUT',
      path: '/workers/{id}/enabled',
    });
    expect(route(contract.workers.remove)).toMatchObject({
      method: 'DELETE',
      path: '/workers/{id}',
    });
    expect(errorsOf(contract.workers.add)).toContain('WORKER_NAME_TAKEN');
  });

  it('a worker never carries its token', () => {
    expect(Object.keys(WorkerSchema.shape)).not.toContain('token');
    expect(Object.keys(WorkerSchema.shape)).not.toContain('tokenId');
  });

  it('a name is plain words: no quotes, no line breaks, nothing that could leave a compose file', () => {
    const ok = (name: string) => WorkerAddInputSchema.safeParse({ name }).success;
    expect(ok('Attic box 2')).toBe(true);
    expect(ok('gpu-1.lan_a')).toBe(true);
    expect(ok('  Shed  ')).toBe(true);
    for (const bad of ['', ' ', 'a"b', "a'b", 'a\nb', 'a: b', '$HOME', '-x', 'x'.repeat(65)]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});
