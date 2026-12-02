import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { declarativeClaimProblem } from './declarative.ts';

const EXAMPLE = readFileSync(
  new URL('../../../../../examples/plugins/larchlight.plugin.json', import.meta.url),
);
const CODE = Buffer.from('export default { name: "larchlight", version: "1.0.0" };\n');

describe('declarativeClaimProblem', () => {
  it('holds for a valid document, with or without leading white space', () => {
    expect(declarativeClaimProblem({ declarative: true }, EXAMPLE)).toBeNull();
    const padded = Buffer.concat([Buffer.from('\n  '), EXAMPLE]);
    expect(declarativeClaimProblem({ declarative: true }, padded)).toBeNull();
  });

  it('refuses JavaScript that claims to be declarative', () => {
    expect(declarativeClaimProblem({ declarative: true }, CODE)).toBe(
      'the manifest says the plugin is declarative, but its bundle is JavaScript',
    );
    // A comment first: the host would import it, so it is code.
    const commented = Buffer.concat([Buffer.from('// {\n'), EXAMPLE]);
    expect(declarativeClaimProblem({ declarative: true }, commented)).toMatch(/is JavaScript$/);
  });

  it('refuses a document the host would not load', () => {
    expect(declarativeClaimProblem({ declarative: true }, Buffer.from('{ not json'))).toMatch(
      /^the manifest says the plugin is declarative, but its bundle is not a valid declarative document: /,
    );
    expect(declarativeClaimProblem({ declarative: true }, Buffer.from('{"name":"x"}'))).toMatch(
      /not a valid declarative document/,
    );
  });

  it('makes no demand without the claim', () => {
    expect(declarativeClaimProblem({}, CODE)).toBeNull();
    expect(declarativeClaimProblem({ declarative: false }, CODE)).toBeNull();
    expect(declarativeClaimProblem({}, EXAMPLE)).toBeNull();
  });
});
