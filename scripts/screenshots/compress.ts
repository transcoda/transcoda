// Release-highlight PNGs as 256-colour palette images, without dithering: a UI shot keeps its look
// at about half the bytes, and they stay in the repository (.changes/README.md, "Highlights").
// ffmpeg does it, so nothing new is needed where the screenshots are taken. take.ts compresses its
// highlight shots; a shot taken by hand:
//   node scripts/screenshots/compress.ts .changes/images/my-shot.png [...]
import { execFile } from 'node:child_process';
import { rename, rm } from 'node:fs/promises';
import { promisify } from 'node:util';

const PALETTE =
  'split[a][b];[a]palettegen=max_colors=256:reserve_transparent=0:stats_mode=full[p];[b][p]paletteuse=dither=none';

/** Rewrites `file` in place as an 8-bit palette PNG (no prediction filter: smaller for flat UI). */
export async function compressPng(file: string): Promise<void> {
  const tmp = `${file}.tmp.png`;
  try {
    await promisify(execFile)('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      file,
      '-vf',
      PALETTE,
      '-frames:v',
      '1',
      '-pred',
      'none',
      '-compression_level',
      '9',
      tmp,
    ]);
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

if (import.meta.main) {
  for (const file of process.argv.slice(2)) await compressPng(file);
}
