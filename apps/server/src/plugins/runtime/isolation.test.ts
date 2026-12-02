import { describe, expect, it } from 'vitest';
import {
  assertIsolationUsable,
  capsFromStatus,
  HostUids,
  IsolationError,
  isolationViolation,
  type ProcFs,
  processIdentity,
  RELEASE_CHECKS,
  REQUIRED_CAPS,
  uidInUse,
} from './isolation.ts';

const iso = {
  uid: 65001,
  gid: 65001,
  runDir: '/run/transcoda/plugins',
  setprivPath: '/usr/bin/setpriv',
};

const STATUS = [
  'Name:\tnode',
  'Uid:\t65001\t65001\t65001\t65001',
  'Gid:\t65002\t65002\t65002\t65002',
  'CapInh:\t0000000000000000',
  'CapPrm:\t00000000000000e0',
  'CapEff:\t00000000000000e0',
  'CapBnd:\t00000000000000e0',
  'CapAmb:\t0000000000000000',
  'NoNewPrivs:\t1',
  '',
].join('\n');

type Fs = NonNullable<Parameters<typeof assertIsolationUsable>[1]>;

function fakeFs(over: {
  status?: string;
  setpriv?: boolean;
  missing?: string;
  runDir?: 'ok' | 'missing' | 'file' | 'readonly';
}): Fs {
  const o = { status: STATUS, setpriv: true, missing: '', runDir: 'ok', ...over };
  const enoent = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
  return {
    readFile: async () => o.status,
    access: async (path: string) => {
      if (path === iso.setprivPath) {
        if (!o.setpriv) throw enoent;
        return;
      }
      if (path === '/usr/bin/nice' || path === '/usr/bin/choom') {
        if (o.missing === path) throw enoent;
        return;
      }
      if (o.runDir === 'missing') throw enoent;
      if (o.runDir === 'readonly') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    },
    stat: async () => {
      if (o.runDir === 'missing') throw enoent;
      return { isDirectory: () => o.runDir !== 'file' };
    },
  } as unknown as Fs;
}

describe('capsFromStatus', () => {
  it('reads one capability field as a bigint', () => {
    expect(capsFromStatus(STATUS, 'CapEff')).toBe(0xe0n);
    expect(capsFromStatus(STATUS, 'CapAmb')).toBe(0n);
    expect(capsFromStatus('', 'CapPrm')).toBe(0n);
    expect(REQUIRED_CAPS).toBe(0xe0n);
  });
});

describe('assertIsolationUsable', () => {
  it('passes with the capabilities, setpriv and a writable run dir', async () => {
    await expect(assertIsolationUsable(iso, fakeFs({}))).resolves.toBeUndefined();
  });

  it('names the missing capabilities', async () => {
    const status = STATUS.replace('CapEff:\t00000000000000e0', 'CapEff:\t0000000000000060');
    const err = await assertIsolationUsable(iso, fakeFs({ status })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IsolationError);
    expect((err as Error).message).toBe(
      "plugin isolation needs CAP_SETUID, CAP_SETGID and CAP_KILL; start the container as root with the compose file's cap_add list",
    );
  });

  it('names a missing setpriv', async () => {
    await expect(assertIsolationUsable(iso, fakeFs({ setpriv: false }))).rejects.toThrow(
      'plugin isolation: setpriv not found at /usr/bin/setpriv',
    );
  });

  it.each([
    ['nice', '/usr/bin/nice'],
    ['choom', '/usr/bin/choom'],
  ])('names a missing %s', async (name, path) => {
    await expect(assertIsolationUsable(iso, fakeFs({ missing: path }))).rejects.toThrow(
      `plugin isolation: ${name} not found at ${path}`,
    );
  });

  it.each(['missing', 'file', 'readonly'] as const)(
    'names an unusable run dir (%s)',
    async (runDir) => {
      await expect(assertIsolationUsable(iso, fakeFs({ runDir }))).rejects.toThrow(
        'plugin isolation: /run/transcoda/plugins is not a writable directory (mount a tmpfs at /run/transcoda)',
      );
    },
  );
});

// A command with spaces and a ')' of its own: fields are counted after the last ')'.
const STAT =
  '123 (node (x) y) S 1 123 123 0 -1 4194560 100 0 0 0 5 1 0 0 30 10 7 0 2000 1000000 5000 18446744073709551615\n';

