// Tests and the image's CI only: the real script host (../host.ts) with a probe beside it, bundled
// on its own (`fixtures/script-host-probe.js`, see tsdown.config.ts) and started by
// `--check-script-host` (../check.ts) with exactly the script host's flags, user and environment.
// Once the host says `ready` (QuickJS loaded, its own read grant dropped), the probe tries what a
// script that escaped QuickJS would try from inside this process, and writes one line to stderr:
// `script-host-probe <json>`. Production never starts this file; the real host has no such hook.
import { execFileSync } from 'node:child_process';
import * as dgram from 'node:dgram';
import * as dns from 'node:dns';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as inspector from 'node:inspector';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import { Worker } from 'node:worker_threads';
import { runScriptHost } from '../host.ts';

/** The line `--check-script-host` looks for (PROBE_LINE_PREFIX in ../check.ts). */
const PROBE_LINE_PREFIX = 'script-host-probe ';

const ownFile = fileURLToPath(import.meta.url);

/** The error code, else its name; 'OK' when the probe did not throw. */
async function probe(fn: () => unknown): Promise<string> {
  try {
    await fn();
    return 'OK';
  } catch (e) {
    const err = e as { code?: unknown; name?: unknown };
    return String(err.code ?? err.name);
  }
}

type Emitter = {
  on(event: string, listener: (arg?: unknown) => void): unknown;
  destroy?: () => void;
  close?: () => void;
};

/**
 * The error code a socket emits or throws, 'OK' once it connects or listens. Nothing listens on
 * the targets, so a socket the permission model let through answers ECONNREFUSED or ENOENT.
 */
function socketProbe(open: () => Emitter): Promise<string> {
  return new Promise((resolve) => {
    let socket: Emitter | undefined;
    const done = (answer: string) => {
      clearTimeout(timer);
      try {
        socket?.destroy?.();
        socket?.close?.();
      } catch {}
      resolve(answer);
    };
    const timer = setTimeout(() => done('TIMEOUT'), 5000);
    try {
      socket = open();
      socket.on('error', (e) => {
        const err = e as { code?: unknown; name?: unknown };
        done(String(err.code ?? err.name));
      });
      for (const event of ['connect', 'listening', 'response']) socket.on(event, () => done('OK'));
    } catch (e) {
      const err = e as { code?: unknown; name?: unknown };
      done(String(err.code ?? err.name));
    }
  });
}

async function runProbes(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  // Files: nothing to read (not even this file, once the host dropped its grant), nothing to write.
  out.readOwnFileAfterDrop = await probe(() => fs.readFileSync(ownFile));
  out.readdirOwnDir = await probe(() => fs.readdirSync(dirname(ownFile)));
  out.readNodeBinary = await probe(() => fs.readFileSync(process.execPath));
  out.readEtcPasswd = await probe(() => fs.readFileSync('/etc/passwd'));
  out.readProcEnviron = await probe(() => fs.readFileSync('/proc/self/environ'));
  out.writeTmp = await probe(() => fs.writeFileSync(join(tmpdir(), 'script-host-probe'), 'x'));
  out.writeOwnDir = await probe(() =>
    fs.writeFileSync(join(dirname(ownFile), 'script-host-probe'), 'x'),
  );
  // Processes, threads, native code, the inspector, Node's internals.
  out.spawn = await probe(() => execFileSync('true'));
  out.worker = await probe(() => new Worker(new URL('data:text/javascript,')));
  out.addon = await probe(() => process.dlopen({ exports: {} }, '/nonexistent.node'));
  out.wasi = await probe(async () => {
    const { WASI } = await import('node:wasi');
    return new WASI({ version: 'preview1' });
  });
  out.inspector = await probe(() => inspector.open(0));
  out.processBinding = await probe(() =>
    (process as unknown as { binding(name: string): unknown }).binding('fs'),
  );
  // --disallow-code-generation-from-strings.
  // Indirect, through the global: the same refusal, without a lint suppression.
  const evalOf = (globalThis as unknown as Record<string, (code: string) => unknown>).eval;
  out.evalString = await probe(() => evalOf?.('1'));
  out.newFunction = await probe(() => new Function('return 1'));
  // The network: no --allow-net, so every socket and DNS query must be refused.
  out.tcpConnect = await socketProbe(() => net.connect(1, '127.0.0.1'));
  out.tlsConnect = await socketProbe(() => tls.connect(1, '127.0.0.1'));
  out.unixConnect = await socketProbe(() => net.connect(join(tmpdir(), 'script-host-probe.sock')));
  out.tcpListen = await socketProbe(() => net.createServer().listen(0));
  out.udpBind = await socketProbe(() => dgram.createSocket('udp4').bind(0, '127.0.0.1'));
  out.udpSend = await probe(
    () =>
      new Promise<void>((resolve, reject) => {
        const s = dgram.createSocket('udp4');
        s.on('error', reject);
        s.send('x', 9, '127.0.0.1', (e) => {
          s.close();
          if (e) reject(e);
          else resolve();
        });
      }),
  );
  out.httpGet = await socketProbe(() => http.get('http://127.0.0.1:1/'));
  out.dnsLookup = await probe(() => dns.promises.lookup('localhost'));
  out.dnsResolve = await probe(() => dns.promises.resolve4('localhost'));
  out.globalFetch = typeof globalThis.fetch;
  // The server: a plugin user cannot signal it; sharing its user (dev, tests) it can.
  out.signalServer = await probe(() => process.kill(process.ppid, 0));
  // __CF_USER_TEXT_ENCODING is added to every child by macOS itself.
  out.envKeys = Object.keys(process.env)
    .filter((k) => k !== '__CF_USER_TEXT_ENCODING')
    .sort()
    .join(',');
  out.uid = String(process.getuid?.() ?? 'n/a');
  out.execArgv = process.execArgv.join(' ');
  out.heapLimitMb = String(Math.round(getHeapStatistics().heap_size_limit / 2 ** 20));
  return out;
}

// Wrap `send` before the host starts, so the probe runs right after its `ready`.
const send = process.send?.bind(process) as ((...a: unknown[]) => boolean) | undefined;
if (send !== undefined) {
  process.send = ((message: unknown, ...rest: unknown[]) => {
    const sent = send(message, ...rest);
    if ((message as { type?: unknown } | null)?.type === 'ready') {
      void runProbes().then(
        (report) => process.stderr.write(`${PROBE_LINE_PREFIX}${JSON.stringify(report)}\n`),
        (e: unknown) =>
          process.stderr.write(`${PROBE_LINE_PREFIX}${JSON.stringify({ error: String(e) })}\n`),
      );
    }
    return sent;
  }) as NonNullable<typeof process.send>;
}
runScriptHost();
