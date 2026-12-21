// Test support for remote workers: a test app served on a real port (the worker's client uses
// real HTTP), a library with one file, an encode workflow, and a worker with its token.

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type ServerType, serve } from '@hono/node-server';
import type { Capabilities } from '@transcoda/contract';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import type { Exec } from '../../capabilities/ffmpeg.ts';
import { findJob, type JobRow } from '../../db/repos/jobs/jobs.ts';
import { createUser } from '../../db/repos/users.ts';
import { insertWorker } from '../../db/repos/workers.ts';
import { type FsOps, nodeFsOps } from '../../platform/fs-ops.ts';
import { chain, node } from '../../workflows/testing.ts';
import { FakeSpawner } from '../encode/process.ts';
import { packetRows } from '../testing/builders.ts';
import { tempDir } from '../testing/fixtures.ts';

export const TEST_CAPS: Capabilities = {
  available: true,
  path: '/usr/bin/ffmpeg',
  version: '9.0.2',
  encoders: ['aac', 'libx264', 'libx265'],
  hwaccels: [],
  filters: ['pan'],
};

/** The test app's version (createTestApp). */
export const SERVER_VERSION = '9.9.9';

/** The bytes of the library's files. */
export const SOURCE = Buffer.alloc(1000, 7);
/** The file whose job keeps this server's one encode slot busy. */
export const BUSY = 'busy.mkv';

export interface RemoteSetup {
  t: TestApp;
  /** The server's own ffmpeg. */
  local: FakeSpawner;
  base: string;
  root: string;
  transcodeDir: string;
  /** Where an in-process worker keeps its leases. */
  scratch: string;
  /** The served app's origin. */
  url: string;
  workerId: string;
  token: string;
  /**
   * The engine started (once) with this server's one encode slot busy on `busy.mkv` (its local
   * ffmpeg never ends), then a job queued for `a.mkv`: it waits for a worker's slot.
   */
  queued(): Promise<string>;
  /** Queues a job for `name` in the library; its id. */
  queue(name: string): Promise<string>;
  job(id: string): JobRow;
  /** The files at the library's top and their bytes (the recycle folder left out). */
  library(): Promise<Record<string, Buffer>>;
  /** The worker the job's encode ran on (`jobs.worker_id`). */
  workerOf(id: string): string | null;
  /**
   * Serves another app over the same database on the same port, as after a crash: the old one is
   * left as it was (its engine is stopped only at close).
   */
  restart(): Promise<void>;
  /** Stops serving: every call fails as with a server that is down. */
  offline(): Promise<void>;
  close(): Promise<void>;
}

