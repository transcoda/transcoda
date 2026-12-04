// Intel GPU video-engine load from the i915 driver's per-client counters in /proc/<pid>/fdinfo:
// every ffmpeg process holding the render node open reports the nanoseconds its client kept the engine busy.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';

export interface ParsedFdinfo {
  pdev: string;
  clientId: string;
  videoNs: number;
  videoCapacity: number;
}

/** The video-engine fields of one fdinfo file; null when it has no `drm-engine-video` line. */
export function parseDrmFdinfo(text: string): ParsedFdinfo | null {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) fields.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const video = /^(\d+)/.exec(fields.get('drm-engine-video') ?? '');
  const pdev = fields.get('drm-pdev');
  const clientId = fields.get('drm-client-id');
  if (!video || !pdev || !clientId) return null;
  const capacity = Number(fields.get('drm-engine-capacity-video') ?? 1);
  return {
    pdev,
    clientId,
    videoNs: Number(video[1]),
    videoCapacity: Number.isFinite(capacity) && capacity > 0 ? capacity : 1,
  };
}

/** The slice of /proc the reader needs; every call may throw (other users' processes). */
export interface ProcFs {
  readdir(path: string): string[];
  readlink(path: string): string;
  readFile(path: string): string;
}

const realProc: ProcFs = {
  readdir: (p) => readdirSync(p),
  readlink: (p) => readlinkSync(p),
  readFile: (p) => readFileSync(p, 'utf8'),
};

const attempt = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

/** The name Linux gives an ffmpeg process (`/proc/<pid>/comm`): its file name, cut to the 15 bytes Linux keeps. */
export function processNameOf(ffmpegPath: string): string {
  // Linux keeps 15 bytes, not characters; a cut multibyte character decodes as U+FFFD on both sides.
  const name = ffmpegPath.split('/').pop() || 'ffmpeg';
  return Buffer.from(name, 'utf8').subarray(0, 15).toString('utf8');
}

/** Video-engine load per PCI address, from the change in each client's busy time between two calls. */
export class IntelLoadReader {
  private readonly proc: ProcFs;
  private readonly now: () => number;
  /** The `comm` of our ffmpeg processes; only those count. */
  private readonly processName: string;
  /** Last busy time per `pdev|clientId`; a client missing from a scan is dropped. */
  private previous = new Map<string, number>();
  private previousAt: number | null = null;
  /** The cards the previous scan read; a client first seen on one of them opened the render node since. */
  private previousPcis = new Set<string>();
  /** Clients dropped from a scan, oldest first, so one that shows up again is not counted from 0. */
  private readonly dropped = new Set<string>();
  /** PCI addresses that have reported engine counters, so an idle card reads 0 rather than nothing. */
  private readonly known = new Set<string>();

  constructor(opts: { proc?: ProcFs; now?: () => number; ffmpegPath?: string } = {}) {
    this.proc = opts.proc ?? realProc;
    this.processName = processNameOf(opts.ffmpegPath ?? 'ffmpeg');
    this.now = opts.now ?? (() => performance.now());
  }

  /** Video-engine % (0-100) for each of `pcis` that exposes engine counters. */
  sample(pcis: string[]): Map<string, number> {
    const at = this.now();
    const wantedPcis = new Map(pcis.map((p) => [p.toLowerCase(), p]));
    const clients = new Map<string, ParsedFdinfo>();
    for (const pid of attempt(() => this.proc.readdir('/proc')) ?? []) {
      if (!/^\d+$/.test(pid)) continue;
      // only ffmpeg encodes count, and skipping every other process keeps the scan cheap on bare metal
      if (attempt(() => this.proc.readFile(`/proc/${pid}/comm`))?.trim() !== this.processName)
        continue;
      for (const fd of attempt(() => this.proc.readdir(`/proc/${pid}/fd`)) ?? []) {
        const link = attempt(() => this.proc.readlink(`/proc/${pid}/fd/${fd}`));
        if (!link || !/^\/dev\/dri\/renderD\d+$/.test(link)) continue;
        const text = attempt(() => this.proc.readFile(`/proc/${pid}/fdinfo/${fd}`));
        const info = text === undefined ? null : parseDrmFdinfo(text);
        if (!info || !wantedPcis.has(info.pdev.toLowerCase())) continue;
        clients.set(`${info.pdev.toLowerCase()}|${info.clientId}`, info);
      }
    }

    const wallNs = this.previousAt === null ? 0 : (at - this.previousAt) * 1e6;
    const busy = new Map<string, number>();
    const next = new Map<string, number>();
    for (const [key, info] of clients) {
      const pci = info.pdev.toLowerCase();
      this.known.add(pci);
      next.set(key, info.videoNs);
      if (wallNs <= 0) continue;
      const before = this.previous.get(key) ?? this.startOf(key, pci);
      if (before === undefined) continue;
      // max(0, …): a counter that went backwards reads as idle, never as negative load
      const share = Math.max(0, info.videoNs - before) / (wallNs * info.videoCapacity);
      busy.set(pci, (busy.get(pci) ?? 0) + share * 100);
    }
    for (const key of this.previous.keys()) if (!next.has(key)) this.drop(key);
    this.previous = next;
    this.previousAt = at;
    this.previousPcis = new Set(wantedPcis.keys());

    const out = new Map<string, number>();
    for (const [pci, original] of wantedPcis) {
      if (this.known.has(pci)) out.set(original, Math.min(100, Math.max(0, busy.get(pci) ?? 0)));
    }
    return out;
  }

  /**
   * Where a client missing from the previous scan starts counting: 0, or undefined to only set its baseline.
   *
   * i915 hands out a new client id each time the render node is opened, so a client first seen on a card
   * the previous scan read opened it since then: all its busy time falls in this interval, and counting it
   * from 0 keeps a job change from showing as a dip. Only the reader's very first scan, a card it was not
   * reading before, and a client that was seen and then missed (an fdinfo that could not be read) set a
   * baseline, since their counters hold busy time from before this interval.
   *
   * The other side of a job change stays a gap: an ffmpeg that ended since the previous scan took its
   * counter with it, so its busy time since then can't be read. Carrying its last rate forward would
   * invent load, so it is left out.
   */
  private startOf(key: string, pci: string): number | undefined {
    if (!this.previousPcis.has(pci) || this.dropped.has(key)) return undefined;
    return 0;
  }

  private drop(key: string): void {
    this.dropped.add(key);
    // ids only grow, so the oldest are the least likely to show up again; keep the set small
    if (this.dropped.size > MAX_DROPPED) {
      const oldest = this.dropped.values().next().value;
      if (oldest !== undefined) this.dropped.delete(oldest);
    }
  }
}

const MAX_DROPPED = 1024;
