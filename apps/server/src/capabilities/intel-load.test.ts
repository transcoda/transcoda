import { describe, expect, it } from 'vitest';
import { IntelLoadReader, type ProcFs, parseDrmFdinfo, processNameOf } from './intel-load.ts';

const fdinfo = (client: string, videoNs: number, capacity = 2, pdev = '0000:07:00.0') =>
  `drm-driver:\ti915\ndrm-pdev:\t${pdev}\ndrm-client-id:\t${client}\n` +
  `drm-engine-render:\t0 ns\ndrm-engine-video:\t${videoNs} ns\ndrm-engine-capacity-video:\t${capacity}\n`;

describe('parseDrmFdinfo', () => {
  it('reads the PCI address, client and video engine', () => {
    expect(parseDrmFdinfo(fdinfo('42', 1_000_000_000))).toEqual({
      pdev: '0000:07:00.0',
      clientId: '42',
      videoNs: 1_000_000_000,
      videoCapacity: 2,
    });
  });

  it('defaults the capacity to 1 and returns null without a video engine line', () => {
    const noCap = 'drm-pdev:\t0000:07:00.0\ndrm-client-id:\t1\ndrm-engine-video:\t5 ns\n';
    expect(parseDrmFdinfo(noCap)?.videoCapacity).toBe(1);
    expect(parseDrmFdinfo('drm-pdev:\t0000:07:00.0\ndrm-client-id:\t1\n')).toBeNull();
  });
});

/** `/proc/<pid>/comm` reads as ffmpeg; every other file comes from `read`. */
const asFfmpeg =
  (read: (p: string) => string) =>
  (p: string): string =>
    p.endsWith('/comm') ? 'ffmpeg\n' : read(p);

/** A fake /proc: `fds` maps `pid/fd` to its link and fdinfo text; `comms` names a pid's process (default ffmpeg). */
function fakeProc(
  fds: Record<string, { link: string; info: string }>,
  comms: Record<string, string> = {},
): ProcFs {
  const gone = () => {
    throw new Error('EACCES');
  };
  return {
    readdir: (p) => {
      if (p === '/proc')
        return [...new Set(Object.keys(fds).map((k) => k.split('/')[0] as string)), 'self', '999'];
      const m = /^\/proc\/(\d+)\/fd$/.exec(p);
      if (!m) return gone();
      return Object.keys(fds)
        .filter((k) => k.startsWith(`${m[1]}/`))
        .map((k) => k.split('/')[1] as string);
    },
    readlink: (p) => fds[p.replace('/proc/', '').replace('/fd/', '/')]?.link ?? gone(),
    readFile: (p) => {
      const comm = /^\/proc\/(\d+)\/comm$/.exec(p);
      if (comm) return `${comms[comm[1] as string] ?? 'ffmpeg'}\n`;
      return fds[p.replace('/proc/', '').replace('/fdinfo/', '/')]?.info ?? gone();
    },
  };
}

