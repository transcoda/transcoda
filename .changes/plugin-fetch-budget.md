---
type: improved
---
Plugins that download large responses at the same time can no longer take a lot of Transcoda's memory: their buffered responses now share one budget, 64 MB by default (`TRANSCODA_PLUGIN_FETCH_BUDGET_MB`). A request that does not fit waits briefly and then fails with a clear message. The official plugins are not affected.
