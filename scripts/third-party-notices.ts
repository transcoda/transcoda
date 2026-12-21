// Third-party notices: node scripts/third-party-notices.ts [--check] [--out <dir>]
//
// Builds third-party.json and THIRD_PARTY_NOTICES.txt from the production dependency tree of the
// web UI and the server (`pnpm licenses list --json --prod`, one run per app so each entry knows
// who uses it) plus hand-maintained entries for what the Docker image ships beside the npm tree
// (jellyfin-ffmpeg, Node.js, the Debian base) and for vendored code (lucide icon path data).
//
// Every npm licence must pass the allow-list (ALLOWED, SPDX expressions) and every entry needs a
// licence text; otherwise the run fails and nothing is written. `--check` writes nothing (part of
// `pnpm check`). An exception, a corrected licence or a hand-supplied text goes in
// scripts/licences/overrides.json, always with a reason. The output is reproducible: sorted, no
// timestamps, no paths. Run by Node's type stripping, so only erasable TypeScript syntax here.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type Origin = 'npm' | 'image' | 'vendored';
export type UsedBy = 'web' | 'server' | 'image';

/** One package of `pnpm licenses list --json`, grouped there by licence. */
export interface PnpmPackage {
  name: string;
  versions: string[];
  paths: string[];
  license: string;
  homepage?: string | undefined;
}
export type PnpmLicences = Record<string, PnpmPackage[]>;
export interface PnpmSource {
  usedBy: 'web' | 'server';
  json: PnpmLicences;
}

export interface Entry {
  name: string;
  version: string;
  licence: string;
  homepage: string | null;
  origin: Origin;
  usedBy: UsedBy[];
  /** Full licence text (+ NOTICE); null when none was found. */
  text: string | null;
  /** overrides.json reason when a licence outside the allow-list is accepted. */
  exception?: string | undefined;
}

/** overrides.json: key `name` or `name@version`; keys starting with `$` are comments. */
export interface Override {
  reason: string;
  /** Replaces the licence pnpm reports (wrong or missing package metadata). */
  licence?: string | undefined;
  /** A text file under scripts/licences/, used when the package ships none. */
  text?: string | undefined;
  /** Accepts a licence outside the allow-list (an exception, with its reason). */
  allow?: boolean | undefined;
}
export type Overrides = Record<string, Override>;

export const ALLOWED: ReadonlySet<string> = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'MPL-2.0',
  'Python-2.0',
  'OFL-1.1',
]);

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
export const LICENCES_DIR = join(ROOT, 'scripts', 'licences');
const RULE = '='.repeat(78);

/** SPDX expression check: OR passes if any side passes, AND only if all do, WITH and unknown ids fail. */
export function licenceAllowed(expr: string): boolean {
  const tokens = expr.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const isOp = (t: string | undefined, op: string): boolean => t?.toUpperCase() === op;
  const fail = (): never => {
    throw new Error(`bad SPDX expression: ${expr}`);
  };
  const atom = (): boolean => {
    const t = tokens[pos++];
    if (t === undefined || t === ')' || isOp(t, 'AND') || isOp(t, 'OR') || isOp(t, 'WITH')) {
      return fail();
    }
    if (t === '(') {
      const value = or();
      if (tokens[pos++] !== ')') fail();
      return value;
    }
    if (isOp(peek(), 'WITH')) {
      pos += 1;
      if (tokens[pos++] === undefined) fail();
      return false;
    }
    return ALLOWED.has(t);
  };
  const and = (): boolean => {
    let value = atom();
    while (isOp(peek(), 'AND')) {
      pos += 1;
      value = atom() && value;
    }
    return value;
  };
  const or = (): boolean => {
    let value = and();
    while (isOp(peek(), 'OR')) {
      pos += 1;
      value = and() || value;
    }
    return value;
  };
  try {
    const value = or();
    return pos === tokens.length && value;
  } catch {
    return false;
  }
}

const LICENCE_FILE = /^(licen[cs]e|copying)([-.][\w.-]+)?$/i;
const NOTICE_FILE = /^notice([-.][\w.-]+)?$/i;
const CODE_FILE = /\.(c|m)?(js|ts)$|\.json$/i;

