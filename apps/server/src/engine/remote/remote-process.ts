// An encode that runs on a remote worker, seen by the pipeline as any ffmpeg process
// (docs/workers.md): the hub feeds it the worker's progress and stderr lines, and its `done`
// settles when the output is in place, ffmpeg failed there, or the worker was lost. Pause, resume
// and kill become the commands the worker gets with its next heartbeat.
import type { ProcessResult, RunnerProcess } from '../encode/process.ts';

export class RemoteProcess implements RunnerProcess {
  /** No local process: nothing may signal it, and a leftover pid file names none. */
  readonly pid = -1;
  readonly done: Promise<ProcessResult>;
  /** What the pipeline wants: ffmpeg stopped (SIGSTOP) on the worker. */
  wantPaused = false;
  private settleDone: (r: ProcessResult) => void = () => {};
  private failDone: (err: Error) => void = () => {};
  private ended = false;

  /** `onKill` ends the lease (the worker hears "cancel"); it runs once. */
  constructor(private readonly onKill: () => void) {
    this.done = new Promise((resolve, reject) => {
      this.settleDone = resolve;
      this.failDone = reject;
    });
  }

  get settled(): boolean {
    return this.ended;
  }

  pause(): void {
    if (!this.ended) this.wantPaused = true;
  }

  resume(): void {
    if (!this.ended) this.wantPaused = false;
  }

  /** Ends at once, as a SIGKILL would: the worker kills its ffmpeg when it hears. */
  kill(): void {
    if (this.ended) return;
    this.onKill();
    this.settle({ code: null, signal: 'SIGKILL' });
  }

  /** Rejects `done`, as a spawn that could not start (once; later calls are ignored). */
  fail(err: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.failDone(err);
  }

  /** Settles `done` (once; later calls are ignored). */
  settle(result: ProcessResult): void {
    if (this.ended) return;
    this.ended = true;
    this.settleDone(result);
  }
}
