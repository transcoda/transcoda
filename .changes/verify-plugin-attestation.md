---
type: improved
---
Before it installs or updates a plugin from the official catalog, Transcoda now checks the plugin's build attestation: proof from GitHub that the plugins repository's release workflow built exactly that file from a release tag. Without it the install or update is refused with the reason. Plugins you already have keep running, and plugins from custom catalogs are not affected.
