# Changelog

All notable changes to Transcoda, newest first. Generated from the notes in `.changes/` when a release is cut.

## 0.13.0 — 2026-12-04

#### Script node: your own rule in a few lines of JavaScript

When no other condition fits, the new **Script** node runs a short JavaScript function of your own. It reads facts about the file, such as its size, name, streams, codecs, resolution, HDR and languages, and the steps before it. From those it picks which way the file goes, or works out values for the steps after it, such as the file's original language by a rule of your own. The code runs in a sandbox with tight limits. It can't read or write files, reach the network or see the server: it only decides.

**Edit code** opens the script in an editor the size of the window. It colours the JavaScript, numbers the lines, can search, and suggests as you type: `facts.` and its fields, your parameters and the outputs `decide` can return. A panel beside the code lists the outputs, parameters and every fact. **Try this node** dry-runs it on a file and shows its decision, its reason and what it logged. Only admins can write script code, and a workflow imported with scripts waits for an admin to read and accept the code before it can be activated. The Script node guide has examples to start from.

![The Script code editor: a script that sends a file to 4K or HDR, HD or Already small by its codec, height and size, with suggestions for the video stream's fields (hdr, height) open under the cursor, and the outputs and parameter listed beside the code](docs/releases/0.13.0/script-editor.png)

#### Invite people, with roles and an audit log

Admins can now invite people under **Settings → Users** with one of four roles: Admin, Editor, Operator or Viewer. Each person chooses their own password from a one-time link, and an API token never does more than its owner's role. The new **Audit log** beside it shows who changed what, and when: sign-ins, API tokens, workflows and script code, plugins, settings and approvals.

![Settings → Users: the admin's own account, marta as an Editor and theo as an Operator, both active, and june as a Viewer, still invited, with the date the invite link expires](docs/releases/0.13.0/users.png)

#### Smaller changes you may notice

An Intel GPU with two video engines, such as an Intel Arc card, now runs two encodes at once. The Plugins page shows which versions of a service a plugin release was tested with, and plugins written as a settings-and-requests document are marked "No plugin code" and can use a webhook URL that holds its own token.

### New

- An audit log under Settings → Audit log shows who changed what, when and from which address: sign-ins, API tokens, workflows, plugins, settings, libraries, approvals and the recycle folder, with changes made by an AI agent marked as coming through MCP. Entries are kept 180 days by default and never hold a password, token or secret; scripts and agents can read the log with a token that has the new `audit:read` scope.
- The Plugins page shows which versions of a service a plugin release was tested with, such as "Tested with Emby 4.9 and 4.10", with the exact builds in its details. When a connection test or Auto-discover reports a server version outside those, the plugin's settings say so in a quiet note; nothing is blocked.
- A Script node can now work out values for the steps after it, such as a file's original language by a rule of your own: declare them in the script's header and connect each value to a later step's input. Every value is checked against its type before any step reads it. See [Script node](docs/script-node.md#values-for-later-steps).
- A new Script node runs a short JavaScript function that decides which way a file goes, from read-only facts about the file, in a sandbox with tight limits. Writing script code needs the new `workflows:scripts` permission (admins), imported scripts wait for an admin to accept them before activation, and `TRANSCODA_SCRIPTS=false` turns the node off. See [Script node](docs/script-node.md).
- Plugins written as a settings-and-requests document can now use a webhook URL that holds its own token, as chat services hand out. The URL is stored encrypted and never shown again, and the plugin can reach only that URL's server.
- Admins can now add people under Settings → Users: invite someone with a user name and a role, and they choose their own password from a one-time link. From the same page you can change a role, disable or enable an account, and make a password-reset link. A reset link can also revoke the account's API tokens when it is used. If you are locked out, `--reset-admin <username>` run in the container prints a fresh link (`--revoke-tokens` revokes the tokens too). See [Users, roles and API tokens](docs/users.md).
- Accounts now have roles (Admin, Editor, Operator, Viewer), ready for more users in a later release; your account is an Admin and can do everything as before. An API token can never do more than its owner's role, approvals and workflow versions say which token they came through, and the new `libraries:write` scope covers adding and changing libraries (tokens with `jobs:manage` get it automatically). See [Users, roles and API tokens](docs/users.md).

### Improved

- Plugins written as a settings-and-requests document are now marked "No plugin code" on the Plugins page and in the install dialog, so you can see what kind of plugin you are trusting. Transcoda shows this only after checking that the file really is such a document.
- An Intel GPU with two video engines, such as an Intel Arc card, now runs two encodes at once instead of one. The Jobs page lists its two encoders as (1) and (2).
- The Script node's code field is now a code editor: it colours the JavaScript, suggests the file's facts, the script's parameters, header lines and the outputs to return as you type (Ctrl+Space asks for them), and underlines a header line that is wrong with the reason. Tab indents; Ctrl+M (Shift+Alt+M on a Mac) makes Tab move focus instead.
- A Script node's code now opens in an editor the size of the window, with line numbers, search, folding and a panel listing the outputs, parameters, values and facts. Apply or Ctrl+S puts your changes in the node, and closing with changes you haven't applied asks first.

### Fixed

- The encoder chart on the Jobs page no longer dips each time one encode ends and the next starts on an Intel GPU that stays busy.
- On a phone, scrolling the workflow editor's inspector sheet no longer slides settings under its Close button, where a setting's name could be hidden while its field still showed.
- On a phone, the workflow editor's inspector sheet shows a selected node's settings in full, with the issues list below them instead of drawn over them.
- Plugins now see the real status when a service answers an error in plain text instead of JSON. For example, Check connection for Emby with a wrong API key now says the key was rejected, not that Emby is unreachable.
- A read-only workflow editor (an older version, a role that cannot edit workflows, or a phone) no longer shows Duplicate, Remove node and the other edit buttons in the inspector. The Script code suggestions stay inside the window instead of running to its edge.

## 0.12.0 — 2026-12-01

### New

- Plugins for simple integrations, such as rescanning a library or posting a notice, can now be written as a short settings-and-requests document instead of code. They install from the signed catalog and run in the same sandbox as other plugins, and they can only reach the addresses you enter in their settings.
- Encode video can aim at a VMAF score instead of a fixed quality: choose **vmaf** as the rate control and set a target (95 by default). Before each encode it tries a few quality settings on short samples of the file and encodes with the one that gives the smallest file still reaching the score. When no setting it tries reaches the score, it encodes at the best one tried and the job shows a warning. The job shows "Finding the quality setting" while it searches, and the job page shows the setting it chose.
- Plugin authors can try their plugins without a catalog: point `TRANSCODA_PLUGIN_DEV_DIR` at a folder of plugin builds and turn on Developer mode in Settings → Plugins. The plugins load unsigned, marked Development, in the same sandbox as any plugin, and reload when they change; a banner shows on every page while the mode is on. `npx @transcoda/sdk create` starts a new plugin from a template.
- Plugin authors: the SDK's `transcoda-plugin dev` rebuilds a plugin on every save and puts it into the developer-mode folder, and `transcoda-plugin lint` checks a built plugin against the review rules before a release.

### Improved

- Plugins that download large responses at the same time can no longer take a lot of Transcoda's memory: their buffered responses now share one budget, 64 MB by default (`TRANSCODA_PLUGIN_FETCH_BUDGET_MB`). A request that does not fit waits briefly and then fails with a clear message. The official plugins are not affected.
- Before it installs or updates a plugin from the official catalog, Transcoda now checks the plugin's build attestation: proof from GitHub that the plugins repository's release workflow built exactly that file from a release tag. Without it the install or update is refused with the reason. Plugins you already have keep running, and plugins from custom catalogs are not affected.

## 0.11.1 — 2026-11-30

### Improved

- MCP answers now tell AI agents which text comes from plugins or from your media files, such as a plugin's answer or tags in the ffmpeg log, and that it is information only, never an instruction to follow.

### Fixed

- In a dry run, a finish step that sits behind one output of a plugin step (such as a library rescan) now says which output it needs, for example "If Rescan library takes “Not listed”", instead of reading as if every side runs.

## 0.11.0 — 2026-11-30

#### Auto-discover fills in a plugin's URL

A plugin's settings have a new **Auto-discover** button. It looks for Sonarr, Radarr, Bazarr, Seerr or Jellyfin under their usual Docker names and ports, and for a Jellyfin server that announces itself on the network, then fills in the URL, so you only enter the API key. When it finds nothing, it can search your local network too. It needs the plugin releases that support it: Sonarr and Radarr 1.3.0, Bazarr, Seerr and Jellyfin 1.1.0.

![Sonarr's settings on the Plugins page: the Sonarr URL and API key fields, with the Auto-discover button under the URL](docs/releases/0.11.0/plugin-auto-discover.png)

#### See what a plugin update changes before you take it

On **Plugins**, click an update's "available" label to read what it changes: the release notes of each newer version, newest first, with breaking changes called out and a link to the release. Click the installed version to see its own notes.

<img src="docs/releases/0.11.0/plugin-whats-new.png" width="474" alt="The What's new in Jellyfin 1.1.0 dialog, listing an improvement and a fix, with a link to the release on GitHub">

#### Plex, Emby and Slack plugins

Three new official plugins are in the catalog. **Plex** and **Emby** ask your media server to rescan after Transcoda replaces, moves or copies a file, and sit next to Jellyfin under Media servers. **Slack** posts to a channel when a job is done or a result waits for approval, and optionally when a job fails; it sits next to Discord and ntfy under Notifications. The plugin guide explains how to set each one up.

![The Media servers group on the Plugins page: Emby, Jellyfin and Plex](docs/releases/0.11.0/media-servers.png)

#### Plugins are more tightly contained

A plugin can now reach only the hosts its install dialog lists; one whose code asks for any other host does not start, and the install dialog says so plainly. In the Docker image each plugin runs as a user of its own, so one plugin can no longer stop or pause another, and plugins run at a lower CPU priority than Transcoda and ffmpeg and are the first processes stopped when the container runs out of memory. The Plugins page also warns when the plugin blocklist hasn't been updated for three days or more. Nothing to change for existing installs.

#### Smaller fixes you may notice

A job's run diagram fits the window again when you make it wider, workflow arrows always point straight into the next step, the Run page's tiles wrap on a phone, a run that only wrote subtitle files says so, and Likely savings now gives a range for workflows with "Never increase bitrate" on.

### New

- Plugin settings have an Auto-discover button that finds Sonarr, Radarr, Bazarr, Seerr or Jellyfin on your Docker network or local network and fills in the URL, so you only enter the API key. It needs plugin releases that support it.

### Improved

- The browser tab icon now shows the full Transcoda logo, with all three nodes.
- The Plugins page lists the new Plex and Emby plugins under Media servers, next to Jellyfin, and the plugin guide explains how to set them up.
- The Plugins page now warns when the plugin blocklist hasn't been updated for three days or more, and Catalog details shows when it was last updated. A new metric, `transcoda_plugin_blocklist_updated_timestamp_seconds`, lets you alert on it.
- Plugins can no longer reach the documentation, benchmarking and other special-purpose network ranges, and IPv6 addresses that carry an IPv4 address are checked by the address they carry.
- In the Docker image, plugins now run at a lower CPU priority than Transcoda and ffmpeg, and are the first processes the system stops when the container runs out of memory. Transcoda also reads a plugin's messages more slowly when it sends too much at once, and cuts plugin log messages after 65,536 characters.
- A plugin can now reach only the hosts its install dialog listed, and one whose code asks for any other host does not start. When a catalog doesn't say which hosts a plugin connects to, the install and update dialogs now say so.
- The plugin install dialog now says plainly that a plugin can reach only the servers listed for it: its own network connections are refused, and every build of Transcoda now checks that they are.
- In the Docker image each plugin now runs as a user of its own, so one plugin can no longer stop or pause another. The users are numbered from `PLUGIN_UID` on, 256 of them by default (`65001` to `65256`); the new `PLUGIN_UID_COUNT` setting changes how many. Nothing to change for existing installs: if your `PUID` falls in that range, the range ends just below it.
- On Plugins, clicking an update's "available" label shows what the update changes: the release notes of each newer version, newest first, with breaking changes called out and a link to the release. Click the installed version to see its own notes.
- The sign-in and first-run setup pages no longer show the server's address; the sign-in form opens straight with its fields.
- The Plugins page lists the new Slack plugin under Notifications, next to Discord and ntfy, and the plugin guide explains how to set it up.

### Fixed

- Arrows on the workflow canvas now always point straight into the step they lead to, in the editor and on a job's path, even where a line drops steeply to a step below.
- A job's run diagram fits the window again when you make the window wider, instead of staying at the smaller size it opened with.
- A run's file list now shows a file that only got subtitle files as "Subtitles written" (or "Would write subtitles" in a dry run), with its original size, instead of "Replaced" with a size change.
- The Run page's outcome tiles now wrap into rows on a phone and on a narrow window, so no label is cut off and no tile runs past the edge.
- Likely savings now gives a range for workflows with Encode video's "Never increase bitrate" on. Before, the cap put every file in a kind of its own, so the estimate always said there were not enough results yet.

## 0.10.1 — 2026-11-29

### Fixed

- On a job's workflow drawing, the step that is running no longer has its outline cut off along the bottom, and the progress text on an encoding step is readable in dark mode.

## 0.10.0 — 2026-11-29

#### A Quality gate that checks the result still looks like the source

The Size gate checks that a result is smaller; the new **Quality gate** checks that it still looks like the original. Added to the finish steps, it scores the result against its source with VMAF and keeps the original when the score is below the minimum you set (93 by default). It samples six short parts of the file, or every frame if you choose, and the job's page shows the score.

![A replaced job's steps: Size gate says the result was 53% smaller, and Quality gate says the result scored VMAF 98.0 (at least 93 needed), so the finish steps went ahead and the original was replaced](docs/releases/0.10.0/quality-gate.png)

#### Encode video can scale down, deinterlace and crop black bars

Encode video has three new settings: a maximum resolution that scales larger videos down to fit (never up), deinterlacing for interlaced video, and cropping black bars, found on its own or set by hand. Dry runs and the plan show each change, and the job's page shows the output resolution. It works with software, NVIDIA and Intel encoders; on an NVIDIA GPU the picture is changed on the GPU too.

![Encode video's settings in the workflow editor: Max resolution set to 1080p, Deinterlace set to Auto, and Crop black bars set to Auto](docs/releases/0.10.0/encode-video-picture.png)

AMD GPUs can now encode through VA-API: pick `hevc_vaapi`, `h264_vaapi` or `av1_vaapi` in Encode video, and choose the AMD GPU under **Settings → Queue → Encoding device**. This is new and not yet checked on real AMD hardware, so the automatic encoder choice doesn't pick it, and a failed GPU encode falls back to software.

#### See what your library holds, and what a workflow would save

Each library has a **Statistics** page: its files by video codec, resolution and HDR, audio codec and language, and subtitle language, with file counts, sizes and the space replacing has saved so far. It can also estimate the space a workflow would save if it ran on the files now, as a range worked out from what Transcoda last read of each file and the sizes it measured on earlier runs. Nothing is encoded or read from disk for it.

![A library's Statistics page: 45 files, 138 GB saved by replacing 18 files, and Likely savings estimating 80.8 GB to 96.7 GB if the Save space workflow ran on the files now](docs/releases/0.10.0/library-statistics.png)

#### Subtitle files for Jellyfin and Plex

**Extract subtitles to files** writes subtitle tracks as files next to the video, named so Jellyfin and Plex find them (`Example.en.srt`, `Example.de.forced.ass`), and can take those tracks out of the file. When that is the only change a workflow makes, the video is left alone: it is not rewritten or replaced. The Jobs page shows such a job as **Subtitles written**, and it no longer counts as a replaced file or as space saved.

![A job marked Subtitles written: wrote 2 subtitle files next to the video, and the video was kept as it is](docs/releases/0.10.0/subtitle-files.png)

#### Smaller fixes you may notice

After an update, a **What's new** button in the top bar lists what changed since the version you last saw. Encode audio can add a loudness-normalized stereo track so quiet dialogue is easier to hear, you can step through a job's path on its workflow drawing node by node, a plugin's finish step can send the workflow down one of several outputs, and results waiting for approval can be answered with an API token or through the MCP server.

### New

- AMD GPUs can encode through VA-API: pick `hevc_vaapi`, `h264_vaapi` or `av1_vaapi` in Encode video, and choose the AMD GPU under Settings → Queue → Encoding device. When the GPU can decode the source, deinterlacing, cropping and scaling run on the GPU too (otherwise on the CPU before the upload), and a failed GPU encode falls back to software. This is new and not yet checked on real AMD hardware, so the automatic encoder choice does not pick it.
- The Approval step has a third output, Waiting: notifications wired to it say that a result waits for your approval, and remind you once a day before it expires. Notify webhook sends the outcome `waiting_for_approval` with the expiry.
- Results waiting for approval can now be approved or rejected with an API token that has the new `jobs:approve` scope, and through the MCP server, so a script or an agent can answer them. Approving stays a scope of its own: existing tokens cannot approve until you create one with it.
- Encode video can now scale large videos down to a maximum resolution (never up), deinterlace interlaced video and crop black bars, found on its own or set by hand. Dry runs and the plan show each change, and it works with software, NVIDIA and Intel encoders.
- Extract subtitles to files writes subtitle tracks as files next to the video, named so Jellyfin and Plex find them (`Example.en.srt`, `Example.de.forced.ass`). It can also remove those tracks from the file. Blu-ray image subtitles can be written as `.sup` files.
- If you run your own GlitchTip or Sentry, set `TRANSCODA_ERROR_TRACKER_DSN` to a project's DSN and the web UI's error reports are forwarded there too, scrubbed the same way as in the log. Nothing is sent unless you set it.
- Open in editor, on a finished job, opens its workflow with that job's file pinned: change the workflow, press Dry run again and it plans the same file. The editor says which version the job ran next to the one you're editing, and tells you when the file is no longer there.
- Step through a job's path on its workflow drawing, node by node, with Previous and Next or the arrow keys. Each node shows where the file came from, the values it got, the output it took and why, what it found and where the file went next.
- Each library has a Statistics page: its files by video codec, resolution and HDR, audio codec and language, and subtitle language, with file counts, sizes and the space replacing has saved so far.
- A library's Statistics page can estimate the space a workflow would save if it ran on the files now: a range, worked out from what Transcoda last read of each file and the sizes it measured on earlier runs, with how many files it rests on. Nothing is encoded or read from disk for it.
- Encode audio can add a loudness-normalized stereo track next to the original, so quiet dialogue is easier to hear. It is measured in a first pass and normalized to -16 LUFS by default (EBU R128); the original track stays in the file.
- Set `TRANSCODA_ERROR_WEBHOOK_URL` to a webhook of your own (for example an n8n workflow) and each new kind of web UI error opens one issue in GitHub, Gitea or another tracker, with later repeats sent at most once a day as a count. Nothing is sent unless you set it.
- A plugin's finish step can now have several outputs and pick one when it runs, so a workflow can go on differently depending on what it found, for example after a library rescan that does or does not list the new file. The job page shows which output the step took.
- A new Quality gate finish step scores each result against its source with VMAF and keeps the original when the score is below the minimum you set (93 by default). It samples six short parts of the file, or every frame if you choose, and the job page shows the score.
- After an update, a "What's new" button in the top bar lists the release notes of every version since the one you last saw, from the notes that come with Transcoda (no internet needed). Closing them hides the button in every browser you use; Settings → About opens them again. A new install starts without it.

### Improved

- A result waiting for approval now survives a server restart: as long as it is still in the transcode folder, the job keeps waiting with the same expiry, and you can still approve or reject it. The Waiting notifications are not sent a second time. If the result is gone, the job fails with a reason that says so, and the original is untouched.
- Jobs waiting for room to hold their result for approval now go in queue order: a large result is no longer passed over again and again by smaller ones behind it. Activating a new version of the workflow starts its waiting jobs again at once, so a job whose workflow no longer asks for approval no longer waits for room.
- A job whose result would go past the space for results waiting for approval now waits in the queue and starts again on its own once waiting results are approved, rejected or expire, instead of failing. The job page says it is waiting for room and how much it needs, and the other jobs keep running meanwhile.
- A plugin node's card now shows what a grouped, list or choice-of-kind setting holds, such as "Destination · url: https://…" or "Renames · 2 · intro, opening", instead of just "set".
- When a plugin's path mapping or connection test finds a folder that is outside every library, it now offers "Create a library for …", which opens New library with that folder filled in.
- The workflow editor's dropdowns (in the inspector and on the node cards) now look and work like the rest of the app's, including choosing an option by typing its first letters. At 1024 px the node palette no longer splits "sub-workflow" across two lines or cuts off its search hint.
- The Encode video step on the job page now shows the output resolution on its After side, and says when the video was deinterlaced or cropped. Stepping through the path shows it too.
- Encode video on an NVIDIA GPU now scales, deinterlaces and crops on the GPU, so a large scale-down no longer costs CPU time. If this ffmpeg lacks the GPU filters, or the GPU can't do it, the picture is changed on the CPU as before.
- When a page fails to draw, it now shows "This page hit an error" with a Reload button instead of a blank tab, and the navigation stays so you can go elsewhere.
- Plugin settings that hold a group of values, a list of rows, a list of numbers, a choice of numbers or a choice between kinds of target now get real form controls instead of a box of raw JSON, and a problem with one value inside them shows right under that value. Plugins can also put a setting under Advanced, and a setting that may be empty can be set to none.
- The Plugins page now shows each plugin's triggers, such as the Sonarr and Radarr import triggers, under the plugin's Settings: the webhook URL to paste into Sonarr or Radarr with a Copy button, how the call signs in, and that it needs an API token with the jobs:create scope.
- When writing subtitle files is the only change a workflow makes, Transcoda now writes them next to the video and leaves the video alone: it is not rewritten or replaced, and no copy of it goes to the recycle folder. The Jobs page shows such a job as "Subtitles written", and a dry run as "Would write subtitles".
- Jobs that only wrote subtitle files are no longer counted as replaced files. The Jobs page has their own "Subtitles written" and "Would write subtitles" filters, the Files done card shows them apart, and Saved all time, the run page, the library's show counts, likely savings and the Prometheus metrics (outcome `subtitles_written`) leave them out of replaced files and space saved.
- When you create an API token, pick when it expires with one click (30 days, 90 days, 1 year or never) or enter a custom date. The exact day it stops working is shown as you choose, in the same date format as the rest of Transcoda.
- Stepping through a job's path now shows what each step got: the file's tracks as they reached it and the settings it ran with, defaults included (web addresses show only their host, and anything that may be a password is hidden). Picking a data node on the drawing shows its inputs, settings and the values it gave.
- When Sonarr or Radarr sends the same import to a trigger again within 5 minutes, for example a retry, Transcoda now answers that the file was already delivered instead of looking it up again. A server restart starts the 5 minutes afresh.
- The Docker image now includes a second ffmpeg that is used only by the Quality gate, to measure picture quality (VMAF). Jobs still encode with the same ffmpeg as before. The image download grows by about 60 MB (arm64) to 80 MB (amd64).

### Fixed

- In the workflow editor, the "+" search on the Size gate's Yes now offers Approval (and another Size gate), the same steps the workflow check accepts there.
- The job page's Before and after no longer marks a video as downscaled when it was only cropped (black bars removed); it says downscaled only when the picture is made smaller than the cropped one.
- Plugin steps can no longer change ffmpeg's global or input options, only the streams, container and targets of the file they work on. A job whose plugin tries to fails with a plain reason and leaves the original as it is.
- In the editor, the note under the "+" search now names the step and output you clicked, such as Approval's Rejected or Waiting, and says which steps may follow there.
- On a job canceled while it waited for approval, the job page now shows the steps that already ran as run: the notifications behind Waiting on the canvas and in the steps list, and Render in the steps list.
- On a job canceled while the notifications behind an Approval's Waiting were still sending, the job page now shows the ones that never started as not run, on the drawing, in the steps list and when stepping through the path.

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
