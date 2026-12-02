import type { EngineEvent } from '@transcoda/contract';
import { os, requirePermission } from '../middleware.ts';
import { currentPermissions } from '../recheck.ts';

/**
 * The engine's events for one subscriber: first a `queue.changed` snapshot, then everything
 * published (with the heartbeat `ping`) until the client goes away. The subscription starts before
 * the snapshot is read, so no change between the two is lost. On every heartbeat the caller is
 * checked again: the stream ends once its session or token no longer grants `read` (revoked,
 * expired, narrowed, or the account disabled).
 */
export const subscribe = os.events.subscribe
  .use(requirePermission('read'))
  .handler(async function* ({ context, signal }): AsyncGenerator<EngineEvent> {
    const { engine } = context.deps;
    const events = engine.events.subscribe(signal);
    try {
      const { paused, lanes, encodeSlots } = engine.scheduler.status();
      yield { type: 'queue.changed', paused, lanes, encodeSlots };
      for await (const e of events) {
        if (
          e.type === 'ping' &&
          !currentPermissions(context.auth, context.deps)?.includes('read')
        ) {
          return;
        }
        yield e;
      }
    } finally {
      await events.return?.();
    }
  });