const normalise = (text: string): string => `${text.replace(/\r\n?/g, '\n').trimEnd()}\n`;

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Licence files of one package directory (concatenated in name order), NOTICE files appended. */
export function readLicenceText(dir: string): string | null {
  let names: string[];
  try {
    names = readdirSync(dir).sort(byCodePoint);
  } catch {
    return null;
  }
  const read = (pattern: RegExp): string[] =>
    names
      .filter((n) => pattern.test(n) && !CODE_FILE.test(n) && statSync(join(dir, n)).isFile())
      .map((n) => normalise(readFileSync(join(dir, n), 'utf8')));
  const licences = read(LICENCE_FILE);
  if (licences.length === 0) return null;
  return normalise([...licences, ...read(NOTICE_FILE)].join('\n'));
}

export interface CollectOptions {
  readText?: ((dir: string) => string | null) | undefined;
  overrides?: Overrides | undefined;
  licencesDir?: string | undefined;
}

/** pnpm licenses JSON (web and server, --prod) → entries; skips @transcoda/*; applies overrides. */
export function collect(sources: readonly PnpmSource[], options: CollectOptions = {}): Entry[] {
  const readText = options.readText ?? readLicenceText;
  const overrides = options.overrides ?? {};
  const licencesDir = options.licencesDir ?? LICENCES_DIR;
  const entries = new Map<string, Entry>();
  for (const { usedBy, json } of sources) {
    for (const pkg of Object.values(json).flat()) {
      if (pkg.name.startsWith('@transcoda/')) continue;
      pkg.versions.forEach((version, i) => {
        const key = `${pkg.name}@${version}`;
        const existing = entries.get(key);
        if (existing) {
          if (!existing.usedBy.includes(usedBy)) existing.usedBy.push(usedBy);
          return;
        }
        const override = overrides[key] ?? overrides[pkg.name];
        const dir = pkg.paths[i];
        let text = dir === undefined ? null : readText(dir);
        if (override?.text !== undefined) {
          text = normalise(readFileSync(join(licencesDir, override.text), 'utf8'));
        }
        entries.set(key, {
          name: pkg.name,
          version,
          licence: override?.licence ?? pkg.license,
          homepage: pkg.homepage || null,
          origin: 'npm',
          usedBy: [usedBy],
          text,
          exception: override?.allow === true ? override.reason : undefined,
        });
      });
    }
  }
  return [...entries.values()];
}

/** Reads a hand-maintained text by file name (under scripts/licences/). */
export type HandTexts = (file: string) => string;
export const readHandText: HandTexts = (file) =>
  normalise(readFileSync(join(LICENCES_DIR, file), 'utf8'));

const dockerArg = (dockerfile: string, name: string): string => {
  const match = dockerfile.match(new RegExp(`^ARG ${name}=(\\S+)\\s*$`, 'm'));
  if (!match?.[1]) {
    throw new Error(`docker/Dockerfile: ARG ${name} not found (renamed? update imageEntries)`);
  }
  return match[1];
};

/**
 * The release two per-architecture pins (`<release>@sha256:<hex>`) name. Both must name the same
 * release: Renovate moves them together.
 */
function pinnedRelease(dockerfile: string, names: [string, string], what: string, tag: RegExp) {
  const tags = names.map((name) => {
    const pin = dockerArg(dockerfile, name);
    const match = pin.match(new RegExp(`^(${tag.source})@sha256:[0-9a-f]{64}$`));
    if (!match?.[1]) throw new Error(`docker/Dockerfile: ${name} ${pin} is not <tag>@sha256:<hex>`);
    return match[1];
  });
  if (tags[0] !== tags[1]) {
    throw new Error(`docker/Dockerfile: the ${what} pins name two releases (${tags.join(', ')})`);
  }
  return tags[0] as string;
}

/** The release tag of a single pin (`<tag>@sha256:<hex>`), the same on every architecture. */
function pinnedTag(dockerfile: string, name: string): string {
  const pin = dockerArg(dockerfile, name);
  const match = pin.match(/^([\w.-]+)@sha256:[0-9a-f]{64}$/);
  if (!match?.[1]) throw new Error(`docker/Dockerfile: ${name} ${pin} is not <tag>@sha256:<hex>`);
  return match[1];
}

