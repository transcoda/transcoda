// The worker's start and its health check, as main.ts calls them (docs/workers.md).
import { probeGpus, usableHardware } from '../capabilities/devices.ts';
import { probeFfmpeg } from '../capabilities/ffmpeg.ts';
import { ConfigError, loadConfig } from '../platform/config.ts';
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
        const probed = await probeFfmpeg(config.ffmpegPath);
        const listed = probed.available ? { ...probed, gpus: await probeGpus() } : probed;
        return (await usableHardware(listed)).capabilities;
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
