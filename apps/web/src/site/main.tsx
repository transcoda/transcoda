// The website's entry (site.html, built with `pnpm --filter @transcoda/web build:site`). It loads
// only the stylesheets the trace canvas and the header's logo (`.wordmark`, `.brand`) need, in the
// app's cascade order (styles/index.css), and its own sheet last. No API client, no auth, no error reports: the page talks to no server.
import '@fontsource/bricolage-grotesque/400.css';
import '@fontsource/bricolage-grotesque/500.css';
import '@fontsource/bricolage-grotesque/700.css';
import '@fontsource/bricolage-grotesque/800.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';
import '../styles/tokens.css';
import '../styles/variables.css';
import '../styles/base.css';
import '../styles/buttons.css';
import '../styles/shell.css';
import '../styles/canvas.css';
import '../styles/chips.css';
import '../styles/editor-nodes.css';
import '../styles/editor-zoom.css';
import '../styles/job-page.css';
import './site.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Site } from './Site.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <Site />
  </StrictMode>,
);
