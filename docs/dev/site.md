# The website

transcoda.app is one page built from the app's own UI, so the site and the app cannot drift apart. It is a second Vite entry in `apps/web`: `apps/web/site.html` and `apps/web/src/site/`. The run above the fold is the job page's own trace canvas (`TraceCanvas`, with `interactive={false}`) replaying three real jobs.

## Run it locally

```sh
pnpm --filter @transcoda/web dev:site     # http://localhost:5174/site.html, hot reload
pnpm --filter @transcoda/web build:site   # apps/web/dist-site/ (index.html, assets, CNAME)
```

The page talks to no server. `?still` in the address holds one frame (the last file at 60 % through its encode): the screenshot tests use it. With reduced motion the steps still change, but Render does not fill and the counter does not count up.

## What it is made of

- `src/site/main.tsx`: the entry. It loads only the stylesheets the canvas needs and `styles/logo.css` (the `.wordmark` and `.brand` rules the app's top bar uses too, for the header's `Mark` and `Wordmark`), in the app's cascade order, then `src/site/site.css`. The site's stylesheet sits outside `styles/`, so the app's design guard tests do not read it; it uses the same tokens.
- `src/site/nodes.json`: the core node catalogue, a production copy of the web test fixture. `apps/server/src/nodes/web-fixture.test.ts` fails when it drifts from the server; regenerate it with `pnpm --filter @transcoda/server dump-nodes --site`.
- `src/site/replay.json`: the recorded run. `src/site/replay.ts` turns it into frames, one walk step at a time with Render's progress, the way the job page sees a running job. Its `DEMO` table holds what the site says about each file. The sizes are illustrative: `illustrate` swaps only display values (picture height, bitrate, the size gate's percentage) in the trace and keeps its structure.
- The structure check puts `site/` in its own layer above the app: it may import any area, nothing imports it ([structure.md](structure.md#layers)).

## Refresh the replay

After a change to Save space (`examples/workflows/save-space.json`), to the trace or to how the canvas draws a run:

```sh
pnpm site:replay
```

It runs `scripts/site-replay/record.ts` in the e2e container (`scripts/e2e-docker.sh --site-replay`): a throwaway server on its own port and folder, never a running one. It makes three few-second clips with ffmpeg, named after the public-domain titles the site shows ("Night of the Living Dead (1968)", "Flash Gordon (1954) S01E01", "His Girl Friday (1940)"), runs Save space on each, and writes each job's walk, trace and state from `jobs.get` to `apps/web/src/site/replay.json`. Then run `pnpm test` (`src/site/replay.test.ts` checks the three outcomes), look at the page, and update the screenshot baselines (`pnpm e2e:update`).

## Screenshots

`e2e/5-site.e2e.ts` serves the site build (the git-ignored dist-site folder, through `e2e/site-server.mjs`) and takes the page with `?still`: desktop (the light and dark projects) and phone (412 px wide), each in light and dark. `pnpm e2e:docker` builds the site before the tests.

## Visitor stats

`site.html` loads Umami's tracker and session recorder from the project's own Umami server. The tracker counts visits only on `transcoda.app` (`data-domains`), so the dev server, local builds and the browser tests never count. The recorder sends nothing without the tracker's session, so it stays quiet there too. The recorder masks what visitors type.

To tell your own visits apart, open the browser console on `transcoda.app` and run `localStorage.setItem('transcoda.owner', '1')` once per browser. That browser's sessions then carry the ID `owner` and the session property `owner: true`, so you can filter them in or out in Umami. To stop counting a browser entirely, set Umami's own `localStorage.setItem('umami.disabled', '1')` instead. The app itself loads neither script and has no analytics ([metrics.md](../metrics.md#errors-in-the-web-ui)).

## Deploy

`.github/workflows/site.yml` builds the site on every pull request and push to `main` that touches it, as a check. It deploys to GitHub Pages (the `github-pages` environment) only from a release tag `v*` without a `-`, so a pre-release (`v0.10.0-pre`) never replaces the live site. The environment accepts only `v*` tags, so main never deploys. A manual run (`workflow_dispatch`) deploys too, but only when it is started from such a tag (choose the tag in "Use workflow from"); started from a branch, it builds and stops.

The upload holds `CNAME` (`transcoda.app`), written by `apps/web/vite.site.config.ts`. The custom domain, HTTPS and the Pages source ("GitHub Actions") are repository settings.
