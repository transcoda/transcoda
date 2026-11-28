# Changelog

All notable changes to Transcoda, newest first. Generated from the notes in `.changes/` when a release is cut.

## 0.9.0 — 2026-11-28

#### Approve a result before it replaces your file

A new **Approval** finish step holds a verified result until you look at it. The job's page shows what the new file keeps and what it loses next to the original, and nothing on disk changes until you press **Approve**. Waiting jobs have their own filter on the Jobs page. If nobody answers in time (7 days by default), the result is rejected and the original kept.

![A job waiting for approval: the plan drops one audio track, Approve and Reject buttons, and a before-and-after table that marks the German audio track as removed](docs/releases/0.9.0/approval.png)

#### Sonarr and Radarr: new files start at once, damaged files get a new copy

Sonarr and Radarr can now start a job the moment they import or upgrade a file, instead of waiting for the next library check: add a webhook in their Connect settings that points at Transcoda. The steps are in the plugins guide.

Each library also has a **Damaged files** page, listing every file whose latest check found it damaged. When the library's workflow has a Replace damaged file step, a **Replace** button asks Sonarr or Radarr for a new copy.

#### Smaller fixes you may notice

Plugin settings get normal fields instead of raw JSON boxes, Verify no longer calls a healthy file damaged when a network share is briefly busy, and errors in the web UI now show up in the server's log.

### New

- A new Approval finish step holds a verified result until you approve or reject it on the job page, so nothing is replaced without your OK. Waiting jobs have their own filter on the Jobs page; a result with no answer in time (7 days by default) is rejected and the original kept.
- Each library has a Damaged files page, linked from the library: every file whose latest check found it damaged, when, and its job. When the library's workflow has a Replace damaged file step (Sonarr or Radarr plugin), a Replace button asks for a new copy.
- Sonarr and Radarr can start a job the moment they import or upgrade a file: add a webhook in their Connect settings that points at Transcoda, with an API token as the password, and the file is queued at once instead of at the next library check. Only files inside a library are queued. The steps are in the plugins guide.
- Errors in the web UI are now written to the Transcoda server's log and counted in the metrics (`transcoda_client_errors_total`), so you can see when a page fails. Reports go only to your own server, with file paths, titles and names taken out.

### Improved

- The example compose file in the repository now runs the newest release instead of the unreleased development build. If you copied it earlier and want only releases, set the image tag in your copy to latest or to a version number.
- Plugin settings that may be left empty, or that offer a fixed set of choices, now get a normal field instead of a raw JSON box, and a plugin's connection settings can show a field only when another setting needs it. A problem the server finds inside a list setting now shows under that setting.

### Fixed

- When an encode reports damage in a source that starts with frames that cannot be decoded, Transcoda now checks the right part of the source before calling it damaged.
- A job whose size gate wrote only the track changes no longer shows two size changes that seem to contradict each other. The sizes are the file that was written, and the re-encode's percent is marked as the reason it was discarded, on the job page, the run page and the Jobs list.
- Cancel on the New workflow page now goes back to the workflows list instead of a "Page not found" screen.
- The Recycle folder page lists files in name order (episode 9 before episode 10), and says "Deletes on" for the date a file will be removed instead of "Deleted on".
- Verify no longer calls a healthy source damaged when a read of the output fails for a moment, for example on a busy network share, or when the source starts with frames that cannot be decoded.

## 0.8.0 — 2026-11-27

#### Keep the track changes when the encode doesn't pay off

Until now, when an encode saved less than the size gate asked for, Transcoda kept the original and threw away everything else the workflow had changed too. The size gate has a new setting for that: set **When it saves less** to **Write track changes**, and removed languages, the default track, the track order and titles are still written, without re-encoding the video.

<img src="docs/releases/0.8.0/size-gate-setting.png" width="340" alt="The size gate's settings: saved at least 30%, and When it saves less set to Write track changes">

The job's page says when that happened, so you can tell a job that wrote only the track changes from a full encode. Files the size gate kept before are picked up again on the next library scan.

