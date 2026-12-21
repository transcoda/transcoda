// The worker's start and its health check, as main.ts calls them (docs/workers.md).
import { probeGpus, usableHardware } from '../capabilities/devices.ts';
import { probeFfmpeg } from '../capabilities/ffmpeg.ts';
import { probeVulkan } from '../capabilities/vulkan.ts';
import { ConfigError, DEFAULT_SHADERS_DIR, loadConfig } from '../platform/config.ts';
import { createLogger } from '../platform/logger.ts';
import { VERSION } from '../platform/version.ts';
import { checkWorkerHealth } from './health.ts';
import { runWorker } from './worker.ts';

/** `--worker-health`: 0 while the worker reached its server lately, else 1. */
export function workerHealthMain(env: NodeJS.ProcessEnv): 0 | 1 {
  try {
    return checkWorkerHealth(loadConfig(env).transcodeDir);
  } catch {
    return 1;
  }
}

/** Runs until SIGTERM or SIGINT, then stops every lease (ffmpeg killed, scratch removed). */
export function runWorkerMain(env: NodeJS.ProcessEnv): void {
  let log = createLogger(env.NODE_ENV === 'production' ? 'production' : 'development');
  const stop = new AbortController();
  process.on('SIGTERM', () => stop.abort());
  process.on('SIGINT', () => stop.abort());
  const start = async () => {
    const config = loadConfig(env);
    log = createLogger(config.nodeEnv);
    if (config.worker === null) throw new ConfigError('TRANSCODA_MODE must be worker');
    await runWorker({
      config: { ...config, worker: config.worker },
      log,
      version: VERSION,
      probe: async () => {
        // CUDA must count GPUs as nvidia-smi does, as on the server (app/bootstrap.ts).
        process.env.CUDA_DEVICE_ORDER ??= 'PCI_BUS_ID';
        const probed = await probeFfmpeg(config.ffmpegPath);
        const listed = probed.available ? { ...probed, gpus: await probeGpus() } : probed;
        const caps = (await usableHardware(listed)).capabilities;
        if (!caps.available) return caps;
        // Shader upscaling on each GPU, with the image's own shaders: the server renders a
        // worker's argv with that folder (engine/pipeline/remote.ts).
        const vulkan = await probeVulkan({
          ffmpeg: caps.path,
          filters: caps.filters,
          gpus: caps.gpus ?? [],
          shadersDir: DEFAULT_SHADERS_DIR,
        });
        return { ...caps, vulkan };
      },
      signal: stop.signal,
    });
  };
  start().then(
    () => process.exit(0),
    (err: unknown) => {
      const message = err instanceof Error ? err.message : 'unknown error';
      log.error(err instanceof ConfigError ? `configuration error: ${message}` : message);
      process.exit(err instanceof ConfigError ? 2 : 1);
    },
  );
}
