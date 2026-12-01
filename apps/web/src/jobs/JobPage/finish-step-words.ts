// Finish steps' sentences on the job page that need more than the engine's words: the core write
// and notify steps, Approval, and what a notify step's warning says went wrong.
import { isFinalState, type JobState, type JsonValue, type NodeProblem } from '@transcoda/shared';
import type { Decision } from '../../editor/trace/trace-overlay.ts';

/** What the core finish steps' sentences read of the job (a `StepContext`). */
export interface FinishWordsContext {
  dryRun: boolean;
  state: JobState;
  /** A plan-only dry run whose size gate decides after encoding (#41). */
  dependsOnSize: boolean;
  replacedTo: 'recycle' | 'deleted' | null;
}

const str = (v: JsonValue | undefined): string | null => (typeof v === 'string' ? v : null);

/**
 * The sentence of a core write or notify step: what it does, did or would do (a notify step that
 * failed says why). Null for any other step, which keeps the engine's words.
 */
export function coreFinishSentence(
  d: Decision,
  ctx: FinishWordsContext,
  past: boolean,
  problems: readonly NodeProblem[] = [],
): string | null {
  const s = d.settings;
  switch (d.type) {
    case 'core:replace-original': {
      const folder = str(s.recycleFolder);
      const where = folder ? `the folder ${folder}` : "this library's recycle folder";
      if (ctx.dependsOnSize) {
        return `Would replace the original and move it to ${where} if the size gate passes; otherwise keeps it`;
      }
      // A real job still running has not written yet: it says when, not where the original goes.
      if (!ctx.dryRun && !isFinalState(ctx.state))
        return 'Replaces the original once the result is verified';
      // A dry run wrote nothing: its write steps say what a real run would do, as its flow does.
      if (ctx.dryRun) return `Would replace the original and move it to ${where}`;
      if (!past) return `Replaces the original, which moves to ${where}`;
      return ctx.replacedTo === 'recycle'
        ? `Replaced the original, which is now in ${where}`
        : 'Replaced the original';
    }
    case 'core:move-copy': {
      const mode = str(s.mode) === 'move' ? 'move' : 'copy';
      const root = str(s.outputRoot) ?? 'the output folder';
      if (ctx.dependsOnSize) {
        return `Would ${mode} the result to ${root} if the size gate passes; otherwise keeps the original`;
      }
      const verb = ctx.dryRun
        ? `Would ${mode}`
        : past
          ? mode === 'move'
            ? 'Moved'
            : 'Copied'
          : mode === 'move'
            ? 'Moves'
            : 'Copies';
      return `${verb} the result to ${root}`;
    }
    case 'core:notify-webhook': {
      const method = str(s.method) ?? 'POST';
      // A real run whose request failed says so, as its warning does (the engine words it
      // "notify <url> failed: <why>" or "notify <url> answered <status>").
      const sent = past && !ctx.dryRun ? notifyOutcome(problems) : null;
      if (sent?.failed !== undefined) {
        return `Didn't send the ${method} request to the webhook: ${sent.failed}`;
      }
      if (sent?.status !== undefined) {
        return `Sent a ${method} request to the webhook, but it answered ${sent.status}`;
      }
      return `${ctx.dryRun ? 'Would send' : past ? 'Sent' : 'Sends'} a ${method} request to the webhook`;
    }
    default:
      return null;
  }
}

/**
 * The Approval step: before it is reached, what it does (a dry run: what it would do); while it
 * holds the result, that it waits; once answered, who answered and what followed. `said` is the
 * engine's entry as a sentence ("Approved by admin", "Rejected by admin", "Not approved within 3
 * days", "Waiting for a person, at most 3 days").
 */
export function approvalSentence(d: Decision, said: string, dryRun: boolean): string {
  if (d.branch === 'pass') return `${said}, so the finish steps went ahead`;
  if (d.branch === 'else') return `${said}, so the original was kept`;
  if (d.branch === 'depends') return said;
  const days = typeof d.settings.expireAfterDays === 'number' ? d.settings.expireAfterDays : 7;
  const wait = `for a person to approve the result, up to ${days} ${days === 1 ? 'day' : 'days'}`;
  return `${dryRun ? 'Would wait' : 'Waits'} ${wait}`;
}

/** What the engine's notify warning on the step says went wrong; null when it sent. */
function notifyOutcome(
  problems: readonly NodeProblem[],
): { failed?: string; status?: string } | null {
  for (const p of problems) {
    if (!p.message.startsWith('notify ')) continue;
    const failed = p.message.indexOf(' failed: ');
    if (failed >= 0) return { failed: p.message.slice(failed + ' failed: '.length) };
    const status = /\sanswered (\d+)$/.exec(p.message)?.[1];
    if (status !== undefined) return { status };
  }
  return null;
}

/**
 * A step behind a plugin finish step's outputs that has not picked yet (a dry run, or before it
 * answers) runs only on some of them: "If Rescan library takes “Not listed”: …".
 */
export function runsIfSentence(d: Decision, said: string): string {
  return d.runsIf === undefined ? said : `If ${d.runsIf}: ${said}`;
}
