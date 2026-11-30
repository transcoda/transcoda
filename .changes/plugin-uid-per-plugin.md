---
type: improved
---
In the Docker image each plugin now runs as a user of its own, so one plugin can no longer stop or pause another. The users are numbered from `PLUGIN_UID` on, 256 of them by default (`65001` to `65256`); the new `PLUGIN_UID_COUNT` setting changes how many. Nothing to change for existing installs: if your `PUID` falls in that range, the range ends just below it.