describe('IntelLoadReader', () => {
  const pci = '0000:07:00.0';
  const render = '/dev/dri/renderD128';

  it('turns the busy-time change of a client into a percentage of the video engines', () => {
    let t = 0;
    let ns = 1e9;
    const proc = (): ProcFs => fakeProc({ '10/3': { link: render, info: fdinfo('42', ns) } });
    const reader = new IntelLoadReader({
      proc: { ...proc(), readFile: (p) => proc().readFile(p) },
      now: () => t,
    });
    expect(reader.sample([pci]).get(pci)).toBe(0);
    t = 5000;
    ns = 6e9;
    expect(reader.sample([pci]).get(pci)).toBe(50);
  });

  it('counts two fds of the same client once', () => {
    let t = 0;
    let ns = 0;
    const reader = new IntelLoadReader({
      proc: {
        readdir: (p) => (p === '/proc' ? ['10'] : ['3', '4']),
        readlink: () => render,
        readFile: asFfmpeg(() => fdinfo('42', ns)),
      },
      now: () => t,
    });
    reader.sample([pci]);
    t = 5000;
    ns = 5e9;
    expect(reader.sample([pci]).get(pci)).toBe(50);
  });

  it('reads 0 for a first-seen client, skips unreadable entries and other cards, and caps at 100', () => {
    let t = 0;
    let ns = 0;
    const reader = new IntelLoadReader({
      proc: fakeProc({
        '10/3': { link: render, info: fdinfo('1', 0) },
        '11/3': { link: '/dev/null', info: '' },
      }),
      now: () => t,
    });
    expect(reader.sample([pci, '0000:08:00.0'])).toEqual(new Map([[pci, 0]]));

    const hot = new IntelLoadReader({
      proc: {
        readdir: (p) => (p === '/proc' ? ['10'] : ['3']),
        readlink: () => render,
        readFile: asFfmpeg(() => fdinfo('1', ns, 1)),
      },
      now: () => t,
    });
    hot.sample([pci]);
    t = 5000;
    ns = 50e9;
    expect(hot.sample([pci]).get(pci)).toBe(100);
  });

  it('drops a client that is gone, so a returning client starts from a new baseline', () => {
    let t = 0;
    let present = true;
    let ns = 0;
    const reader = new IntelLoadReader({
      proc: {
        readdir: (p) => (p === '/proc' ? ['10'] : present ? ['3'] : []),
        readlink: () => render,
        readFile: asFfmpeg(() => fdinfo('42', ns)),
      },
      now: () => t,
    });
    reader.sample([pci]);
    present = false;
    t = 5000;
    expect(reader.sample([pci]).get(pci)).toBe(0);
    present = true;
    ns = 9e9;
    t = 10_000;
    expect(reader.sample([pci]).get(pci)).toBe(0);
  });

  it('counts a client first seen after the first scan from 0, so a job change does not dip', () => {
    let t = 0;
    let fds: Record<string, { link: string; info: string }> = {
      '10/3': { link: render, info: fdinfo('1', 0, 1) },
    };
    const reader = new IntelLoadReader({
      proc: {
        readdir: (p) => fakeProc(fds).readdir(p),
        readlink: (p) => fakeProc(fds).readlink(p),
        readFile: (p) => fakeProc(fds).readFile(p),
      },
      now: () => t,
    });
    reader.sample([pci]);
    t = 5000;
    fds = { '10/3': { link: render, info: fdinfo('1', 5e9, 1) } };
    expect(reader.sample([pci]).get(pci)).toBe(100);
    // the first encode ends at 7 s and the next opens the render node at once; the card stays busy
    t = 10_000;
    fds = { '11/3': { link: render, info: fdinfo('2', 3e9, 1) } };
    // the new encode's 3 s count; the ended one's last 2 s are gone with its process
    expect(reader.sample([pci]).get(pci)).toBe(60);
    t = 15_000;
    fds = { '11/3': { link: render, info: fdinfo('2', 8e9, 1) } };
    expect(reader.sample([pci]).get(pci)).toBe(100);
  });

  it('sets baselines only for clients on a card it was not reading yet, and never reads below 0', () => {
    let t = 0;
    let ns = 4e9;
    const reader = new IntelLoadReader({
      proc: {
        readdir: (p) => (p === '/proc' ? ['10'] : ['3']),
        readlink: () => render,
        readFile: asFfmpeg(() => fdinfo('1', ns, 1)),
      },
      now: () => t,
    });
    expect(reader.sample([])).toEqual(new Map());
    // the card joins the list: its client has been busy before, so its counter is only a baseline
    t = 5000;
    expect(reader.sample([pci]).get(pci)).toBe(0);
    // a counter that goes backwards reads 0, not a negative load
    t = 10_000;
    ns = 1e9;
    expect(reader.sample([pci]).get(pci)).toBe(0);
  });

  it('only reads the render-node fds of ffmpeg processes', () => {
    let t = 0;
    let ns = 0;
    const read: string[] = [];
    const proc = (): ProcFs =>
      fakeProc(
        {
          '10/3': { link: render, info: fdinfo('1', ns) },
          '11/3': { link: render, info: fdinfo('2', ns) },
        },
        { '11': 'Plex Transcoder' },
      );
    const reader = new IntelLoadReader({
      proc: {
        readdir: (p) => {
          read.push(p);
          return proc().readdir(p);
        },
        readlink: (p) => proc().readlink(p),
        readFile: (p) => proc().readFile(p),
      },
      now: () => t,
    });
    reader.sample([pci]);
    t = 5000;
    ns = 5e9;
    // only client 1 counts: 5 s busy of 5 s wall on 2 engines
    expect(reader.sample([pci]).get(pci)).toBe(50);
    expect(read).not.toContain('/proc/11/fd');
  });

  it('counts the configured ffmpeg by its process name, cut to the 15 characters Linux keeps', () => {
    let t = 0;
    let ns = 0;
    const reader = new IntelLoadReader({
      proc: {
        readdir: (p) => fakeProc({ '10/3': { link: render, info: fdinfo('1', ns) } }).readdir(p),
        readlink: (p) => fakeProc({ '10/3': { link: render, info: fdinfo('1', ns) } }).readlink(p),
        readFile: (p) =>
          fakeProc(
            { '10/3': { link: render, info: fdinfo('1', ns) } },
            { '10': 'ffmpeg-qsv-buil' },
          ).readFile(p),
      },
      now: () => t,
      ffmpegPath: '/opt/ff/ffmpeg-qsv-build',
    });
    reader.sample([pci]);
    t = 5000;
    ns = 5e9;
    expect(reader.sample([pci]).get(pci)).toBe(50);
  });

  it('processNameOf: the file name of the ffmpeg path, cut to 15 bytes', () => {
    expect(processNameOf('ffmpeg')).toBe('ffmpeg');
    expect(processNameOf('/usr/lib/jellyfin-ffmpeg/ffmpeg')).toBe('ffmpeg');
    expect(processNameOf('/opt/ff/ffmpeg-qsv-build')).toBe('ffmpeg-qsv-buil');
    // Linux cuts by bytes: 'é' is two, so 'ffmpeg-ééééé' (17 bytes) keeps 'ffmpeg-éééé'.
    expect(processNameOf('/opt/ffmpeg-ééééé')).toBe('ffmpeg-éééé');
  });
});
