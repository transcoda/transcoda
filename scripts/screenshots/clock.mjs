// Preloaded into the showcase server (`node --import`): its clock starts at SHOWCASE_NOW and runs
// on from there, so the dates the server stamps and the week its charts cover are the same on
// every run. Only `Date` moves; timers and `performance.now()` are left alone.
const start = Date.parse(process.env.SHOWCASE_NOW ?? '');
if (Number.isNaN(start)) throw new Error('SHOWCASE_NOW must be an ISO date');
const RealDate = Date;
const offset = start - RealDate.now();

class ShowcaseDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(RealDate.now() + offset);
    else super(...args);
  }
  static now() {
    return RealDate.now() + offset;
  }
}
globalThis.Date = ShowcaseDate;
