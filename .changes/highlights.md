#### Script node: your own rule in a few lines of JavaScript

When no other condition fits, the new **Script** node runs a short JavaScript function of your own. It reads facts about the file, such as its size, name, streams, codecs, resolution, HDR and languages, and the steps before it. From those it picks which way the file goes, or works out values for the steps after it, such as the file's original language by a rule of your own. The code runs in a sandbox with tight limits. It can't read or write files, reach the network or see the server: it only decides.

**Edit code** opens the script in an editor the size of the window. It colours the JavaScript, numbers the lines, can search, and suggests as you type: `facts.` and its fields, your parameters and the outputs `decide` can return. A panel beside the code lists the outputs, parameters and every fact. **Try this node** dry-runs it on a file and shows its decision, its reason and what it logged. Only admins can write script code, and a workflow imported with scripts waits for an admin to read and accept the code before it can be activated. The Script node guide has examples to start from.

![The Script code editor: a script that sends a file to 4K or HDR, HD or Already small by its codec, height and size, with suggestions for the video stream's fields (hdr, height) open under the cursor, and the outputs and parameter listed beside the code](images/script-editor.png)

#### Invite people, with roles and an audit log

Admins can now invite people under **Settings → Users** with one of four roles: Admin, Editor, Operator or Viewer. Each person chooses their own password from a one-time link, and an API token never does more than its owner's role. The new **Audit log** beside it shows who changed what, and when: sign-ins, API tokens, workflows and script code, plugins, settings and approvals.

![Settings → Users: the admin's own account, marta as an Editor and theo as an Operator, both active, and june as a Viewer, still invited, with the date the invite link expires](images/users.png)

#### Smaller changes you may notice

An Intel GPU with two video engines, such as an Intel Arc card, now runs two encodes at once. The Plugins page shows which versions of a service a plugin release was tested with, and plugins written as a settings-and-requests document are marked "No plugin code" and can use a webhook URL that holds its own token.
