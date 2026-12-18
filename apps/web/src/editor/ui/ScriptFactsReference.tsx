import { SCRIPT_LIMITS } from '@transcoda/shared';
import { SCRIPT_FACTS_SHAPE } from '@transcoda/shared/script-facts';
import { scriptFactGroups } from '../model/script-facts-reference.ts';

// The facts reference in the Script code overlay, walked from the shape the editor completes with.
// Loaded with the overlay (React.lazy), so the shape stays out of the main chunk.
const GROUPS = scriptFactGroups(SCRIPT_FACTS_SHAPE);

/** Every field a script's `facts` has, with its type and what it holds. */
export function ScriptFactsReference() {
  return (
    <div className="script-facts-reference">
      {GROUPS.map((g) => (
        <section key={g.name} aria-label={g.name}>
          <p className="script-facts-group">
            <code>{g.name}</code> <span className="tc-field-hint">{g.about}</span>
          </p>
          <dl className="script-facts">
            {g.rows.map((r) => (
              <div key={r.path}>
                <dt>
                  <code>{r.path}</code> <span className="tc-field-notset">{r.type}</span>
                </dt>
                <dd>{r.about}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <dl className="script-facts">
        <div>
          <dt>
            <code>params</code> <span className="tc-field-notset">object</span>
          </dt>
          <dd>The values of the @param lines, null when unset</dd>
        </div>
      </dl>
      <p className="tc-field-hint">
        Read only. Limits per run: {SCRIPT_LIMITS.cpuMs} ms, {SCRIPT_LIMITS.memoryMb} MB,{' '}
        {SCRIPT_LIMITS.maxLogLines} console lines.
      </p>
    </div>
  );
}
