// The messages between the server and the script host (docs/dev/scripts.md). One JSON object per
// line on fd 3, framed by the server like the plugin host's channel (plugins/runtime/channel.ts).
import { SCRIPT_FAILURE_KINDS, type ScriptRunResult } from '@transcoda/shared';
import { z } from 'zod';

export const SCRIPT_PROTOCOL_VERSION = 1;

/** The limits of one run, sent with it (the script host keeps no settings of its own). */
export interface ScriptRunLimits {
  cpuMs: number;
  memoryMb: number;
  stackKb: number;
  maxLogLines: number;
  maxLogLineChars: number;
  maxReasonChars: number;
  maxResultBytes: number;
}

/** Server → host: run one script. `facts` and `params` are JSON text, parsed inside the sandbox. */
export interface ScriptRunMessage {
  v: typeof SCRIPT_PROTOCOL_VERSION;
  id: string;
  type: 'run';
  script: string;
  facts: string;
  params: string;
  limits: ScriptRunLimits;
}

const LogSchema = z.array(z.string().max(2_000)).max(100);

export const ScriptRunResultSchema: z.ZodType<ScriptRunResult> = z.union([
  z.object({
    ok: z.literal(true),
    output: z.string().max(64),
    reason: z.string().max(2_000).nullable(),
    log: LogSchema,
    ms: z.number().min(0),
  }),
  z.object({
    ok: z.literal(false),
    kind: z.enum(SCRIPT_FAILURE_KINDS),
    error: z.string().max(2_000),
    log: LogSchema,
    ms: z.number().min(0),
  }),
]);

/** Host → server. `recycle`: the host asks to be replaced after this answer (its engine failed). */
export const ScriptHostMessageSchema = z.discriminatedUnion('type', [
  z.object({
    v: z.literal(SCRIPT_PROTOCOL_VERSION),
    id: z.literal('host'),
    type: z.literal('ready'),
  }),
  z.object({
    v: z.literal(SCRIPT_PROTOCOL_VERSION),
    id: z.string().min(1).max(64),
    type: z.literal('result'),
    result: ScriptRunResultSchema,
    recycle: z.boolean().optional(),
  }),
]);

export type ScriptHostMessage = z.infer<typeof ScriptHostMessageSchema>;

export const ScriptRunMessageSchema = z.object({
  v: z.literal(SCRIPT_PROTOCOL_VERSION),
  id: z.string().min(1).max(64),
  type: z.literal('run'),
  script: z.string(),
  facts: z.string(),
  params: z.string(),
  limits: z.object({
    cpuMs: z.number().int().positive(),
    memoryMb: z.number().int().positive(),
    stackKb: z.number().int().positive(),
    maxLogLines: z.number().int().min(0),
    maxLogLineChars: z.number().int().positive(),
    maxReasonChars: z.number().int().positive(),
    maxResultBytes: z.number().int().positive(),
  }),
}) satisfies z.ZodType<ScriptRunMessage>;
