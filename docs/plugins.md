# Plugins: user guide

Plugins add nodes, integrations and finish steps to Transcoda. Six official ones ship with M3: **Sonarr**, **Radarr**, **Jellyfin**, **TMDB**, **ntfy** and **Discord**; **Bazarr**, **Seerr** (Jellyseerr, Overseerr), **Plex**, **Emby** and **Slack** follow, and **Apprise** is next. This page is for people who run Transcoda; to write a plugin, read [`plugin-sdk.md`](plugin-sdk.md). Variables mentioned here are listed in [`env.md`](env.md).

## Installing

Open **Plugins** in the side navigation. The catalog lists every plugin the configured catalogs offer, grouped by what it is for (media managers, media servers, metadata, notifications), each card with its latest version and the nodes it adds; a search box and **All / Installed / Updates** narrow the page. When your workflows use nodes of a plugin that is not installed, a card at the top names those plugins and the workflows, with one button that installs them one confirmation after the other. **Install** opens a dialog that shows where the build came from (built by CI or from a custom catalog, signed or unsigned, its checksum and, when there is one, a link to its build attestation) and the security promise below. Installing downloads one JavaScript file, verifies its checksum and signature, and starts it in its own process. For a plugin from the official catalog, Transcoda first checks the build attestation with GitHub and Sigstore: it must show that the plugins repository's release workflow built exactly this file from a release tag. Without that proof the install or update is refused with the reason (for example when GitHub cannot be reached); plugins already installed keep running, and nothing is checked again at start. Plugins from a custom catalog have no attestation and are not checked; only an admin session can install, update or remove a plugin (never an API token, never MCP).

**The official catalog** is built into Transcoda. It only lists builds made by our CI from the public source, signed with a key this version of Transcoda knows. The line next to the search says when it was last read and how many builds the blocklist names; **Refresh** reads it again. **Catalog details** at the end of the page shows the full addresses, how each catalog is signed and the blocklist; a blocklist we publish stops known-bad builds within an hour. When Transcoda can't fetch the blocklist it keeps using the last copy it had; if that copy is more than three days old, the Plugins page warns that newer blocks are not enforced, and `/metrics` has `transcoda_plugin_blocklist_updated_timestamp_seconds` for an alert ([metrics](metrics.md)).

**Custom catalogs** (a URL to an `index.json`, optionally with the signing key `<keyId>:<64 hex>` that pins who may sign it) are added under **Catalog details** at the end of the Plugins page. A custom catalog is unsigned unless you enter its key, and the page shows this warning:

> Plugins are code that runs inside Transcoda. Only install from sources you trust. The sandbox limits what a plugin can do, but it is not a wall; an unsigned catalog is only as trustworthy as whoever controls its URL.

After installing, the plugin appears under **Installed**: its name and version, the workflows that use it, and a status (**Connected**, **Can't reach server** and the like, from its last connection test; **Stopped** or **Disabled** when it does not run). **Settings** opens below the row: for a plugin with an integration (all official ones have one) fill in the URL and key and use **Save and test**, or **Test connection** to check values without saving. The last test is shown with what a failure costs (for a media server: files are still replaced, only the library refresh is skipped). Settings also hold **Disable**, **Restart**, **Remove plugin**, the nodes it adds and the other catalog versions it can switch to. Secrets are stored encrypted and never shown again: a saved one reads "Stored, ends in 4f2a" (the last four characters, only for a token-like secret of 20 characters or more; a passphrase reads just "Stored") with **Replace**, and is never written to a log.

### Finding a service with Auto-discover

Plugins that describe how their service can be found (from the official catalog: Sonarr and Radarr from version 1.3, Bazarr, Seerr and Jellyfin from version 1.1, Emby from version 1.1) show **Auto-discover** under the URL field. Right after an install the settings open, so this is the next step. Transcoda searches by itself, without the plugin and without any API key, and puts what it finds into the URL field. It never saves: check the address, enter the API key and use **Save and test** as usual.

- **First press.** Transcoda tries the service's usual Docker names (`sonarr`; `jellyseerr`, `overseerr` and `seerr`; …) on its default port, the Docker host or gateway, and for Jellyfin asks the servers on the network to answer (Jellyfin's own discovery). One find with an empty field goes straight into it; several, or a field that already holds an address, show a list to pick from. Each row says how it was found: **Docker name**, **Docker host** or **gateway**, **announced**, or **network**.
- **Search the local network too.** A second action also checks the 254 addresses around Transcoda's own address (its /24), on the service's default ports. It is a separate step because a network scanner or intrusion detection on your LAN may notice it.
- **What it sees.** Inside Docker's default bridge network, the local network is the Docker network: Transcoda finds containers on the same Docker network (by name or address) and services published on the Docker host's ports, but not other machines on your home network. Put the service on the same Docker network, or type its address (for example `http://192.168.1.20:8989`). With host networking, or without Docker, the local network is your home network.
- **What it never does.** It only reaches private IPv4 addresses (`10.x`, `172.16–31.x`, `192.168.x`), never loopback, the internet, CGNAT or Tailscale (`100.64.0.0/10`) or IPv6. It sends no key, follows no redirect and reads only whether the answer is the service, plus its version and instance name where the service shows them without a key (Sonarr, Radarr and Bazarr do not show a version). It does not find a service behind a URL base (`/sonarr`), https-only setups or reverse proxies: type those.
- **Limits.** A search stops after 10 seconds (it then says some addresses were not checked), one search runs at a time on the server, at most 6 per person in 10 minutes, and a plugin's answer is reused for a minute. Only a signed-in admin can search; API tokens and MCP cannot.

## What the sandbox does and does not do

> Plugins are code that runs inside Transcoda. Treat installing one like installing software on the server. Each plugin runs in its own process under Node's permission model: it can read only its own bundle, cannot write files, start programs, load native code or read other plugins' settings, and it never touches your media or the database — Transcoda does all file work and gives plugins data only. Its memory and the time each call may take are limited, and a plugin that crashes is restarted and, if it keeps crashing, stopped, with its nodes marked in the editor.
>
> This is accident protection, not a wall. A plugin reaches the network only through Transcoda's controlled HTTP client, which connects only to the servers its settings allow: Node's permission model refuses sockets and DNS lookups of its own, so only a flaw in that model would get past it. A malicious plugin could still exhaust memory the heap limit does not count. In the Docker image every plugin process runs as an unprivileged user of its own, so it cannot signal Transcoda's own process or another plugin's, or read `/config` (with `PLUGIN_UID_COUNT=1` all plugins share one user and can signal each other); outside the image, when the container is started with `--user`, or with `TRANSCODA_PLUGIN_ISOLATION=off`, plugins share Transcoda's user and can do all three. The official catalog only lists builds made by our CI from the public source, signed with a key this version of Transcoda knows; the signature and checksum are verified before every start, and a blocklist we publish stops known-bad builds within an hour. Custom catalogs are unsigned unless you pin their key, and show a warning for this reason. Install only what you would run on the server yourself.

**Don't let everyone write to your media folders.** Plugins never touch your media: Transcoda does all file work. Your files' own permissions are the second layer, though. In the Docker image each plugin runs as a user of its own, not as `PUID:PGID`, so a library folder that anyone can write to (mode `777`, or any folder with write access for others) can be written by a plugin too. On the host, give the library to `PUID:PGID` and take write access away from others, for example `chown -R 1000:1000 /path/to/media` and `chmod -R o-w /path/to/media` (folders then end up `775` or `755`). Transcoda itself only needs `PUID:PGID` to be able to write there.

### Tested with

A plugin release from the official catalog can say which versions of its service it was tested against. The catalog card, the install dialog and the installed plugin's row then read, for example, **Tested with Emby 4.9 and 4.10**, and the install dialog and the plugin's settings list the exact builds (`4.9.5.0`, `4.10.2.0`).

- **What it means.** The plugin's recorded tests passed against exactly those builds. A version counts by its first two numbers, its minor line: any other patch of Emby 4.10 (say `4.10.3.0`) counts as tested, though only the build shown was actually checked.
- **What it does not promise.** It is not a list of supported versions. Other versions often work, and a later patch on a tested line can still change something. A plugin without the information (a third-party plugin, an older release) shows nothing.
- **Your server's version.** Where Transcoda learns the version your server runs (a connection test that reports it, or Auto-discover), a version outside the tested lines gets a quiet note in the plugin's settings, such as "Your Emby 4.8 isn't in the tested versions (4.9 and 4.10). Steps still run." It is information only: nothing is blocked, and workflow steps run as before.

