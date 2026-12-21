---
type: improved
---
The Quality gate now checks an upscaled result properly: it scales the result back down to the source's size and scores it there with a VMAF model that does not reward sharpening, against its own minimum (90 by default). A smeared or broken upscale keeps the original, and the job page says the score was taken this way.
