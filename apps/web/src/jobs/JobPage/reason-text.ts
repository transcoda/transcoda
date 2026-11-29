// The engine's trace reasons trimmed for the job page's steps list.

/**
 * A reason without the node's own title at its start: "video is hevc 180p" under the title "Video
 * is" reads "hevc 180p" (only at a word boundary: "Cover" never eats the start of "covered").
 */
export function withoutTitle(reason: string, title: string): string {
  if (title === '' || !reason.toLowerCase().startsWith(title.toLowerCase())) return reason;
  const rest = reason.slice(title.length);
  if (rest !== '' && !/^[:\s]/.test(rest)) return reason;
  return rest.replace(/^[:\s]+/, '');
}

/**
 * A reason without the "→ yes" / "→ no" tail the engine appends (older traces: pass / else;
 * Render's "→ Done" / "→ Damaged").
 */
export function withoutVerdict(reason: string): string {
  return reason.replace(/\s*(?:→|->)\s*(?:pass|else|yes|no|done|damaged)(?=\)?$)/i, '');
}

const DID: Record<string, string> = { replace: 'replaced', move: 'moved', copy: 'copied' };

/**
 * A write step's reason as a real run that wrote words it on the flow: "replace the original (…)"
 * → "replaced the original (…)", "move the result to /out" → "moved the result to /out". The
 * steps list says the same in the past tense; a dry run says "would …" (`wouldText`).
 */
export function didText(reason: string): string {
  const m = /^(replace|move|copy) /.exec(reason);
  return m?.[1] ? `${DID[m[1]]}${reason.slice(m[1].length)}` : reason;
}
