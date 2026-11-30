---
type: improved
---
In the Docker image, plugins now run at a lower CPU priority than Transcoda and ffmpeg, and are the first processes the system stops when the container runs out of memory. Transcoda also reads a plugin's messages more slowly when it sends too much at once, and cuts plugin log messages after 65,536 characters.
