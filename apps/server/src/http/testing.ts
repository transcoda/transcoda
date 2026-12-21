import type { TestApp } from '../app/testing/app.ts';
import { HOST, type Session } from '../app/testing/http.ts';
import { SESSION_COOKIE } from '../auth/cookies.ts';

/** A browser's cookie jar, enough for single sign-on: the session and the sign-in binding. */
export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(session?: Session) {
    if (session) this.cookies.set(SESSION_COOKIE, session.cookie);
  }

  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** Keeps the cookies a response sets, and forgets the ones it clears. */
  take(res: Response): Response {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';');
      const eq = (pair ?? '').indexOf('=');
      const name = (pair ?? '').slice(0, eq).trim();
      const value = (pair ?? '').slice(eq + 1).trim();
      const gone = attrs.some((a) => /max-age=0/i.test(a.trim()));
      if (gone || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async get(t: TestApp, path: string, headers: Record<string, string> = {}): Promise<Response> {
    const res = await t.app.request(path, {
      headers: { host: HOST, cookie: this.header(), 'sec-fetch-site': 'same-origin', ...headers },
    });
    return this.take(res);
  }
}

export const location = (res: Response) => res.headers.get('location') ?? '';
