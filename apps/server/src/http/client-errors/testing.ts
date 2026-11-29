// A fake error tracker (or webhook) on 127.0.0.1 for the forwarding tests: it records every request and answers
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
  /** How long to wait before answering (0: at once). */
  answerDelayMs: number;
  close(): Promise<void>;
}

export async function fakeTracker(key = 'testkey', project = '9'): Promise<FakeTracker> {
  const tracker: FakeTracker = {
    dsn: '',
    host: '',
    received: [],
    answer: 200,
    answerHeaders: {},
    answerDelayMs: 0,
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
      const answer = tracker.answer;
      if (answer === 'hang') return;
      const reply = () => res.writeHead(answer, tracker.answerHeaders).end('{}');
      if (tracker.answerDelayMs > 0) setTimeout(reply, tracker.answerDelayMs);
      else reply();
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
