import { describe, expect, it } from 'vitest';
import { definePlugin, PluginTestedWithSchema, pluginManifest, testedLines } from './index.ts';

describe('testedWith', () => {
  it('is release metadata: pluginManifest never sets it', () => {
    const p = definePlugin({ name: 'quiet', version: '1.0.0', sdk: '^1', nodes: [] });
    expect(pluginManifest(p)).not.toHaveProperty('testedWith');
  });

  it('is checked by the exported schema, and grouped by minor line', () => {
    const v = { emby: ['4.9.5.0', '4.10.2.0'] };
    expect(PluginTestedWithSchema.parse(v)).toEqual(v);
    expect(PluginTestedWithSchema.safeParse({ emby: ['4.10.2.0-beta'] }).success).toBe(false);
    expect(testedLines(v.emby)).toEqual(['4.9', '4.10']);
  });
});
