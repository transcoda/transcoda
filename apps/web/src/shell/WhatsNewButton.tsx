// The top bar's "What's new" entry: shown after an update, until the person has looked. It opens
// the notes of every release since the one they last saw; closing them marks them seen (on the
// server, so other browsers drop the entry too). Settings → About opens the same notes again.
import { useState } from 'react';
import { Icon } from '../components/Icon.tsx';
import { useWhatsNew } from '../hooks/use-whats-new.ts';
import { WhatsNewDialog } from '../settings/WhatsNewDialog.tsx';

/** The page's main region (Shell's MAIN_CONTENT_ID; not imported, Shell imports this file). */
const MAIN_CONTENT_ID = 'main-content';

export function WhatsNewButton({ phone }: { phone: boolean }) {
  const { status, markSeen } = useWhatsNew();
  const [open, setOpen] = useState(false);
  if (!status || status.unseen === 0) return null;
  const newest = status.releases[0]?.version;
  if (newest === undefined) return null;
  const label = `What's new in ${newest}`;

  function close() {
    setOpen(false);
    markSeen();
  }

  return (
    <>
      <button
        type="button"
        className={phone ? 'whats-new-button is-phone' : 'whats-new-button'}
        aria-label={phone ? label : undefined}
        title={phone ? label : undefined}
        onClick={() => setOpen(true)}
      >
        <Icon name="sparkles" size={16} />
        {phone ? null : <span>{label}</span>}
      </button>
      <WhatsNewDialog
        open={open}
        status={status}
        onlyUnseen
        onClose={close}
        // The entry goes with the dialog; focus lands on the page instead.
        returnFocusTo={document.getElementById(MAIN_CONTENT_ID)}
      />
    </>
  );
}
