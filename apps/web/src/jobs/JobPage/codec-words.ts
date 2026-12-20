// Codec names as the job page's sentences say them.

const CODEC_NAMES: Record<string, string> = {
  hevc: 'HEVC',
  h264: 'H.264',
  av1: 'AV1',
  vp9: 'VP9',
  mpeg2video: 'MPEG-2',
  aac: 'AAC',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
  opus: 'Opus',
  flac: 'FLAC',
  dts: 'DTS',
  truehd: 'TrueHD',
  mp3: 'MP3',
};

/** A codec as people name it ("HEVC", "AC-3"); an unknown one in capitals. */
export function codecName(codec: string): string {
  return CODEC_NAMES[codec] ?? codec.toUpperCase();
}
