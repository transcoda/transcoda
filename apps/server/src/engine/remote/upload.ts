// Writing a worker's upload to scratch (docs/workers.md, "Upload"): into a part file of its own,
// counted and hashed as it arrives, renamed over `<file>` only when the length and the sha-256
// match what the worker declared and the caller still wants it (its lease is live). Any other end
// removes the part file; nothing outside the job's folder is written.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';

export type ReceiveResult =
  | { ok: true }
  | { ok: false; reason: 'short' | 'long' | 'hash' | 'aborted' | 'stale'; detail: string };

export interface ReceiveOptions {
  /** The part file (default `<dest>.part`): one per lease, so two uploads never share one. */
  part?: string;
  /** Asked just before the rename: false leaves `dest` as it is (the lease ended meanwhile). */
  mayCommit?: () => boolean;
}

/** O_NOFOLLOW: a symlink planted at the part file's name is refused, never followed. */
const WRITE_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);

export async function receiveFile(
  body: ReadableStream<Uint8Array>,
  dest: string,
  length: number,
  sha256: string,
  opts: ReceiveOptions = {},
): Promise<ReceiveResult> {
  const part = opts.part ?? `${dest}.part`;
  const hash = createHash('sha256');
  let received = 0;
  const fh = await open(part, WRITE_FLAGS, 0o600);
  let result: ReceiveResult = { ok: false, reason: 'aborted', detail: 'not read' };
  try {
    const reader = body.getReader();
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (err) {
        result = { ok: false, reason: 'aborted', detail: String(err) };
        break;
      }
      if (chunk.done) {
        if (received < length) {
          result = { ok: false, reason: 'short', detail: `got ${received} of ${length} bytes` };
        } else {
          const got = hash.digest('hex');
          result =
            got === sha256
              ? { ok: true }
              : { ok: false, reason: 'hash', detail: 'the sha-256 does not match' };
        }
        break;
      }
      received += chunk.value.byteLength;
      if (received > length) {
        await reader.cancel().catch(() => {});
        result = { ok: false, reason: 'long', detail: `more than the declared ${length} bytes` };
        break;
      }
      hash.update(chunk.value);
      await fh.write(chunk.value);
    }
  } catch (err) {
    await fh.close().catch(() => {});
    await rm(part, { force: true });
    throw err;
  }
  await fh.close();
  if (result.ok && opts.mayCommit && !opts.mayCommit()) {
    result = { ok: false, reason: 'stale', detail: 'the lease ended during the upload' };
  }
  if (!result.ok) {
    await rm(part, { force: true });
    return result;
  }
  await rename(part, dest);
  return result;
}
