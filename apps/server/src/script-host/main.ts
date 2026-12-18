// The script host's entry (docs/dev/scripts.md): bundled on its own as `script-host.js` and
// started by the server (script-host.ts). Everything is in host.ts; the in-image check's probe build
// (testing/probe-host.ts) starts the same host.
import { runScriptHost } from './host.ts';

runScriptHost();
