# Likely savings

A library's Statistics page can estimate about how much space a workflow would save if it ran on the library's files now. Pick a workflow (the one that feeds the library comes first), press **Estimate**, and the page follows the estimate while it runs. The answer is a range, labelled as an estimate, with what it rests on.

Nothing is encoded and nothing is read from disk for it. It works from what Transcoda already knows: the probe it stored when it last read each file, and the results it measured on earlier runs.

## How it is worked out

1. **Which files it would encode.** The workflow is walked on each listed file the way a dry run walks it, from the stored probe: every condition decides, every action plans, and the plan says whether the file would be encoded and replaced. The version used is the active one, or the newest when the workflow is not active (what a dry run uses).
2. **What kind of file each one is.** A file the workflow would encode belongs to a kind: its source's video codec and resolution class (as on the Statistics page), and the video encoder and settings the plan names (quality or target bitrate, preset, pixel format, scaling, deinterlacing). Encode video's **Never increase bitrate** cap is left out: it caps each file at its own source's bitrate, so with it in, no two files would be of one kind.
3. **How much that kind shrinks.** Every measured result of the same kind counts, from any workflow and library: real runs that replaced the file, real runs that kept the original after encoding (a size gate or a rejected approval: the output was measured all the same), and test-encode dry runs. The newest 5000 results are read.
4. **The range.** For each kind with at least 5 results, the range is the middle half of the measured output sizes (the 25th to the 75th percentile of output size divided by source size), applied to each file's size now. "In the middle" is the median. When a size gate comes before the replace, a ratio that saves less than its minimum counts as no saving, as the gate would keep the original. The library's range is the sum over its files.

Read the range as: "if each file shrank like the middle half of the files of its kind measured so far". It is not a promise; a file can land outside it.

## What is left out of the range

Every listed file is counted once, in one of these rows:

| Row | Means | In the range |
| --- | --- | --- |
| Would encode: estimated | Encoded and replaced, of a kind with enough results | yes |
| Would encode: not enough results yet | Of a kind with fewer than 5 results: shown as "Not enough results yet" rather than a guess | no |
| Would change tracks only | Replaced without encoding the video (a remux, tracks removed): the saving depends on the tracks and is not estimated | no |
| Would not replace | Nothing to do, or the path keeps the file or writes the result elsewhere | no |
| Already processed by this workflow | A real run of this workflow already ended on this file, so it would not run again | no |
| Could not tell | The walk stopped: a plugin step that decides or plans (see below), or a step that failed. The most common reasons are listed. | no |
| Not read yet | No stored probe of what is there now | no |

**By kind of file** lists each kind with its number of results, the middle half of its output sizes and its range.

## What the walk answers without reading the file

A dry run reads the file for a few steps. The estimate does not, so these steps answer as follows:

- **Check source** finds the file sound (its check decodes the whole file).
- **Encode video's auto crop** finds no black bars (it samples the video). Results with a crop still count for their kind: cropping is left out of the kind.
- **Already processed** looks the file up by its identity (size, time, inode), not by its content hash.
- **Plugin steps** that decide or plan (a condition, a data source, an action) are not run: they may ask a service once per file, tens of thousands of times. A file that reaches one counts as "Could not tell". A plugin's finish step (a notification, a media server refresh) changes no size and is skipped.
- **Embed subtitles** finds no subtitle files next to the video (looking would read every folder of the library). A subtitle file adds little to a file's size.
- **Extract subtitles** finds no file in the way of the subtitle files it would write (looking would read every folder too).
- **Approval** is taken as approved.

## Why a range from measured results

Every scanned file has already been through the workflow that feeds its library, and the files it did not replace were skipped or kept on purpose. A ratio taken from past results and applied to the whole library would count savings the workflow already decided not to make. So the estimate first asks what the workflow would do to each file now, and only sizes the files it would encode, each by results of its own kind, with a floor on how many results a kind needs.

## Running time

The estimate runs in the background on the server, a little at a time, so the server keeps working while it runs. A library of 50,000 files takes about 10 seconds on a laptop. Starting a new estimate stops the one before; **Stop** ends it. The result stays until the server restarts, with the time it was made: it does not follow later changes, so estimate again after a scan or a run.
