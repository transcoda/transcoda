# Metrics: Prometheus, Grafana and Home Assistant

Transcoda serves its numbers in two forms:

- `GET /metrics` in the Prometheus text format, for Prometheus (and anything that reads it: VictoriaMetrics, Grafana Agent, Telegraf).
- `GET /api/v1/system/status` as a small JSON summary, for pollers that cannot read that format, such as Home Assistant's RESTful sensor.

Both are read-only and come from the same snapshot, taken at most once every 5 seconds: a scrape inside that window gets the last answer, so a short scrape interval cannot load the database. They carry counts, bytes, library names, encoder names and failure codes, never a file path, a job, or a failure message.

## Access

Both need an API token with the **`metrics`** scope (or a signed-in browser session). Create one under **Settings → API tokens** with only that scope ticked. The `metrics` scope gives nothing else: no other API call, no MCP tool. Other scopes do not include it either, so a `read` token gets `403` from `/metrics`. The host check applies as for the API: the host name Prometheus uses must be allowed (see [`TRANSCODA_ALLOWED_HOSTS`](env.md#server)).

| Request | Answer |
|---|---|
| No credentials, or an unknown, expired or revoked token | `401`, with `WWW-Authenticate: Bearer realm="transcoda"` |
| A token without `metrics` | `403` |
| A host that is not allowed | `403` |
| `TRANSCODA_METRICS=false` | `404`, before any auth check |

Both endpoints are on by default; nothing is readable without such a token. To turn them off, set `TRANSCODA_METRICS=false` and restart (see [env.md](env.md#server)).

## Prometheus

Save the token in a file Prometheus can read (for example `/etc/prometheus/transcoda.token`) and add a job:

```yaml
scrape_configs:
  - job_name: transcoda
    scrape_interval: 30s
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/transcoda.token
    static_configs:
      - targets: ['transcoda:8080']
```

With Prometheus in another container, `transcoda` is the container name and must be in `TRANSCODA_ALLOWED_HOSTS`. Behind a reverse proxy, scrape the proxy's address and scheme instead (`scheme: https`).

These examples send the token over plain HTTP, which is fine on a host or a private container network. When the traffic crosses a network you don't trust, put Transcoda behind a reverse proxy with HTTPS, or anyone watching can copy the token and read your metrics and library names. The same applies to the Home Assistant example below.

Try it by hand:

```sh
curl -H "Authorization: Bearer $TOKEN" http://localhost:8080/metrics
```

## Grafana

Import [`examples/grafana/transcoda-dashboard.json`](../examples/grafana/transcoda-dashboard.json) (Dashboards → New → Import → upload the file) and pick your Prometheus data source when asked. It shows the queue, saved space, throughput (saved per day, jobs finished per hour, hours of video per day, encode speed), the encoders and GPUs, job durations, failures by reason and retries, and per-library totals. A **Library** filter at the top narrows the library panels. Tested against Grafana 10 and newer.

## Metrics

All sizes are bytes (Grafana's `decbytes` unit shows them in SI units, 1 GB = 1,000,000,000 bytes). Totals that come from the database are gauges, not counters: they can go down (Restore original takes a file's saving back out; a deleted library drops out), so chart them with `delta()`, not `rate()` or `increase()`. The metrics that are counted in memory since the server started (`transcoda_job_duration_seconds`, `transcoda_job_media_seconds_total`, `transcoda_encoder_busy_seconds_total` and `transcoda_client_errors_total`) start again from zero at a restart, which `rate()` and `increase()` handle.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `transcoda_build_info` | gauge | `version` | Always 1; the running version is the label. |
| `transcoda_queue_paused` | gauge |  | 1 while the whole queue is paused, else 0. |
| `transcoda_jobs` | gauge | `library`, `state`, `lane` | Jobs not finished yet. `state`: `queued`, `probing`, `deciding`, `building`, `encoding`, `verifying`, `replacing`. `lane`: `encode`, `quick`, or empty before a job has one. Only combinations with at least one job are listed. |
| `transcoda_jobs_paused` | gauge | `library` | Unfinished jobs paused one by one. |
| `transcoda_jobs_finished` | gauge | `library`, `outcome` | Finished jobs, all time. `outcome`: `done` (replaced), `subtitles_written` (only subtitle files written next to the video, which was kept as it is), `kept_original`, `nothing_to_do`, `failed`, `cancelled`, `dry_run`, `skipped`, `already_processed`. |
| `transcoda_jobs_failed` | gauge | `library`, `reason` | Jobs whose final state is failed, by failure code (see [Failure codes](#failure-codes)). Sums to the `failed` row of `transcoda_jobs_finished`. Retry failed takes jobs back out, so the count can go down and `delta()` is a net change. Every code is listed for every library, 0 included; `unknown` only when it has jobs. |
| `transcoda_job_retries` | gauge | `library` | Attempts beyond the first, summed over all jobs. |
| `transcoda_source_bytes` | gauge | `library` | Size of the originals of replaced files, restored ones left out (a job that only wrote subtitle files replaced nothing). |
| `transcoda_output_bytes` | gauge | `library` | Size of their replacements. |
| `transcoda_saved_bytes` | gauge | `library` | Source minus output: the space saved. Matches "Saved all time" on the Jobs page. |
| `transcoda_processed_media_seconds` | gauge | `library` | Duration of the videos encoded, replaced or kept original. |
| `transcoda_job_duration_seconds` | histogram | `lane`, `outcome` | Start to finish of the jobs finished since the server started, with the same `outcome` values as `transcoda_jobs_finished`. Buckets from 10 seconds to 8 hours. |
| `transcoda_job_media_seconds_total` | counter | `lane`, `outcome` | Video duration of the same jobs as `transcoda_job_duration_seconds` (0 for a job never probed), so the two divide into an encode speed. |
| `transcoda_encoder_busy` | gauge | `encoder` | 1 while the encode slot runs a job. `encoder` is the slot: `encode` with one encoder, a slot per GPU (`gpu:0` for NVIDIA GPU 0, `gpu:intel:<pci address>`) with several. An Intel GPU with two video engines has two slots, the second with `#2` at the end (`gpu:intel:0000:07:00.0#2`). A remote worker's slot is `worker:<worker id>/` and its slot on that worker (`worker:<id>/encode`), listed from the next queue change while the worker is online, until the next queue change after it goes offline ([workers.md](workers.md#how-jobs-reach-a-worker)). |
| `transcoda_encoder_busy_seconds_total` | counter | `encoder` | Seconds the encode slot ran a job since the server started. |
| `transcoda_gpu_utilization_ratio` | gauge | `gpu`, `engine` | The GPU's video encoder or decoder load at the last sample, 0 to 1 (`engine`: `encoder`, `decoder`). The same readings as the Jobs page graph; absent without a GPU. An Intel GPU's figure covers all the card's video engines, so one encode on a card with two reads about half. |
| `transcoda_recycle_bytes` | gauge | `library` | Size of the files in the library's recycle folder. |
| `transcoda_recycle_files` | gauge | `library` | Files in the library's recycle folder. |
| `transcoda_library_files` | gauge | `library` | Files Transcoda has seen in the library. |
| `transcoda_runs` | gauge | `library`, `source` | Runs (scans) started, all time. `source`: `manual` or `library` (a watched folder or run hours). |
| `transcoda_scratch_free_bytes` | gauge |  | Free space on the transcode folder; absent when it cannot be read. |
| `transcoda_plugin_blocklist_updated_timestamp_seconds` | gauge |  | When the plugin blocklist in force was last fetched or confirmed unchanged, as Unix time; absent when none is loaded. Transcoda checks it every hour and keeps the last good list when a check fails, so a value days old means checks keep failing ([plugins](plugins.md)). |
| `transcoda_client_errors_total` | counter | `kind` | Errors the web UI reported since the server started. `kind`: `error` (uncaught), `rejection` (an unhandled promise rejection), `render` (React could not draw the page), `api` (an API call failed unexpectedly), `csp` (a Content Security Policy violation). Every kind is listed, 0 included. Each report is also a `client_error` line in the server log ([details](dev/server-api.md#web-ui-error-reports)). |

`library` is the library's name. Two libraries with the same name get the first 8 characters of their id added (`Movies (3f2a91c0)`). Renaming a library starts new series under the new name. Deleted libraries are left out.

There is no per-file or per-job label and no failure message: those would make a series per file. A job's details, including the sentence that says why it failed, stay in the UI and the API.

### Failure codes

The `reason` label of `transcoda_jobs_failed` is one of a fixed set, so it adds at most nine series per library:

| Code | The job failed because |
|---|---|
| `interrupted` | The server stopped during the job: a second interruption of the same job (the first one queues it again), or a replace the restart rolled back. |
| `source_unreadable` | The file could not be read or probed, or ffmpeg hit read errors on the source while encoding. |
| `source_changed` | The file changed or moved while the job ran. |
| `encode` | ffmpeg could not start, failed, was killed, stalled, reported output errors or wrote the wrong number of frames; or the command could not be built (subtitle file, cover image). |
| `verify` | The encoded file failed its checks. |
| `replace` | Replacing the original, moving or copying the output, or recovering an interrupted replace at start failed. |
| `workflow` | The workflow is missing or invalid (including a plugin it needs that cannot start), or one of its nodes or plugins failed. |
| `internal` | An unexpected internal error. |
| `unknown` | Failed before Transcoda recorded failure codes. |

Useful queries:

```promql
# Net change in saved bytes per day, per library (a restore can make it negative)
sum by (library) (delta(transcoda_saved_bytes[1d]))

# Encode speed of the encode-lane jobs replaced or kept original in the last 6 hours (1 = real time):
# video duration over start-to-finish time of the same jobs
sum(increase(transcoda_job_media_seconds_total{lane="encode", outcome=~"done|kept_original"}[6h])) / sum(increase(transcoda_job_duration_seconds_sum{lane="encode", outcome=~"done|kept_original"}[6h]))

# Median encode-lane job duration over the last 6 hours
histogram_quantile(0.5, sum by (le) (increase(transcoda_job_duration_seconds_bucket{lane="encode"}[6h])))

# Net change in failed jobs over the last day, by failure code (retries count against it)
sum by (reason) (delta(transcoda_jobs_failed[1d]))

# Failed jobs right now, by failure code
sum by (reason) (transcoda_jobs_failed)

# Alert: the queue has been paused for an hour
min_over_time(transcoda_queue_paused[1h]) == 1

# Alert: the plugin blocklist has not been refreshed for three days
time() - transcoda_plugin_blocklist_updated_timestamp_seconds > 3 * 86400
```

## Errors in the web UI

When the web UI hits an error (a script error, a page that fails to draw, an API call that fails unexpectedly), the page sends it to the Transcoda server it came from, and only there: nothing goes to any other host, and there is no analytics. (The server can forward the reports to a GlitchTip or Sentry of your own, [below](#forwarding-to-glitchtip-or-sentry), or open an issue per new error through a webhook of your own, [further below](#opening-an-issue-per-new-error), only if you set it up.) The server writes each report to its log as a `client_error` line and counts it in `transcoda_client_errors_total`, so a Prometheus alert on `increase(transcoda_client_errors_total[1h]) > 0` tells you the UI is failing for someone.

A report holds the page's route pattern (`/jobs/:id`, never the address you opened), the Transcoda version, the kind of error, its message and stack with file paths, quoted text, addresses, hosts and ids taken out, and how often it happened. It never holds a file path, a library, show or movie title, or who was signed in. Reports come only from a signed-in session; at most 60 lines a minute are logged, and the count includes the rest.

### Forwarding to GlitchTip or Sentry

If you run [GlitchTip](https://glitchtip.com) or a self-hosted [Sentry](https://develop.sentry.dev/self-hosted/), the server can send each report there too, for grouping, history and alerts. It is off unless you turn it on, and there is no default or hosted tracker: nothing leaves your server unless you point it at one.

1. In GlitchTip or Sentry, create a project (the platform does not matter; *JavaScript* or *Other* both work) and copy its DSN, which looks like `https://<key>@tracker.example.net/3`.
2. Set `TRANSCODA_ERROR_TRACKER_DSN` to it ([environment variables](env.md#server)) and restart Transcoda. The log says `client_error reports are forwarded to the error tracker` with the tracker's host.

What is sent is exactly the `client_error` line, after the same scrubbing: the route pattern (as the event's transaction and a `route` tag), the kind (a `kind` tag), the Transcoda version (as the release `transcoda@<version>`), the error's class name, message and stack (resolved to `src/…` files where the source maps allow) and the count. Nothing else: no user, no IP address, no address you opened, no browser details and no server name. The browser never talks to the tracker; the Transcoda server does, from inside your network.

It is bounded like the log: only the 60 reports a minute that are logged are forwarded. Each one is sent once, with a 5-second timeout, and never retried. The first failure (tracker down, a wrong key, a timeout) is logged as a warning, and further ones are not until a report gets through again. When the tracker answers `429 Too Many Requests`, nothing is sent until its `Retry-After` has passed.

### Opening an issue per new error

Instead of (or as well as) a tracker that groups errors itself, the server can open one issue per kind of error in GitHub, Gitea or any tracker you can reach from a webhook: n8n, Node-RED or a small relay of your own. It sends one event when an error is new, not one per report, and remembers which errors it has already sent, so a restart opens none again. It is off unless you set it, and nothing is sent anywhere else.

1. Make a webhook that takes a JSON `POST` (for example an n8n *Webhook* node) and copy its URL.
2. Set `TRANSCODA_ERROR_WEBHOOK_URL` to it ([environment variables](env.md#server)) and restart Transcoda. The log says `new client_error groups are sent to the error webhook` with the webhook's host. Only the host is logged, so a secret in the URL's path or query stays out of the log. A `user:password@` in the URL is sent as HTTP Basic auth.

**Which reports are one error.** Reports with the same kind, route pattern, error class name, scrubbed message and top stack frame are one group. The top frame is taken without its line and column and without a bundle's hash (`at JobSteps (src/jobs/JobPage/steps.tsx)`), so an error that comes back after an update is the same group. The group's key, in every event, is the first 16 hex characters of a SHA-256 over those five values.

**Events.** Each is one `POST` with a JSON body (`content-type: application/json`) and an `x-transcoda-event` header naming it:

- `opened`: the first report of a group. Open an issue.
- `recurred`: the same group reported again. It is sent with the first report a day or more after the group's previous event, and carries the counts since then; in between, reports are only counted. Add a comment to the group's issue, or ignore it if you only want the issues.

At most 10 new groups are sent an hour (a page in an error loop with a changing message cannot flood your tracker); one over that waits until it is reported again after the hour. An opening the webhook refused does not count. Only the reports the log takes (60 a minute) are counted. Delivery is the same as for GlitchTip: a 5-second timeout, no retry, the first failure logged once, and a `429` pauses sending for its `Retry-After`. When the webhook does not answer `2xx` to an `opened` event, nothing is remembered, and the group's next report tries again. The server keeps, per group, the key, the counts and three times (first and last seen, last sent), and nothing of the error's text, in its database.

#### The payload

What an event holds is the `client_error` line's fields (scrubbed the same way) and what follows from them, nothing else: no user, IP address, browser details or server name. `schema` changes only when a field changes meaning or goes away; new fields may be added.

```json
{
  "schema": 1,
  "event": "opened",
  "group": "deef2bfc9610bd02",
  "title": "TypeError: Cannot read properties of undefined (reading \"…\") (/jobs/:id)",
  "body": "An error in the Transcoda web UI, scrubbed as in the server log.\n\n- Error: `TypeError`: `Cannot read properties of undefined (reading \"…\")`\n- Kind: `error`\n- Page: `/jobs/:id`\n- Version: `0.10.0`\n- First seen: 2026-12-02T09:14:05.120Z\n- Reports: 2\n- Group: `deef2bfc9610bd02`\n\n```\nat JobSteps (src/jobs/JobPage/steps.tsx:48:21)\nat renderWithHooks (src/vendor/react-dom.js:120:18)\n```",
  "error": {
    "kind": "error",
    "route": "/jobs/:id",
    "name": "TypeError",
    "message": "Cannot read properties of undefined (reading \"…\")",
    "topFrame": "at JobSteps (src/jobs/JobPage/steps.tsx)",
    "stack": [
      "at JobSteps (src/jobs/JobPage/steps.tsx:48:21)",
      "at renderWithHooks (src/vendor/react-dom.js:120:18)"
    ],
    "version": "0.10.0"
  },
  "count": 2,
  "newCount": 2,
  "firstSeen": "2026-12-02T09:14:05.120Z",
  "lastSeen": "2026-12-02T09:14:05.120Z",
  "previousSentAt": null,
  "sentAt": "2026-12-02T09:14:05.180Z"
}
```

| Field | What it is |
| --- | --- |
| `schema` | `1`. |
| `event` | `opened` or `recurred`. |
| `group` | The group key, 16 hex characters. The same in every event of the group. |
| `title` | A ready issue title: class name, message and route pattern, at most 200 characters. |
| `body` | Markdown. For `opened` a ready issue body (the error, kind, page, version, first seen, reports, the group key and the stack); for `recurred` a ready comment, such as `Seen 7 more times since 2026-12-02T09:14:05.180Z, 9 in all; last at 2026-12-03T16:40:00.000Z (Transcoda 0.10.0).` The message and names sit in code spans, so an `@name` or `#12` in them never mentions anyone or links an issue. |
| `error` | The latest report: `kind`, `route` (the pattern, never the address), `name`, `message` (scrubbed), `topFrame` (as grouped, or `null` without a stack), `stack` (top first, resolved to `src/…` where the source maps allow) and `version` (of the web UI that sent it). |
| `count` | Repeats reported since the group was opened. |
| `newCount` | Repeats since the previous event (for `opened`, the first report's). |
| `firstSeen`, `lastSeen` | When the group was first and last reported (UTC, ISO 8601). |
| `previousSentAt` | For `recurred`, when the previous event was sent; `null` for `opened`. |
| `sentAt` | When this event was sent. |

#### Example: issues in Gitea or GitHub through n8n

A short n8n workflow does it; Node-RED or any small script works the same way.

1. **Webhook** node: method `POST`, response *Immediately*. Use its production URL as `TRANSCODA_ERROR_WEBHOOK_URL`. Set *Authentication* to *Basic Auth* if you like, and put the same user and password in the URL (`https://user:password@n8n.example.net/webhook/…`).
2. **Switch** node on `{{ $json.body.event }}`: one output for `opened`, one for `recurred`.
3. On `opened`, an **HTTP Request** node that creates the issue, with a JSON body built from fields (`title` = `{{ $json.body.title }}`, `body` = `{{ $json.body.body }}`):
   - Gitea: `POST https://gitea.example.net/api/v1/repos/<owner>/<repo>/issues`, header `Authorization: token <access token with issue write access>`.
   - GitHub: `POST https://api.github.com/repos/<owner>/<repo>/issues`, header `Authorization: Bearer <fine-grained token with Issues: read and write on that repository>`. You can add `labels` (for example `["web-ui-error"]`).
4. On `recurred`, an **HTTP Request** node that finds the issue by its group key, then one that comments on it (`body` = `{{ $('Webhook').item.json.body.body }}`, since `$json` is now the search result):
   - Gitea: `GET https://gitea.example.net/api/v1/repos/<owner>/<repo>/issues?type=issues&state=all&q={{ $json.body.group }}`, then `POST …/repos/<owner>/<repo>/issues/{{ $json.number }}/comments` (n8n turns the array Gitea returns into one item per issue).
   - GitHub: `GET https://api.github.com/search/issues?q=repo:<owner>/<repo>+is:issue+{{ $json.body.group }}`, then `POST https://api.github.com/repos/<owner>/<repo>/issues/{{ $json.items[0].number }}/comments`.

   Reopen a closed issue the same way if you want (`PATCH` the issue with `{"state": "open"}`).

To try the webhook without Transcoda, post the example above to it, for instance with `curl -X POST -H 'content-type: application/json' --data @opened.json <your webhook URL>`.

## Status summary (Home Assistant)

`GET /api/v1/system/status` answers the same numbers summed up:

```json
{
  "version": "0.5.0",
  "queuePaused": false,
  "jobs": { "queued": 12, "running": 1, "paused": 0, "failed": 3, "finished": 418 },
  "encoders": { "busy": 1, "total": 1 },
  "savedBytes": 734000000000,
  "sourceBytes": 1912000000000,
  "outputBytes": 1178000000000,
  "recycleBytes": 41000000000,
  "recycleFiles": 17,
  "scratchFreeBytes": 220000000000,
  "libraries": [
    { "name": "Movies", "queued": 12, "running": 1, "savedBytes": 734000000000, "recycleBytes": 41000000000 }
  ]
}
```

`running` counts jobs probing through replacing; `failed` and `finished` are all time; `scratchFreeBytes` is `null` when the transcode folder cannot be read or does not answer within 2 seconds. The schema is in the OpenAPI spec (`/api/openapi.json`).

Home Assistant's built-in [RESTful integration](https://www.home-assistant.io/integrations/rest/) can poll it. In `configuration.yaml`, with the token in `secrets.yaml` as `tcd_status_auth: "Bearer tcd_…"`:

```yaml
rest:
  - resource: http://transcoda:8080/api/v1/system/status
    headers:
      Authorization: !secret tcd_status_auth
    scan_interval: 60
    sensor:
      - name: Transcoda queued
        value_template: "{{ value_json.jobs.queued }}"
        unit_of_measurement: jobs
      - name: Transcoda running
        value_template: "{{ value_json.jobs.running }}"
        unit_of_measurement: jobs
      - name: Transcoda saved
        value_template: "{{ (value_json.savedBytes / 1e9) | round(1) }}"
        unit_of_measurement: GB
        device_class: data_size
        state_class: total
      - name: Transcoda scratch free
        value_template: "{{ (value_json.scratchFreeBytes / 1e9) | round(1) if value_json.scratchFreeBytes is not none else none }}"
        unit_of_measurement: GB
        device_class: data_size
    binary_sensor:
      - name: Transcoda queue paused
        value_template: "{{ value_json.queuePaused }}"
```

The host Home Assistant uses (`transcoda` above) must be allowed, as for Prometheus. If you already run Prometheus, the community Prometheus sensor (HACS) can read `/metrics` instead.
