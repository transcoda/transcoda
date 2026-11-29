---
type: fixed
---
Plugin steps can no longer change ffmpeg's global or input options, only the streams, container and targets of the file they work on. A job whose plugin tries to fails with a plain reason and leaves the original as it is.
