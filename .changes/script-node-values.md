---
type: new
---
A Script node can now work out values for the steps after it, such as a file's original language by a rule of your own: declare them in the script's header and connect each value to a later step's input. Every value is checked against its type before any step reads it. See [Script node](docs/script-node.md#values-for-later-steps).
