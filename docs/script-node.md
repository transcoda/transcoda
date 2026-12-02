# Script node

The **Script** node (under Conditions in the palette) runs a short JavaScript function that picks which way a file goes, or works out values for the steps after it. Use it for a decision the other condition nodes can't express (a rule that combines the file name, its streams and the steps before it), or for a value no node gives you, such as the file's original language by a rule of your own.

The code runs in a sandbox with read-only facts about the file. It can't read or write files, reach the network, start programs or see the server. It decides; it never changes the file.

## Writing one

Select the node and click **Start from the example**, or write your own. The inspector shows the first lines of the code; **Edit code** opens it in an editor the size of the window, with the outputs, parameters and values your header declares beside it and a **Facts reference** that lists every field of `facts`. On a phone the editor fills the screen and that panel opens under the code.

The editor colours the JavaScript, numbers the lines, matches brackets, folds blocks and suggests as you type: the header lines and their types, `facts.` and its fields, `params.` and the parameters your header declares, and the outputs `decide` can return. **Ctrl+Space** asks for suggestions where you are, and **Ctrl+F** (**Cmd+F** on a Mac) searches the code. A header line that is wrong is underlined, with the reason on hover. **Tab** indents; **Ctrl+M** (**Shift+Alt+M** on a Mac) makes Tab move focus instead.

Your changes reach the node when you click **Apply**, which also closes the editor, or press **Ctrl+S** (**Cmd+S**), which keeps it open; undo inside the editor keeps working until you close it. Save the workflow as usual afterwards. **Close** or **Escape** with changes you have not applied asks before it throws them away. Nothing runs in your browser: the code runs only on the server, in the sandbox.

```js
// @output large Large
// @output other Other
// @param minGb number Minimum size (GB)

function decide(facts, params) {
  const gb = facts.file.sizeBytes / 1e9;
  console.log(`${gb.toFixed(1)} GB`);
  return gb >= (params.minGb ?? 4) ? 'large' : 'other';
}
```

