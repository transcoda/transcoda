/**
 * How much to stretch the web tests' timeouts (Vitest's test and hook timeouts in vite.config.ts,
 * Testing Library's asyncUtilTimeout in setup.ts): WEB_TEST_TIMEOUT_SCALE, a factor of at least 1.
 * `pnpm test:docker` sets it when it runs the amd64 image under emulation on an arm64 host, where a
 * render takes about ten times as long (docs/dev/testing.md). Unset or not a number above 1: 1.
 */
export function timeoutScale(): number {
  const n = Number(process.env.WEB_TEST_TIMEOUT_SCALE);
  return Number.isFinite(n) && n > 1 ? n : 1;
}