## Updating

When a catalog has a newer version the plugin's row says so and offers **Update**. Click **<version> available** to see what the update changes before you take it: a short "What's new" list of every version after the one you have, up to the one offered, newest first. Each version's notes are grouped New, Improved and Fixed, breaking changes come first in a warning block (they say what you have to change after updating), and each version links to its release on GitHub. Click the installed version number to see that version's own notes. A catalog that does not carry notes (one built before Transcoda 0.11.0, or a custom catalog without them) shows only the link to each release. Before anything changes, the Update dialog asks the server what the update would do to your workflows and answers in one of four ways:

- **No workflow is affected.** Update runs as soon as you confirm.
- **Unknown.** The release does not say which node versions it serves, so the dialog warns that workflows pinned to older versions may stop running.
- **Review needed.** The newest version of some workflows uses nodes the update changes. Transcoda writes a new version of each for you to review where an upgrade exists. The versions that are active now are not touched, and they keep running. This applies to a safe-only update too: when a safe migration changes the newest saved settings, Transcoda may write a new workflow version with them, while the active version stays as it is and keeps running.
- **Would stop running.** An active workflow version pins a node version that the update either no longer provides (reason: dropped) or changes in a way that alters what the node does (reason: behavior). The dialog names each workflow and its active version, and the Update button turns red.

Plugin nodes carry a version, and a workflow version remembers the node version it was saved with. When an update only adds a setting or makes another change that cannot alter results (a *safe* migration), a workflow pinned to the older node version keeps running: the plugin migrates its settings every time the node runs. When a migration changes behavior, Transcoda does not guess. The active version that uses the node is held: it shows `plugin update changes behavior of <title>; review and activate a new version` and does not run (no job starts, so nothing runs with the wrong settings). The update also wrote a new version of that workflow with the migrated settings; open it, check it, and activate it. A dropped node version has no migration path, so the active version reads "no upgrade path" and does not run until you activate a version without it. Disabling or removing a plugin has a similar confirmation that names the workflows it affects.

## Developer mode

