import { z } from 'zod';

/**
 * A worker's state, derived when it is read: `disabled` by an admin; `new` before its first call;
 * `needs-update` when it runs another version than the server (it gets no jobs); `online` when it
 * called within the last minute; else `offline`.
 */
export const WorkerStateSchema = z.enum(['new', 'online', 'offline', 'needs-update', 'disabled']);
export type WorkerState = z.infer<typeof WorkerStateSchema>;

/** A remote worker as Settings → Workers lists it. Nothing here is a secret. */
export const WorkerSchema = z.object({
  id: z.string(),
  name: z.string(),
  state: WorkerStateSchema,
  /** The version and ffmpeg it reported at its last hello; null before one. */
  appVersion: z.string().nullable(),
  ffmpegVersion: z.string().nullable(),
  /** Its GPUs' labels, as "Encoded on" names them. */
  gpus: z.array(z.string()),
  /** The encode slots it offers; null before its first hello. */
  encodeSlots: z.number().int().nonnegative().nullable(),
  /** The admin's limit on its slots; null: what it offers. */
  maxSlots: z.number().int().nonnegative().nullable(),
  /** Whether it takes encodes on the CPU as well as on its GPUs. */
  cpuEncodes: z.boolean(),
  lastSeenAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** The jobs it is encoding now. */
  currentJobs: z.number().int().nonnegative(),
});
export type Worker = z.infer<typeof WorkerSchema>;

export const WorkersListOutputSchema = z.object({
  workers: z.array(WorkerSchema),
  /** This server's version: a worker must run exactly this one. */
  serverVersion: z.string(),
});
export type WorkersListOutput = z.infer<typeof WorkersListOutputSchema>;

/** A worker's name: what the admin calls it, unique. Letters, digits, spaces, dots, dashes, underscores. */
export const WorkerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/,
    'Use letters, digits, spaces, dots, dashes or underscores',
  );

export const WorkerAddInputSchema = z.object({ name: WorkerNameSchema });

/** A worker just added, with its token: shown this once, the server keeps only its hash. */
export const WorkerAddedSchema = z.object({ worker: WorkerSchema, token: z.string() });
export type WorkerAdded = z.infer<typeof WorkerAddedSchema>;

export const WorkerIdInputSchema = z.object({ id: z.string() });

export const WorkerSetEnabledInputSchema = z.object({ id: z.string(), enabled: z.boolean() });