/** Polls `pred` every 5 ms for up to 10 s. */
export async function until(what: string, pred: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function listen(t: TestApp, port = 0): Promise<{ server: ServerType; url: string }> {
  return new Promise((resolve) => {
    const server = serve({ fetch: t.app.fetch, port, hostname: '127.0.0.1' }, (info) => {
      resolve({ server, url: `http://127.0.0.1:${(info as AddressInfo).port}` });
    });
  });
}

function close(server: ServerType): Promise<void> {
  return new Promise((resolve) => {
    if ('closeAllConnections' in server) server.closeAllConnections();
    server.close(() => resolve());
  });
}

export async function remoteSetup(): Promise<RemoteSetup> {
  const base = await tempDir('remote-');
  const root = join(base, 'lib');
  const transcodeDir = join(base, 'transcode');
  const scratch = join(base, 'worker');
  await mkdir(root, { recursive: true });
  await mkdir(scratch, { recursive: true });
  await writeFile(join(root, 'a.mkv'), SOURCE);
  await writeFile(join(root, BUSY), SOURCE);

  // ffprobe: a 60 s hevc+aac mkv (h264 once encoded into the temp dir); other runs are quiet.
  const exec: Exec = async (_file, args) => {
    const output = (args.at(-1) as string).startsWith(transcodeDir);
    if (args.includes('-show_format')) {
      const json = {
        format: { format_name: 'matroska,webm', duration: '60.000000', size: '1000' },
        streams: [
          {
            index: 0,
            codec_type: 'video',
            codec_name: output ? 'h264' : 'hevc',
            disposition: { default: 1 },
          },
          {
            index: 1,
            codec_type: 'audio',
            codec_name: 'aac',
            disposition: { default: 1 },
            tags: { language: 'eng' },
          },
        ],
      };
      return { stdout: JSON.stringify(json), stderr: '' };
    }
    if (args.includes('packet=stream_index,pts_time,duration_time'))
      return { stdout: packetRows('59.96,0.04'), stderr: '' };
    if (args.includes('-read_intervals'))
      return { stdout: packetRows('55.0,1000,K__'), stderr: '' };
    return { stdout: '', stderr: '' };
  };
  const fsOps: FsOps = { ...nodeFsOps, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) };
  const local = new FakeSpawner();
  const make = (db?: TestApp['db']) =>
    createTestApp({
      config: { transcodeDir, configDir: join(base, 'config'), ffmpegPath: 'ffmpeg' },
      capabilities: TEST_CAPS,
      spawner: local,
      fsOps,
      exec,
      workerPollMs: 50,
      ...(db ? { db } : {}),
    });
  let t = make();
  const old: TestApp[] = [];
  let served = await listen(t);

  const at = t.clock.now();
  const admin = createUser(t.db, { username: 'admin', passwordHash: 'h', role: 'admin' }, at);
  const issued = t.deps.tokens.createForWorker(admin.id, 'Attic');
  const workerId = 'w-attic';
  insertWorker(t.db, {
    id: workerId,
    name: 'Attic',
    tokenId: issued.id,
    createdAt: at.toISOString(),
    createdBy: admin.id,
  });

  const { id: wf } = t.deps.workflows.create({ name: 'Encode', kind: 'workflow' }, admin.id);
  t.deps.workflows.save(
    {
      id: wf,
      baseVersion: 1,
      graph: chain(
        'workflow',
        node('in', 'core:input-manual'),
        node('ev', 'core:encode-video', { codec: 'h264', encoder: 'libx264', skipIf: 'never' }),
        node('ro', 'core:replace-original'),
      ),
    },
    admin.id,
  );
  if (t.deps.workflows.activate(wf, 2, admin.id).kind !== 'ok') throw new Error('activate');
  const lib = await t.deps.engine.queue.createLibrary({ name: 'L', path: root });
  if ('kind' in lib) throw new Error('library');

  let blocked = false;
  const setup: RemoteSetup = {
    get t() {
      return t;
    },
    local,
    base,
    root,
    transcodeDir,
    scratch,
    get url() {
      return served.url;
    },
    workerId,
    token: issued.token,
    async queued() {
      if (!blocked) {
        blocked = true;
        await setup.queue(BUSY);
        await t.deps.engine.start();
        await until('the local slot busy', () => local.calls.length === 1);
      }
      return setup.queue('a.mkv');
    },
    async queue(name) {
      const r = await t.deps.engine.queue.queue({
        path: join(root, name),
        workflowId: wf,
        dryRun: false,
        force: false,
        priority: 0,
        createdBy: admin.id,
      });
      if (r.kind !== 'queued') throw new Error('queue');
      return (r.jobs[0] as JobRow).id;
    },
    job: (id) => findJob(t.db, id) as JobRow,
    workerOf: (id) =>
      (
        t.db.prepare('SELECT worker_id FROM jobs WHERE id = ?').get(id) as {
          worker_id: string | null;
        }
      ).worker_id,
    async library() {
      const out: Record<string, Buffer> = {};
      for (const e of await readdir(root, { withFileTypes: true })) {
        if (e.isFile()) out[e.name] = await readFile(join(root, e.name));
      }
      return out;
    },
    async restart() {
      await close(served.server);
      old.push(t);
      t = make(t.db);
      served = await listen(t, Number(new URL(served.url).port));
    },
    async offline() {
      await close(served.server);
    },
    async close() {
      for (const a of [...old, t]) {
        await a.deps.engine.stop();
        a.deps.workers.stop();
      }
      if (served.server.listening) await close(served.server);
      for (const a of [...old, t]) await a.close();
      await rm(base, { recursive: true, force: true });
    },
  };
  return setup;
}
