---
type: new
---
A new Script node runs a short JavaScript function that decides which way a file goes, from read-only facts about the file, in a sandbox with tight limits. Writing script code needs the new `workflows:scripts` permission (admins), imported scripts wait for an admin to accept them before activation, and `TRANSCODA_SCRIPTS=false` turns the node off. See [Script node](docs/script-node.md).
