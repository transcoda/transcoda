---
type: new
---
Remote workers now take encodes: when your server's own encode slots are busy, the queue hands the next job to an online worker, renders its ffmpeg arguments for that worker's GPU, and verifies and replaces the result on the server as usual. The job page's "Encoded on" names the worker, and a worker that drops out sends its job back to the queue (it fails after three lost workers). The compose file in Settings → Workers now includes the worker's health check.
