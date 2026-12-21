# Encode video: picture settings and VMAF target

Encode video can change the picture while it re-encodes: scale a large video down, scale a small one up, deinterlace an interlaced one and crop black bars. All of them are off by default; a new or existing node encodes the picture as the source has it until you turn one on.

| Setting | Choices | What it does |
| --- | --- | --- |
| **Max resolution** | Source (default), 2160p, 1440p, 1080p, 720p, 576p, 480p | A picture larger than the size you pick is scaled down to fit inside it (1920×1080 for 1080p, 1280×720 for 720p, …), keeping its shape. A picture that already fits is scaled up only by Upscale to. A portrait video fits the size turned on its side. Both sides of the result are even numbers, which every encoder needs. |
| **Upscale to** | Off (default), 720p, 1080p, 1440p, 2160p | A picture at least 1.3 times smaller than the size you pick is scaled up to fit inside it, keeping the shape it is shown at; anything closer is left as it is (see [Upscaling](#upscaling)). |
| **Method** | Lanczos (default), FSRCNNX, Anime4K | How the picture is enlarged (see [Which method](#which-method)). Lanczos runs on the CPU with any encoder. FSRCNNX (sharp, for live action) and Anime4K (for animation) are shaders that need a Vulkan GPU; where there is none, the editor shows them unavailable and says why. Shown while Upscale to is on. |
| **Denoise before scaling** | Off (default), Light, Medium | Removes grain and flicker before the picture is enlarged, so the noise is not enlarged with it. Light for a fairly clean source, medium for old film and worn tape. Runs only when the picture is upscaled. Shown while Upscale to is on. |
| **Deinterlace** | Off (default), Auto, Always | Auto deinterlaces only a video the file says is interlaced (its field order is top or bottom field first); progressive video is left alone. Always deinterlaces every video. Deinterlacing keeps the frame rate. |
| **Crop black bars** | Off (default), Auto, Fixed | Auto looks at five short samples spread through the file (two seconds each, past the opening titles and before the credits) and crops the bars that all of them have, so a dark scene is never cut into. Fixed removes the number of pixels you set from the top, bottom, left and right; odd numbers are rounded down to even. |

The changes happen in this order: deinterlace, crop, denoise, then scale. So "1080p" fits the cropped picture: a 3840×2160 film with bars that crop to 3840×1600 becomes 1920×800.

## Upscaling

**Upscale to** enlarges an old or small video to fit a modern screen, for players that scale poorly themselves or to keep a library at one size. It cannot add detail the source never had: a DVD upscaled to 1080p looks about as good as a good player's own upscaling, a little cleaner with the denoise. It makes the file larger, too.

- **When it runs.** Only when the picture would grow by at least 1.3 times. A DVD (720×480) to 1080p grows 2.25 times and is upscaled; a 720p video to 1080p grows 1.5 times and is upscaled; 1600×900 to 1080p (1.2 times) is left as it is, and the step's reason says so: `1600x900 is within 1.3× of 1920x1080 → not upscaled`.
- **Its shape.** The size is worked out from the shape the picture is shown at, and the result has square pixels. A 4:3 DVD (720×480 shown at 4:3) becomes 1440×1080; a widescreen DVD (720×480 shown at 16:9) becomes 1920×1080; a cropped picture keeps its own shape (720×360 after a crop becomes 1920×960 at 1080p).
- **With Max resolution.** Max resolution wins. A picture larger than it is scaled down and never upscaled, and an Upscale to larger than Max resolution is cut to it (`upscale to 2160p capped at max resolution 1080p`).
- **Denoise.** `hqdn3d` with strengths `1:1:2:2` (light) or `2:1:3:3` (medium). Medium is the setting tested on old film and SD TV: it took the frame-to-frame flicker of an old film down by about 60% and kept its detail. It runs only with an upscale.
- **Speed.** Lanczos and the denoise run on the CPU, even with a GPU encoder. For an SD source this costs little: in our tests a 90-minute SD film upscaled to 1080p with a GPU encoder took about five minutes, six with the denoise. The shaders take longer (below).
- **Checking it.** A Quality gate after an upscale scales the result back down to the source's size and scores it there with VMAF's NEG model (see [Quality gate](plugins.md)), so it catches a broken or smeared result. No score can say whether the upscale looks better.

### Which method

| Method | Use it for | Runs on | 90-minute SD film to 1080p, in our tests |
| --- | --- | --- | --- |
| **Lanczos** | Anything; the safe default | CPU, any encoder | about 5 minutes |
| **FSRCNNX** | Live action: old films, TV shows, home video | a Vulkan GPU | about 13 minutes on an RTX 3060, 36 on an Arc A310 |
| **Anime4K** | Animation and cartoons | a Vulkan GPU | about 10 minutes on an RTX 3060 |

- **Live action.** Denoise first (medium for old film and worn tape), then Lanczos or FSRCNNX. FSRCNNX gives slightly crisper edges than Lanczos; neither recovers detail that is not in the source.
- **Animation.** Anime4K gives cleaner lines. It is made for drawn pictures and smears live action.
- **720p and larger sources.** Upscaling them to 1080p showed no visible gain in our tests.

FSRCNNX (`FSRCNNX_x2_8-0-4-1`, LGPL-3.0-or-later) and Anime4K (v4, Restore and Upscale CNN, M size, MIT) ship in the image, in `/usr/share/transcoda/shaders` (`TRANSCODA_SHADERS_DIR`). ffmpeg's `libplacebo` filter runs them on the GPU's Vulkan device: the frames are decoded and denoised on the CPU, uploaded to the GPU for the shader, and come back for the encoder. The shader doubles the picture and libplacebo's `ewa_lanczos` takes it the rest of the way to the size.

### A Vulkan GPU for the shaders

At start Transcoda runs one tiny upscale with the FSRCNNX shader on each GPU and logs the result (`shader upscaling on nvidia:0 (NVIDIA GeForce RTX 3060)`, or why not). A GPU where it fails cannot run the shaders, and neither can a CPU-only Vulkan driver (llvmpipe, SwiftShader), which would be far too slow.

- **NVIDIA.** Add `graphics` to the driver capabilities: `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility,graphics` (the value replaces the default list, so keep the others). Without `graphics` the NVIDIA container toolkit leaves out the Vulkan driver, and the probe says `VK_ERROR_INCOMPATIBLE_DRIVER` or that no device was found. The image ships the NVIDIA Vulkan and EGL manifests the driver needs.
- **Intel and AMD.** Pass the GPU's render node (`/dev/dri/renderD*`, or all of `/dev/dri`), as for Quick Sync or VA-API. The image's ffmpeg brings its own Vulkan drivers for both.

A job runs the shader on the GPU of the encode slot it gets. When the GPU that encodes has no working Vulkan, the job fails with the probe's reason and the original is kept. A software encode runs the shader on its slot's GPU when the shaders run there, and on the first GPU where they do otherwise. The same holds after a GPU encode fails and the file is encoded in software. The workflow is refused when no GPU here runs them. Settings → Queue → Encoding device applies too: CPU only runs no shader, and a pinned GPU runs them only there.

## When the video is encoded

A picture change needs an encode. When one of these settings has something to do, the video is encoded even if **Skip encoding when** would have copied it (an HEVC file that is already HEVC but larger than the max resolution is encoded again). When none of them has anything to do (the video already fits, it is progressive, there are no bars), the skip rule decides as before.

## Where you see it

- **The plan** (dry run and job page) lists each change after the encode: `convert h264→hevc (libx265 crf 24 medium yuv420p), deinterlace, crop to 1920x800 at 0,140, scale to 1280x534`. A dry run runs the crop detection too, so it shows the crop the real run will use.
- **The Encode video step** on the job page shows the output on its After side: the codec, the height it is encoded at and what was done (`H.264 8-bit, 1080p, libx264, CRF 23, deinterlaced, cropped`). An upscale says so in the step's sentence (`Video is upscaled to 1080p and re-encoded to HEVC …`, or `upscaled to 1080p with FSRCNNX and re-encoded …` for a shader) and adds `denoised (medium), upscaled (lanczos)`. Stepping through the path shows the same under the node's Output. Jobs run before this was recorded show the codec only.
- **The step's reason** on the job says why: `interlaced → deinterlace`, `black bars → crop to 3840x1600 at 0,280`, `3840x1600 → scale to 1920x800`, `720x480 → upscale to 1440x1080 (lanczos)` (or `(fsrcnnx)`, `(anime4k)`), or `no black bars found`.
- **Playback targets** check the size the video is encoded at: an 8K picture needs a higher level than Android TV or Chrome play, so it is refused there unless Max resolution scales it to 2160p or smaller.
- **The workflow editor** shows an error on a setting when this ffmpeg lacks the filter it needs (`scale`, `setsar`, `bwdif`, `crop`, `cropdetect` or `hqdn3d`; every standard build has them; the shaders also need `libplacebo`, `hwupload` and `hwdownload`), and on Method when FSRCNNX or Anime4K is picked but no GPU here runs the shaders.

## On a GPU

The settings work with every encoder:

- **Software** (libx265, libx264, SVT-AV1): ffmpeg's `bwdif`, `crop` and `scale` filters on the CPU.
- **NVIDIA (NVENC):** when a setting has something to do, deinterlacing, cropping and scaling run on the GPU as well (`bwdif_cuda`, `crop`, `scale_cuda`), and `scale_cuda` also converts the pixel format, so the frames stay on the GPU from decode to encode. 10-bit and HDR video stays 10-bit. A source the GPU cannot decode is decoded on the CPU and its frames are uploaded to the GPU for the same steps. The CPU filters run instead, with the frames back in system memory as before, when this ffmpeg lacks one of those GPU filters, when the video is rotated, when the output is not 8- or 10-bit 4:2:0, or when the encode on the GPU fails (it is then tried once more on the same GPU with the CPU filters, before encoding in software).
- **Intel (Quick Sync):** when the source decodes on the Intel GPU, deinterlacing, cropping and scaling run on the GPU as well, in the same `vpp_qsv` step that converts the pixel format, so the frames never leave the GPU. When the source decodes on the CPU, the CPU filters run.
- **VA-API** (AMD, named by hand, see below): when the source decodes on the GPU, deinterlacing (`deinterlace_vaapi`), cropping and scaling (`scale_vaapi`, which also converts the pixel format) run on the GPU, as for NVIDIA. Otherwise the CPU filters run and the frames are uploaded to the GPU after them. The CPU filters run when this ffmpeg lacks a GPU filter, when the video is rotated, when a crop is scaled back to the source's size, and when the encode on the GPU fails (it is tried once more decoding on the CPU, then in software).

An upscale or a denoise always runs on the CPU (`hqdn3d`, then `scale` with lanczos), whatever the encoder: the frames then pass through system memory for the filters before they go to the GPU encoder, as in the CPU paths above. A shader upscale is the one step there that goes to the GPU: up to its Vulkan device for `libplacebo` and back.

Crop detection itself always reads its samples on the CPU, before the encode starts.

## AMD GPUs (VA-API)

AMD GPUs encode through VA-API. This path is new and **has not been checked on a real AMD GPU yet**, so it is opt-in: `auto` never picks a VA-API encoder.

- **Turn it on** by naming the encoder in Encode video: `hevc_vaapi`, `h264_vaapi` or `av1_vaapi`. The container needs the GPU's render node (`/dev/dri/renderD*`), passed in as for an Intel GPU.
- **Which GPU.** Transcoda finds AMD GPUs by their render node and lists each one under Settings → Queue → Encoding device. Pin one there to encode on it. Left on `auto`, a VA-API encode uses the first AMD GPU when there is no NVIDIA or Intel GPU that `auto` encodes on. With one such Intel GPU it runs on the Intel GPU's render node instead, and with an NVIDIA GPU on the render node ffmpeg opens first. On a machine with an AMD GPU next to another GPU, pin the AMD GPU.
- **Rate control.** VA-API has no presets. A quality is a constant QP (for AV1, the same 0–63 number as the software AV1 encoders, which the encoder takes as 4 × the quality). A bitrate leaves the mode to the driver. A quality with a cap (Never increase bitrate) asks for QVBR, the quality held under the cap; a driver without QVBR encodes at the quality without the cap. A quality of 0 asks for the lowest quantizer the encoder takes (1).
- **10-bit.** HEVC from a 10-bit source stays 10-bit (Main10).
- **When it fails** the encode is tried once more on the same GPU with the source decoded on the CPU, then in software, and the job page says so.

## Aiming at a VMAF score

**Rate control** has three choices: **quality** (a fixed CRF, or CQ/QP on a GPU), **bitrate** (a target bitrate) and **vmaf**. With **vmaf**, Encode video finds the quality setting for each file instead of using a fixed one: the smallest file whose picture still scores at least **Target VMAF** (70 to 99, default 95) against the source. [VMAF](https://github.com/Netflix/vmaf) is Netflix's measure of how alike two videos look to a viewer, from 0 to 100; about 93 and up is hard to tell from the source on a TV.

How it finds the setting:

- **Samples.** Before the encode, five six-second parts spread through the file (past the opening titles, before the credits) are encoded with the same encoder, device, picture changes and bitrate cap the real encode uses, and each is scored against the same part of the source. A file shorter than the samples together is tried whole.
- **A few tries.** The first try is CRF 24 for HEVC (22 for H.264, 32 for AV1). From the scores it works out the next setting to try, the way a person would narrow it down, and stops when two neighbouring settings fall on either side of the target, after at most six tries. The file is encoded at the highest setting (the smallest file) that reached the target.
- **Limits.** The search stays between 14 and 38 for H.264 and HEVC (18 and 52 for AV1), so a hard-to-encode file never gets an enormous setting and an easy one never a uselessly small one. When none of the settings it tries reaches the target, the file is encoded at the best one tried and the job says so in a warning. The search can use its six tries before it reaches the lowest setting allowed, so the warning does not always mean that setting would miss too.
- **On a GPU** the search runs on the GPU that encodes the file, with that encoder's own quality scale (NVENC's QP or CQ, Quick Sync's quality), so the setting it finds is right for that encoder. If the GPU encode then fails and the file is encoded in software instead, the setting found on the GPU is kept.
- **Several video streams** (rare) are each searched in turn.
- **Never above the source bitrate** still applies: the samples and the encode are capped at the source bitrate as in quality mode.

Where you see it:

- **Time.** The search adds time before the encode: up to six rounds of encoding and scoring 30 seconds of video. The job shows **Finding the quality setting** with its progress while it runs.
- **A plan-only dry run** cannot know the setting, so its plan says `quality for VMAF 95 decided while encoding`, and the command it shows carries the first try. A test encode (a dry run that encodes) runs the search for real.
- **The job page** shows the setting it found and how it got there: `quality chosen for VMAF 95; VMAF 95.1 on 5 samples at crf 27 (tried crf 24: 96.8, crf 26: 95.6, crf 27: 95.1, crf 28: 94.6)`, and the Encode video step shows `CRF 27 for VMAF 95`.
- **The size estimate** before a job runs still comes from the workflow's earlier results, as for any encode.

The mode needs the scoring ffmpeg that ships in the image (the same one the Quality gate uses). Without it, the editor shows an error on Rate control and the workflow cannot be activated.

## Checking how it looks

To make sure a smaller picture or a lower quality setting still looks right, put a **Quality gate** after Render: it scores each result against its source with VMAF and keeps the original when the score is below the minimum you set ([details](plugins.md#when-the-quality-gate-keeps-the-original)). With **vmaf** rate control the samples already aim at the score; a Quality gate checks the whole result, or more samples of it, after the encode.
