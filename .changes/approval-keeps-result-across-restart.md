---
type: improved
---
A result waiting for approval now survives a server restart: as long as it is still in the transcode folder, the job keeps waiting with the same expiry, and you can still approve or reject it. The Waiting notifications are not sent a second time. If the result is gone, the job fails with a reason that says so, and the original is untouched.
