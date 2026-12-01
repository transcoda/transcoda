import { Icon } from '../../components/Icon.tsx';

/**
 * Plugin developer mode: the bundles in the development folder that did not load, each with the
 * reason (it does not start, its SDK range does not fit, or another plugin has its name). Nothing
 * when every bundle loaded or the mode is off.
 */
export function DevFolderNotice({ refused }: { refused: Array<{ file: string; reason: string }> }) {
  if (refused.length === 0) return null;
  return (
    <div className="alert alert-warning dev-folder-notice" role="status">
      <Icon name="alert" size={16} round />
      <div>
        <p>
          {refused.length === 1
            ? 'A development bundle was not loaded:'
            : `${refused.length} development bundles were not loaded:`}
        </p>
        <ul>
          {refused.map((r) => (
            <li key={r.file}>
              <span className="mono">{r.file}</span>
              {` ${r.reason}`}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
