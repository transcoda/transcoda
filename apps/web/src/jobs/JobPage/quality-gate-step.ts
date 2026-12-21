// The gates' step sentences on the job page: the Quality gate's here (what VMAF it measured and
// what it did, or would do), the Size gate's in size-gate-step.ts.
import type { JsonValue } from '@transcoda/shared';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { sizeGateSentence } from './size-gate-step.ts';

const num = (v: JsonValue | undefined): number | null => (typeof v === 'number' ? v : null);

/** VMAF as people read it: one decimal. */
const vmafText = (n: number): string => (Math.round(n * 10) / 10).toFixed(1);

/**
 * `past`: the step ran (a real run, or a test encode that measured it); `replaces`: a Replace
 * original follows, so a test encode's Yes says "replace the original".
 */
export function qualityGateSentence(
  d: Decision,
  dryRun: boolean,
  past: boolean,
  replaces: boolean,
): string {
  const min = num(d.findings.minVmaf) ?? num(d.settings.minVmaf) ?? 93;
  const vmaf = num(d.findings.vmaf);
  // An upscale is scored scaled back to the source's size, against the gate's upscale minimum.
  const roundtrip = d.findings.mode === 'roundtrip';
  if (d.findings.nothingToMeasure === true) {
    return past
      ? 'The video was not re-encoded, so there was nothing to score'
      : 'The video is not re-encoded, so there is nothing to score';
  }
  const scored =
    vmaf === null
      ? ''
      : roundtrip
        ? `VMAF ${vmafText(vmaf)} scaled back to the source's size (at least ${min} needed for an upscale)`
        : `VMAF ${vmafText(vmaf)} (at least ${min} needed)`;
  if (dryRun && vmaf !== null && (d.branch === 'pass' || d.branch === 'else')) {
    const would =
      d.branch === 'else'
        ? 'keep the original'
        : replaces
          ? 'replace the original'
          : 'go on to the finish steps';
    return `The test encode scored ${scored}, so a real run would ${would}`;
  }
  if (d.branch === 'pass' && vmaf !== null) {
    return `The result ${past ? 'scored' : 'scores'} ${scored}, so the finish steps ${past ? 'went' : 'go'} ahead`;
  }
  if (d.branch === 'else' && vmaf !== null) {
    return `The result ${past ? 'scored' : 'scores'} only ${scored}, so the original ${past ? 'was' : 'is'} kept`;
  }
  const how = d.settings.measure === 'full' ? 'every frame' : 'sampled parts';
  return `Keeps the result only if it scores at least VMAF ${min} against the source (${how})`;
}

/** A gate's step sentence: the Quality gate's or the Size gate's. */
export function gateSentence(
  d: Decision,
  dryRun: boolean,
  past: boolean,
  replaces: boolean,
): string {
  return d.type === 'core:quality-gate'
    ? qualityGateSentence(d, dryRun, past, replaces)
    : sizeGateSentence(d, dryRun, past, replaces);
}
