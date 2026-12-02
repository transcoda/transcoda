---
type: new
---
Admins can now add people under Settings → Users: invite someone with a user name and a role, and they choose their own password from a one-time link. From the same page you can change a role, disable or enable an account, and make a password-reset link. A reset link can also revoke the account's API tokens when it is used. If you are locked out, `--reset-admin <username>` run in the container prints a fresh link (`--revoke-tokens` revokes the tokens too). See [Users, roles and API tokens](docs/users.md).
