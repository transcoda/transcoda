---
type: improved
---
Encode video on an NVIDIA GPU now scales, deinterlaces and crops on the GPU, so a large scale-down no longer costs CPU time. If this ffmpeg lacks the GPU filters, or the GPU can't do it, the picture is changed on the CPU as before.
