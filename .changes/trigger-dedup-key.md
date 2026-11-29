---
type: improved
---
When Sonarr or Radarr sends the same import to a trigger again within 5 minutes, for example a retry, Transcoda now answers that the file was already delivered instead of looking it up again. A server restart starts the 5 minutes afresh.
