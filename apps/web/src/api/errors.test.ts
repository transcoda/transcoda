import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { describeError, refusalOf } from './errors.ts';

describe('describeError', () => {
  it('maps a defined VERSION_CONFLICT to its code', () => {
    const err = new ORPCError('VERSION_CONFLICT', {
      defined: true,
      status: 409,
      message: 'The workflow was changed since you loaded it',
      data: { currentVersion: 4 },
    });
    expect(describeError(err)).toEqual({
      code: 'VERSION_CONFLICT',
      status: 409,
      message: 'The workflow was changed since you loaded it',
    });
  });

  it('names the folder of a LIBRARY_UNREACHABLE', () => {
    const err = new ORPCError('LIBRARY_UNREACHABLE', {
      defined: true,
      status: 412,
      message: "The library folder can't be reached",
      data: { path: '/media/tv' },
    });
    expect(describeError(err)).toEqual({
      code: 'LIBRARY_UNREACHABLE',
      status: 412,
      message: "The library folder can't be reached: /media/tv",
    });
  });

  it('maps an undefined 413 to PAYLOAD_TOO_LARGE with the 2 MB message', () => {
    const err = new ORPCError('PAYLOAD_TOO_LARGE', { status: 413, message: 'Payload Too Large' });
    expect(describeError(err)).toEqual({
      code: 'PAYLOAD_TOO_LARGE',
      status: 413,
      message: 'The workflow is too large to save (2 MB limit)',
    });
  });

  it('maps an undefined 400 to "The server rejected the request"', () => {
    const err = new ORPCError('BAD_REQUEST', { status: 400, message: 'Input validation failed' });
    expect(describeError(err)).toEqual({
      code: 'BAD_REQUEST',
      status: 400,
      message: 'The server rejected the request',
    });
  });

  it('maps a fetch TypeError to "Could not reach the server"', () => {
    expect(describeError(new TypeError('Failed to fetch'))).toEqual({
      code: null,
      status: null,
      message: 'Could not reach the server',
    });
  });
});

describe('a role refusal (FORBIDDEN)', () => {
  const forbidden = new ORPCError('FORBIDDEN', {
    defined: true,
    status: 403,
    message: 'Needs an admin',
  });

  it("describeError gives the server's message, not a generic one", () => {
    expect(describeError(forbidden)).toEqual({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Needs an admin',
    });
  });

  it('refusalOf gives that message, and null for any other failure', () => {
    expect(refusalOf(forbidden)).toBe('Needs an admin');
    expect(refusalOf(new ORPCError('NOT_FOUND', { status: 404, message: 'Not found' }))).toBeNull();
    expect(refusalOf(new TypeError('fetch failed'))).toBeNull();
  });
});
