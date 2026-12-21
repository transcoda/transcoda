---
type: improved
---
The group names in the single sign-on role map are now shown only to people who manage users. Other roles, and every API token, still see which roles come from groups, but not the groups themselves, so they no longer learn which group makes someone an admin. If a script of yours reads the settings through the API, expect each role's `groups` to be empty (`null`) from now on.
