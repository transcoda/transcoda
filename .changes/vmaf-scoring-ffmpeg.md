---
type: improved
---
The Docker image now includes a second ffmpeg that is used only to measure picture quality (VMAF) for the upcoming quality checks. Jobs still encode with the same ffmpeg as before. The image download grows by about 60 MB (arm64) to 80 MB (amd64).
