---
type: new
---
AMD GPUs can encode through VA-API: pick `hevc_vaapi`, `h264_vaapi` or `av1_vaapi` in Encode video, and choose the AMD GPU under Settings → Queue → Encoding device. When the GPU can decode the source, deinterlacing, cropping and scaling run on the GPU too (otherwise on the CPU before the upload), and a failed GPU encode falls back to software. This is new and not yet checked on real AMD hardware, so the automatic encoder choice does not pick it.
