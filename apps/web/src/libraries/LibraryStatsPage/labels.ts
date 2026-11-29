// Words the statistics page and its likely-savings section share.

/** A `RESOLUTION_CLASSES` key as the page names it. */
export const RESOLUTIONS: Record<string, string> = {
  '2160p': '4K (2160p)',
  '1440p': '1440p',
  '1080p': '1080p',
  '720p': '720p',
  sd: 'SD (below 720p)',
};

const num = new Intl.NumberFormat('en-US');

/** "1 file", "1,234 files". */
export const filesText = (n: number) => `${num.format(n)} ${n === 1 ? 'file' : 'files'}`;
