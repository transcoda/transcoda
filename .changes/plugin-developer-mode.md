---
type: new
---
Plugin authors can try their plugins without a catalog: point `TRANSCODA_PLUGIN_DEV_DIR` at a folder of plugin builds and turn on Developer mode in Settings → Plugins. The plugins load unsigned, marked Development, in the same sandbox as any plugin, and reload when they change; a banner shows on every page while the mode is on. `npx @transcoda/sdk create` starts a new plugin from a template.
