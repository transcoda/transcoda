// Property test (fast-check) for commandArgs: a stored command line read back gives the exact
// arguments renderCommandLine wrote, whatever they hold.
import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { renderCommandLine } from '../model/model.ts';
import { commandArgs, signatureOf } from './signature.ts';

const RUNS = fcRuns();

const arg = fc.oneof(
  fc.string({ unit: fc.constantFrom(...` '"\\$\`*?[]~{}()<>|&;#!\t\n=:,./@%-_aZ09é`) }),
  fc.string({ unit: 'grapheme' }),
  fc.string(),
);

describe('commandArgs (property)', () => {
  it('reads back any argv renderCommandLine wrote', async () => {
    await fc.assert(
      fc.property(fc.array(arg, { maxLength: 8 }), (args) => {
        const line = renderCommandLine('/usr/bin/ffmpeg', args);
        expect(commandArgs(line)).toEqual(['/usr/bin/ffmpeg', ...args]);
      }),
      RUNS,
    );
  });

  it('never throws on any text, and a signature of it never either', async () => {
    await fc.assert(
      fc.property(fc.string(), (line) => {
        const args = commandArgs(line);
        expect(Array.isArray(args)).toBe(true);
        signatureOf(args);
      }),
      RUNS,
    );
  });
});
