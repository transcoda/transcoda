# The website

transcoda.app is one page built from the app's own UI, so the site and the app cannot drift apart. It is a second Vite entry in `apps/web`: `apps/web/site.html` and `apps/web/src/site/`. The run above the fold is the job page's own trace canvas (`TraceCanvas`, with `interactive={false}`) replaying real jobs of four examples: Save space, Tidy tracks, Embed subtitles and Check for damage, three jobs each.

## Run it locally

```sh
pnpm --filter @transcoda/web dev:site     # http://localhost:5174/site.html, hot reload
pnpm --filter @transcoda/web build:site   # apps/web/dist-site/ (index.html, assets, CNAME)
```

The page talks to no server. `?still` in the address holds one frame of Save space (the last file at 60 % through its encode): the screenshot tests use it.

## The example tabs

Folder tabs on the canvas's top edge switch between the examples (an ARIA tablist: the arrow keys, Home and End move the selection, and only the selected tab is in the tab order). The selected tab has the canvas's surface and no bottom edge, so it opens into the canvas; its dot is lime with a ring that fills as the example plays. The meter above follows the example: its name, its count and unit, and its log.

- The examples play one after the other, each to its finished run.
- Picking a tab plays that example from its start, and the rotation stops: the example stays on its finished run ("· finished").
- Render and Check source fill from 0 to 100 % over about four seconds (5 % a frame, the fill eased between frames in `site.css`).
- The run moves the way the job page shows a running job: the current node has the moving accent border, Render and Check source fill, and the taken path is the moving dash.
- Reduced motion plays the same steps, since each step is a change of state, as on the job page: the running node gets a still accent border and the taken path a still dash (the job page's own still replacements), fills jump between steps, and the count jumps instead of counting up.
- Every example's canvas is as tall as the tallest graph shown so far, with its graph centred top to bottom: the page below does not jump between tabs, and the dot grid fills the panel (`fill` and `onNaturalHeight` on `TraceCanvas`, used only by the site).
- Each example starts from a Library input, as on a real install. Its card names the example's library (Media, Movies or Shows) before the first file reaches it; the site has no server, so `LibrariesProvided` hands the names to the card.

## What it is made of

- `src/site/main.tsx`: the entry. It loads only the stylesheets the canvas needs and `styles/logo.css` (the `.wordmark` and `.brand` rules the app's top bar uses too, for the header's `Mark` and `Wordmark`), in the app's cascade order, then `src/site/site.css`. The site's stylesheet sits outside `styles/`, so the app's design guard tests do not read it; it uses the same tokens.
- `src/site/nodes.json`: the core node catalogue, a production copy of the web test fixture. `apps/server/src/nodes/web-fixture.test.ts` fails when it drifts from the server; regenerate it with `pnpm --filter @transcoda/server dump-nodes --site`.
- `src/site/replay.json`: the recorded runs, one per example. `src/site/replay.ts` turns a run into frames, one walk step at a time with the progress of Render and Check source, the way the job page sees a running job. `src/site/examples.ts` lists the examples (tab label, unit) and holds what the site says about each file (`Demo`: the log's lines, the outcome, what the file adds to the count). The sizes are illustrative. For Save space, `illustrate` swaps only display values (picture height, bitrate, the size gate's percentage) in the trace and keeps its structure; the other examples' traces are shown as recorded. `src/site/replay.test.ts` checks each example's counts against its traces.
- The structure check puts `site/` in its own layer above the app: it may import any area, nothing imports it ([structure.md](structure.md#layers)).

## Refresh the replay

After a change to Save space (`examples/workflows/save-space.json`), to the other examples' workflows (`scripts/site-replay/examples.ts`), to the trace or to how the canvas draws a run:

```sh
pnpm site:replay
```

It runs `scripts/site-replay/record.ts` in the e2e container (`scripts/e2e-docker.sh --site-replay`): a throwaway server on its own port and folder, never a running one. For each example in `scripts/site-replay/examples.ts` it makes three few-second clips with ffmpeg, named after the public-domain titles the site shows, runs the example's workflow (core nodes only) on each, and writes each job's walk, trace and state from `jobs.get` to `apps/web/src/site/replay.json`. The clips are queued by hand, so the workflows start from a Manual input; before writing, `scripts/site-replay/library-input.ts` swaps that trigger for a Library input naming the example's library (`library` in `scripts/site-replay/examples.ts`) and renames its trace entry to match. The walk past the trigger is the same either way. The clips are made to take each path: extra languages and a duplicate English track (Tidy tracks), subtitle files next to the video (Embed subtitles), AC-3 audio damaged past its first seconds (Check for damage). Check for damage's Notify webhook posts to a listener the script runs on the next port; the replay names it `https://chat.example`. A job that ends in another state than the example expects writes nothing. Then run `pnpm test` (`src/site/replay.test.ts` checks the outcomes and counts), look at the page, and update the screenshot baselines (`pnpm e2e:update`).

## Screenshots

`e2e/5-site.e2e.ts` serves the site build (the git-ignored dist-site folder, through `e2e/site-server.mjs`) and takes the page with `?still`: desktop (the light and dark projects) and phone (412 px wide), each in light and dark. `pnpm e2e:docker` builds the site before the tests.

## Visitor stats

`site.html` loads Umami's tracker and session recorder from the project's own Umami server. The tracker counts visits only on `transcoda.app` (`data-domains`), so the dev server, local builds and the browser tests never count. The recorder sends nothing without the tracker's session, so it stays quiet there too. The recorder masks what visitors type.

To tell your own visits apart, open the browser console on `transcoda.app` and run `localStorage.setItem('transcoda.owner', '1')` once per browser. That browser's sessions then carry the ID `owner` and the session property `owner: true`, so you can filter them in or out in Umami. To stop counting a browser entirely, set Umami's own `localStorage.setItem('umami.disabled', '1')` instead. The app itself loads neither script and has no analytics ([metrics.md](../metrics.md#errors-in-the-web-ui)).

## Deploy

`.github/workflows/site.yml` builds the site on every pull request and push to `main` that touches it, as a check. It deploys to GitHub Pages (the `github-pages` environment) only from a release tag `v*` without a `-`, so a pre-release (`v0.10.0-pre`) never replaces the live site. The environment accepts only `v*` tags, so main never deploys. A manual run (`workflow_dispatch`) deploys too, but only when it is started from such a tag (choose the tag in "Use workflow from"); started from a branch, it builds and stops.

The upload holds `CNAME` (`transcoda.app`), written by `apps/web/vite.site.config.ts`. The custom domain, HTTPS and the Pages source ("GitHub Actions") are repository settings.