For people who write plugins. With `TRANSCODA_PLUGIN_DEV_DIR` set to a folder of plugin bundles and **Developer mode** turned on in Settings → Plugins, Transcoda loads those bundles without a catalog or signature and reloads one when it changes. It is off by default, only a signed-in person can turn it on (never an API token or an AI client), and while it is on every page shows a banner and each such plugin is marked **Development** on the Plugins page. Development plugins run in the same sandbox as installed ones. A bundle with the name of a plugin you installed is not loaded; the Plugins page says which and why. Turn the mode off when you are done. How to write one: [plugin-sdk.md](plugin-sdk.md#developer-mode).

## Declarative plugins

A simple integration (rescan a library, post a notice, call a webhook) can be written as a declarative plugin: a document that lists its settings and the requests it sends, with no code of its own. You install, configure, update and remove it like any other plugin, from the same signed catalog, and it runs in the same sandbox. It can only reach the addresses you enter in its settings. The Plugins page marks it **No plugin code**, and its install dialog says "No plugin code: requests only". Transcoda shows that only after checking that the file really is such a document: when the catalog, the plugin's manifest and the file disagree, it refuses to install or start the plugin. A webhook URL that holds its own token (as chat services hand out) is a secret like a key: stored encrypted, shown only as "Stored", and the plugin may reach only that URL's server. Writing one: [plugin-sdk.md](plugin-sdk.md#declarative-plugins-sdk-111).

## Official plugins

### Sonarr

Nodes: **Original language (Sonarr)** (`sonarr:original-language`, a data node), **Rescan in Sonarr** (`sonarr:rescan`, a finish step) and **Replace damaged file (Sonarr)** (`sonarr:replace-damaged`, a finish step, from plugin version 1.1). Needs Sonarr 4.0 or newer.

Settings:

| Setting | What it is |
| --- | --- |
| URL | For example `http://sonarr:8989`. |
| API key | Sonarr → Settings → General. A secret. |
| Path mappings | Pairs of **remote** (the path as Sonarr sees it) and **local** (the path as Transcoda sees it). Leave empty when both see the same folders. |
| Accept a self-signed certificate | For an https URL with a self-signed certificate. |

On a server where Sonarr and Transcoda both see the library at `/data/shows` there is nothing to map. If Sonarr saw `/tv` while Transcoda sees `/data/shows`, add one mapping, remote `/tv`, local `/data/shows`. A mapping row has a **Test mapping** button that checks the local side is a directory Transcoda can read, inside one of its libraries. When the folder exists but no library holds it, the answer offers **Create a library for …**, which opens New library with that path filled in; **Test connection** does the same for a folder the service reports that is outside every library.

**The "unmonitor deleted" warning.** Sonarr has the setting "Unmonitor Deleted Episodes" (Settings → Media Management; `autoUnmonitorPreviouslyDownloadedEpisodes`). When it is on, an episode whose file disappears is marked unmonitored. Transcoda replaces a file in one step, but a rescan after a container change (for example an `.mp4` that becomes `.mkv`) can see the old file as gone first, and Sonarr then stops monitoring that episode, so it will never be upgraded or re-downloaded. **Test connection** shows this as a warning (`Sonarr unmonitors deleted episodes: …`) when the setting is on. Turn the setting off, or accept that episodes can end up unmonitored. If the setting is not found in this Sonarr version, no warning is shown.

**Original language.** The node looks the file up by path (a series whose folder contains the file; `/data/shows/Show 2/S01E01.mkv` belongs to `Show 2`, never to `Show`) and outputs `language` (the series' original language), `title` and `ids` (tvdb, tmdb, imdb). Connect `language` to a language input such as the one on **Keep languages** with "keep original" on. When Sonarr does not know the file, or cannot be reached, the outputs are `unknown` and the node says why, so a tag-based filter is never fed a guess.

**Rescan.** After `core:replace-original` has written the file, the node asks Sonarr to rescan the series and waits for the command to finish (**timeoutSeconds**, 30 to 600, default 240). It then reads the series' episode files and checks that the new path is listed (paths compared after mapping, trailing slashes ignored, case-sensitive). Several files of one series finishing within about 5 seconds of each other share one rescan, even when they come from different jobs and lanes; the verification afterwards still checks each file's own path, so a file written just after the shared rescan began can fail it and needs attention. The step is *required*, and a rescan that times out gets one more try after 10 seconds. If Sonarr does not know the file, the rescan fails or times out, or the file is not listed afterwards, the step fails with a plain message (`Sonarr does not list /data/shows/Show/S01E01.mkv after rescan; episode S01E01 may show as missing`) and the job is **done, needs attention**. The file itself has been replaced and stays replaced.

**Outputs** (from plugin version 1.4, node version 2, Transcoda 0.10 or later): **Listed** when Sonarr lists the new file after the rescan, **Not listed** when it does not, or when Sonarr knows no series for the file. Not listed is still a problem on the job, as above; the output only lets the workflow go on differently, for example send a notification only then (see [Plugin finish steps with more than one output](#plugin-finish-steps-with-more-than-one-output)). When the rescan itself fails or times out, or Sonarr can't be reached, the step takes neither output and nothing behind it runs. A saved version 1 step is moved to version 2 with its settings unchanged.

**Replace damaged file.** A finish step for a Damaged output only (Render's, while its Quality check is on, or Check source's); the editor connects it nowhere else. It runs when Transcoda finds the source file damaged, and does the swap through Sonarr, in this order: it finds the episode file by path; it stops with "already requested on <date>" if Sonarr's history shows a release of that episode marked failed in the last 7 days (so a file that keeps coming back damaged is not requested again and again); it marks the grab that brought the file as failed, which blocklists that release (a file with no grab in history, such as a manual import, is noted as "release couldn't be blocklisted" and the node goes on); it deletes the episode file through Sonarr's API, so Sonarr's recycle bin applies when one is set; and it starts a search for the episodes the file held. If a step fails, the node stops there and reports which steps had already happened ("delete failed: …; done: found …; marked the grab … failed"), and the job shows that answer. Transcoda itself never deletes or writes the file on this path. A dry run never runs it; the plan lists it under "if the source is damaged".

**Damaged files page.** Each library's page links to its damaged files: the files whose latest job found the source damaged, newest first, with what is wrong and the job. When the workflow that feeds the library has a Replace damaged file step, each file there has a **Replace** button: it runs that workflow on the file again, and if the file is still damaged, the step asks Sonarr (or Radarr) for a new copy.

**Import trigger.** Sonarr can tell Transcoda the moment it imports a file, so the file is queued at once instead of at the next library check (every 15 minutes). The trigger comes with the Sonarr plugin from version 1.2; there is nothing to build in a workflow. To set it up:

1. In Transcoda, open **Settings → API tokens** and create a token with the `jobs:create` scope. It is shown once; copy it.
2. In Sonarr, open **Settings → Connect**, add a **Webhook** and fill in:

   | Field | Value |
   | --- | --- |
   | Notification triggers | **On File Import** and **On File Upgrade** (older versions call them On Import and On Upgrade). Leave the others off. |
   | URL | `http://<transcoda>:8080/api/triggers/sonarr/import`, with the host and port Sonarr reaches Transcoda by, for example `http://transcoda:8080/api/triggers/sonarr/import`. The **Plugins** page shows it with a Copy button, under the Sonarr plugin's **Settings**, **Triggers**: built from `TRANSCODA_PUBLIC_URL` when that is set, otherwise from the address you opened Transcoda by. |
   | Method | `POST` |
   | Username | Anything, for example `sonarr`. It is not checked. |
   | Password | The token from step 1. |

3. Press **Test**. Sonarr shows a green tick when Transcoda accepted the token and the plugin read the test event.

The host Sonarr uses must pass the host check: add it to `TRANSCODA_ALLOWED_HOSTS` (`transcoda` in the example above), otherwise Sonarr gets `403`. The plugin maps Sonarr's path to Transcoda's with the plugin's **Path mappings**, then Transcoda queues the file only when it is inside a library, through the active workflow whose Library input names that library, by the same rules as the library check: a file outside every library, behind a symlink that leads out of its library, or in a library no active workflow feeds is not queued; a hardlinked file is skipped unless the library processes hardlinked files; the library's run hours apply. Nothing else Sonarr sends (grabs, renames, deletions) queues anything. The answer to each request lists every file with its job, or why it was not queued (`outside library root`, `no active workflow feeds this library`, …); Sonarr writes a failed request to its own log. A wrong or revoked token is `401`, a token without `jobs:create` is `403`, and a plugin that is not running is `503`.

### Radarr

Nodes: **Original language (Radarr)** (`radarr:original-language`), **Rescan in Radarr** (`radarr:rescan`) and **Replace damaged file (Radarr)** (`radarr:replace-damaged`, from plugin version 1.1). Settings, path mappings and the warning work exactly as for Sonarr, with `http://radarr:7878` as the example URL, Radarr's own API key (Settings → General) and Radarr 4.0 or newer. Radarr's setting is "Unmonitor Deleted Movies" (`autoUnmonitorPreviouslyDownloadedMovies`). The node finds the movie whose file has this path, outputs `language`, `title` and `ids`, and rescans the movie after the write, verifying that the new path is listed. A failed verification is the same "needs attention" problem, and from plugin version 1.4 the step has the same **Listed** and **Not listed** outputs as Sonarr's. **Replace damaged file** works as Sonarr's, for the movie: find the movie file, stop if a release was marked failed in the last 7 days, mark the grab failed (blocklisting the release), delete the file through Radarr (its recycle bin applies), then search for the movie; on a failed step it stops and reports the steps done. The **import trigger** (from plugin version 1.2) is set up as Sonarr's, in Radarr's **Settings → Connect → Webhook**, with the URL `http://<transcoda>:8080/api/triggers/radarr/import`.

### Jellyfin

Node: **Refresh in Jellyfin** (`jellyfin:refresh`, a finish step). It asks Jellyfin to rescan the file, or every library, after the file is replaced, moved or copied. Needs Jellyfin 10.8 or newer.

| Setting | What it is |
| --- | --- |
| URL | For example `http://jellyfin:8096`. **Auto-discover** (from plugin version 1.1, see [above](#finding-a-service-with-auto-discover)) tries the Docker name `jellyfin` and the Docker host or gateway on port 8096, and asks the Jellyfin servers on the network to announce themselves. It suggests only a server that calls itself Jellyfin Server, so an Emby server is not offered. |
| API key | Dashboard → API Keys. A secret. |
| Path mappings | Pairs of the path as Jellyfin sees it and the same folder as Transcoda sees it, for example `/shows` → `/data/shows`. The default is `/shows` → `/data/shows` and `/movies` → `/data/movies`, which is right when Jellyfin mounts the folders Transcoda sees as `/data/shows` and `/data/movies` at `/shows` and `/movies`. Change them to match your mounts, or remove both when Jellyfin and Transcoda see the same folders. |
| Accept a self-signed certificate | As above. |

**Test connection** first reads Jellyfin's public system info, without the key, then its system info with the key, and reports the version and server name (`Jellyfin 10.10.3 (Den)`). It fails with `Jellyfin is not reachable at http://jellyfin:8096: …` when nothing answers, `Jellyfin at … answered 404` for another answer, `The server at … does not look like Jellyfin` when something else answers, `Jellyfin rejected the API key`, and `Jellyfin answered 500 to the system info request`.

The node has one setting, **scope**:

- `file` (default) tells Jellyfin that this file changed and, after a move or a container change, that the old path is gone. When the file was replaced in place (from plugin version 1.1), the path is the same and Jellyfin would keep the streams it stored for the old file, so the step also finds the file's item and asks Jellyfin to read it again (its metadata and images are kept, and Jellyfin is not asked to make its trickplay images again). A file Jellyfin has no item for yet ends with `…; Jellyfin has no item for it yet`, which is fine: Jellyfin reads a new file in full.
- `library` asks Jellyfin to rescan every library.

Jellyfin collects the notices of a `file` rescan and acts on them after about 60 seconds, so a new file shows up a minute later, not instantly. Errors: `Jellyfin answered 500 to the rescan request`, `…, but could not find its item: …`, `…, but Jellyfin answered 500 to the request to read it again` and `Jellyfin unreachable: …`. The step is optional: the job still ends **done**, with a warning.

**Watched state.** Jellyfin keeps who watched what by item. When a file changes container (for example `.mp4` to `.mkv`), Jellyfin may see a new item instead of the same one. After your first run on a series you care about, check that one watched episode still shows as watched before you let a workflow loose on the whole library.

Newer Jellyfin servers take the API key in the `Authorization` header; some only accept the older `X-Emby-Token`. Transcoda tries the first and falls back, and **Test connection** warns `Jellyfin accepted only the legacy X-Emby-Token header` when only the legacy header works.

### Plex

Node: **Refresh in Plex** (`plex:refresh`, a finish step). It asks Plex Media Server to scan a folder after the file is replaced, moved or copied.

| Setting | What it is |
| --- | --- |
| URL | For example `http://plex:32400`. |
| Plex token | The `X-Plex-Token` of the server's owner. Plex's help article "Finding an authentication token" shows where to find it. A secret. |
| Path mappings | Pairs of the path as Plex sees it and the same folder as Transcoda sees it, for example `/tv` → `/data/shows`. Empty by default: leave it empty when both see the same folders. |
| Accept a self-signed certificate | As above. |

**Test connection** first asks Plex who it is, without the token, so a wrong address and a wrong token give different answers: `Plex is not reachable at http://plex:32400: …` when nothing answers, `Plex at … answered 404` for another answer, and `The server at … does not look like Plex Media Server` when something else answers. It then lists Plex's libraries with the token (`Plex rejected the token` when Plex refuses it) and reports `Plex Media Server 1.41.3, 4 libraries`. It warns when Plex has no libraries yet, and for each library folder that is not inside a Transcoda library once mapped, which usually means a missing path mapping.

The node has one setting, **scope**:

- `file` (default) scans the file's folder in each Plex library that holds it. After a move or rename it also scans the old folder, so Plex drops the old file.
- `library` scans each library that holds the file (and the old file, after a move) in full, once.

A folder no Plex library holds ends the step with `No Plex library holds /tv/Example Show/Season 01; check the path mappings`. The other errors are `Plex rejected the token`, `Plex answered 500 to the request to scan …` and `Plex unreachable: …`. The step is optional: the job still ends **done**, with a warning.

### Emby

Node: **Refresh in Emby** (`emby:refresh`, a finish step). It works like Refresh in Jellyfin: it asks Emby to rescan the file, or every library, after the file is replaced, moved or copied.

| Setting | What it is |
| --- | --- |
| URL | For example `http://emby:8096`. Transcoda adds `/emby`, the path Emby serves its API under; a URL that already ends in `/emby` is used as it is. **Auto-discover** (from plugin version 1.1, see [above](#finding-a-service-with-auto-discover)) tries the Docker name `emby` and the Docker host or gateway on port 8096, and shows the server's name and version. |
| API key | Emby dashboard → Advanced → API Keys. A secret. |
| Path mappings | Pairs of the path as Emby sees it and the same folder as Transcoda sees it, for example `/shows` → `/data/shows`. Empty by default: leave it empty when both see the same folders. |
| Accept a self-signed certificate | As above. |

**Test connection** reads Emby's system info with the API key and reports the version and server name (`Emby 4.8.10.0 (Den)`). It fails with `Emby is not reachable at http://emby:8096: …` when nothing answers, `Emby rejected the API key`, `Emby at … answered 500` for another answer, `The server at … does not look like Emby`, and `The server at … is Jellyfin; use the Jellyfin plugin` when the address points to a Jellyfin server. It then lists Emby's libraries and warns for each library folder that is not inside a Transcoda library once mapped, or with `Could not list Emby's libraries: …` when it cannot list them.

The node has one setting, **scope**:

- `file` (default) tells Emby that this file changed and, after a move or a container change, that the old path is gone. When the file was replaced in place, the path is the same and Emby would keep the streams it stored for the old file, so the step also finds the file's item and asks Emby to read it again (its metadata and images are kept). A file Emby has no item for yet ends with `…; Emby has no item for it yet`, which is fine: Emby reads a new file in full.
- `library` asks Emby to rescan every library.

Errors: `Emby answered 500 to the rescan request`, `…, but could not find its item: …`, `…, but Emby answered 500 to the request to read it again` and `Emby unreachable: …`. The step is optional: the job still ends **done**, with a warning.

### TMDB

Node: **Original language (TMDB)** (`tmdb:original-language`, a data node). You need your own TMDB API key: create a free account on themoviedb.org and copy either the API key (v3) or the API read access token from Settings → API.

| Setting | What it is |
| --- | --- |
| Credential | The key or token. A secret. |
| Language | For titles in messages; default `en-US`. |

The node has optional inputs `ids` (from a Sonarr or Radarr node) and `title`, and a setting **kind** (`auto`, `movie` or `tv`). It looks the title up by id when it has one, otherwise by title, otherwise by parsing the file name, and outputs the original language. When it cannot tell (no match, or several equally good matches) it outputs `unknown` with the reason instead of picking one. Prefer a Sonarr or Radarr node when you run them: they know the exact series or movie.

**Attribution.** TMDB's terms require this notice, which Transcoda shows in the TMDB plugin's settings and in the footer while the plugin is installed:

> This product uses the TMDB API but is not endorsed or certified by TMDB.

The logo (`apps/web/src/assets/tmdb.svg`) is TMDB's official logo from their brand page (https://www.themoviedb.org/about/logos-attribution), used unaltered and only to attribute the data; it remains TMDB's property and is not covered by Transcoda's license.

### ntfy

Node: **Notify (ntfy)** (`ntfy:notify`, a finish step). Sends a push through ntfy.sh or your own ntfy server.

| Setting | What it is |
| --- | --- |
| URL | The ntfy server; default `https://ntfy.sh`. |
| Token | Access token (`tk_…`) for a protected topic. A secret; optional for public topics. |
| Also notify when a job fails | Off by default. When on, any workflow's failed job is announced. |
| Topic for failed jobs | Empty by default, which keeps failed-job pushes off even when the option above is on. Set a private topic (see below) to receive them. |

Node settings: **topic** (required), **title** (default `Transcoda: {{workflow}}`; `{{workflow}}`, `{{file}}` and `{{outcome}}` are replaced), **priority** 1 to 5 (default 3), **tags** and **events**: `done` sends for every finished job, `problems-only` only when the job needs attention. A job with a problem from an earlier required step always shows it in the message, whichever setting you chose. The title names the workflow; the message names the file, the outcome and the size change.

On an Approval's **Waiting** output (plugin version 1.1, Transcoda 0.10), the message says **Waiting for your approval** (or **Still waiting for your approval** for the reminder a day before), names the file and the size change, says when the result expires (in UTC) and that the original is kept without an answer, and opens the job page when tapped (with `TRANSCODA_PUBLIC_URL` set). It is sent even with `problems-only`, since you have to act; its priority is at least 4, and it gets an hourglass tag (an alarm clock for the reminder). In the title, `{{outcome}}` reads `waiting for approval` or `still waiting for approval`.

**Choose a private topic.** On the public ntfy.sh anyone who knows or guesses a topic name can subscribe to it, and the messages carry file names, sizes and problems. Pick an unguessable topic (a long random string), or use a self-hosted or token-protected ntfy server. The topic is a setting of the workflow's node, so anyone who can read workflows or jobs (the web UI, the API, or the MCP read tools) can see it; do not treat it as a secret from them. The example's `transcoda-CHANGE-ME` is a reminder to change it.

**The click link.** A notification opens the job's page when Transcoda knows its public address: set `TRANSCODA_PUBLIC_URL` (for example `https://transcoda.example.net`, no path). Unset, the notification has no link.

Failure handling: a token ntfy rejects, a message the server refuses as too large (413) or a rate limit (429) ends the step with a readable message and the job stays **done** with a warning. The token never appears in the message.

### Discord

Node: **Notify (Discord)** (`discord:notify`, a finish step). Posts an embed to a channel through a webhook.

| Setting | What it is |
| --- | --- |
| Webhook URL | Server settings → Integrations → Webhooks. **The whole URL is the secret**: anyone who has it can post to the channel. It must look like `https://discord.com/api/webhooks/<id>/<token>`. |
| Also notify when a job fails | Off by default. |
| Username | The name messages are posted as; default `Transcoda`. |

Node settings: **events** (`done` or `problems-only`, as for ntfy) and **mentionRoleId**. Mentions are off by default: a message never pings anyone, not even when its text contains an `@`. If you set a role id, that role (and only that role) is mentioned when the job needs attention or a result waits for approval, never for a clean job. To get a role id, turn on Discord's developer mode and copy the id from the role's menu.

On an Approval's **Waiting** output (plugin version 1.1, Transcoda 0.10), the embed is titled **Waiting for your approval** (or **Still waiting for your approval** for the reminder a day before), links to the job page when `TRANSCODA_PUBLIC_URL` is set, and shows the workflow, the size change and when the result expires, in each reader's own time zone with a countdown. Approving happens on the job page; the message has no buttons. It is sent even with `problems-only`, since you have to act.

Discord's rate limit is handled by Transcoda: it waits and retries once, and a second 429 ends the step with `Discord rate limit; try again later` (job **done** with a warning). The webhook URL never appears in a message.

### Slack

Node: **Notify (Slack)** (`slack:notify`, a finish step). Posts a message to one Slack channel through an [incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks). It is a one-way message: no bot token, no OAuth, no buttons, and the plugin connects only to `hooks.slack.com`.

| Setting | What it is |
| --- | --- |
| Webhook URL | Your Slack app → **Incoming Webhooks**. **The whole URL is the secret**: anyone who has it can post to the channel. It must look like `https://hooks.slack.com/services/T…/B…/…`; **Test connection** refuses Slack's workflow webhooks (`/triggers/…`) and any other address. |
| Also notify when a job fails | Off by default. When on, any workflow's failed job is posted (a dry run never is). |

**Creating the webhook.** You need permission to install apps in the workspace, or an admin who approves it. Open [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App** → **From scratch**, name it (for example "Transcoda") and pick the workspace. In the app's settings open **Incoming Webhooks**, switch **Activate Incoming Webhooks** on, choose **Add New Webhook** (in older Slack screens **Add New Webhook to Workspace**), pick the channel and choose **Allow**, then copy the webhook URL. Messages show the app's name and icon in the webhook's channel; Slack ignores a name, icon or channel sent with a message, so the plugin has no such settings. To post to another channel, add another webhook in the same app. If the URL leaks, remove the webhook on that page and add a new one.

Node settings: **events** (`done` or `problems-only`, as for ntfy) and **mentionId**, a member id (`U…` or `W…`; in Slack, the person's profile → **⋮** → **Copy member ID**) or a user group id (`S…`). Mentions are off by default, and nothing a file or workflow name contains can ping anyone. If you set an id, that member or group is mentioned when the job needs attention or a result waits for approval, never for a clean job. The message names the workflow, the file (never its folders), the result and the size change, lists any problems (or why a job failed), and links to the job page when `TRANSCODA_PUBLIC_URL` is set. Long names and problem lists are cut to Slack's limits.

On an Approval's **Waiting** output, the message is titled **Waiting for your approval** (or **Still waiting for your approval** for the reminder a day before), shows the workflow, the size change and when the result expires (in each reader's own time zone), and says to approve or reject it on the job page. It is sent even with `problems-only`, since you have to act.

**Test connection** posts nothing. An incoming webhook cannot be looked up without posting, so the test sends an empty message, which Slack refuses without posting anything; that answer means Slack found the webhook, and the test reads `Slack knows this webhook (the test posts nothing)`.

Slack's rate limit is handled by Transcoda: it waits as long as Slack asks (up to a minute) and retries once, and a second refusal ends the step with `Slack rate limit; try again later`. Other failures end the step with a readable message: `Slack does not know this webhook` (it was removed, mistyped or its app uninstalled), `The webhook's Slack channel is archived` (add a webhook for another channel), `Slack refused the message (<code>)` or `Slack answered <status>` with Slack's own error code when it sent one, and `Slack unreachable: <reason>`. The job stays **done** with a warning. The webhook URL never appears in a message.

### Apprise

Node: **Notify (Apprise)** (`apprise:notify`, a finish step). Sends a notification through an [Apprise API](https://github.com/caronc/apprise-api) server you run (the `caronc/apprise` container), so one step reaches Telegram, email, Gotify, Pushover, Slack, Matrix and the many other services [Apprise](https://github.com/caronc/apprise) supports. Transcoda talks only to that server; Apprise does the rest. The plugin is new: it is in the catalog from the next plugins release (its first, apprise 1.0.0), which is not out yet.

| Setting | What it is |
| --- | --- |
| Apprise API server | The server's address, for example `http://apprise:8000`. |
| Apprise URLs | The services to notify, as [Apprise URLs](https://github.com/caronc/apprise/wiki) (`tgram://…`, `mailto://…`), separated by a space or comma. **A secret**: these URLs hold passwords and tokens. Leave it empty to use a configuration key instead. |
| Configuration key | Or the key of a configuration saved on the Apprise API server (its `/cfg` page). Also a secret: anyone who has the key can notify through it. Fill in the URLs or the key, not both. |
| Also notify when a job fails | Off by default. When on, any workflow's failed job is announced. |
| Tag for failed jobs | With a configuration key only: which of its URLs get failed-job notifications. Empty: the configuration's untagged URLs. |

Node settings: **title** (as for ntfy), **events** (`done` or `problems-only`, as for ntfy) and **tag**: with a configuration key, the tag picks which of its URLs are notified (a comma means *or*, a space *and*); empty sends to its untagged URLs. The message names the file, the outcome and the size change, lists any problems, and ends with the job page (with `TRANSCODA_PUBLIC_URL` set). Apprise gets the notification type *success* for a clean job, *warning* when the job needs attention and *failure* for a failed job, so services that show it pick the matching icon or colour.

On an Approval's **Waiting** output, the message says **Waiting for your approval** (or **Still waiting for your approval** for the reminder a day before), names the file and the size change, says when the result expires (in UTC), and names the job page where you approve or reject. It is sent even with `problems-only`, since you have to act.

**Test connection** asks the server's `/status`, which sends nothing to anyone. With a configuration key it also checks that the key holds a configuration and says how many URLs it has; Apprise URLs are only counted, and each service is first tried by a real notification.

Failure handling: Apprise answers only once it has tried every service. A service it could not reach, a key with no configuration (or no URL for the tag) or a request it refuses ends the step with a readable message, and the job stays **done** with a warning. The Apprise URLs and the key never appear in a message.

### Bazarr

Nodes: **Subtitles in Bazarr** (`bazarr:has-subtitles`, a data node), **Has subtitles (Bazarr)** (`bazarr:subtitles-present`, a condition), **Get subtitles now (Bazarr)** (`bazarr:get-subtitles-now`, an action) and **Rescan in Bazarr** (`bazarr:rescan`, a finish step). Needs Bazarr 1.4.0 or newer.

| Setting | What it is |
| --- | --- |
| URL | For example `http://bazarr:6767`. |
| API key | Bazarr → Settings → General → Security. A secret; sent in the `X-API-KEY` header only. |
| Path mappings | Pairs of **remote** (the path as Bazarr sees it) and **local** (the path as Transcoda sees it), as for Sonarr. Empty by default: Bazarr usually mounts the library where Sonarr and Radarr do, so when they all see `/data/shows` and `/data/movies` there is nothing to map. |
| Timeout | Per request to Bazarr, 5 to 120 seconds, default 30. |
| Accept a self-signed certificate | As above. |

Every node finds the file the same way: it looks for an episode first (the series whose folder holds the file, then that series' episode with this exact path) and then for a movie with this path. A node setting **kind** (`auto`, `series`, `movie`) skips the guess. Bazarr's series and movie lists are kept for 10 minutes, so a series added to Bazarr a moment ago can read as unknown until then; the subtitle list of the episode or movie itself is always read fresh. Bazarr only knows a file once it has synced with Sonarr or Radarr.

**Subtitles in Bazarr** outputs `languages` (ISO 639-2, for example `deu, eng`), `forced` and `sdh` (yes when any counted subtitle is forced or for the hearing impaired). The setting **include** picks what counts: `all` (default), `external` (subtitle files next to the video) or `embedded` (tracks inside it). A file Bazarr does not know, or a Bazarr that cannot be reached, gives `unknown` with the reason, never an empty list.

**Has subtitles (Bazarr)** is the same lookup as a two-way condition: **Yes** when Bazarr lists a subtitle for every language in **languages** (three-letter codes, `eng`, `deu`; `ger` counts as `deu`), **No** otherwise (`Bazarr has no fra, spa subtitle`). A file Bazarr does not know, or an unreachable Bazarr, goes to **No** with the reason. Use it where a branch should depend on subtitles, since core conditions do not read data values.

**Get subtitles now (Bazarr)** asks Bazarr to search its providers for each missing language and waits for the files to appear, so that **Embed subtitle files** after it can add them. Settings: **languages** (Bazarr's two-letter codes, `en`, `de`), **forced** and **hi** (hearing impaired; both off by default), **waitSeconds** (5 to 25, default 25) and **kind**. Only a subtitle *file* Bazarr lists counts as present: a language that is only embedded is asked for again. The node never changes the plan itself, and Bazarr never fails the job: when Bazarr does not know the file, finds nothing in time or cannot be reached, the job goes on without new subtitles and the reason says so (`Bazarr downloaded de; Bazarr found no fr subtitle within 25 s; continuing without`). A dry run sends nothing to Bazarr (`dry run: would ask Bazarr for en, de`), so its plan shows only the subtitle files already there.

**The 25-second limit.** A plugin call may take 30 seconds (`plugins.limits.callTimeoutMs`), and the lookups and the last check count against the wait, so **waitSeconds** stops at 25. Bazarr's providers can be slower than that; a subtitle that arrives later stays next to the video and is embedded the next time the file runs through the workflow. Raising the call limit does not lengthen the wait; the node stops at 25 seconds either way.

**Rescan in Bazarr.** After the write, asks Bazarr to rescan the subtitles of the series or movie and checks that Bazarr lists the new path. Place it after **Rescan in Sonarr** or **Rescan in Radarr**: Bazarr learns a changed path (for example `.mp4` that became `.mkv`) from Sonarr or Radarr, not from its own rescan, so it looks under the new path first and then the old one. When Bazarr still lists the old path the step says so (`asked Bazarr to rescan Example Show S01E03, but it still lists …; it updates after its next sync with Sonarr or Radarr`). Several files of one series finishing within about 5 seconds share one rescan. The step is optional: a failure is a warning, the job stays **done**.

### Seerr

Nodes: **Request (Seerr)** (`seerr:request`, a data node) and **Was requested (Seerr)** (`seerr:is-requested`, a condition). Works with Jellyseerr and Overseerr, which share one API.

| Setting | What it is |
| --- | --- |
| URL | For example `http://jellyseerr:5055`. |
| API key | Settings → General. A secret; sent in the `X-Api-Key` header only. |
| Accept a self-signed certificate | As above. |

There are no path mappings: Seerr does not know files, so the nodes look titles up by id or by name. Both nodes have optional inputs `ids` (connect the `ids` output of a Sonarr, Radarr or TMDB node) and `title`, and a setting **kind** (`auto`, `movie`, `tv`). With a TMDB id Seerr is asked directly (Sonarr's ids mean a show, a bare TMDB id with `auto` means a movie, checked against the title when one is connected). Without one the title is searched (`Example Movie (2001)` also uses the year) and exactly one match is needed. Seerr has no TVDB lookup, so a TVDB id alone needs a title as well.

**Request (Seerr)** outputs `requested` (yes or no), `requestedBy` and `requestedAt` (the earliest request that was not declined). Not requested gives `requested` no and both texts empty; when Seerr cannot tell (no ids or title, no match, several matches, an unknown id, Seerr unreachable) all three are `unknown` and the reason says why, never a guess. **Was requested (Seerr)** branches on the same answer: **Yes** when requested, **No** when not, and the setting **whenUnknown** (default `no`) decides where unknown goes.

**Email addresses are never shown.** A Seerr user without a user name has their email address as display name. Such a name is replaced by `user #<id>` (`Example Movie: requested by user #3 on 2026-09-01`), so an address never reaches a job's trace, a notification or the API.

**No "notify the requester" node.** Seerr's API cannot send a message to a chosen user. The only thing a client can write that users see is an issue (or an issue comment), which opens a problem report in Seerr and notifies the admins: not a clean "your title was optimized" message. Use ntfy, Discord or Slack to tell people instead.

## The Keep my languages example with plugins

`examples/workflows/keep-my-languages-plugins.json` is the **Keep my languages** workflow from [`examples/workflows/`](../examples/workflows/README.md) with a language lookup in front and three finish steps after the write. Node by node:

1. **Manual input** starts a run on the files you choose.
2. **Original language (Sonarr)** looks the file up in Sonarr and sends the series' original language to the language input of the next node.
3. **Keep languages** keeps the languages of the shared value **Languages** (English as shipped; change it on the Shared values card) plus untagged tracks and, because the original language is connected, the original one too. **Remove duplicate audio** drops identical audio tracks.
4. **Set default track**, **Reorder tracks** and **Cover and attachments** follow the same **Languages** value: your first language becomes the default and leads the order, and the cover stays.
5. **Replace original** writes the file. Nothing is changed in the library before this point.
6. **Rescan in Sonarr** (timeout 240 s) tells Sonarr the file changed and checks that Sonarr lists it.
7. **Refresh in Jellyfin** (scope `file`) tells Jellyfin.
8. **Notify (ntfy)** sends a push to the topic `transcoda-CHANGE-ME`; change it to your own (see below).

The three finish nodes all hang off Replace original. The order they run in is fixed by their phases, not by the lines: *library manager* (Sonarr, Radarr, Bazarr) before *media server* (Jellyfin, Plex, Emby) before *notify* (ntfy, Discord, Slack), all after the write. That order is deliberate: the library manager learns about the new file first, the media server is asked next, and the notification goes last so it can report what the earlier steps found (a later step sees the earlier steps' problems, exactly as if they were chained). Finish steps always run after the write, in phase order. Two steps of the same phase on one output run left to right as placed on the canvas, top to bottom when they share a column; a step wired behind another always runs after it.

Only finish steps can share an output. A file follows one path, so an output wired to two actions or conditions (or to an action and a finish step) is an error when you save (`OUTPUT_MULTIPLE_EDGES`, "only finish steps can share an output"), and the editor draws the offending lines broken. Two more rules apply to a shared output: the **Size gate** must be the only step on its output (`SIZE_GATE_SHARED_OUTPUT`; put the other steps after its Yes or No, because it decides only for the steps wired after it), and only one step that writes the result (Replace original or Move or copy) can be on it (`OUTPUT_MULTIPLE_WRITES`). Data outputs, such as Sonarr's original language, can feed any number of nodes.

The other way round, a file input can take any number of connections. A file follows one path per run, so lines from several branches into one step (Check source's Damaged and Render's Damaged both into one **Replace damaged file**, or the size gate's Yes and No both into one notification) merge branches that never both run: the step runs once, on whichever branch the file took, and each way in is checked on its own when you save. A data input, such as the original language of Keep languages, takes one connection (`INPUT_MULTIPLE_EDGES`): its value is read from the node wired to it, and two would disagree.

To use it, install and configure Sonarr, Jellyfin and ntfy, create a workflow, save this file as its graph, set the Sonarr and ntfy values to yours, try a dry run, then activate it. With Jellyfin seeing `/shows` and Sonarr and Transcoda seeing `/data/shows`, the path mappings need no changes for that layout.

## Subtitles from Bazarr into the file

Bazarr downloads subtitles as files next to the video (`Example Show S01E03.de.srt`). Some players and media servers miss them, and moving or renaming the video leaves them behind. This chain puts them into the video as tracks and tidies up afterwards:

*Library input → Get subtitles now (Bazarr) → Embed subtitle files → Replace original → Rescan in Sonarr → Rescan in Bazarr → Refresh in Jellyfin*

1. **Get subtitles now (Bazarr)** asks Bazarr for the languages the file lacks and waits up to 25 seconds (see [Bazarr](#bazarr)). Optional: without it the chain embeds whatever Bazarr already downloaded.
2. **Embed subtitle files** (`core:embed-sidecar-subtitles`, a core node) finds the `.srt`, `.ass`, `.ssa`, `.vtt` and `.sup` files whose names start with the video's name and adds each as a subtitle track. The parts of the name between the video's name and the extension set the track: a language code (`de`, `deu`, `ger`, `pt-BR`), `forced`, `sdh` or `cc` (for the hearing impaired), `default`; `hi` after a language means hearing impaired, alone it is Hindi; anything else becomes the track title. When two videos share a prefix (`Example Show S01E03.mkv` and `Example Show S01E03.Part2.mkv`), a file belongs to the video with the longest matching name. Files that would break the encode or are not the video's are skipped with the reason in the trace: empty, over 8 MB, text that is not UTF-8 (or UTF-16 with a byte-order mark), a symbolic link, a file outside the video's folder, or two languages in one name. Settings: **languages** (empty: all), **skipExisting** (default on: a file whose language, forced and SDH flags match a track the video already has is skipped, so a second run ends **nothing to do**) and **afterEmbed** (below). The dry-run plan lists each subtitle file with what will happen to it.
3. **Replace original** writes the file. Nothing in the library changes before this point.
4. **afterEmbed: recycle** (the default) moves each subtitle file that is now a track in the new file into the library's recycle folder, in the same layout as the recycled original, right after the replace; it is kept there as long as originals are (see [`env.md`](env.md#settings-in-the-database)) and never deleted by the job. A file that was planned but did not end up in the output (see mp4 below), or one that was skipped, stays where it is. With **keep** every subtitle file stays next to the video.
5. **Rescan in Sonarr** (or Radarr) tells the library manager about the new file, **Rescan in Bazarr** makes Bazarr look at the subtitles again, and **Refresh in Jellyfin** tells the media server. All three hang off Replace original and run in phase order (see [the Keep my languages example](#the-keep-my-languages-example-with-plugins)). Sonarr and Bazarr are both *library manager* steps, so between them their place on the canvas decides: place Rescan in Sonarr (or Radarr) left of Rescan in Bazarr, or above it when they are in the same column, because Bazarr learns a changed path from Sonarr or Radarr.

After the rescan Bazarr lists the languages as embedded instead of as files, provided its setting to use embedded subtitles is on (Bazarr → Settings → Subtitles); with it off, Bazarr may count the recycled languages as missing and download them again.

**mp4 cannot carry `.sup`.** mkv takes every format as it is. In an mp4 text subtitles are converted to `mov_text`, and image subtitles (`.sup`, PGS) are not possible: the embed node skips them with `mp4 cannot hold PGS (.sup) subtitles`. If **Remux** to mp4 comes after the embed node, the plan lists the `.sup` track as dropped. Either way the `.sup` file is not recycled. Use mkv when you want PGS subtitles in the file.

**Running the chain again.** **Get subtitles now** treats a language the video already holds as a track (with the same forced and SDH flags) as present, so a re-run on a file whose subtitles were embedded asks Bazarr for nothing.

## Subtitle tracks as files next to the video

**Extract subtitles to files** (`core:extract-subtitles`, a core node) is the opposite of Embed subtitle files. It writes subtitle tracks from inside the video as files next to it, named the way Jellyfin and Plex read them: `Example Show S01E03.en.srt`, `Example Show S01E03.de.forced.ass`, `Example Show S01E03.en.sdh.srt`. A track without a language gets no language in its name.

| Setting | What it does |
| --- | --- |
| **languages** | Which languages to write (empty: all). |
| **tracks** | All tracks, only forced, all but forced, or only the default track. |
| **imageSubtitles** | Off by default. On: Blu-ray (PGS) tracks are written as `.sup` files too. |
| **removeFromFile** | Off by default. On: the written tracks are removed from the video. |
| **ifExists** | What to do when a file of that name is already there. **keep** (the default) leaves the file and also leaves the track in the video. **replace** moves the old file to the recycle folder first. |

Formats:

- SubRip, WebVTT and ASS tracks are written as they are (`.srt`, `.vtt`, `.ass`).
- An mp4's `mov_text` tracks become `.srt`.
- DVD (VobSub) and DVB subtitles cannot be written to a file. They stay in the video, and the trace says why.
- Turning image subtitles into text (OCR) is planned ([#345](https://github.com/transcoda/transcoda/issues/345)).
- When two tracks would get the same name (two English tracks, one a commentary), the first is written. The other stays in the video.

*Library input → Extract subtitles to files → Replace original*

- **When the files are written.** Nothing is written until the result is. Replace original writes the files next to the new file (or next to the video, when the files are the only change), and Move or copy writes them next to the copy. Move or copy never writes over a file that is already there.
- **If the job does not write.** When a size gate keeps the original, or the job fails, no file is written and every track stays in the video.
- **Before the replace.** The files are copied next to the video first, so a full disk fails the job before anything changes.
- **Dry runs.** The dry-run plan lists each file under **Subtitle files** with the track it comes from. A dry run never writes one.
- **When the files are the only change.** If nothing else in the workflow changes the video (every track kept, nothing re-encoded or remuxed), the video is left alone. Transcoda reads the tracks from the video, writes the files next to it, and does not rewrite, replace or recycle the video. Move or copy copies the video as it is and writes the files next to the copy. The job ends **Subtitles written**, the dry run says **Would write subtitles**, and a size gate has nothing to measure and lets the files through. The file counts as processed afterwards, so the next scan does not take it again.

## When the size gate keeps the original

The **Size gate** asks "Saved at least n%?" and has two outputs. **Yes**: the result saves at least the minimum, and the finish steps wired to it run as usual (Replace original, then notifications). **No**: the result does not save enough, so the original is kept, the job ends **kept original**, and only the finish steps wired to **No** run. Only steps that write nothing may follow No (notifications, Sonarr, Radarr, Jellyfin and other plugin finish steps); Replace original and Move or copy cannot, and the editor says so. Several steps can hang off No (or Yes) at once; they run in phase order, like the steps after Replace original. Steps wired only to Yes are skipped on No and the other way round. The job's Decisions list says which branch was taken ("No, kept original: saved 2.9%, below 20%") and dims the other; a dry run cannot know and shows both as possible. Every two-way condition reads the same way: **Yes** and **No** on the node, "Yes: video is hevc" in the Decisions list. Under the names the stored port ids are still `pass` and `else`, so saved workflows, the API and plugin manifests are unchanged.

**When it saves less.** By default (**Keep original**) a result that saves too little takes No, as above. Set it to **Write track changes** and the gate keeps everything else the workflow planned instead: the removed languages, the default track, the order, titles and the container are written without re-encoding the video, which is copied as it is. Audio tracks the workflow re-encoded are copied too, unless the new format is what makes a track play on the workflow's devices, or it makes a lossless or bigger track smaller. Then the job goes on along **Yes** (Replace original, then the steps after it) and ends **done** with the reason "saved only 4.0%, below 20% → wrote track changes without re-encoding"; the Decisions list shows the gate's Yes. The job page's sizes are those of the file that was written; the line under them gives the re-encode's size change as the reason it was discarded ("Track changes only: the file is 13% smaller. The re-encode came out 1.9% bigger…"). Writing the track changes is a remux and takes about as long as copying the file. When nothing but the video would have changed, the original is kept and No runs, as with Keep original.

Files the gate kept before you switched to Write track changes are taken again: once you save and activate the new version, scan the library (**Scan now**, without Process again). Those files are not "already processed" for a version that writes track changes, so they are queued, encoded again and then either replaced by the encode (if it now saves enough) or get their track changes. Files that version kept itself stay processed.

Example: wire **Notify (ntfy)** to the gate's No output with the title `Kept original`, and a second one to Replace original as before. A file the gate refuses then sends a push saying how little it saved. A plugin step on No gets `outcome: 'kept'` and `gate: { savedPercent, minSavingPercent }` in its context; `afterBytes` is the size of the result that was thrown away. Workflows saved before this change keep working: their gate's single output became **Yes** (`pass`).

## When the quality gate keeps the original

The **Quality gate** asks "VMAF at least n?" and works like the Size gate: **Yes** when the result looks close enough to the source, **No** (the original is kept, the job ends **kept original**) when it does not, with the same rules for what may follow No. It scores the encoded result against the source with [VMAF](https://github.com/Netflix/vmaf), Netflix's measure of how alike two videos look to a viewer (0 to 100; about 93 and up is hard to tell from the source on a TV). The source is scored at the result's picture size, after the same crop and deinterlace, so a 4K film scaled to 1080p is compared with a 1080p picture of the source.

| Setting | Default | What it does |
| --- | --- | --- |
| **VMAF at least** | 93 | The lowest score that still goes on to Yes. |
| **VMAF at least, for an upscale** | 90 | The same for a result larger than its source, scored by round trip (below). |
| **Measure** | Sampled | **Sampled** scores six 4-second parts spread through the file (a short file whole), which takes seconds to a minute. **Every frame** scores the whole file, which can take as long as the encode. |

Put it after Render, like the Size gate; with both, either order works. The score is on the job page: in the reason ("VMAF 88.4, below 93"), in the gate's step ("The result scored only VMAF 88.4 (at least 93 needed), so the original was kept") and in the trace. While it scores, the job shows **Verifying · VMAF n%**. A test encode scores its own result and says what a real run would do. When the video is not encoded (copied as it is, or only subtitle files are written) there is nothing to score and the file goes on to Yes. If the score cannot be taken, the job fails with the original untouched and is tried once more; it never lets an unscored result through.

**Upscales** (a result larger than its source, such as a DVD upscaled to 1080p) are scored the other way round: the result is scaled back down to the source's size and compared with the source there, after the same deinterlace, crop and denoise, with VMAF's NEG model, which does not reward sharpening. Comparing a larger picture with an enlarged source would only check the encode, and the usual model scores an over-sharpened picture higher than a faithful one. This catches a broken or smeared result, a wrong shape and shifted colours; it cannot tell whether the upscale looks better than the source, which nothing automatic can. Round-trip scores read lower than direct ones, so the gate holds them to their own minimum: a lanczos upscale alone scores about 97, a good encode of it about 95, and a blurred one (detail lost) or a heavily compressed one about 84 to 88. The job page says `VMAF 94.9 scaled back to the source's size (at least 90 needed for an upscale)`, and the reason `VMAF (round trip) 84.8, below 90`.

The scoring uses a second ffmpeg that ships in the image for this alone (the encoder has no VMAF). If it is missing or broken, the server still starts, the Quality gate shows as unavailable in the editor with the reason, and a workflow with one cannot be activated. Settings → About → Open-source licenses lists it with the rest of the third-party software.

## Approving a result before it replaces the original

The **Approval** finish step holds the result until a person looks at it. Put it after Render (and after a Size gate's Yes, if you use one) and before Replace original or Move or copy. When a file reaches it, the result has been encoded and verified but nothing on disk has changed. The job waits under **Waiting for approval** on the Jobs page (a filter of its own), and does not hold up the queue: other files go on encoding meanwhile.

On the job page, **Waiting for your approval** shows the size before and after and what the plan does; **Before and after** lists every track as the file has it now and as the result has it. Then:

- **Approve**: the finish steps wired to **Approved** run as usual (Replace original, then notifications).
- **Reject**: the result is discarded and the original kept. The job ends **kept original** with "rejected by" and your user name, and only the steps wired to **Rejected** run. As after the size gate's No, only steps that write nothing may follow Rejected (notifications, Sonarr, Radarr, Jellyfin and other plugin finish steps).

**Wait at most (days)** (1 to 30, default 7): with no answer by then, the result is rejected the same way ("not approved within 7 days"). A person signed in to Transcoda can approve or reject, and so can an API token with the `jobs:approve` scope (`POST /api/v1/jobs/<id>/approve` or `/reject`, or the `approve_job` and `reject_job` tools of the [MCP server](mcp.md)); the answer is recorded as the token's user.

**Waiting** is the third output: the steps wired to it say that a result waits for you. They run as soon as the result is parked, and once more a day before it expires (only when it waits longer than a day), marked as a reminder. Only notification steps can follow Waiting: **Notify webhook**, **Notify (ntfy)**, **Notify (Discord)**, **Notify (Slack)**, **Notify (Apprise)** and other plugin steps of the *notify* phase; nothing there can write, since there is nothing to write yet. The job does not hold up the queue while they send, and you can approve or reject at once: the answer is acted on as soon as the notification has gone out. A notification that fails is a warning on the job, which keeps waiting. A dry run never waits, so it sends nothing from Waiting. Example: wire **Notify (ntfy)**, **Notify (Discord)** or **Notify (Slack)** to Waiting; their messages say that a result waits, until when, and (with `TRANSCODA_PUBLIC_URL` set, [env.md](env.md)) link to the job page, where you approve or reject. See [ntfy](#ntfy), [Discord](#discord) and [Slack](#slack).

A plugin step on Waiting gets `outcome: 'waiting'` and `approval: { expiresAt, reminder }` in its context (from SDK 1.5.0; see [plugin-sdk.md](plugin-sdk.md#approvals-waiting-sdk-15)); `afterBytes` is the size of the result that waits.

### What Notify webhook sends

**Notify webhook** (`core:notify-webhook`) sends one JSON request (`POST` or `PUT`, given up after 10 seconds; a failure is a warning on the job):

| Field | Value |
| --- | --- |
| `jobId`, `runId` | The job and its run. |
| `path` | The file's path. |
| `workflowId`, `workflowVersion` | The workflow version the job ran. |
| `outcome` | `done` (the result was written), `kept_original` (behind a size gate's No or Approval's Rejected, or on a Damaged side) or `waiting_for_approval` (behind Approval's Waiting). |
| `reason` | Only with `kept_original`: why the original was kept (`rejected by alice`, `saved only 2.9%, below 20%`). |
| `beforeBytes`, `afterBytes` | The original's size and the result's (with `kept_original` and `waiting_for_approval`, the result that was discarded or that waits). |
| `replacedTo` | `recycle` when the original went to the recycle folder, otherwise `null`. |
| `approval` | Only with `waiting_for_approval`: `{ "expiresAt": "2026-01-08T00:00:00.000Z", "reminder": false }`, when the result is rejected for want of an answer (UTC), and `true` for the reminder a day before. |

Results that wait take room in the transcode folder until they are answered. Together they may take at most 100 GB (`TRANSCODA_APPROVAL_MAX_GB` in [env.md](env.md)). A job whose result would not fit waits in the queue instead, with the original untouched: when its size can be estimated (from the workflow's recent results, or a size gate before the Approval) it waits before encoding, otherwise the result is encoded, measured and discarded. The job page says "Waiting for room to hold its result for approval" and how much it needs, the jobs behind it run meanwhile, and it starts again on its own once waiting results are approved, rejected or expire. Waiting jobs go in queue order: the room that frees up is kept for the first one, so a large result is not passed over again and again by smaller ones behind it. If you activate a new version of the workflow (or deactivate or delete it), the waiting jobs start again at once under it, and wait again only if the new version still holds a result that does not fit. Only a result larger than the whole limit fails the job. Waiting results survive a server restart: the job is still waiting afterwards, with the same expiry, and Approve and Reject work as before. The notifications behind Waiting are not sent again; the reminder still comes a day before the result expires. If the result is gone from the transcode folder after the restart, the job fails ("the server restarted while the result waited for approval and the parked result is missing"), with the original untouched. Run the file again to get a new result to approve.

## A loudness-normalized audio track

Quiet dialogue and loud scenes are a common complaint, and players normalize music, not films. **Encode audio** can add a second, loudness-normalized stereo track next to the original: turn on **Add a loudness-normalized track**. Transcoda then reads the default audio track once to measure its loudness (EBU R128, ffmpeg's loudnorm), and the encode brings the copy to the target with the measured values. The job shows "Measuring loudness" with its own percentage during that first pass, which reads the whole file and takes a while on a long film. The original track stays as it is, so you can always switch back in the player.

- **Target loudness** (LUFS, default -16): -16 suits TVs, phones and laptops; -23 is the broadcast level and changes most films only a little.
- **Maximum true peak** (dBTP, default -2) and **Loudness range** (LU, default 11), under Advanced: a lower range brings whispers and explosions closer together. Where the film's own range is wider than this (most films), the copy is compressed to fit; otherwise only its volume changes.
- **Normalized track's title** (default "Normalized", under Advanced; empty for none). The copy has the original's language, is stereo in the node's codec and bitrate, and goes right after the original.
- **Play the normalized track by default** (on by default): the copy becomes the default track and the original keeps playing when picked. Turn it off to keep the original as the default.

Only an added track is normalized, never a track in place, even when Encode audio re-encodes the audio: normalizing changes the mix, and the original should stay in the file. When one of the node's devices cannot play the default track and **When a target cannot play a kept track** is "add track", the normalized copy is the track added for them (and so the default). A plan or dry run lists the copy as "added: … loudness normalized to -16 LUFS"; its ffmpeg command shows loudnorm without measured values, since nothing is measured until the file is encoded. A track that is silent cannot be measured: it is normalized in one pass, with a warning. A file whose audio was already given a normalized copy is "already processed" for that workflow, like any other.

## Plugin finish steps with more than one output

A plugin's finish step can have several outputs and pick one when it runs, after the file is written: a library rescan could have **Listed** and **Not listed**, for example. Wire the steps that should follow to each output; only the ones on the output the step picked run. The "+" search on an output lists only the steps that may come after it (the same phase or a later one). On the job page the step says which output it took, the canvas lights that side, and the steps behind the other outputs read "Didn't run". If the step fails without picking an output, nothing behind it runs; steps wired beside it on the same output run either way. A plan-only dry run does not run plugin steps, so it shows every side as possible.

## If a step fails

A finish step runs after the file is replaced, so a failure never undoes the replacement and never loses the file. What the job shows depends on whether the step is required:

- **Required** steps (the Sonarr and Radarr rescans) turn a failure into a **problem**: the job ends **done**, the Jobs page counts it under **Needs attention**, and the job page shows "Finished with a problem" with the step's own text, for example `Sonarr does not know /data/shows/Show/S01E01.mkv; nothing was rescanned`.
- **Optional** steps (Jellyfin, Plex, Emby, Bazarr, ntfy, Discord, Slack, Apprise) record a warning on the job and the job stays plainly done.
- A required step (Sonarr, Radarr) that fails in a way that may pass on a second try (a timeout, a server error, the service unreachable) is retried once after 10 seconds before it counts as a problem. Optional steps (Jellyfin, Plex, Emby, Bazarr, ntfy, Discord, Slack, Apprise) are not retried.

To fix it, read the text, correct the cause (the API key, a path mapping, a service that was down), use **Test connection** on the Plugins page, and run the file again. To repeat only a failed rescan, use the **Rescan** action in Sonarr or Radarr itself. Plugin crashes are visible on the Plugins page (`restarting in 12 s`, `stopped: …`), and the nodes of a plugin that is not running are marked in the editor.

## Server log

When a plugin doesn't install or doesn't start, the install dialog says so in one line ("ntfy didn't start (exit code 1)") and points here. The details are in the server log: Transcoda writes it to the container's output, and everything a plugin prints goes there too.

With Docker Compose, from the folder with your `docker-compose.yml`:

```sh
docker compose logs --since 10m transcoda
```

With plain Docker (the example compose file names the container `transcoda`):

```sh
docker logs --since 10m transcoda
```

Add `-f` to keep following the log while you try the install again. In the image each line is JSON; a plugin's own lines read `"msg":"plugin log"` and name the plugin, for example `"plugin":"ntfy"`. To see only that plugin:

```sh
docker compose logs transcoda 2>&1 | grep '"plugin":"ntfy"'   # Docker Compose
docker logs transcoda 2>&1 | grep '"plugin":"ntfy"'           # plain Docker
```

Outside Docker the same lines go to the terminal that runs the server, as plain text.

Transcoda takes a plugin's secret settings (API keys, tokens) out of each line before it writes it, but only where they appear whole: a plugin that logs part of a secret, such as the path of a Discord webhook URL, can still leave it readable. Read the log before you share it for help, and remove secrets, webhook URLs and file paths you'd rather keep private.
