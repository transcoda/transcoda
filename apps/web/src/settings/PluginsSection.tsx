import type { Settings } from '@transcoda/contract';
import { useId } from 'react';
import { GuardedLink } from '../lib/navigation.tsx';
import {
  type Draft,
  FormError,
  type Issues,
  NumberField,
  SaveRow,
  SectionStatus,
  useSettingsForm,
  wholeNumberIssue,
} from './SectionForm.tsx';
import { ServerValues, SettingRow } from './SettingRow.tsx';

interface PluginsDraft extends Draft {
  /** Seconds in the form; stored as milliseconds. */
  callTimeout: string | number;
  /** Plugin developer mode, as 'on' or 'off' (a draft holds text and numbers only). */
  devMode: 'on' | 'off';
}

const TIMEOUT_S = { min: 1, max: 3600 } as const;

const seconds = (ms: number) => {
  const s = ms / 1000;
  return `${s} ${s === 1 ? 'second' : 'seconds'}`;
};

type Isolation = Settings['plugins']['isolation'];
const ISOLATION_TEXT: Record<Isolation['mode'], string> = {
  'separate-user': 'Separate user',
  'same-user': 'Same user',
  'not-required': 'Not required here',
};

const ISOLATION_HINT: Record<Isolation['mode'], string> = {
  'separate-user': "Plugins run as their own system user and cannot read the server's files",
  'same-user': "Plugins run as the server's user",
  'not-required': "Plugins run as the server's user; isolation is required in production on Linux",
};

/** What developer mode does here, and the folder it reads (or how to set one). */
export function devModeHint(dir: string | null): string {
  return dir === null
    ? 'For plugin authors. Set TRANSCODA_PLUGIN_DEV_DIR to a folder of plugin bundles first.'
    : `For plugin authors. Bundles in ${dir} load unsigned, marked Development, and reload when they change. They run in the same sandbox as other plugins.`;
}

function check(d: PluginsDraft): Issues<PluginsDraft> {
  const issue = wholeNumberIssue(d.callTimeout, TIMEOUT_S.min, TIMEOUT_S.max);
  return issue ? { callTimeout: issue } : {};
}

/** Plugins: the call timeout (applied to the next call); finish-step timeout, isolation read-only. */
export function PluginsSection() {
  const id = useId();
  const form = useSettingsForm<PluginsDraft>({
    draftOf: (s) => ({
      callTimeout: s.plugins.callTimeoutMs.value / 1000,
      devMode: s.plugins.devMode.value ? 'on' : 'off',
    }),
    inputOf: (d) => ({
      pluginCallTimeoutMs: Number(d.callTimeout) * 1000,
      pluginDevMode: d.devMode === 'on',
    }),
    check,
    fieldOf: { pluginCallTimeoutMs: 'callTimeout', pluginDevMode: 'devMode' },
  });
  const { settings, draft } = form;
  if (!settings || !draft) return <SectionStatus loaded={false} error={form.loadError} />;
  const { plugins } = settings;
  const isolation = plugins.isolation;
  const devDir = plugins.devDir.value;

  return (
    <>
      <form
        className="settings-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void form.save();
        }}
      >
        <SettingRow
          label="Call timeout"
          hint="Applies to the next plugin call"
          source={plugins.callTimeoutMs.source}
          htmlFor={`${id}-timeout`}
        >
          <NumberField
            id={`${id}-timeout`}
            value={draft.callTimeout}
            {...TIMEOUT_S}
            unit="seconds"
            hinted
            issue={form.issues.callTimeout}
            onChange={(v) => form.setField('callTimeout', v)}
          />
        </SettingRow>
        <SettingRow
          label="Developer mode"
          hint={devModeHint(devDir)}
          source={plugins.devMode.source}
          htmlFor={`${id}-dev`}
        >
          <label className="setting-check">
            <input
              id={`${id}-dev`}
              type="checkbox"
              checked={draft.devMode === 'on'}
              // Off can always be saved; on needs the folder from the environment.
              disabled={devDir === null && draft.devMode === 'off'}
              onChange={(e) => form.setField('devMode', e.target.checked ? 'on' : 'off')}
            />
            <span>Load unsigned plugins from the development folder</span>
          </label>
        </SettingRow>
        <FormError message={form.formError} />
        <SaveRow reason={null} disabled={!form.dirty} busy={form.busy} />
      </form>
      <p>
        <GuardedLink href="/plugins" className="setting-link">
          Catalogs are managed on the Plugins page
        </GuardedLink>
      </p>
      <ServerValues>
        {/* A `plugins.limits.finishRunTimeoutMs` row can override the default; no field edits it. */}
        <SettingRow
          label="Finish-step timeout"
          hint="How long a plugin's finish step may run before it is stopped. Not editable here."
          source={plugins.finishRunTimeoutMs.source}
        >
          {seconds(plugins.finishRunTimeoutMs.value)}
        </SettingRow>
        <SettingRow
          label="Isolation"
          hint={ISOLATION_HINT[isolation.mode]}
          source={{
            kind: 'env',
            variable: isolation.variable,
            set: isolation.mode === 'same-user',
          }}
        >
          {ISOLATION_TEXT[isolation.mode]}
        </SettingRow>
      </ServerValues>
    </>
  );
}
