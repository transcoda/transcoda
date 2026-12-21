# Remote workers

A worker is another machine that runs encodes for your Transcoda server: a second box with a GPU, or a spare machine with CPU to give. You add workers under **Settings → Workers**; once a worker runs, the queue hands it encodes whenever your server's own encode slots are busy. Workers are being built in steps ([#239](https://github.com/transcoda/transcoda/issues/239)): see [what is not there yet](#what-is-not-there-yet).

## How a worker works

- **The server stays in charge of your files.** A worker runs only the encode. It downloads the file from the server, encodes it on its own disk and uploads the result. The server verifies the result, as it verifies its own encodes, and is the only one that replaces, moves or recycles anything. A worker never mounts or sees your libraries, so a worker that crashes or loses the network only wastes work: it can never leave a half-replaced file.
- **The same image.** A worker runs the same Transcoda image as the server, at exactly the same version. A worker on another version shows as **Needs update** and gets no jobs.
- **Its own token.** Each worker gets its own token when you add it. The token is for the worker's own calls only: it opens no page, no API procedure, no MCP tool and not `/metrics`, and it is not listed under API tokens. It works while the admin who added the worker is still an admin. Removing the worker revokes it. A password reset that revokes an account's API tokens leaves worker tokens alone ([users.md](users.md#invites-and-password-resets)): remove the worker to revoke its token.
- **Use HTTPS.** A worker talks to the server's own port. Put the server behind a reverse proxy with HTTPS. Plain HTTP on your own network works, but the token and your files then cross the network unencrypted: Settings warns you when you open it over plain HTTP.

## What verify proves, and what it does not

Every file a worker sends back is checked end to end (a checksum at both ends) and then verified on the server against the original: durations, streams, flags, decoding from start to end, and your workflow's targets. That proves the result is a whole, playable file that matches the plan. It does not prove that the picture came from your original. For a worker you trust less than your server, put a **Quality gate** after Render: it scores the result against the original with VMAF, on the server.

## Settings → Workers

Only admins see this section.

- **Add worker** asks for a name (letters, digits, spaces, dots, dashes and underscores; each worker has its own) and shows the worker's token once, with a `compose.yaml` to start it: the same image as this server, `TRANSCODA_MODE: worker`, this server's address, the token, a scratch folder and the worker's own health check. Copy the token then; only its hash is kept. Lost it? Remove the worker and add it again.
- **Disable** keeps the worker and its token, but it gets no new jobs. **Enable** lets it take jobs again.
- **Remove** revokes the worker's token at once and drops the encodes it holds. To use the machine again, add it as a new worker.

Each change is recorded in the [audit log](audit-log.md). For each worker the section shows:

| Column | What it says |
| --- | --- |
| State | **Online** (called in the last minute), **Offline**, **Not connected** (has never called), **Needs update** (runs another version than the server) or **Disabled** (gets no jobs) |
| Version | The Transcoda version it runs |
| GPUs | The GPUs it found, named as a job's "Encoded on" names them |
| Slots | How many encodes it runs at once; "1 of 2" when you set a lower limit, "GPU only" when it takes no CPU encodes |
| Jobs | The jobs it is encoding now |
| Last seen | When it last called |

## Running a worker

A worker is the same image as the server with `TRANSCODA_MODE=worker`, the server's address and the worker's token ([env.md](env.md#remote-workers)). It has no database, no web UI, no listening port and no plugins; it needs only a scratch folder (`/transcode`). The image's own health check asks the server's web port, which a worker does not have, so the `compose.yaml` from Settings gives the worker this one instead:

```yaml
    healthcheck:
      test: ["CMD", "node", "/app/server/main.js", "--worker-health"]
      interval: 30s
```

It reports healthy while the worker's last call to the server got through in the last two minutes.

For GPU encodes, give the worker its GPU as you would give it to the server: the NVIDIA runtime, or `/dev/dri` for Intel and AMD. Shader upscaling (FSRCNNX, Anime4K) on a worker uses the image's own shaders; `TRANSCODA_SHADERS_DIR` is not read in worker mode.

## How jobs reach a worker

A worker that is **online**, enabled and on the server's version adds its encode slots to the queue, after the server's own. A job takes a free slot on the server first, and a worker's when no server slot it can use is free (all busy, or a GPU there already failed on this job). Everything before and after the encode (the plan, covers, subtitle files, the loudness measure, verify, the quality gate, replacing the file) still runs on the server.

- **Slots.** A worker runs as many encodes at once as it says (`TRANSCODA_WORKER_MAX_SLOTS`, default one), or fewer when you set a lower limit. Its slots go to its GPUs in turn: one GPU per slot on a worker with two GPUs, like the server's own slots.
- **The encode is planned for the worker.** The ffmpeg arguments are made again for the worker's GPU and its ffmpeg, as for one of the server's own GPUs: an auto encoder moves between NVIDIA and Intel where it can, and the job names the worker's GPU.
- **CPU encodes.** A worker with **Takes CPU encodes** on also runs software encodes (a named software encoder, or a server without a GPU). A job planned for a GPU never moves to a worker's CPU. One exception: when a GPU encode fails on the worker and no other GPU is left for the job, that same attempt finishes in software on the worker, as it would on the server, even with **Takes CPU encodes** off.
- **Jobs that stay on the server.** A job whose plan the worker cannot run waits for the server: an encoder (video, audio or subtitle) or the loudnorm filter its ffmpeg lacks, an auto encoder that cannot move to the worker GPU's vendor, a shader upscale where libplacebo does not run on its GPU, or Encode video's VMAF quality mode (its sample encodes run on the server). So does a job that only writes subtitle files, and a Matroska output that keeps a cover image (ffmpeg attaches it from a file, which a worker never reads).
- **Where it ran.** The job page's **Encoded on** names the worker, and its GPU when the video encoded on one ("Attic · GPU 0 · NVIDIA GeForce RTX 3060"). The queue status lists each worker's slots by the same names.
- **When a GPU fails.** A GPU encode that fails on a worker's GPU goes back to the queue for another GPU, as on the server; the worker's GPU is told apart from the server's GPU of the same number.
- **When a worker is lost.** A worker that stops answering, gives a lease up, is removed, or is cut off by a server restart has not failed the file: the job goes back to the queue with its attempt as it was, and runs on the next free slot. After three lost workers the job fails with the reason, so one that keeps dropping out cannot hold a job forever. Removing a worker deletes its leases, so the losses on a removed worker do not count toward the three; a server restart ends the job's attempt like any other interrupted job.

## How a worker talks to the server

Everything goes over the server's own port, under `/api/workers/`, with the worker's token. The server's allowed hosts apply, as for every API call.

- **Hello.** At start the worker sends its version, its ffmpeg and what that ffmpeg can do (the same probe the server makes of its own). On another version than the server, or while disabled, it gets no jobs.
- **A lease.** The worker asks for work and waits up to 25 seconds for an answer. A job's encode comes as a *lease*: the ffmpeg arguments, with the files they name replaced by placeholders, and the size of each input. The lease lives for 60 seconds and each heartbeat renews it.
- **Inputs.** The worker downloads each input into the lease's own folder in its scratch space. The server sends only the files of a live lease it gave that worker, and only from a library or the job's own scratch folder. Both ends compute a SHA-256 of what was sent; when they differ the worker downloads again, then gives up.
- **The encode.** The worker runs its own ffmpeg with the server's arguments, the placeholders replaced by its files, and with only local files allowed as inputs (`-protocol_whitelist file`). It refuses arguments that would name a file any other way, or make ffmpeg read or write a file of its own choosing.
- **Heartbeats.** Every 10 seconds the worker sends ffmpeg's progress and its log lines, in order. The server writes the lines to the job's log, as it does for its own encodes, so the job page and its checks read them as usual. The answer tells the worker to go on, pause, resume or cancel.
- **The output.** After a clean exit the worker uploads the result with its length and SHA-256. The server writes it beside the job's other scratch files, checks both, and only then hands it to verify. A cut or wrong upload leaves nothing behind, and the worker sends it again. The server refuses an output larger than twice the inputs (at least 100 MB allowed), or larger than its free scratch space.

A lease ends early when:

| What happened | The worker | The job |
| --- | --- | --- |
| You cancel or pause the job | Kills (or stops) its ffmpeg at the next heartbeat; a cancelled lease's folder is removed | As for a job on the server |
| The worker stops answering for 60 seconds | When none of its heartbeats got through for 60 seconds, kills its ffmpeg and removes the lease's folder | Back to the queue with its attempt as it was; fails after three lost workers; the library is untouched |
| The server restarts | Hears that the lease is gone, kills its ffmpeg and removes the folder | As for any job interrupted by a restart; the lease counts as lost |
| You remove the worker | Its token stops working; it kills its ffmpeg after 60 seconds | Back to the queue with its attempt as it was |
| A download keeps failing | Gives the lease up and removes the folder | As when the worker stops answering |
| ffmpeg fails on the worker | Sends the log lines and the exit, removes the folder | Fails with the same reason as on the server |

Text a worker sends (log lines, reasons) is outside text: the server cuts each line to 4 KB, replaces control characters, and stops adding a lease's lines to the log after 64 MB.

## What is not there yet

- A job planned in software on the server (no GPU there, or an auto encoder that picked software) stays a software encode on a worker with a GPU.
- A Matroska output that keeps a cover image encodes on the server only: a worker cannot attach the cover yet.
- Metrics for workers, and a page with each worker's jobs and history.
- A download that breaks starts over from the beginning; it does not resume.
- The stall guard (`TRANSCODA_ENCODE_STALL_MINUTES`) counts from the start of the download, so a very slow download or upload counts toward it.
