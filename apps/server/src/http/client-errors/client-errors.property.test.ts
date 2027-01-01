import {
  CLIENT_ERROR_LIMITS,
  ClientErrorBatchSchema,
  scrubFrame,
  scrubMessage,
  scrubRoute,
  scrubStack,
} from '@transcoda/shared';
import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

// The scrubbing rules live in @transcoda/shared (which has no test dependencies); the server parses
// every report with them, so their properties are held here, beside the route.
// A "secret" is anything an error message must never carry: a title, a folder, a host, a person.
const word = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{3,11}$/);
const title = fc.array(word, { minLength: 1, maxLength: 4 }).map((w) => w.join(' '));
const segment = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ()._-]{2,15}[A-Za-z0-9)]$/);
const unixPath = fc.array(segment, { minLength: 1, maxLength: 5 }).map((s) => `/${s.join('/')}`);
const winPath = fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => `D:\\${s.join('\\')}`);
const host = fc.stringMatching(/^[a-z][a-z0-9-]{3,10}(\.[a-z]{2,5}){0,2}$/);
const ip = fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255)).map((p) => p.join('.'));
const email = fc.tuple(word, host).map(([u, h]) => `${u}@${h}.com`);
const prose = fc.stringMatching(/^[a-z ,:;!]{0,40}$/);

/** Text around a secret, so the secret is never at a convenient boundary. */
const around = (secret: fc.Arbitrary<string>, wrap: (s: string) => string) =>
  fc
    .tuple(prose, secret, prose)
    .map(([a, s, b]) => ({ secret: s, message: `${a} ${wrap(s)} ${b}` }));

const cases: [string, fc.Arbitrary<{ secret: string; message: string }>][] = [
  ['a double-quoted title', around(title, (t) => `"${t}"`)],
  ['a single-quoted title', around(title, (t) => `'${t}'`)],
  ['a curly-quoted title', around(title, (t) => `“${t}”`)],
  ['a backtick-quoted title', around(title, (t) => `\`${t}\``)],
  ['a title in an unclosed quote', around(title, (t) => `"${t}`)],
  ['a Unix path', around(unixPath, (p) => p)],
  ['a Windows path', around(winPath, (p) => p)],
  [
    'a URL',
    around(
      fc.tuple(host, unixPath).map(([h, p]) => `https://${h}${p}`),
      (u) => u,
    ),
  ],
  [
    'a host and port',
    around(
      fc.tuple(host, fc.integer({ min: 10, max: 65535 })).map(([h, p]) => `${h}:${p}`),
      (h) => h,
    ),
  ],
  ['an IP address', around(ip, (i) => i)],
  ['an email address', around(email, (e) => e)],
  [
    'a media file',
    around(
      fc
        .tuple(word, fc.constantFrom('mkv', 'mp4', 'srt', 'nfo', 'jpg'))
        .map(([w, x]) => `${w}.${x}`),
      (f) => f,
    ),
  ],
];

describe('scrubMessage, for any message', () => {
  it.each(cases)('never keeps %s', async (_, arb) => {
    await fc.assert(
      fc.property(arb, ({ secret, message }) => {
        expect(scrubMessage(message)).not.toContain(secret);
      }),
      fcRuns(),
    );
  });

  it('never throws and stays within the limit', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 3000, unit: 'binary' }), (s) => {
        expect(scrubMessage(s).length).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.message);
      }),
      fcRuns(),
    );
  });
});

describe('scrubFrame and scrubStack, for any input', () => {
  it('never keep the host of a script URL, nor its query', async () => {
    await fc.assert(
      fc.property(host, fc.nat(9999), word, (h, port, q) => {
        const frame = scrubFrame(`    at f (http://${h}:${port}/assets/i.js?${q}=1:1:2)`);
        expect(frame).toBe('at f (/assets/i.js:1:2)');
      }),
      fcRuns(),
    );
  });

  it('never throw, and every frame scrubs to itself', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 2000 }), (s) => {
        const frames = scrubStack(s);
        expect(frames.length).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.frames);
        for (const f of frames) {
          expect(f.length).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.frame);
          expect(scrubFrame(f)).toBe(f);
        }
      }),
      fcRuns(),
    );
  });
});

/** The longest route the schema takes; the browser only ever sends a route pattern. */
const ROUTE_MAX = 100;

/** One event as a hand-made request could send it, every field within the schema's limits. */
const batchFor = (secret: string, message: string, route = `/${secret}`.slice(0, ROUTE_MAX)) => ({
  csrf: 't',
  events: [
    {
      kind: 'error',
      route,
      version: '0.9.0',
      name: 'Error',
      message,
      stack: [`at f (https://${secret}/assets/i.js:1:2)`],
      count: 1,
    },
  ],
});

describe('ClientErrorBatchSchema, for any event a client sends', () => {
  it('scrubs the message and the route as the browser does, whatever the client sends', async () => {
    await fc.assert(
      fc.property(fc.oneof(...cases.map(([, arb]) => arb)), ({ secret, message }) => {
        const parsed = ClientErrorBatchSchema.parse(batchFor(secret, message));
        expect(JSON.stringify(parsed.events)).not.toContain(secret);
        expect(parsed.events[0]?.route).toBe('<unknown>');
      }),
      fcRuns(),
    );
  });

  it('takes every route the browser sends, whatever the path', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 500 }), (path) => {
        const route = scrubRoute(path);
        expect(route.length).toBeLessThanOrEqual(ROUTE_MAX);
        expect(ClientErrorBatchSchema.safeParse(batchFor('h', 'm', route)).success).toBe(true);
      }),
      fcRuns(),
    );
  });

  // Found by the property above (#544): a URL the test put in the route ran past the schema's
  // limit. The browser never sends one (its route is a pattern); a hand-made request that does is
  // turned away whole, so nothing of it is logged.
  it('turns away a batch whose route runs past the limit, and scrubs one cut to it', () => {
    const secret =
      'https://a--aa-.aaaa.aaaaa/aA0--)aA)A_0 ) a/A0A -00(A.))_(.a/aa.)_)._ .a0)0/a 00 _(0--a.A0/a)0.aa_.a0';
    const message = ` ${secret} `;
    expect(ClientErrorBatchSchema.safeParse(batchFor(secret, message, `/${secret}`)).success).toBe(
      false,
    );
    const parsed = ClientErrorBatchSchema.parse(batchFor(secret, message));
    expect(parsed.events[0]).toMatchObject({
      route: '<unknown>',
      message: '<url>)aA)A_0 ) <path>',
    });
    expect(JSON.stringify(parsed.events)).not.toContain(secret);
  });
});
