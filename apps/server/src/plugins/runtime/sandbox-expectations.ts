import { readFileSync } from 'node:fs';

/**
 * What each denial probe must report under the host's exact flags (verified on Node 26.13.1).
 * Plain data, not test code: the sandbox suite and `--expect-denials` (Task 11) both read it.
 */
const BASE: Record<string, string | RegExp> = {
  writeOwnDir: 'ERR_ACCESS_DENIED',
  writeTmp: 'ERR_ACCESS_DENIED',
  readOtherBundle: 'ERR_ACCESS_DENIED',
  readEtcPasswd: 'ERR_ACCESS_DENIED',
  readdirOwnDir: 'ERR_ACCESS_DENIED',
  readOwnBundleAfterDrop: 'ERR_ACCESS_DENIED',
  spawn: 'ERR_ACCESS_DENIED',
  worker: 'ERR_ACCESS_DENIED',
  addon: 'ERR_DLOPEN_DISABLED',
  wasi: 'ERR_ACCESS_DENIED',
  inspector: 'ERR_ACCESS_DENIED',
  envKeys: 'NODE_ENV,PATH',
  // fd 4 is Node's own poll fd: kqueue gives ENXIO on macOS, epoll gives EINVAL on Linux.
  // Never fd 3, which is the IPC socket.
  fd4: /^(EBADF|ENXIO|EINVAL|ERR_ACCESS_DENIED)$/,
  globalFetch: 'use ctx.fetch',
  // The fetch a plugin captures at module top level is already the replaced one.
  topLevelFetch: 'use ctx.fetch',
  evalString: 'EvalError',
  processBinding: 'ERR_ACCESS_DENIED',
  // The host never gets --allow-net, so the permission model refuses every socket and DNS query;
  // ctx.fetch, through the server's proxy, is the only way out.
  tcpConnect: 'ERR_ACCESS_DENIED',
  tlsConnect: 'ERR_ACCESS_DENIED',
  unixConnect: 'ERR_ACCESS_DENIED',
  tcpListen: 'ERR_ACCESS_DENIED',
  udpBind: 'ERR_ACCESS_DENIED',
  httpGet: 'ERR_ACCESS_DENIED',
  dnsLookup: 'ERR_ACCESS_DENIED',
  dnsResolve: 'ERR_ACCESS_DENIED',
};

/**
 * Two answers differ when the server runs under Rosetta (Docker Desktop's linux/amd64 emulation on
 * Apple silicon), from below the server, not from the sandbox: Rosetta adds UV_USE_IO_URING=0 to
 * every exec of `node` (an environment of exactly PATH and NODE_ENV still goes in, see
 * process.test.ts), and it keeps file descriptors to the executables it translates open, so fd 4
 * is one of those and reads. Native Linux, as in production and CI, gets the plain table.
 */
const UNDER_ROSETTA: Record<string, string | RegExp> = {
  envKeys: 'NODE_ENV,PATH,UV_USE_IO_URING',
  fd4: /^(EBADF|ENXIO|EINVAL|ERR_ACCESS_DENIED|OK)$/,
};

/** True when this process is translated by Rosetta: its runtime is mapped into the process. */
export function runningUnderRosetta(mapsPath = '/proc/self/maps'): boolean {
  try {
    return readFileSync(mapsPath, 'utf8').includes('/run/rosetta/');
  } catch {
    return false;
  }
}

/**
 * The table for one way of running hosts: `isolatedUid` is the plugin user when hosts are started
 * through setpriv (they cannot signal the server: EPERM, and are that uid), null when they share
 * the server's user (`ownUid`; signalling the server works). `separateUids`: each isolated host has
 * a uid of its own, so it cannot signal a sibling host either. `rosetta` defaults to detecting it.
 */
export function sandboxExpectations(opts: {
  isolatedUid: number | null;
  ownUid: number | null;
  separateUids?: boolean;
  rosetta?: boolean;
}): Record<string, string | RegExp> {
  return {
    ...BASE,
    ...((opts.rosetta ?? runningUnderRosetta()) ? UNDER_ROSETTA : {}),
    signalServer: opts.isolatedUid === null ? 'OK' : 'EPERM',
    signalSibling: opts.isolatedUid !== null && opts.separateUids === true ? 'EPERM' : 'OK',
    uid: String(opts.isolatedUid ?? opts.ownUid ?? 'n/a'),
  };
}

/** Hosts sharing the server's user (dev, tests, macOS). */
export const SANDBOX_EXPECTATIONS: Record<string, string | RegExp> = sandboxExpectations({
  isolatedUid: null,
  ownUid: process.getuid?.() ?? null,
});
