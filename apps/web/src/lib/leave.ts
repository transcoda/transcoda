/** Leaves the app for another site (a single sign-on provider). A module of its own so tests can replace it. */
export function leaveTo(url: string): void {
  window.location.assign(url);
}
