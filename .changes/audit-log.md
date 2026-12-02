---
type: new
---
An audit log under Settings → Audit log shows who changed what, when and from which address: sign-ins, API tokens, workflows, plugins, settings, libraries, approvals and the recycle folder, with changes made by an AI agent marked as coming through MCP. Entries are kept 180 days by default and never hold a password, token or secret; scripts and agents can read the log with a token that has the new `audit:read` scope.