/**
 * The image's entries, versions read from docker/Dockerfile ARGs (NODE_IMAGE,
 * JELLYFIN_FFMPEG_VERSION, FFMPEG_VMAF_BRANCH, the FFMPEG_VMAF_*, DOVI_TOOL_*, FSRCNNX and
 * ANIME4K pins and MKVTOOLNIX_VERSION).
 */
export function imageEntries(dockerfile: string, texts: HandTexts): Entry[] {
  const nodeImage = dockerArg(dockerfile, 'NODE_IMAGE');
  const nodeMatch = nodeImage.match(/^node:(\d+\.\d+(?:\.\d+)?)-([a-z]+)/);
  const nodeVersion = nodeMatch?.[1];
  const debian = nodeMatch?.[2];
  if (!nodeVersion || !debian) {
    throw new Error(`docker/Dockerfile: NODE_IMAGE ${nodeImage} is not node:<version>-<debian>`);
  }
  const ffmpeg = dockerArg(dockerfile, 'JELLYFIN_FFMPEG_VERSION');
  const ffmpegTag = `v${ffmpeg.replace(`-${debian}`, '')}`;
  const nodeTag = nodeVersion.split('.').length === 2 ? `v${nodeVersion}.0` : `v${nodeVersion}`;
  const vmafBranch = dockerArg(dockerfile, 'FFMPEG_VMAF_BRANCH');
  const vmafRelease = pinnedRelease(
    dockerfile,
    ['FFMPEG_VMAF_AMD64', 'FFMPEG_VMAF_ARM64'],
    'VMAF ffmpeg',
    /autobuild-[\d-]+/,
  );
  const doviTool = pinnedRelease(
    dockerfile,
    ['DOVI_TOOL_AMD64', 'DOVI_TOOL_ARM64'],
    'dovi_tool',
    /\d+\.\d+\.\d+/,
  );
  const mkvtoolnix = dockerArg(dockerfile, 'MKVTOOLNIX_VERSION');
  const fsrcnnx = pinnedTag(dockerfile, 'FSRCNNX');
  const anime4k = pinnedTag(dockerfile, 'ANIME4K');
  const vmafBuilds = `https://github.com/BtbN/FFmpeg-Builds/releases/tag/${vmafRelease}`;
  return [
    {
      name: 'jellyfin-ffmpeg',
      version: ffmpeg,
      licence: 'GPL-3.0-or-later',
      homepage: 'https://github.com/jellyfin/jellyfin-ffmpeg',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          'jellyfin-ffmpeg is a separate program in the image (/usr/lib/jellyfin-ffmpeg/ffmpeg),',
          'installed from the Jellyfin Debian repository and run by Transcoda as a process.',
          `Its source code: https://github.com/jellyfin/jellyfin-ffmpeg at tag ${ffmpegTag}.`,
          '',
          texts('GPL-3.0.txt'),
        ].join('\n'),
      ),
    },
    {
      name: 'FFmpeg for VMAF scoring',
      version: `${vmafBranch} ${vmafRelease}`,
      licence: 'GPL-3.0-or-later',
      homepage: 'https://github.com/BtbN/FFmpeg-Builds',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          'A second FFmpeg is a separate program in the image',
          '(/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg), run by Transcoda as a process only to measure',
          'VMAF; it includes libvmaf (BSD-2-Clause-Patent) and further libraries under their own',
          `licenses. It is the static GPL build of the FFmpeg ${vmafBranch} release branch from`,
          `BtbN/FFmpeg-Builds, release ${vmafRelease}:`,
          vmafBuilds,
          'Its source code: the archive name in /usr/lib/transcoda/ffmpeg-vmaf/BUILD names the FFmpeg',
          'commit (https://github.com/FFmpeg/FFmpeg), and the build scripts of',
          'https://github.com/BtbN/FFmpeg-Builds at that release name the source of every library',
          'it includes. On request, the maintainers of Transcoda provide the complete corresponding',
          'source through https://github.com/transcoda/transcoda/issues.',
          '',
          texts('GPL-3.0.txt'),
        ].join('\n'),
      ),
    },
    {
      name: 'dovi_tool',
      version: doviTool,
      licence: 'MIT',
      homepage: 'https://github.com/quietvoid/dovi_tool',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          'dovi_tool is a separate program in the image (/usr/local/bin/dovi_tool), the static',
          `musl build of release ${doviTool} from https://github.com/quietvoid/dovi_tool, run by`,
          'Transcoda as a process to convert Dolby Vision.',
          '',
          texts('dovi_tool-MIT.txt'),
        ].join('\n'),
      ),
    },
    {
      name: 'FSRCNNX shader',
      version: fsrcnnx,
      licence: 'LGPL-3.0-or-later',
      homepage: 'https://github.com/igv/FSRCNN-TensorFlow',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          'The FSRCNNX upscaling shader is in the image unchanged, as',
          '/usr/share/transcoda/shaders/FSRCNNX_x2_8-0-4-1.glsl (its source code: the file is GLSL',
          'text), from release',
          `${fsrcnnx} of https://github.com/igv/FSRCNN-TensorFlow. ffmpeg (libplacebo) loads it to`,
          'upscale video. Copyright (C) 2017-2021 igv. It is licensed under the GNU Lesser General',
          'Public License, version 3 or later, which adds permissions to the GNU General Public',
          'License, version 3 (the text of the GPL is in this file, under jellyfin-ffmpeg).',
          '',
          texts('LGPL-3.0.txt'),
        ].join('\n'),
      ),
    },
    {
      name: 'Anime4K',
      version: anime4k,
      licence: 'MIT',
      homepage: 'https://github.com/bloc97/Anime4K',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          'Anime4K upscaling shaders: /usr/share/transcoda/shaders/Anime4K_x2_M.glsl is',
          'Anime4K_Clamp_Highlights.glsl, Anime4K_Restore_CNN_M.glsl and',
          `Anime4K_Upscale_CNN_x2_M.glsl of release ${anime4k} of https://github.com/bloc97/Anime4K,`,
          'joined into one file. ffmpeg (libplacebo) loads it to upscale video.',
          '',
          texts('Anime4K-MIT.txt'),
        ].join('\n'),
      ),
    },
    {
      name: 'MKVToolNix',
      version: mkvtoolnix,
      licence: 'GPL-2.0-or-later',
      homepage: 'https://mkvtoolnix.download',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          'MKVToolNix (mkvmerge) is a separate program in the image, the Debian mkvtoolnix package,',
          'run by Transcoda as a process to convert Dolby Vision. It is licensed under the GNU',
          'General Public License, version 2 or later; the license text and copyright notices are',
          'in the image at /usr/share/doc/mkvtoolnix/copyright and',
          '/usr/share/common-licenses/GPL-2. Its source code: the Debian source package',
          `mkvtoolnix ${mkvtoolnix} (https://sources.debian.org/src/mkvtoolnix/).`,
        ].join('\n'),
      ),
    },
    {
      name: 'Node.js',
      version: nodeVersion,
      licence: 'MIT',
      homepage: 'https://nodejs.org',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          `Node.js ${nodeVersion} (the image's ${nodeImage} base; \`node --version\` in the`,
          'container names the exact release) is licensed under the MIT license and bundles',
          'third-party components under their own licenses. The full text, with every bundled',
          `component, is the LICENSE file of that release, for example`,
          `https://github.com/nodejs/node/blob/${nodeTag}/LICENSE`,
        ].join('\n'),
      ),
    },
    {
      name: `Debian ${debian} base packages`,
      version: debian,
      licence: 'Various',
      homepage: 'https://www.debian.org',
      origin: 'image',
      usedBy: ['image'],
      text: normalise(
        [
          `The image is based on Debian ${debian} (${nodeImage}) and adds Debian packages`,
          '(ca-certificates, tini, procps, the libraries jellyfin-ffmpeg and mkvtoolnix need, and',
          'libglvnd, EGL, GLX and X11 client libraries for NVIDIA\'s Vulkan driver).',
          'Each package carries its own license; its copyright file is in the image at',
          '/usr/share/doc/<package>/copyright.',
        ].join('\n'),
      ),
    },
    {
      name: 'lucide',
      version: 'path data',
      licence: 'ISC',
      homepage: 'https://lucide.dev',
      origin: 'vendored',
      usedBy: ['web'],
      text: normalise(
        [
          'Icon path data copied into apps/web/src/components/Icon.tsx.',
          '',
          texts('lucide-ISC.txt'),
        ].join('\n'),
      ),
    },
  ];
}

