import type { PluginTestedWith } from '@transcoda/shared';
import { useId } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { InfoTip } from '../../components/InfoTip.tsx';
import { TESTED_WITH_TIP, testedServices } from './tested-text.ts';

/**
 * Each tested service with its minor lines and, beside them, the exact builds: "Sonarr 4.0 and
 * 5.0" over "4.0.20.3014, 5.0.0.3041". The install dialog's row and the installed plugin's
 * settings both use it.
 */
export function TestedBuildList({ testedWith }: { testedWith: PluginTestedWith }) {
  return (
    <ul className="plugin-tested-list">
      {testedServices(testedWith).map((s) => (
        <li key={s.id}>
          <span>{`${s.title} ${s.lines}`}</span>
          <span className="mono plugin-tested-builds">{s.builds.join(', ')}</span>
        </li>
      ))}
    </ul>
  );
}

/** "Tested with" in an installed plugin's settings, with the exact builds; nothing without a list. */
export function TestedWithSection({ testedWith }: { testedWith: PluginTestedWith | null }) {
  const id = useId();
  if (testedWith === null) return null;
  return (
    <section className="plugin-tested" aria-labelledby={id}>
      <h4>
        <span id={id}>Tested with</span>
        <InfoTip label="What does tested with mean?" text={TESTED_WITH_TIP} />
      </h4>
      <TestedBuildList testedWith={testedWith} />
    </section>
  );
}

/** The quiet note for a server outside the tested lines; it never blocks anything. */
export function UntestedNote({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="field-hint plugin-untested" role="note">
      <Icon name="info" size={14} round />
      <span>{text}</span>
    </p>
  );
}