![A job whose re-encode didn't save enough: the video was kept as it is, and the German audio track was still removed](docs/releases/0.8.0/size-gate-job.png)

#### Fewer encodes that fail on the GPU first

Transcoda now checks which hardware encoders can actually run on your machine, and no longer picks VA-API on its own. Jobs on a server without a matching GPU encode in software from the start, instead of failing on the GPU for every file. When a job does fall back to software, its page says so.

#### Smaller fixes you may notice

The workflow editor warns less often about paths that never write a result, the editor's Key fits on a phone again, and HEVC encodes work in Docker Desktop on a Mac or Windows PC.

### New

- The size gate can now write the track changes when the encode saves too little: set "When it saves less" to "Write track changes" and removed languages, the default track, the track order and titles are written without re-encoding the video, instead of being thrown away with the encode. Files the gate kept before are taken again on the next library scan.

### Improved

- A job whose size gate wrote only the track changes says so on its page, and a test encode shows what a real run would write instead of the encode's size.

### Fixed

- The editor's Key fits on a phone screen again and only explains what the canvas doesn't already say: line styles, port shapes and the state badges, plus the keyboard shortcuts where you can edit.
- When a GPU encode fails and the job finishes in software, the job page's steps now say it was encoded in software instead of naming the GPU encoder.
- Matroska copies of videos with B-frames no longer fail verify with "non monotonically increasing dts". An encode that copies a cover image stored as a video track now shows its progress, and a long one is no longer stopped as "wrote no output".
- Transcoda no longer tries GPU encoders that can't run on your machine, such as NVIDIA's on a server without an NVIDIA GPU or Intel's when no GPU is passed into the container. Jobs encode in software from the start instead of failing over on every file.
- The workflow editor no longer warns that a path never writes the result when a step leaves one output open beside a connected one, such as Check source's OK on a branch that only checks files, or anywhere below Already processed's Yes. Elsewhere, a step with nothing connected at all on a path that never writes is still warned about.
- A running job with just under a minute left now reads "about 1 min left" instead of "about 60 s left".
- The automatic encoder choice no longer picks VA-API, which Transcoda can't drive yet. On machines that reached it, jobs now encode in software from the start instead of failing on the GPU first.
- HEVC encodes no longer fail with "Failed to genrate CPU mask" when Transcoda runs in Docker Desktop on a Mac or Windows PC.

## 0.7.0 — 2026-11-26

#### Browse your libraries

Open a library to see its files the way you think of them: shows, then seasons, then episodes, each with its poster, or every file in one table. Search narrows it down, and each file shows how its last job went.

![A library of public-domain films as poster cards, each with its year and the result of its last job](docs/releases/0.7.0/library-browser.png)

Every file has its own page with what it is now (container, length, video, audio and subtitle tracks), its size before and after, and every job that ran on it.

#### Run a workflow on what you pick

Select files, or a whole show or season, and run a workflow on them. Start them now, or add them to the queue to start in the library's run hours. Files the workflow already handled are left out unless you ask for them.

<img src="docs/releases/0.7.0/run-on-selection.png" width="490" alt="Running a workflow on a season: run for real or as a dry run, start now or add to the queue, and optionally include files the workflow already handled">

#### See where a job had trouble

A step that left a warning or a problem on a job, such as a webhook that couldn't be sent, now carries a badge with that message on its node in the job's workflow. When an encode stops partway, Render shows as failed with the reason, or as canceled when you canceled the job.

### New

- Open a library to browse its files as posters (shows, then seasons, then episodes) or as one table, search them, and see how each file's last job went.
- Each file in a library has its own page: what it is now (container, length, video, audio and subtitle tracks), its size before and after, and every job that ran on it.
- The API can now list a library's shows, seasons, movies and files, each with the result of its latest job, and show one file with all its jobs.
- Select files in a library, or a whole show or season, and run a workflow on them: start them now, or add them to the queue to start in the library's run hours. Files the workflow already handled are left out unless you ask for them.

### Improved

- Calmer pages: the current menu item no longer competes with the main button, the "page not found" screen offers a way back to Workflows or Jobs, and the API token scopes are a simple checklist.
- Easier to read and use: form fields have clearer edges, small text is larger, numbers line up in tables, the workflow editor and a job's trace open at a readable zoom, and keyboard focus never hides under the top bar.
- An episode on the Jobs page now shows the most specific poster beside it: its own (`<episode>-poster.jpg`), else its season's (`poster.jpg` in the season folder, or `season03-poster.jpg` and `season-specials-poster.jpg` in the show folder), else the show's. Shows with only season posters now get one too.
- Icons all use the same line weight now, so small icons in chips and tables no longer look heavier than the ones beside them.
- On Jobs, "Needs attention" now comes first and stands out, the weekly charts line up, and a dry run's status fits on one line.
- A library's name on the Libraries page is now a link, with a focus ring, that opens that library.
- The library browser opens faster on large libraries because each file now remembers its latest job.
- On a phone, a file or job page shows a long path on one line with the file name in full, and Show full path reveals the whole path.
- Show cards on the Library page now use the show's own poster, also for shows processed before this update, and fall back to a season or episode poster when the show folder has none.
- A long workflow on a job's page shows its steps as larger icons, so they are easier to tell apart.
- A step that left a warning or a problem on a job, such as a webhook that could not be sent, now shows a badge with that message on its node in the job's workflow and in its step list.

### Fixed

- An open library page shows titles and posters as they are found, without a refresh.
- When a library's folder can't be reached, for example an unmounted share, browsing it or running a workflow on its files says so and offers to try again, instead of saying it wasn't found.
- While a file encodes, the job's workflow now lights Render, and when the encode is stopped partway it marks Render as failed with the reason, or as canceled when you canceled the job, instead of saying it didn't run.

## 0.6.0 — 2026-11-18

#### Jobs show titles and posters

The Jobs list is now a table that shows each job by its show or movie title, with the episode code or the year under it and a poster beside it. Titles, episode names and posters come from the `.nfo` and `poster.jpg` files that Jellyfin, Kodi, Sonarr or Radarr already write next to your media. Without them, Transcoda works the title out from the file name. The file name is still one hover or click away, and the job page opens with the same poster and title.

![The Jobs table: public-domain films and shows with their posters and titles, then library, workflow, status, result and when](docs/releases/0.6.0/jobs-table.png)

#### See why jobs fail

Prometheus metrics now count failed jobs per library by why they failed: interrupted, encode, verify, replace and the other reasons. The Grafana dashboard has a new "Failures by reason" panel.

### New

- Prometheus metrics now count failed jobs by why they failed (for example interrupted, encode, verify or replace), and the Grafana dashboard has a "Failures by reason" panel. Jobs that failed before this update show as "unknown".

### Improved

- Each installed plugin on the Plugins page now lists the hosts it connects to, the same list the install dialog shows. Plugins built before host lists existed say that their hosts aren't listed.
- The Jobs list is now a table that shows each show or movie by its title, with a poster when one sits next to the file. Titles, episode names and posters are read from the `.nfo` and `poster.jpg` files that Jellyfin, Kodi, Sonarr or Radarr write; without them, Transcoda works the title out from the file name.
- The Docker image now runs Node.js 26, the current long-term support release.

### Fixed

- The Jobs page fits narrow windows without anything overlapping. The queue buttons move under the title instead of squeezing it. The Today tiles and the weekly charts wrap into two columns instead of squeezing into one row. A long status such as "Would replace if it saves ≥ 25%" wraps inside its column instead of running into Result. When the table is short of room it hides Library and Workflow, and with running jobs also When, so it fits a 1024 px window beside the sidebar. Both values are still on each job's page. On narrower windows the table scrolls sideways inside its box.
- On a job's workflow view, the output label of the running node no longer disappears where the progress fill covers it.
- Verify no longer fails with "the end of source stream cannot be read" on large Matroska files. Reading the end of an audio track used to read the whole file from its start, which took longer than the verify time limit on a large remux.

## 0.5.0 — 2026-11-15

#### Chart Transcoda in Grafana

Transcoda now serves Prometheus metrics: the queue, jobs by state and outcome, space saved per library, hours of video encoded, encoder and GPU load, and the recycle folder's size. Point Prometheus at `/metrics` with an API token that has only the new `metrics` scope, then import the ready-made dashboard from `examples/grafana`. The metrics guide in `docs/metrics.md` walks through both, plus a Home Assistant sensor that reads a short status summary.

![The Transcoda dashboard in Grafana: queued and running jobs, space saved, recycle folder and free scratch space on top, then encoder load, GPU video engines and job duration over the last hour](docs/releases/0.5.0/grafana-dashboard.png)

#### See where a plugin connects before you install it

The install dialog now lists the hosts a plugin connects to, such as api.themoviedb.org, or the server address you enter in its settings for Sonarr, Radarr and the other media apps. Transcoda's HTTP client lets a plugin reach only what is listed there. An update that would connect to a new host asks first and marks that host as new.

![The install dialog for the TMDB plugin: source, signature, checksum and build proof, then "Connects to" with api.themoviedb.org](docs/releases/0.5.0/plugin-hosts.png)

### New

- The install dialog shows which hosts a plugin connects to, such as discord.com or the server address you enter in its settings. An update that connects to a new host asks first and marks that host as new. This needs both versions to list their hosts in the catalog; versions built before host lists show "Not listed" and update without that question.
- Chart Transcoda in Grafana: the server now serves Prometheus metrics at `/metrics` (queue, jobs by state and outcome, space saved per library, hours of video encoded, encoder and GPU load, recycle folder size), and a ready-made Grafana dashboard is in `examples/grafana`. Create an API token with the new `metrics` scope for Prometheus to read it; set `TRANSCODA_METRICS=false` to turn it off.
- Home Assistant and other pollers can read a short status summary at `/api/v1/system/status` (queue, running jobs, space saved, free scratch space) with a `metrics` token. The metrics guide has a copy-paste sensor setup.

### Improved

- UI text now uses American spelling consistently, for example "canceled", "color" and "license". The Open-source licenses page moved to a new address; the old one still opens it.
- When a plugin doesn't install or doesn't start, the error in the install dialog now links to a short guide on finding the server log and the plugin's own lines in it.
- Every size in Transcoda now uses the same decimal units (1 GB = 1,000,000,000 bytes): Settings shows the minimum free space as "5.00 GB" instead of GiB, and the File matches step reads its MB values the same way. Set the minimum free space with the new `TRANSCODA_HEALTH_MIN_FREE_GB`; the older `TRANSCODA_HEALTH_MIN_FREE_GIB` still works. Likewise the decode memory limit is now set with `TRANSCODA_DECODE_MEMORY_GB`, and `TRANSCODA_DECODE_MEMORY_GIB` still works. The default margins are now 5 GB instead of 5 GiB.

## 0.4.0 — 2026-11-10

#### Get your original back

Transcoda has always kept the original in the library's recycle folder before it replaces a file. Now you can use it without leaving Transcoda.

The new **Recycle folder** page in the main menu shows what each library's recycle folder holds and when each file will be deleted. A file can go sooner if the recycle folder takes up more than its share of the disk, which can also happen when other files fill the disk up; the oldest originals are deleted first. From there you can restore an original, put Transcoda's version back if you change your mind, delete one file or empty the folder.

![The Recycle folder page: six originals in the Movies library's recycle folder, each with the day it will be deleted and a Restore original button](docs/releases/0.4.0/recycle-folder.png)

On a replaced file's job page, **Restore original** does the same for that one file. The workflow that converted it leaves the restored file alone from then on, so the next scan won't convert it again unless you ask with **Process again**.

![A replaced file's job page: 367 MB down to 100 MB, with Restore original and Process again in the header](docs/releases/0.4.0/restore-original.png)

#### Run a workflow again, on purpose

Scan now skips files that an older version of the same workflow already processed, as long as they haven't changed since (a file copied to another disk counts as new), so activating a new version no longer runs it over your whole library again. When you do want that, scan the library and use **Process again** on that scan's run page: it queues the files the scan skipped as already processed in one go.

### New

- A run's page now has Process again, which queues the run's Already processed files once more in one go, and an Already processed file's note now points to Process again. On a job whose workflow has no active version, the job page offers only Dry run again.
- A new Recycle folder page in the main menu shows what each library's recycle folder holds and when it will be deleted. From there you can restore an original, put Transcoda's version back after a restore, delete one file, or empty the folder.
- A replaced file's job page has Restore original, which puts the original back from the recycle folder and moves Transcoda's version there instead. Transcoda leaves a restored file alone until you use Process again.

### Improved

- Settings → About links the Transcoda version to its release notes on GitHub. A development build links to the commit it was built from.
- A build that isn't a release, such as the `main` image, now shows `-dev` after the version of the last release, and the published `main` images also add the commit they were built from (for example `0.4.0-dev+16ce86f`), so it is no longer mistaken for the release. Release images show the plain version.
- The Jobs page lists each lane on its own line, with long file names cut short, and a job that is encoding now shows a turning icon, while a planned job waiting for its turn shows an hourglass.
- The workflow editor is easier to read: settings show plain option names and their defaults the same way for every node, a node you add is selected right away, and a past version you can't activate no longer offers to.
- Bitrates read the same everywhere on the job page, such as "3.3 Mb/s" or "160 kb/s". Before and after shows frame rate and HDR on both sides and leaves out bitrates it doesn't know instead of showing a dash. Dry runs say what a real run would write, and finished jobs say what they wrote, in the steps and on the flow.
- The Jobs list can show only real runs or only dry runs, its lanes read "Encoder" and "Quick tasks", and a job's own Pause is hidden while the whole queue is paused. The run page keeps a steady set of tiles, its summary counts every file, and rows no longer repeat the outcome, sizes or the Dry run badge.
- On the Libraries page, the workflow that feeds a library now opens with a click, Scan now names the library's run hours, and the "already finished" option reads the same in Scan now and Dry run. Dialog titles have a divider so scrolled content no longer slides under them, and on a phone a job's workflow drawing starts closed below its steps.
- The plugin install dialog now says what a plugin does and shows its full checksum with a Copy button, and a plugin that fails to start says so plainly. In Settings, the Open-source licences page has a way back to About, and an API token's expiry date is spelled out.
- The Workflows list now has a Trigger column that shows what starts each workflow: a library (by name), a webhook, or a file you pick by hand.
- Scan now no longer queues files that an older version of the same workflow already processed, for example after you activate a new version. Use Process again to run such a file anyway. It also skips a file that another run is still processing, so two jobs never work on the same file at once.
- In Settings, the current section is now marked by a green icon instead of a green bar.

### Fixed

- Check source and verify no longer read a cover image stored as a video track. On such files (for example one an earlier conversion turned from an attachment into a video track) the check could use more and more memory until the server slowed to a crawl. As a safety net, these checks are now stopped if ffmpeg uses more than 4 GiB of memory (or half of the container's memory, if that is less); the job then fails with a reason that says so, and the file is never marked as damaged. The limit can be changed or turned off with `TRANSCODA_DECODE_MEMORY_GIB`.
- The editor's Tidy up and minimap buttons now show their icons instead of a solid block.
- With an Intel GPU, a video its decoder can't read (such as 4:2:2) now still encodes on that GPU instead of falling back to the CPU, and a job no longer waits for a GPU it can't use. The GPU order in Settings now lists only the GPUs that can encode. A custom workflow that sets `-hwaccel qsv` now decodes and encodes on the Intel GPU the job was given.
- A job that goes back to the queue (Retry failed, a restart, or another GPU after a failure) no longer says "Encoding on GPU" while it waits.
- A file that came out bigger than its original is no longer shown as a saving. A kept file now reads "Grew by 18.9% (gate ≥ 15%)" instead of "saved only -18.9%". A day where files grew shows "Grew 104 B" in the Jobs header, without the green colour of a saving. The size gate's reason reads the same on the Jobs list, the run page and the job page.
- A plugin's path mappings fit a phone screen: each mapping is its own block with a labelled field for each side, its buttons on their own row and the Test mapping answer below them. The help line above them now names the two paths in the order of the fields.
- A file Transcoda can't read now fails with a plain reason, such as "The file couldn't be read: it isn't a valid video file", instead of the full ffprobe command and output. The command and output are in the job's log, and a long reason on the Jobs page is cut to two lines.
- A mistyped Settings address now says "Page not found" in the browser tab too, and an unexpected sign-in failure reads "Couldn't sign in. Try again." like the other sign-in messages.
- A run's page now says why its waiting files don't start, in the same words as the Jobs page: "Queue paused" while the queue is paused, and a Paused chip on a job you paused yourself.

## 0.3.0 — 2026-11-02

### New

- The new Already processed step checks whether a file has already been through a workflow, this one or another, in any version or a specific one. It recognises the files Transcoda wrote, even after they replaced the original, and also identical copies of a file, for example one that was moved to another drive or downloaded again. Transcoda writes its files exactly as before; nothing is added to them.
- Transcoda tells you when a new version is out: Settings gets a badge in the menu, and Settings → About shows what the new version brings and the command to update. It checks GitHub every 6 hours and never updates on its own; set `TRANSCODA_UPDATE_CHECK=false` to turn the check off.
- Damaged downloads can now be handled in the workflow. Every workflow gets a Render step; turn on its Quality check and a file whose source turns out to be damaged takes a new Damaged output instead of failing, where Sonarr or Radarr can replace it. The new Check source step reads a file once and sends damaged files the same way before any time is spent encoding.
- The Jobs page has a Cancel all button next to Pause queue. After you confirm, it cancels every queued, running and paused job, in the chosen library or in all of them. Running encodes stop and their partial output is deleted, so their originals stay untouched. Jobs already replacing their file finish.
- Libraries now watch their folder, so a new video is queued as soon as it has finished copying instead of at the next 15-minute check. You can turn this off per library under Advanced. A network share (NFS or SMB) that another machine writes to sends no notice of new files, so those libraries still rely on the 15-minute check.
- Transcoda now checks for plugin updates in the background and shows how many are waiting next to Plugins in the menu. An update that doesn't affect any workflow installs with one click, and the Updates tab has an Update all button.

### Improved

- In the editor, a step with more than one file output, such as Check source with OK and Damaged, now names each output instead of showing "file" twice. The search for adding a step shows a short description under each step and marks the text you typed.
- An encode that stops writing output is now stopped after an hour instead of running on and using more and more memory. If it never wrote anything, the job fails with a reason that explains why; if it stopped partway (for example a network share that hung), the job is tried again, on another GPU or in software when the GPU was encoding. Slow encodes keep writing output and are not affected; the limit can be changed or turned off with `TRANSCODA_ENCODE_STALL_MINUTES`.
- Every Docker image now comes with a signed record of how it was built and a list of its packages, so you can check that it really came from the Transcoda repository: `gh attestation verify oci://ghcr.io/transcoda/transcoda:latest --repo transcoda/transcoda`. Release pages carry both as files too.
- Testing a Radarr or Sonarr connection now warns when one of its root folders isn't inside any of your libraries, and suggests the path mapping to add, so lookups that would fail show up at setup.
- A step can now be reached from several branches: connect more than one line into its file input, for example one Replace damaged file step after both Damaged outputs, instead of adding the step once per branch. Saved workflows that showed an error for a file input with several connections are now valid.
- The Plugins page matches the rest of Transcoda: the same status chips and headings, and empty tabs and a blocked count of 0 are left out.
- Pages look and read more alike: one chip style where "Kept original" and other no-change outcomes are a quiet grey outline, one heading style, plain stat tiles, and dates like "8 min ago" or "Oct 25". The Jobs page fits the list above the fold, with the 7-day charts and the encoder's last hour side by side and the queue controls in the header; every row opens its job with one click. A run's page leads with what it saved and lists its files without the extra columns, as cards on a phone. The job page shows the result right under the header: what changed, or why the file failed or was left alone, in plain words, with the raw command and log one click away. Empty sections are gone. The workflow editor's top bar is calmer: Save is the one lime button, and Run on a file, Activate and Save with a note live in the ⋯ menu. The version pill says whether that version is active, and the right panel shows only the issues list until you select a node. New workflow shows the chosen kind with a lime outline and puts Create on the right. Libraries keep the path on one line, show recycle and hardlink settings only when changed, and show each library's workflow with the same Active pill as the Workflows page. Settings show one heading and only the values you've changed, with server-set values tucked away. Sign in names the server once.
- The Workflows list is easier to scan: active workflows come first, each row shows which library it processes, and a warning appears next to the name only when a workflow has errors, can't run or uses an outdated sub-workflow. A newer version that isn't active yet shows as "v3 not activated", which you can click to activate it.

### Fixed

- A cover image stored as a video track (for example one an earlier conversion turned from an attachment into a one-frame video) is now copied instead of encoded. Encoding it held back the whole output, so a job could run for hours with an empty output file while ffmpeg used more and more memory. Turning off "Keep cover images" now removes all cover images and poster tracks: these image tracks, and also plain JPEG or PNG poster tracks next to the video, which it used to keep.
- Decode errors in a file's DTS audio are now recognised as a damaged source, so the original is kept and the job says why, instead of failing with raw ffmpeg output.
- Libraries now pick up new videos on their own: a minute after Transcoda starts and then every 15 minutes, each library with an active workflow queues the files it hasn't seen yet, so you no longer need to press Scan now. Files still being copied wait for the next check, and files Transcoda already processed or wrote are not queued again. A copy of one at another path counts as a new file; the Already processed step can still recognise it by its content. The first check after updating also queues the files in a library that was never scanned, except files you already ran a dry run on; Scan now queues those.
- A scan no longer queues the files Transcoda itself wrote, where it wrote them. A file a workflow already replaced is now marked Already processed for that workflow version, like the original was, instead of being queued and checked again. Run with force to process it anyway.

## 0.2.1 — 2026-10-29

### Fixed

- After an update, the browser now loads the new version of Transcoda right away instead of sometimes running the previous one from its cache until a hard reload.
- Security fixes in two libraries the server uses to read requests (body-parser and fast-uri).

## 0.2.0 — 2026-10-26

### New

- Transcoda can now encode on Intel Arc and other Intel GPUs with Quick Sync next to NVIDIA ones. Set the order in Settings → Queue: a job goes to the first free GPU, so the second card only works when the first is busy.

## 0.1.0 — 2026-10-25

### New

- The first release of Transcoda: build ffmpeg workflows in a visual editor, try them on one file with a dry run that writes nothing, then let them work through your library. Every result is checked before it replaces an original, and the original goes to a recycle folder.
- Three ready-made examples to start from: Save space, Play everywhere and Keep my languages. Each opens with a note that says what it does and what to change, and shared values let one list of languages feed every node that needs it.
- The Jobs page shows what is running, how much space you have saved, the last 7 days and a live graph of the encoder. Each job's page compares the file before and after and draws the path it took through the workflow.
- NVIDIA, Intel and AMD encoders are found and used automatically, with one CPU retry if a GPU encode fails. Settings → Queue and engine picks the encoding device; with several NVIDIA GPUs each one encodes a job of its own.
- Official plugins for Sonarr, Radarr, Jellyfin, Bazarr, Seerr, TMDB, ntfy and Discord install from the Plugins page. They are signed and each runs in its own sandbox. Plugin authors can install the SDK from npm as `@transcoda/sdk`.
- Scan a library in one click, let the queue run only in the hours you choose, or start a workflow from a webhook. A REST API and an MCP server let scripts and AI assistants check jobs and build workflows; activating a workflow always stays with a person.
- Transcoda has numbered releases. The Docker image is tagged `latest`, `0.1` and `0.1.0`; `main` is the newest unreleased build.
