---
type: new
---
Accounts now have roles (Admin, Editor, Operator, Viewer), ready for more users in a later release; your account is an Admin and can do everything as before. An API token can never do more than its owner's role, approvals and workflow versions say which token they came through, and the new `libraries:write` scope covers adding and changing libraries (tokens with `jobs:manage` get it automatically). See [Users, roles and API tokens](docs/users.md).
