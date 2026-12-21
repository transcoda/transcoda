// The worker protocol (docs/workers.md, "How a worker talks to the server"): the bodies the worker
// routes take and answer, shared by the server (`http/workers/`) and the worker (`worker/`). Every
// field a worker sends is outside data: bounded here and checked again where it is used.
import { z } from 'zod';

/** A lease lives this long after its last heartbeat (or its offer). */
export const LEASE_TTL_MS = 60_000;
/** How often a worker sends a heartbeat while it holds a lease. */
export const HEARTBEAT_MS = 10_000;
/** How long a lease request waits for an offer before it answers "none". */
export const LEASE_POLL_MS = 25_000;

/** At most this many progress samples and stderr lines in one heartbeat. */
export const MAX_EVENTS = 500;
/** A stderr line longer than this is cut (ffmpeg's lines are far shorter). */
export const MAX_LINE = 4096;
/** At most this many encode slots a worker may say it has. */
export const MAX_SLOTS = 64;

const Short = (max: number) => z.string().max(max);

export const HelloBodySchema = z.object({
  /** The worker's Transcoda version; it gets jobs only when it is exactly the server's. */
  appVersion: Short(64),
  ffmpegVersion: Short(128).nullable(),
  /** Its probe, in the server's own shape (`FfmpegCapabilitiesSchema`, checked by the route). */
  capabilities: z.unknown(),
  encodeSlots: z.number().int().min(0).max(MAX_SLOTS),
  /** TRANSCODA_WORKER_NAME, for the server's log only. */
  name: Short(64).nullable(),
});
export type HelloBody = z.infer<typeof HelloBodySchema>;

export const HelloReplySchema = z.object({
  /** False: the worker gets no jobs (`reason` says why: another version, or disabled). */
  accepted: z.boolean(),
  reason: z.string().nullable(),
  serverVersion: z.string(),
});
export type HelloReply = z.infer<typeof HelloReplySchema>;

export const LeaseBodySchema = z.object({ freeSlots: z.number().int().min(0).max(MAX_SLOTS) });

/** A file the encode reads, by its place in the argv (`{input:N}`). */
export const LeaseInputSchema = z.object({
  index: z.number().int().min(0).max(1000),
  size: z.number().int().nonnegative(),
  /** The file's extension without the dot (`mkv`), or '' when it has none: a hint for ffmpeg. */
  ext: z.string().regex(/^[a-z0-9]{0,8}$/),
});

export const LeaseSchema = z.object({
  /** The lease and fencing token: every later call names it. */
  leaseId: z.uuid(),
  jobId: z.string().max(64),
  attempt: z.number().int().nonnegative(),
  expiresAt: z.iso.datetime(),
  /** The encode's argv after the ffmpeg binary, its files as `{input:N}` and `{output}` only. */
  args: z.array(z.string().max(8192)).max(4000),
  inputs: z.array(LeaseInputSchema).max(1000),
  /** The output's extension, for its scratch name. */
  outputExt: z.string().regex(/^[a-z0-9]{0,8}$/),
});
export type Lease = z.infer<typeof LeaseSchema>;

export const LeaseReplySchema = z.object({ lease: LeaseSchema.nullable() });

const ProgressSchema = z.object({
  outTimeSeconds: z.number().nonnegative().nullable(),
  speed: z.number().nullable(),
  fps: z.number().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  frames: z.number().int().nonnegative().optional(),
});

/** What ffmpeg said, in order: a progress sample, or a stderr line. */
export const EncodeEventSchema = z.union([
  z.object({ progress: ProgressSchema }),
  z.object({ line: z.string().max(MAX_LINE) }),
]);
export type EncodeEvent = z.infer<typeof EncodeEventSchema>;

export const HeartbeatBodySchema = z.object({
  phase: z.enum(['download', 'encode', 'upload']),
  /** Whether its ffmpeg is stopped (SIGSTOP) now. */
  paused: z.boolean(),
  events: z.array(EncodeEventSchema).max(MAX_EVENTS),
  /** The bytes of output so far, when it is encoding. */
  outputBytes: z.number().int().nonnegative().nullable(),
  /** ffmpeg ended: the last heartbeat of the encode, with every line before it. */
  exit: z.object({ code: z.number().int().nullable(), signal: Short(32).nullable() }).optional(),
  /** The worker gave the lease up before ffmpeg could run (a transfer that kept failing). */
  failed: Short(500).optional(),
});
export type HeartbeatBody = z.infer<typeof HeartbeatBodySchema>;

export const CommandSchema = z.enum(['continue', 'pause', 'resume', 'cancel']);
export type Command = z.infer<typeof CommandSchema>;

export const HeartbeatReplySchema = z.object({
  command: CommandSchema,
  expiresAt: z.iso.datetime(),
  /** The sha-256 the server read as it sent each input; null until one whole send finished. */
  inputs: z.array(z.object({ index: z.number().int(), sha256: z.string().nullable() })),
});
export type HeartbeatReply = z.infer<typeof HeartbeatReplySchema>;

/** The worker routes, under the host check like every `/api` path. */
export const WORKER_PATHS = {
  hello: '/api/workers/hello',
  lease: '/api/workers/lease',
  input: '/api/workers/leases/:id/inputs/:n',
  heartbeat: '/api/workers/leases/:id/heartbeat',
  output: '/api/workers/leases/:id/output',
} as const;

export const SHA256_HEADER = 'x-content-sha256';

/** A sha-256 in lower-case hex from a header; null for anything else. */
export function parseSha256(value: string | null | undefined): string | null {
  const v = value?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/** A Content-Length: plain decimal digits, a safe integer; null for anything else. */
export function parseContentLength(value: string | null | undefined): number | null {
  const v = value?.trim() ?? '';
  if (!/^\d{1,16}$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

/** The token of an `Authorization: Bearer <token>` header; null for anything else. */
export function parseBearer(value: string | null | undefined): string | null {
  const m = /^Bearer +([\x21-\x7e]{1,512})$/.exec(value?.trim() ?? '');
  return m ? (m[1] as string) : null;
}

/** An input's index from a path segment: plain decimal, no leading zero; null for anything else. */
export function parseInputIndex(value: string | undefined): number | null {
  if (value === undefined || !/^(0|[1-9][0-9]{0,3})$/.test(value)) return null;
  return Number(value);
}
