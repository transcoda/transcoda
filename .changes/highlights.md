#### A Quality gate that checks the result still looks like the source

The Size gate checks that a result is smaller; the new **Quality gate** checks that it still looks like the original. Added to the finish steps, it scores the result against its source with VMAF and keeps the original when the score is below the minimum you set (93 by default). It samples six short parts of the file, or every frame if you choose, and the job's page shows the score.

![A replaced job's steps: Size gate says the result was 53% smaller, and Quality gate says the result scored VMAF 98.0 (at least 93 needed), so the finish steps went ahead and the original was replaced](images/quality-gate.png)

#### Encode video can scale down, deinterlace and crop black bars

Encode video has three new settings: a maximum resolution that scales larger videos down to fit (never up), deinterlacing for interlaced video, and cropping black bars, found on its own or set by hand. Dry runs and the plan show each change, and the job's page shows the output resolution. It works with software, NVIDIA and Intel encoders; on an NVIDIA GPU the picture is changed on the GPU too.

![Encode video's settings in the workflow editor: Max resolution set to 1080p, Deinterlace set to Auto, and Crop black bars set to Auto](images/encode-video-picture.png)

AMD GPUs can now encode through VA-API: pick `hevc_vaapi`, `h264_vaapi` or `av1_vaapi` in Encode video, and choose the AMD GPU under **Settings → Queue → Encoding device**. This is new and not yet checked on real AMD hardware, so the automatic encoder choice doesn't pick it, and a failed GPU encode falls back to software.

#### See what your library holds, and what a workflow would save

Each library has a **Statistics** page: its files by video codec, resolution and HDR, audio codec and language, and subtitle language, with file counts, sizes and the space replacing has saved so far. It can also estimate the space a workflow would save if it ran on the files now, as a range worked out from what Transcoda last read of each file and the sizes it measured on earlier runs. Nothing is encoded or read from disk for it.

![A library's Statistics page: 45 files, 138 GB saved by replacing 18 files, and Likely savings estimating 80.8 GB to 96.7 GB if the Save space workflow ran on the files now](images/library-statistics.png)

#### Subtitle files for Jellyfin and Plex

**Extract subtitles to files** writes subtitle tracks as files next to the video, named so Jellyfin and Plex find them (`Example.en.srt`, `Example.de.forced.ass`), and can take those tracks out of the file. When that is the only change a workflow makes, the video is left alone: it is not rewritten or replaced. The Jobs page shows such a job as **Subtitles written**, and it no longer counts as a replaced file or as space saved.

![A job marked Subtitles written: wrote 2 subtitle files next to the video, and the video was kept as it is](images/subtitle-files.png)

#### Smaller fixes you may notice

After an update, a **What's new** button in the top bar lists what changed since the version you last saw. Encode audio can add a loudness-normalized stereo track so quiet dialogue is easier to hear, you can step through a job's path on its workflow drawing node by node, a plugin's finish step can send the workflow down one of several outputs, and results waiting for approval can be answered with an API token or through the MCP server.
