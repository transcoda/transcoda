// The website (transcoda.app): site.html and src/site/, built on its own into dist-site/ for
// GitHub Pages (.github/workflows/site.yml). docs/dev/site.md says how it is run and deployed.
//   pnpm --filter @transcoda/web dev:site     # http://localhost:5174/site.html
//   pnpm --filter @transcoda/web build:site   # dist-site/
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** The custom domain for GitHub Pages: a CNAME file at the root of the upload. */
export const DOMAIN = 'transcoda.app';

/** site.html becomes the upload's index.html, and the CNAME file goes beside it. */
function pagesFiles(): Plugin {
  return {
    name: 'transcoda-site-pages',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['site.html'];
      if (page) page.fileName = 'index.html';
      this.emitFile({ type: 'asset', fileName: 'CNAME', source: `${DOMAIN}\n` });
    },
  };
}

export default defineConfig({
  plugins: [react(), pagesFiles()],
  // TraceCanvas and the job wording read the build version only for error reports, which the
  // site does not send; the constant still has to exist.
  define: { __TRANSCODA_VERSION__: JSON.stringify('site') },
  server: { port: 5174 },
  preview: { port: 5174 },
  build: {
    outDir: 'dist-site',
    emptyOutDir: true,
    rolldownOptions: { input: 'site.html' },
  },
});