const compareEntries = (a: Entry, b: Entry): number =>
  byCodePoint(a.name.toLowerCase(), b.name.toLowerCase()) ||
  byCodePoint(a.name, b.name) ||
  a.version.localeCompare(b.version, 'en', { numeric: true }) ||
  byCodePoint(a.version, b.version);

const textKey = (text: string): string =>
  `sha256:${createHash('sha256').update(text).digest('hex')}`;

const USED_BY_ORDER: readonly UsedBy[] = ['web', 'server', 'image'];

export function render(entries: Entry[]): { json: string; notices: string } {
  const sorted = [...entries].sort(compareEntries);
  const texts = new Map<string, string>();
  const packages = sorted.map((e) => {
    if (e.text === null) throw new Error(`${e.name}@${e.version}: no license text found`);
    const key = textKey(e.text);
    texts.set(key, e.text);
    return {
      name: e.name,
      version: e.version,
      licence: e.licence,
      homepage: e.homepage,
      origin: e.origin,
      usedBy: USED_BY_ORDER.filter((u) => e.usedBy.includes(u)),
      textKey: key,
    };
  });
  const sortedTexts = Object.fromEntries(
    [...texts.entries()].sort(([a], [b]) => byCodePoint(a, b)),
  );
  const json = `${JSON.stringify({ format: 1, packages, texts: sortedTexts }, null, 2)}\n`;

  const header = [
    'Transcoda: third-party notices',
    '',
    'Transcoda is free software under the GNU General Public License, version 3 only',
    '(GPL-3.0-only); see the LICENSE file of the source code,',
    'https://github.com/transcoda/transcoda/blob/main/LICENSE.',
    '',
    'It is built on the components below. Each is listed with its version, its license and',
    'the full license text.',
  ].join('\n');
  const blocks = sorted.map((e) => {
    const where = e.homepage ? ` (${e.homepage})` : '';
    const tag = e.origin === 'npm' ? '' : ` [${e.origin}]`;
    return `${RULE}\n${e.name} ${e.version} — ${e.licence}${where}${tag}\n${RULE}\n\n${e.text}`;
  });
  const notices = `${[header, ...blocks].join('\n\n').trimEnd()}\n`;
  return { json, notices };
}

