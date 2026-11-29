import type { Library } from '@transcoda/contract';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { useToast } from '../../components/Toast.tsx';
import { useAsync } from '../../hooks/use-async.ts';
import { LibraryDialog } from '../../libraries/LibraryDialog.tsx';

/** New library, opened here with `path` filled in; the list is read only for its clock and roots. */
function NewLibraryDialog({
  path,
  onClose,
  onSaved,
}: {
  path: string;
  onClose(): void;
  onSaved(saved: Library): void;
}) {
  const libraries = useAsync(() => api.libraries.list(), []);
  return (
    <LibraryDialog
      open
      library={null}
      initialPath={path}
      existingRoots={(libraries.data?.libraries ?? []).map((l) => l.path)}
      clock={libraries.data?.clock ?? null}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

/**
 * The next step after a check found `path` outside every library: "Create a library for <path>",
 * which opens New library on this page with the path filled in, so the form being edited stays as
 * it is. Only a signed-in admin sees the Plugins page, as with New library.
 */
export function CreateLibraryButton({
  path,
  onCreated,
}: {
  path: string;
  /** A library was created: the caller checks again. */
  onCreated?(library: Library): void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn btn-secondary btn-sm plugin-create-library"
        onClick={() => setOpen(true)}
      >
        <Icon name="plus" size={16} />
        <span>
          Create a library for <span className="mono">{path}</span>
        </span>
      </button>
      {/* Into the body: the button sits inside the plugin's settings form, and a form inside a
          form is invalid HTML (Chrome then submits the dialog's form natively, reloading the page). */}
      {open
        ? createPortal(
            <NewLibraryDialog
              path={path}
              onClose={() => setOpen(false)}
              onSaved={(saved) => {
                setOpen(false);
                toast.success(`Library ${saved.name} created`);
                onCreated?.(saved);
              }}
            />,
            document.body,
          )
        : null}
    </>
  );
}
