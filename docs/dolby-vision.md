# Convert Dolby Vision

Many TVs, streaming sticks and players cannot show Dolby Vision profile 7, the kind on UHD Blu-ray discs: they fall back to plain HDR10 or show nothing at all. Profile 8.1 plays on far more of them. The **Convert Dolby Vision** action turns a profile 7 video into profile 8.1 without encoding the picture again:

- The HDR10 picture (the base layer) is kept exactly as it is. A player without Dolby Vision shows it as HDR10, as before.
- The Dolby Vision metadata is rewritten for profile 8.1 with [dovi_tool](https://github.com/quietvoid/dovi_tool).
- The enhancement layer is left out: profile 8.1 has no place for it.

Audio, subtitles and the other tracks are untouched unless other steps change them.

## Which files it converts

| The video is | What happens |
| --- | --- |
| Profile 7 with a minimal enhancement layer (MEL) | Converted. A minimal layer carries no picture detail, so nothing you can see is lost. Most profile 7 films are like this. |
| Profile 7 with a full enhancement layer (FEL) | Skipped by default, with the reason on the job page. See below. |
| Profile 8 | Left alone: it already is the profile this node makes. |
| Profile 5 | Left alone, with the reason. See below. |
| Not Dolby Vision, or not HEVC | Left alone. |
| Profile 7 with its enhancement layer in a second video track | Left alone: only files with everything in one track are converted. |

To tell a minimal layer from a full one, Transcoda reads three short samples spread through the file when the job starts (two seconds each). If any of them has a full layer, the file counts as FEL.

## Full enhancement layer (FEL)

Some profile 7 films carry a full enhancement layer: extra picture information that a profile 7 player combines with the HDR10 picture. Profile 8.1 cannot hold it. Converting such a file throws that information away for good, and on some films the picture can then look a little brighter or darker than the film intended.

So the **Full enhancement layer (FEL)** setting is **Skip** by default: those files are left as they are, and the job page says why. Choose **Drop** to convert them anyway; the job page then notes for each file that the extra detail was lost. The original goes to the recycle folder as usual, so you can get it back until the folder is emptied.

## Profile 5

Profile 5, common on streaming downloads, has no HDR10 picture inside: its picture is stored in Dolby's own colour format, which only a Dolby Vision player shows correctly. Making it profile 8.1 would mean encoding the whole picture again, and dovi_tool only rewrites metadata. Convert Dolby Vision leaves profile 5 files alone and says so on the job page.

## With Encode video

Only a copied video keeps its Dolby Vision. When an Encode video step before Convert Dolby Vision encodes the video, the file is skipped ("an earlier step encodes it"). When an Encode video step after it encodes the video, the conversion is dropped and that step says so. With Encode video's default **Skip encoding when** "already HEVC", a profile 7 film is copied and the conversion goes ahead.

## What it costs

The conversion reads and writes the whole video a few times before the file is put together, so a job takes a little longer, and the transcode folder needs room for about two more copies of the video while it runs. The job shows "Converting Dolby Vision" during that step.

## Requirements

The Docker image includes dovi_tool and mkvmerge (MKVToolNix), which the node runs. Outside the image, install both and set `TRANSCODA_DOVI_TOOL_PATH` and `TRANSCODA_MKVMERGE_PATH` if they are not on the `PATH` ([environment variables](env.md)). Without them the node shows as unavailable in the editor, with the reason.