export function problems(entries: Entry[]): string[] {
  const out: string[] = [];
  for (const e of [...entries].sort(compareEntries)) {
    const id = `${e.name}@${e.version}`;
    if (e.origin === 'npm' && e.exception === undefined && !licenceAllowed(e.licence)) {
      out.push(`${id}: license '${e.licence}' is not allowed`);
    }
    if (e.text === null) out.push(`${id}: no license text found`);
  }
  return out;
}

export function readOverrides(file = join(LICENCES_DIR, 'overrides.json')): Overrides {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Override>;
  const out: Overrides = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith('$')) continue;
    if (typeof value?.reason !== 'string' || value.reason.trim() === '') {
      throw new Error(`overrides.json: ${key} has no reason`);
    }
    out[key] = value;
  }
  return out;
}

function pnpmLicences(filter: string): PnpmLicences {
  const out = execFileSync('pnpm', ['--filter', filter, 'licenses', 'list', '--json', '--prod'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out) as PnpmLicences;
}

function main(argv: string[]): number {
  const check = argv.includes('--check');
  const outIndex = argv.indexOf('--out');
  const outDir = resolve(outIndex >= 0 ? (argv[outIndex + 1] ?? '') : join(ROOT, 'apps', 'server'));
  const entries = [
    ...collect(
      [
        { usedBy: 'web', json: pnpmLicences('@transcoda/web') },
        { usedBy: 'server', json: pnpmLicences('@transcoda/server') },
      ],
      { overrides: readOverrides() },
    ),
    ...imageEntries(readFileSync(join(ROOT, 'docker', 'Dockerfile'), 'utf8'), readHandText),
  ];
  const found = problems(entries);
  if (found.length > 0) {
    console.error('Third-party license problems (see scripts/licences/overrides.json):');
    for (const p of found) console.error(`  - ${p}`);
    return 1;
  }
  if (check) {
    console.log(`check-licences: ok (${entries.length} components)`);
    return 0;
  }
  const { json, notices } = render(entries);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'third-party.json'), json);
  writeFileSync(join(outDir, 'THIRD_PARTY_NOTICES.txt'), notices);
  console.log(`notices: ${entries.length} components → third-party.json, THIRD_PARTY_NOTICES.txt`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