- **Header.** The comment lines at the top declare the node's outputs, values and parameters. They are read before the code runs; the editor draws a port for each output and value as you type.
  - `// @output <id> [label]`: an output. The id is what `decide` returns and what saved connections name: letters, digits and `_`, starting with a lower-case letter. Up to 8.
  - `// @value <id> <type> [label]`: a value for later steps ([Values for later steps](#values-for-later-steps)). Up to 8.
  - `// @param <id> <number|text|boolean> [label]`: a parameter. The inspector shows a field for it, and `decide` gets its value in `params` (`null` when it is not set). Up to 16.
- **`decide(facts, params)`** returns an output id, or `{ output: '<id>', reason: '<why>', values: { … } }`. The reason shows in the job's trace.
- **Error** is the output every Script node has. A file leaves by Error when the code throws, runs out of time or memory, or returns something that is not one of its outputs, or values that do not check. Connect it (to a Notify step, for example) or leave it open: a file that leaves by an open output ends there, as with any condition.
- `console.log` lines (the first 20, up to 500 characters each) are kept with the decision.
- No `async`, no `await`, no timers: `decide` returns its answer directly.

**Try it on a file:** select the node and use **Try this node** on the canvas. It dry-runs the workflow on a file you pick and opens the job with this node's decision, its reason, its values and its console lines.

## Values for later steps

A script can work out values that later steps read, the way they read a data node's value: each `@value` line is a port on the node, and you connect it to a later step's input of the same type.

```js
// @value language language Original language
// @param fallback text Language when no track is tagged

function compute(facts, params) {
  const tagged = facts.audio.find((s) => s.default && s.language) ?? facts.audio.find((s) => s.language);
  return { language: tagged?.language ?? params.fallback ?? 'unknown' };
}
```

Connect **Original language** to the **Original language** input of Keep languages or Set default track, and those steps use the language your script found. **Example that computes a value** in the inspector starts from this script.

- **Types.** `text` (up to 1,000 characters), `number`, `boolean`, `language` (an ISO 639 code such as `eng` or `fr`, or `unknown`), or a choice written as its options: `low|mid|high` (lower-case letters, digits, `_` and `-`). A trailing `?` (`number?`) lets the value be `null` or left out. A `language` value fits a language input; text and choices fit text inputs, numbers number inputs, and so on: the editor connects only ports of the same type.
- **Deciding and computing.** A script with `@output` lines returns its values beside its decision: `{ output: 'keep', values: { tier: 'high' } }`. A script with values and no output only computes: it defines `compute(facts, params)`, which returns an object with a key per value, and the file leaves by **Next**.
- **Checked.** Every value is checked against its type before any step reads it. A value that is missing, of another type, not one of the choices, or not declared at all sends the file out by Error with the reason, such as `value language must be a language code such as eng, got "French"`. All values together count toward the 4 KB answer.
- **Only after the node.** A step can read a value only where every way the file reaches it goes through the Script node first. Validation refuses a connection to a step before the Script node, beside it, or on a path around it. After Error, the values are unknown.
- **Later scripts** see them too: `facts.steps` lists each Script step with its `values`.
- The values show on the job page with the node's decision and on the connections they travel, in dry runs too. Values are data: nothing ever runs them as code.

## Facts

`facts` is a frozen copy, version 1. The code editor lists the same fields under **Facts reference**.

| Field | Type | Meaning |
| --- | --- | --- |
| `facts.version` | number | The facts version (1) |
| `facts.file.path`, `.name`, `.extension`, `.folder` | string | The file's path, its name, its extension in lower case without the dot, and its folder |
| `facts.file.sizeBytes` | number | Size in bytes |
| `facts.file.modified` | string | Modification time, ISO 8601 UTC |
| `facts.library` | object or null | `{ id, name }` of the library the file is in |
| `facts.container` | string | The container as ffprobe names it, such as `matroska,webm` |
| `facts.durationSeconds` | number | Duration |
| `facts.bitrateKbps` | number or null | Overall bitrate |
| `facts.streams` | Stream[] | Every stream, in file order (at most 64) |
| `facts.video`, `.audio`, `.subtitles` | Stream[] | The video streams (cover pictures left out), the audio and the subtitle streams |
| `facts.steps` | Step[] | `{ node, title, output }` of each step the file took before this one; a Script step also has its `values` |
| `facts.now` | string | When the run started, ISO 8601 UTC |

A **Stream** has `index`, `type`, `codec`, `language` (ISO 639-2), `title`, `default`, `forced`, `picture`, `dispositions`, `width`, `height`, `profile`, `pixelFormat`, `bitDepth`, `hdr`, `channels`, `sampleRate`, `bitrateKbps`, `frameRate` and `interlaced`. A field the file doesn't have is `null`.

## Limits

Each run gets a fresh sandbox and these limits:

| Limit | Value |
| --- | --- |
| CPU time | 1 second |
| Memory | 32 MB |
| Stack | 256 KB |
| Code | 20,000 characters |
| Console | 20 lines of 500 characters |
| Answer | 4 KB, values included; a reason of 300 characters |
| Outputs, values, parameters | 8, 8, 16 |

A run that goes over a limit leaves by Error ("the script ran out of time (1000 ms)"). Nothing is retried.

## Who may write scripts

Script code runs on every file the workflow sees, so writing it is its own permission, **`workflows:scripts`**, separate from `workflows:write`. Admins have it; no other role does ([users](users.md)).

- A Script node's code can't follow a shared value; a save that links it is refused.
- A save that adds or changes script code without the permission is refused: "Adding or changing Script node code needs an admin". Code that stays byte for byte the same passes, so an Editor can still rename, move and rewire a workflow that has scripts, set a Script node's parameters, or remove a Script node. For an Editor, the inspector offers **View code** instead of **Edit code**: the same editor, read-only.
- An API token needs the `workflows:scripts` scope to add or change code, through the REST API or MCP alike. Only an admin can give a token that scope, and **Settings → API tokens** warns when you pick it.
- Each version that changes script code says so in the version history ("script changed"), and the [audit log](audit-log.md) records **Changed script code** with who did it, through which token, and which nodes.

## Imported workflows

A workflow created with a whole graph (an import, or a workflow created through the API or MCP with its graph) brings code nobody here has read. It can be saved and dry-run, but before it can be activated an admin reads the code and accepts it: **Activate** shows each script, in the workflow and in the sub-workflows it uses, and the button reads **Accept code and activate**. The audit log records **Accepted script code**.

Code is accepted by its exact text. Code an admin wrote or changed in the editor counts as accepted; code written through an API token or MCP, even with the `workflows:scripts` scope, waits for an admin like an import; code accepted once is accepted wherever it appears again; one changed character needs accepting again.

## Turning Script nodes off

Set `TRANSCODA_SCRIPTS=false` ([environment variables](env.md#script-nodes)) to turn the node off on a server. Workflows with a Script node then show it as unavailable ("Script nodes are turned off on this server") and can't be activated; no script runs and no sandbox process starts.