function procFiles(over: Record<string, string> = {}) {
  const files: Record<string, string> = {
    '/proc/123/status': STATUS,
    '/proc/123/stat': STAT,
    '/proc/123/oom_score_adj': '1000\n',
    ...over,
  };
  return async (path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error(`ENOENT: ${path}`);
    return text;
  };
}

describe('processIdentity', () => {
  it('parses status, stat and oom_score_adj into ids, capability strings, niceness and OOM score', async () => {
    expect(await processIdentity(123, { platform: 'linux', readFile: procFiles() })).toEqual({
      uid: 65001,
      gid: 65002,
      capEff: '00000000000000e0',
      capPrm: '00000000000000e0',
      capAmb: '0000000000000000',
      noNewPrivs: 1,
      nice: 10,
      oomScoreAdj: 1000,
    });
  });

  it('reads a negative niceness and OOM score', async () => {
    const stat = STAT.replace(' 30 10 7 ', ' 15 -5 7 ');
    const id = await processIdentity(123, {
      platform: 'linux',
      readFile: procFiles({ '/proc/123/stat': stat, '/proc/123/oom_score_adj': '-17\n' }),
    });
    expect(id).toMatchObject({ nice: -5, oomScoreAdj: -17 });
  });

  it.each(['/proc/123/stat', '/proc/123/oom_score_adj'])(
    'is null when %s is unreadable or garbled',
    async (path) => {
      const missing = procFiles();
      const readFile = async (p: string) => {
        if (p === path) throw new Error('ENOENT');
        return missing(p);
      };
      expect(await processIdentity(123, { platform: 'linux', readFile })).toBeNull();
      expect(
        await processIdentity(123, { platform: 'linux', readFile: procFiles({ [path]: 'x' }) }),
      ).toBeNull();
    },
  );

  it('is null off Linux, for an unknown pid and for no pid', async () => {
    expect(
      await processIdentity(1, { platform: 'darwin', readFile: async () => STATUS }),
    ).toBeNull();
    expect(
      await processIdentity(1, {
        platform: 'linux',
        readFile: async () => {
          throw new Error('ENOENT');
        },
      }),
    ).toBeNull();
    expect(
      await processIdentity(undefined, { platform: 'linux', readFile: async () => STATUS }),
    ).toBeNull();
  });
});

describe('isolationViolation', () => {
  const good = {
    uid: 65001,
    gid: 65001,
    capEff: '0000000000000000',
    capPrm: '0000000000000000',
    capAmb: '0000000000000000',
    noNewPrivs: 1,
    nice: 10,
    oomScoreAdj: 1000,
  };
  it('is null for the expected identity and names the first wrong field otherwise', () => {
    expect(isolationViolation(good, iso)).toBeNull();
    expect(isolationViolation({ ...good, uid: 0, gid: 5 }, iso)).toBe('uid expected 65001, got 0');
    expect(isolationViolation({ ...good, capAmb: '00000000000000e0' }, iso)).toBe(
      'capAmb expected 0000000000000000, got 00000000000000e0',
    );
    expect(isolationViolation({ ...good, capEff: '' }, iso)).toBe(
      'capEff expected 0000000000000000, got ',
    );
    expect(isolationViolation({ ...good, noNewPrivs: 0 }, iso)).toBe(
      'noNewPrivs expected 1, got 0',
    );
    expect(isolationViolation(null, iso)).toBe('identity expected readable, got unreadable');
  });
  it('wants a niceness of at least 10 and the highest OOM score', () => {
    expect(isolationViolation({ ...good, nice: 0 }, iso)).toBe('nice expected at least 10, got 0');
    expect(isolationViolation({ ...good, nice: 9 }, iso)).toBe('nice expected at least 10, got 9');
    // A server started niced gives its hosts more than 10.
    expect(isolationViolation({ ...good, nice: 15 }, iso)).toBeNull();
    expect(isolationViolation({ ...good, oomScoreAdj: 0 }, iso)).toBe(
      'oomScoreAdj expected 1000, got 0',
    );
  });
  it('compares capability masks by value, not spelling', () => {
    expect(isolationViolation({ ...good, capEff: '0' }, iso)).toBeNull();
    expect(isolationViolation({ ...good, capEff: '000000000000000000' }, iso)).toBeNull();
  });
});

