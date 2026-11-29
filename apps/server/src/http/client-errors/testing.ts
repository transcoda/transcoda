// A fake error tracker on 127.0.0.1 for the forwarding tests: it records every request and answers
// as told. Nothing here reaches the network.
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Received {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** `hang`: never answer (the timeout path). A number: answer with that status. */
export type Answer = 'hang' | number;

export interface FakeTracker {
  /** `http://<key>@127.0.0.1:<port>/<project>`. */
  dsn: string;
  host: string;
  received: Received[];
  answer: Answer;
  /** Headers added to every answer. */
  answerHeaders: Record<string, string>;
  close(): Promise<void>;
}

export async function fakeTracker(key = 'testkey', project = '9'): Promise<FakeTracker> {
  const tracker: FakeTracker = {
    dsn: '',
    host: '',
    received: [],
    answer: 200,
    answerHeaders: {},
    close: async () => {},
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      tracker.received.push({
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (tracker.answer === 'hang') return;
      res.writeHead(tracker.answer, tracker.answerHeaders).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  tracker.host = `127.0.0.1:${port}`;
  tracker.dsn = `http://${key}@${tracker.host}/${project}`;
  tracker.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return tracker;
}

/** The event in a Sentry envelope (its third line). */
export function envelopeEvent(body: string): Record<string, unknown> {
  const [, , payload = 'null'] = body.split('\n');
  return JSON.parse(payload) as Record<string, unknown>;
}
