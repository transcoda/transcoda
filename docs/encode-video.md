# Encode video: picture settings

Encode video can change the picture while it re-encodes: scale a large video down, deinterlace an interlaced one and crop black bars. All three are off by default; a new or existing node encodes the picture as the source has it until you turn one on.

| Setting | Choices | What it does |
| --- | --- | --- |
| **Max resolution** | Source (default), 2160p, 1440p, 1080p, 720p, 576p, 480p | A picture larger than the size you pick is scaled down to fit inside it (1920×1080 for 1080p, 1280×720 for 720p, …), keeping its shape. A picture that already fits is never scaled up. A portrait video fits the size turned on its side. Both sides of the result are even numbers, which every encoder needs. |
| **Deinterlace** | Off (default), Auto, Always | Auto deinterlaces only a video the file says is interlaced (its field order is top or bottom field first); progressive video is left alone. Always deinterlaces every video. Deinterlacing keeps the frame rate. |
| **Crop black bars** | Off (default), Auto, Fixed | Auto looks at five short samples spread through the file (two seconds each, past the opening titles and before the credits) and crops the bars that all of them have, so a dark scene is never cut into. Fixed removes the number of pixels you set from the top, bottom, left and right; odd numbers are rounded down to even. |

The changes happen in this order: deinterlace, crop, then scale. So "1080p" fits the cropped picture: a 3840×2160 film with bars that crop to 3840×1600 becomes 1920×800.

## When the video is encoded

A picture change needs an encode. When one of these settings has something to do, the video is encoded even if **Skip encoding when** would have copied it (an HEVC file that is already HEVC but larger than the max resolution is encoded again). When none of them has anything to do (the video already fits, it is progressive, there are no bars), the skip rule decides as before.

## Where you see it

- **The plan** (dry run and job page) lists each change after the encode: `convert h264→hevc (libx265 crf 24 medium yuv420p), deinterlace, crop to 1920x800 at 0,140, scale to 1280x534`. A dry run runs the crop detection too, so it shows the crop the real run will use.
- **The Encode video step** on the job page shows the output on its After side: the codec, the height it is encoded at and what was done (`H.264 8-bit, 1080p, libx264, CRF 23, deinterlaced, cropped`). Stepping through the path shows the same under the node's Output. Jobs run before this was recorded show the codec only.
- **The step's reason** on the job says why: `interlaced → deinterlace`, `black bars → crop to 3840x1600 at 0,280`, `3840x1600 → scale to 1920x800`, or `no black bars found`.
- **Playback targets** check the size the video is encoded at: an 8K picture needs a higher level than Android TV or Chrome play, so it is refused there unless Max resolution scales it to 2160p or smaller.
- **The workflow editor** shows an error on a setting when this ffmpeg lacks the filter it needs (`scale`, `bwdif`, `crop` or `cropdetect`; every standard build has them).

## On a GPU

The settings work with every encoder:

- **Software** (libx265, libx264, SVT-AV1): ffmpeg's `bwdif`, `crop` and `scale` filters on the CPU.
- **NVIDIA (NVENC):** when a setting has something to do, deinterlacing, cropping and scaling run on the GPU as well (`bwdif_cuda`, `crop`, `scale_cuda`), and `scale_cuda` also converts the pixel format, so the frames stay on the GPU from decode to encode. 10-bit and HDR video stays 10-bit. A source the GPU cannot decode is decoded on the CPU and its frames are uploaded to the GPU for the same steps. The CPU filters run instead, with the frames back in system memory as before, when this ffmpeg lacks one of those GPU filters, when the video is rotated, when the output is not 8- or 10-bit 4:2:0, or when the encode on the GPU fails (it is then tried once more on the same GPU with the CPU filters, before encoding in software).
- **Intel (Quick Sync):** when the source decodes on the Intel GPU, deinterlacing, cropping and scaling run on the GPU as well, in the same `vpp_qsv` step that converts the pixel format, so the frames never leave the GPU. When the source decodes on the CPU, the CPU filters run.
- **VA-API** (named by hand): the CPU filters.

Crop detection itself always reads its samples on the CPU, before the encode starts.

## Checking how it looks

To make sure a smaller picture or a lower quality setting still looks right, put a **Quality gate** after Render: it scores each result against its source with VMAF and keeps the original when the score is below the minimum you set ([details](plugins.md#when-the-quality-gate-keeps-the-original)). Encode video itself does not aim for a VMAF score yet; that is planned.
