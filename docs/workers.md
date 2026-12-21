# Remote workers

A worker is another machine that runs encodes for your Transcoda server: a second box with a GPU, or a spare machine with CPU to give. Workers are being built in steps ([#239](https://github.com/transcoda/transcoda/issues/239)). This version has the **Workers** section under Settings, where you add, disable and remove workers. The worker itself, the program that runs the encodes, comes in a later version.

## How a worker will work

- **The server stays in charge of your files.** A worker runs only the encode. It downloads the file from the server, encodes it on its own disk and uploads the result. The server verifies the result, as it verifies its own encodes, and is the only one that replaces, moves or recycles anything. A worker never mounts or sees your libraries, so a worker that crashes or loses the network only wastes work: it can never leave a half-replaced file.
- **The same image.** A worker runs the same Transcoda image as the server, at exactly the same version. A worker on another version shows as **Needs update** and gets no jobs.
- **Its own token.** Each worker gets its own token when you add it. The token is for the worker's own calls only: it opens no page, no API procedure, no MCP tool and not `/metrics`, and it is not listed under API tokens. It works while the admin who added the worker is still an admin. Removing the worker revokes it. A password reset that revokes an account's API tokens leaves worker tokens alone ([users.md](users.md#invites-and-password-resets)): remove the worker to revoke its token.
- **Use HTTPS.** A worker talks to the server's own port. Put the server behind a reverse proxy with HTTPS. Plain HTTP on your own network works, but the token and your files then cross the network unencrypted: Settings warns you when you open it over plain HTTP.

## What verify proves, and what it does not

Every file a worker sends back is checked end to end (a checksum at both ends) and then verified on the server against the original: durations, streams, flags, decoding from start to end, and your workflow's targets. That proves the result is a whole, playable file that matches the plan. It does not prove that the picture came from your original. For a worker you trust less than your server, put a **Quality gate** after Render: it scores the result against the original with VMAF, on the server.

## Settings → Workers

Only admins see this section.

- **Add worker** asks for a name (letters, digits, spaces, dots, dashes and underscores; each worker has its own) and shows the worker's token once, with a `compose.yaml` to start it: the same image as this server, `TRANSCODA_MODE: worker`, this server's address, the token and a scratch folder. Copy the token then; only its hash is kept. Lost it? Remove the worker and add it again.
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