describe('uidInUse', () => {
  const uidLine = (real: number, eff = real, saved = real, fs = real) =>
    `Name:\tnode\nUid:\t${real}\t${eff}\t${saved}\t${fs}\nGid:\t0\t0\t0\t0\n`;
  const err = (code: string) => Object.assign(new Error(code), { code });

  function procOf(statuses: Record<string, string | Error>, dirFails = false): ProcFs {
    return {
      readdir: async () => {
        if (dirFails) throw err('EACCES');
        return ['self', 'sys', ...Object.keys(statuses)];
      },
      readFile: async (path) => {
        const pid = /^\/proc\/(\d+)\/status$/.exec(path)?.[1] ?? '';
        const s = statuses[pid];
        if (s === undefined) throw err('ENOENT');
        if (s instanceof Error) throw s;
        return s;
      },
    };
  }

  it('is false when no process has the uid in any of its four uid fields', async () => {
    expect(await uidInUse(65002, procOf({ 1: uidLine(0), 40: uidLine(65001) }))).toBe(false);
  });

  it.each([
    ['real', uidLine(65002, 0, 0, 0)],
    ['effective', uidLine(0, 65002, 0, 0)],
    ['saved', uidLine(0, 0, 65002, 0)],
    ['filesystem', uidLine(0, 0, 0, 65002)],
  ])('is true when a process has it as its %s uid', async (_field, status) => {
    expect(await uidInUse(65002, procOf({ 1: uidLine(0), 77: status }))).toBe(true);
  });

  it('skips a process that ended during the scan', async () => {
    expect(await uidInUse(65002, procOf({ 1: uidLine(0), 9: err('ESRCH') }))).toBe(false);
  });

  it('fails closed: an unreadable /proc, status or Uid line counts as in use', async () => {
    expect(await uidInUse(65002, procOf({}, true))).toBe(true);
    expect(await uidInUse(65002, procOf({ 9: err('EACCES') }))).toBe(true);
    expect(await uidInUse(65002, procOf({ 9: 'Name:\tnode\n' }))).toBe(true);
  });

  it.runIf(process.platform === 'linux')('reads the real /proc on Linux', async () => {
    expect(await uidInUse(process.getuid?.() ?? -1)).toBe(true);
    expect(await uidInUse(2_000_000_123)).toBe(false);
  });
});

describe('HostUids', () => {
  const range = { ...iso, uidCount: 2 };
  const noWait = async () => {};

  it('hands a released uid out again once nothing runs under it', async () => {
    const uids = new HostUids(range, { inUse: async () => false, wait: noWait });
    expect([uids.take()?.uid, uids.take()?.uid, uids.take()]).toEqual([65001, 65002, null]);
    await uids.release(65001);
    expect(uids.take()?.uid).toBe(65001);
  });

  it('waits for the last process under a uid before handing it out again', async () => {
    let checks = 0;
    const uids = new HostUids(range, {
      inUse: async () => {
        checks += 1;
        return checks < 3;
      },
      wait: noWait,
    });
    uids.take();
    const released = uids.release(65001);
    expect(uids.take()?.uid).toBe(65002);
    expect(uids.take()).toBeNull();
    await released;
    expect(checks).toBe(3);
    expect(uids.take()?.uid).toBe(65001);
  });

  it('keeps a uid out of the range for good when a process stays under it, and says so once', async () => {
    const held: number[] = [];
    let checks = 0;
    const uids = new HostUids(range, {
      inUse: async (uid) => {
        checks += 1;
        if (uid === 65001) return true;
        throw new Error('unreadable');
      },
      wait: noWait,
      onHeld: (uid) => held.push(uid),
    });
    uids.take();
    uids.take();
    await uids.release(65001);
    await uids.release(65001);
    expect(checks).toBe(RELEASE_CHECKS);
    // A check that throws counts as in use.
    await uids.release(65002);
    expect(held).toEqual([65001, 65002]);
    expect(uids.heldUids).toEqual([65001, 65002]);
    expect(uids.take()).toBeNull();
  });

  it('with one uid every host shares it and release checks nothing', async () => {
    let checks = 0;
    const uids = new HostUids(iso, {
      inUse: async () => {
        checks += 1;
        return true;
      },
    });
    expect([uids.take()?.uid, uids.take()?.uid]).toEqual([65001, 65001]);
    await uids.release(65001);
    expect(checks).toBe(0);
  });
});
