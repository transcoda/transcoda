---
type: new
---
Encode video's upscale has two more methods that run on a GPU: FSRCNNX, sharp, for live action, and Anime4K, for animation. They need a GPU with Vulkan: on NVIDIA add `graphics` to `NVIDIA_DRIVER_CAPABILITIES` (`compute,video,utility,graphics`); Intel and AMD GPUs need only their `/dev/dri` render node. Where there is no such GPU, the editor shows them unavailable and says why.
