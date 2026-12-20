import { JOB_STATES } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { fmtBytes } from '../lib/bytes.ts';
import { fmtDate } from '../lib/time.ts';
import { fx, job } from '../testing/fixtures/jobs.ts';
import {
  activityLine,
  approvalDetail,
  dependsOnSizeText,
  detailLine,
  estimateTag,
  fmtTimeLeft,
  isWaitingForLane,
  phoneLine,
  phoneRunningLine,
  reasonOf,
  sidecarsOnlyText,
  stateWord,
  testEncodeLine,
  testEncodeOutcome,
  trackChangesLine,
  trackChangesText,
  VERDICT_WORD,
  verdictOf,
  wouldText,
} from './job-text.ts';

describe('reason wording is one on every page (polish review)', () => {
  it('nothing to do reads the same whether the engine said "already as planned" or nothing', () => {
    expect(reasonOf({ state: 'nothing_to_do', reason: 'already as planned' })).toBe(
      'Already complies with every rule',
    );
    expect(reasonOf({ state: 'nothing_to_do', reason: null })).toBe(
      'Already complies with every rule',
    );
  });

  it('a file still being written says what happens next, not "still growing"', () => {
    expect(reasonOf({ state: 'skipped', reason: 'still growing' })).toBe(
      'Changed in the last few minutes: it is picked up once it stops changing',
    );
    // The Jobs list's line says the same as the run page (#53).
    expect(detailLine({ ...fx.skipped, reason: 'still growing' })).toBe(
      'Changed in the last few minutes: it is picked up once it stops changing',
    );
  });
});

describe('a size gate that wrote the track changes', () => {
  const REASON = 'saved only 4.0%, below 20% → wrote track changes without re-encoding';
  it('the done row says track changes only before the sizes', () => {
    expect(detailLine({ ...fx.replaced, reason: REASON })).toBe(
      'Track changes only · 2.41 GB → 1.62 GB, saved 790 MB · original in recycle folder',
    );
  });
  it('trackChangesText leads with the written file and gives the discarded re-encode as the reason', () => {
    // The re-encode grew the file, the track changes (a language removed) shrank it: the two
    // percents must never read as one file's.
    const grew = 'saved only -1.9%, below 30% → wrote track changes without re-encoding';
    expect(trackChangesText(grew, { before: 1000, after: 870 })).toBe(
      'Track changes only: the file is 13% smaller. The re-encode came out 1.9% bigger (at least 30% smaller needed), so it was discarded and the video kept as it is.',
    );
    // A converted audio track kept: the written file grew a little.
    expect(trackChangesText(REASON, { before: 1000, after: 1010 })).toBe(
      'Track changes only: the file is 1% bigger. The re-encode came out only 4% smaller (at least 20% needed), so it was discarded and the video kept as it is.',
    );
    expect(trackChangesText(REASON, { before: 1000, after: 998 })).toBe(
      'Track changes only: the file is about the same size. The re-encode came out only 4% smaller (at least 20% needed), so it was discarded and the video kept as it is.',
    );
    expect(trackChangesText(REASON)).toBe(
      'Track changes only. The re-encode came out only 4% smaller (at least 20% needed), so it was discarded and the video kept as it is.',
    );
  });
  it('trackChangesText for a test encode says what a real run would do; any other reason is null', () => {
    expect(
      trackChangesText(
        'saved only -2.5%, below 20% → would write track changes without re-encoding',
        { before: 1000, after: 1025 },
      ),
    ).toBe(
      'The test encode came out 2.5% bigger (at least 20% smaller needed), so a real run would keep the video as it is and write only the track changes.',
    );
    expect(trackChangesText('saved only 4.0%, below 20%')).toBeNull();
    expect(trackChangesText(null)).toBeNull();
  });
  it('trackChangesLine names the re-encode its percent belongs to', () => {
    expect(trackChangesLine(REASON)).toBe(
      'Track changes only · re-encode saved only 4% (gate ≥ 20%)',
    );
    expect(
      trackChangesLine(
        'saved only -1.9%, below 30% → would write track changes without re-encoding',
      ),
    ).toBe('Would write track changes · re-encode grew by 1.9% (gate ≥ 30%)');
    expect(trackChangesLine('saved only 4.0%, below 20%')).toBeNull();
    expect(trackChangesLine(null)).toBeNull();
  });
  it('the phone row says track changes only before the saving', () => {
    expect(phoneLine({ ...fx.replaced, reason: REASON })).toBe(
      'Replaced · track changes only, saved 790 MB',
    );
    expect(phoneLine(fx.replaced)).toBe('Replaced · saved 790 MB');
  });
});

describe('jobText', () => {
  it('detailLine reproduces the screen rows', () => {
    expect(detailLine(fx.replaced)).toBe(
      '2.41 GB → 1.62 GB, saved 790 MB · original in recycle folder',
    );
    expect(
      detailLine({
        ...fx.replaced,
        result: fx.replaced.result && { ...fx.replaced.result, restored: true },
      }),
    ).toBe('2.41 GB → 1.62 GB, saved 790 MB · original restored');
    expect(detailLine(fx.kept)).toBe('Only 6% smaller, size gate needs 20%');
    expect(detailLine(fx.failed)).toBe(
      'Verification failed: output 4 s shorter · original untouched',
    );
    expect(detailLine(fx.noop)).toBe('Already complies with every rule');
    expect(detailLine(fx.dry)).toBe('Would drop 9 tracks');
    expect(detailLine(fx.running)).toBe('42% · 118 fps · ETA 3 min');
    expect(detailLine(fx.verifying)).toBe('Checking duration, streams and decode');
    expect(detailLine(fx.skipped)).toBe('Hardlinked by the torrent client');
    expect(detailLine(fx.queued)).toBe('Waiting its turn');
    // While the whole queue is paused nothing starts: the line says so instead.
    expect(detailLine(fx.queued, { queuePaused: true })).toBe('Queue paused');
    expect(detailLine({ ...fx.queued, paused: true }, { queuePaused: true })).toBe('Paused');
  });

  it("detailLine says when a job held by its library's run hours can start", () => {
    // Thursday 2026-10-22 14:32 in Berlin.
    const now = new Date('2026-10-22T12:32:00Z');
    const held = (opensAt: string | null) => ({
      ...fx.queued,
      heldByRunHours: { opensAt, timeZone: 'Europe/Berlin' },
    });
    expect(detailLine(held('2026-10-22T20:00:00Z'), { now })).toBe(
      'Waiting for run hours · starts at 22:00',
    );
    expect(detailLine(held('2026-10-24T07:00:00Z'), { now })).toBe(
      'Waiting for run hours · starts Sat 09:00',
    );
    expect(detailLine(held(null), { now })).toBe(
      'Waiting for run hours · none are chosen for this library',
    );
    const ready = {
      ...held('2026-10-22T20:00:00Z'),
      state: 'building' as const,
      lane: 'encode' as const,
    };
    expect(detailLine(ready, { now })).toBe('Planned · waiting for run hours · starts at 22:00');
    expect(detailLine(held('2026-10-22T20:00:00Z'), { now, queuePaused: true })).toBe(
      'Queue paused',
    );
  });

  it('detailLine says a queued job waits for room to hold its result for approval', () => {
    const held = { ...fx.queued, heldForApprovalRoom: { needBytes: 12_400_000_000 } };
    expect(detailLine(held)).toBe(
      `Waiting for room to hold its result for approval · about ${fmtBytes(12_400_000_000)} needed`,
    );
    // Its own pause, or the queue's, is said first (nothing starts either way).
    expect(detailLine({ ...held, paused: true })).toBe('Paused');
    expect(detailLine(held, { queuePaused: true })).toBe('Queue paused');
    // Held for room and for run hours: room is what it waits for first.
    const both = { ...held, heldByRunHours: { opensAt: null, timeZone: 'Europe/Berlin' } };
    expect(detailLine(both)).toMatch(/^Waiting for room to hold its result for approval/);
  });

  it('a replaced job with replacedTo "deleted" never says recycle folder', () => {
    const deleted = job({
      ...fx.replaced,
      result: {
        ...(fx.replaced.result as NonNullable<typeof fx.replaced.result>),
        replacedTo: 'deleted',
      },
    });
    expect(detailLine(deleted)).toBe('2.41 GB → 1.62 GB, saved 790 MB');
    expect(detailLine(deleted)).not.toMatch(/recycle/);
  });

  it('covers the other phases, paused, missing numbers and engine-cased reasons', () => {
    expect(detailLine(job({ state: 'probing' }))).toBe('Reading the file');
    expect(detailLine(job({ state: 'deciding' }))).toBe('Deciding');
    expect(detailLine(job({ state: 'building' }))).toBe('Building the plan');
    expect(detailLine(job({ state: 'replacing' }))).toBe('Replacing the original');
    // C4: a replace waiting for free space says what it waits for.
    expect(
      detailLine(
        job({ state: 'replacing', reason: 'waiting for 5.40 GB free on /media (5.10 GB free)' }),
      ),
    ).toBe('Waiting for 5.40 GB free on /media (5.10 GB free)');
    expect(detailLine(job({ state: 'queued', paused: true }))).toBe('Paused');
    expect(detailLine(job({ state: 'encoding', progress: null }))).toBe('Encoding');
    const p = fx.running.progress as NonNullable<typeof fx.running.progress>;
    expect(
      detailLine(job({ state: 'encoding', progress: { ...p, fps: null, etaSeconds: null } })),
    ).toBe('42%');
    expect(detailLine(job({ state: 'encoding', progress: { ...p, etaSeconds: 40 } }))).toBe(
      '42% · 118 fps · ETA 40 s',
    );
    expect(detailLine(job({ state: 'encoding', progress: { ...p, etaSeconds: 4980 } }))).toBe(
      '42% · 118 fps · ETA 1 h 23 min',
    );
    // A probe failure stored before #44 reads in today's words, without command or path.
    expect(detailLine(job({ state: 'failed', reason: 'probe failed: no streams' }))).toBe(
      "The file couldn't be read: no streams · original untouched",
    );
    const raw = [
      'probe failed: Command failed: ffprobe -v error -show_format -of json /media/Broken (2020)/b.mkv',
      '[matroska,webm @ 0x90903c000] EBML header parsing failed',
      '/media/Broken (2020)/b.mkv: Invalid data found when processing input',
    ].join('\n');
    expect(detailLine(job({ state: 'failed', reason: raw }))).toBe(
      "The file couldn't be read: ffprobe found invalid data in the file (EBML header parsing failed) · original untouched",
    );
    const colon = [
      'probe failed: Command failed: ffprobe -v error -show_format -of json /media/Film: The Movie.mkv',
      '/media/Film: The Movie.mkv: Invalid data found when processing input',
    ].join('\n');
    expect(detailLine(job({ state: 'failed', reason: colon }))).toBe(
      "The file couldn't be read: ffprobe found invalid data in the file · original untouched",
    );
    const inMessage = [
      'probe failed: Command failed: ffprobe -v error -show_format -of json /media/Film: The Movie.mkv',
      '/media/Film: The Movie.mkv: Invalid data: stream header',
    ].join('\n');
    expect(detailLine(job({ state: 'failed', reason: inMessage }))).toBe(
      "The file couldn't be read: Invalid data: stream header · original untouched",
    );
    // A long dump keeps two earlier messages; the job log has the rest.
    const many = ['probe failed: a', 'b', 'c', 'd', 'Invalid data found when processing input'];
    expect(detailLine(job({ state: 'failed', reason: many.join('\n') }))).toBe(
      "The file couldn't be read: ffprobe found invalid data in the file (a; b; …) · original untouched",
    );
    // Without the command line, the path ends at the file's extension.
    expect(
      detailLine(job({ state: 'failed', reason: 'probe failed: /media/a.mkv: Invalid data: x' })),
    ).toBe("The file couldn't be read: Invalid data: x · original untouched");
    const today =
      "The file couldn't be read: it isn't a valid video file (ffprobe: Invalid data found when processing input)";
    expect(detailLine(job({ state: 'failed', reason: today }))).toBe(
      `${today} · original untouched`,
    );
    expect(detailLine(job({ state: 'failed', reason: null }))).toBe('Original untouched');
    expect(detailLine(job({ state: 'kept_original', reason: null }))).toBe('');
    // The size gate's reason, worded as the run page words it; a negative saving is growth.
    expect(detailLine(job({ state: 'kept_original', reason: 'saved only 1.3%, below 15%' }))).toBe(
      'Saved only 1.3% (gate ≥ 15%)',
    );
    expect(
      detailLine(job({ state: 'kept_original', reason: 'saved only -18.9%, below 15%' })),
    ).toBe('Grew by 18.9% (gate ≥ 15%)');
    expect(reasonOf({ state: 'kept_original', reason: 'saved only -0.0%, below 5%' })).toBe(
      'saved only 0% (gate ≥ 5%)',
    );
    // The engine prints the threshold as JavaScript does: a tiny one in exponent form.
    expect(reasonOf({ state: 'kept_original', reason: 'saved only -1.0%, below 1e-7%' })).toBe(
      'grew by 1% (gate ≥ 1e-7%)',
    );
    expect(detailLine(job({ state: 'dry_run', reason: null }))).toBe('Plan ready');
    expect(detailLine(job({ state: 'cancelled' }))).toBe('Canceled · original untouched');
    expect(detailLine(job({ state: 'already_processed', reason: 'already processed by v7' }))).toBe(
      'Already processed by v7',
    );
    expect(detailLine(job({ state: 'done', result: null }))).toBe('Replaced');
  });

  it('reasonOf names the version when the engine gives one', () => {
    const at = '2026-11-02T09:00:00.000Z';
    expect(
      reasonOf({
        state: 'already_processed',
        reason: `already done by v2 on ${at}; use Process again to run it anyway`,
      }),
    ).toBe(`Processed by v2 on ${fmtDate(at)}: replaced; use Process again to run it anyway`);
    const subs = '; that job wrote its subtitle files next to this file and kept the file as it is';
    expect(
      reasonOf({ state: 'already_processed', reason: `already done by v2 on ${at}${subs}` }),
    ).toBe(`Processed by v2 on ${fmtDate(at)}: subtitles written${subs}`);
    // Stored reasons from before keep their wording.
    expect(reasonOf({ state: 'already_processed', reason: `already done on ${at}` })).toBe(
      `Processed on ${fmtDate(at)}: replaced`,
    );
    // The phone line keeps the version and cuts the hint after the semicolon.
    const phone = phoneLine(
      job({
        state: 'already_processed',
        reason: `already done by v2 on ${at}; use Process again to run it anyway`,
      }),
    );
    expect(phone.startsWith('Already processed · processed by v2 on ')).toBe(true);
    expect(phone).not.toContain('Process again');
  });

  it("reasonOf words the engine's already-processed reason and a missing nothing-to-do reason", () => {
    const at = '2026-10-17T04:18:10.386Z';
    const day = fmtDate(at);
    expect(reasonOf({ state: 'already_processed', reason: `already nothing_to_do on ${at}` })).toBe(
      `Processed on ${day}: nothing to do`,
    );
    expect(reasonOf({ state: 'already_processed', reason: `already done on ${at}` })).toBe(
      `Processed on ${day}: replaced`,
    );
    // C5: a restored original says so, with the force hint after the date.
    expect(
      reasonOf({
        state: 'already_processed',
        reason: `already done on ${at}; this file is the original from before then (moved back from the recycle folder?); use Process again to run it anyway`,
      }),
    ).toBe(
      `Processed on ${day}: replaced; this file is the original from before then (moved back from the recycle folder?); use Process again to run it anyway`,
    );
    // Anything else is the engine's own words.
    expect(reasonOf({ state: 'already_processed', reason: 'already processed by v7' })).toBe(
      'already processed by v7',
    );
    expect(reasonOf({ state: 'nothing_to_do', reason: null })).toBe(
      'Already complies with every rule',
    );
    // The engine's "already as planned" reads like every other nothing-to-do job.
    expect(reasonOf({ state: 'nothing_to_do', reason: 'already as planned' })).toBe(
      'Already complies with every rule',
    );
    expect(reasonOf({ state: 'failed', reason: null })).toBeNull();
    expect(
      detailLine(job({ state: 'already_processed', reason: `already kept_original on ${at}` })),
    ).toBe(`Processed on ${day}: kept original`);
    // The phone line keeps the first clause and never shows the raw state and ISO time.
    expect(
      phoneLine(job({ state: 'already_processed', reason: `already done on ${at}` })),
    ).not.toMatch(/done on|T04:/);
  });

  it('verdicts, words and the place line', () => {
    expect(JOB_STATES.map((state) => verdictOf({ state }))).toEqual([
      'queued',
      'running',
      'running',
      'running',
      'running',
      'running',
      'running',
      'replaced',
      'noop',
      'kept',
      'failed',
      'cancelled',
      'dry',
      'skipped',
      'already',
    ]);
    expect(stateWord(fx.running)).toBe('Encoding');
    expect(stateWord(fx.verifying)).toBe('Verifying');
    expect(stateWord(fx.kept)).toBe(VERDICT_WORD.kept);
    // A dry run is a tag, not an outcome: its chip says what would have happened.
    expect(stateWord(fx.dry)).toBe('Would replace');
    expect(stateWord(job({ ...fx.kept, dryRun: true }))).toBe('Would keep original');
    expect(stateWord(job({ ...fx.noop, dryRun: true }))).toBe('Nothing to do');
    expect(stateWord(job({ ...fx.kept, dryRun: false }))).toBe('Kept original');
  });

  it('phoneLine is the verdict word and a short reason (screen 08)', () => {
    expect(phoneLine(fx.replaced)).toBe('Replaced · saved 790 MB');
    expect(phoneLine(fx.kept)).toBe('Kept original · only 6% smaller');
    expect(phoneLine(fx.failed)).toBe('Failed · original untouched');
    expect(phoneLine(fx.skipped)).toBe('Skipped · hardlinked by the torrent client');
    expect(phoneLine(fx.noop)).toBe('Nothing to do');
    expect(phoneLine(fx.dry)).toBe('Dry run · Would replace · would drop 9 tracks');
  });

  it('a done job with problems needs attention; the other states keep their verdicts', () => {
    const problems = ['sonarr:rescan failed: Sonarr did not list the new path'];
    const flagged = job({ state: 'done', problems });
    expect(verdictOf(flagged)).toBe('attention');
    expect(verdictOf(job({ state: 'done' }))).toBe('replaced');
    // Problems only exist after the write; any other state is read by its own verdict.
    expect(verdictOf(job({ state: 'failed', problems }))).toBe('failed');
    expect(VERDICT_WORD.attention).toBe('Needs attention');
    expect(stateWord(flagged)).toBe('Needs attention');
    expect(detailLine(flagged)).toBe(`done · needs attention: ${problems[0]}`);
    expect(phoneLine(flagged)).toBe(
      'Needs attention · sonarr:rescan failed: Sonarr did not list the new path',
    );
  });

  it('a kept_original job with sourceDamaged reads "Damaged source" with its reason; a dry run too', () => {
    const reason = 'source is damaged: audio #1 (DTS): Invalid LFE scale factor index';
    const damaged = job({
      ...fx.kept,
      reason,
      result: {
        outcome: 'kept_original',
        beforeBytes: 1000,
        afterBytes: 1000,
        replacedTo: null,
        sourceDamaged: true,
      },
    });
    expect(verdictOf(damaged)).toBe('damaged');
    expect(stateWord(damaged)).toBe('Damaged source');
    expect(detailLine(damaged)).toBe(
      'Source is damaged: audio #1 (DTS): Invalid LFE scale factor index',
    );
    expect(phoneLine(damaged)).toBe(
      'Damaged source · source is damaged: audio #1 (DTS): Invalid LFE scale factor index',
    );
    const dry = { ...damaged, dryRun: true };
    expect(verdictOf(dry)).toBe('damaged');
    expect(stateWord(dry)).toBe('Damaged source');
    // Without the flag a kept original stays one, and a failure is never damaged.
    expect(verdictOf(fx.kept)).toBe('kept');
    expect(verdictOf({ state: 'failed', result: { sourceDamaged: true } })).toBe('failed');
  });

  it('a job that only wrote subtitle files reads "Subtitles written", never "Replaced"', () => {
    const reason = 'wrote 2 subtitle files next to the video; the video was kept as it is';
    const subs = job({
      ...fx.replaced,
      reason,
      result: {
        outcome: 'done',
        beforeBytes: 1000,
        afterBytes: 1000,
        replacedTo: null,
        sourceDamaged: false,
        sidecarsOnly: true,
      },
    });
    expect(verdictOf(subs)).toBe('sidecars');
    expect(stateWord(subs)).toBe('Subtitles written');
    expect(detailLine(subs)).toBe(
      'Wrote 2 subtitle files next to the video; the video was kept as it is',
    );
    expect(phoneLine(subs)).toBe('Subtitles written · wrote 2 subtitle files next to the video');
    // A problem after the write still needs attention.
    expect(verdictOf({ ...subs, problems: ['subtitle file a.en.srt could not be written'] })).toBe(
      'attention',
    );
    // A dry run would write them: it never says it would replace.
    const dry = job({
      ...subs,
      state: 'dry_run',
      dryRun: true,
      reason: null,
      result: { ...(subs.result as NonNullable<typeof subs.result>), outcome: 'dry_run' },
    });
    expect(verdictOf(dry)).toBe('dry');
    expect(stateWord(dry)).toBe('Would write subtitles');
    // Waiting for approval: the parked files, not a size change of the video.
    expect(
      approvalDetail({
        parkedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-08T00:00:00.000Z',
        beforeBytes: 1_000_000,
        afterBytes: 2000,
        sidecarsOnly: true,
      }),
    ).toBe(
      `Subtitle files (2.00 kB) · the video is kept as it is · rejected on ${fmtDate('2026-01-08T00:00:00.000Z')} without an answer`,
    );
  });

  describe('a planned job waiting for a lane (state building, lane set)', () => {
    const waiting = job({ state: 'building', lane: 'encode' });

    it('is told apart from one still building', () => {
      expect(isWaitingForLane(waiting)).toBe(true);
      expect(isWaitingForLane(job({ state: 'building', lane: null }))).toBe(false);
      expect(isWaitingForLane(job({ state: 'encoding', lane: 'encode' }))).toBe(false);
      expect(isWaitingForLane(job({ state: 'queued', lane: null }))).toBe(false);
    });

    it('says it is planned and waiting, in the detail line, the chip and on a phone', () => {
      expect(detailLine(waiting)).toBe('Planned · waiting for the encoder');
      expect(detailLine(job({ state: 'building', lane: 'quick' }))).toBe(
        'Planned · waiting for quick tasks',
      );
      expect(phoneRunningLine(waiting)).toBe('Planned · waiting for the encoder');
      expect(stateWord(waiting)).toBe('Planned');
      expect(detailLine(job({ state: 'building', lane: null }))).toBe('Building the plan');
      expect(stateWord(job({ state: 'building', lane: null }))).toBe('Building');
      // Still a running job for the filters and the verdict.
      expect(verdictOf(waiting)).toBe('running');
    });
  });

  it('phoneLine says "Dry run" first for a dry run that did not end as one, and not for real jobs', () => {
    expect(phoneLine(job({ ...fx.failed, dryRun: true }))).toMatch(/^Dry run · Failed/);
    expect(phoneLine(job({ ...fx.failed, dryRun: false }))).toMatch(/^Failed/);
    expect(phoneLine(fx.dry)).toMatch(/^Dry run · Would replace/);
  });

  describe('wouldText: write steps of a dry run read as what would happen', () => {
    it('turns the write reasons into "would …"', () => {
      expect(wouldText('replace the original (recycle folder: library default)')).toBe(
        'would replace the original (recycle folder: library default)',
      );
      expect(wouldText('copy the result to /out')).toBe('would copy the result to /out');
      expect(wouldText('move the result to /out')).toBe('would move the result to /out');
    });

    it('leaves other reasons and already-conditional ones alone', () => {
      expect(wouldText('kept en, de, ja')).toBe('kept en, de, ja');
      expect(wouldText('would replace the original')).toBe('would replace the original');
      expect(wouldText('size gate: at least 10% smaller')).toBe('size gate: at least 10% smaller');
    });
  });
});

const dryWith = (extra: Parameters<typeof job>[0]) =>
  job({
    ...fx.dry,
    reason: null,
    result: {
      outcome: 'dry_run',
      beforeBytes: 1000,
      afterBytes: null,
      replacedTo: null,
      sourceDamaged: false,
    },
    ...extra,
  });

describe('dry-run estimate', () => {
  it('estimateTag is the size change a dry run would make, signed like the real-run percent', () => {
    expect(estimateTag(dryWith({ estimatedBytes: 660 }))).toBe('−34%');
    expect(estimateTag(dryWith({ estimatedBytes: 1040 }))).toBe('+4%');
    expect(estimateTag(dryWith({ estimatedBytes: 1000 }))).toBe('0%');
  });

  it('estimateTag is null without an estimate, without a before size, outside a dry run, and for a dry run that would not rewrite', () => {
    expect(estimateTag(dryWith({ estimatedBytes: null }))).toBeNull();
    const subs = {
      outcome: 'dry_run',
      beforeBytes: 1000,
      afterBytes: null,
      replacedTo: null,
      sourceDamaged: false,
      sidecarsOnly: true,
    } as const;
    expect(estimateTag(dryWith({ estimatedBytes: 1000, result: subs }))).toBeNull();
    expect(estimateTag(dryWith({ estimatedBytes: 600, result: null }))).toBeNull();
    expect(
      estimateTag(
        dryWith({
          estimatedBytes: 600,
          result: {
            outcome: 'dry_run',
            beforeBytes: 0,
            afterBytes: null,
            replacedTo: null,
            sourceDamaged: false,
          },
        }),
      ),
    ).toBeNull();
    expect(estimateTag(job({ ...fx.replaced, estimatedBytes: 600 }))).toBeNull();
    expect(estimateTag(dryWith({ ...fx.kept, dryRun: true, estimatedBytes: 600 }))).toBeNull();
  });

  it('estimateTag is null when the size gate would write the track changes alone: the encode is not what a run writes', () => {
    const reason = 'saved only 4.0%, below 20% → would write track changes without re-encoding';
    expect(estimateTag(dryWith({ estimatedBytes: 960, reason }))).toBeNull();
  });

  it('detailLine words the plan summary instead of a bare "Plan ready"; an engine reason still shows without one', () => {
    expect(
      detailLine(dryWith({ planSummary: 'convert 1 video track; drop 1 subtitle track' })),
    ).toBe('Convert 1 video track; drop 1 subtitle track');
    expect(detailLine(dryWith({ planSummary: null }))).toBe('Plan ready');
    expect(detailLine(fx.dry)).toBe('Would drop 9 tracks');
  });
});

describe('a dry run its size gate decides (#41)', () => {
  const depends = (extra: Parameters<typeof job>[0] = {}) =>
    job({
      ...fx.dry,
      estimatedBytes: 600,
      result: {
        outcome: 'dry_run',
        beforeBytes: 1000,
        afterBytes: null,
        replacedTo: null,
        sourceDamaged: false,
      },
      dependsOnSize: { minSavingPercent: 25 },
      ...extra,
    });

  it('the chip says it would replace only if it saves enough, with no estimate', () => {
    expect(stateWord(depends())).toBe('Would replace if it saves ≥ 25%');
    expect(estimateTag(depends())).toBeNull();
    expect(stateWord(depends({ dependsOnSize: null }))).toBe('Would replace');
    expect(estimateTag(depends({ dependsOnSize: null }))).toBe('−40%');
  });

  it('the Replace original step is conditional; other steps read as before', () => {
    expect(dependsOnSizeText('replace the original (recycle folder: library default)')).toBe(
      'would replace the original if the size gate passes; otherwise keeps it',
    );
    expect(dependsOnSizeText('move the result to /out')).toBe(
      'would move the result to /out if the size gate passes; otherwise keeps it',
    );
    expect(dependsOnSizeText('copy the result to /out')).toBe(
      'would copy the result to /out if the size gate passes; otherwise keeps it',
    );
    expect(dependsOnSizeText('notify https://hooks.example/…')).toBe(
      'notify https://hooks.example/…',
    );
    expect(
      dependsOnSizeText('Size gate: decides after encoding: keep if it saves less than 25%'),
    ).toBe('Size gate: decides after encoding: keep if it saves less than 25%');
  });
});

describe('the canvas words of a job that only writes subtitle files', () => {
  it('the write steps keep the video, in the plan, dry-run and finished tense', () => {
    const replace = 'replace the original (recycle folder: library default)';
    expect(sidecarsOnlyText(replace, 'plan')).toBe(
      'write the subtitle files next to the video; the video is kept as it is',
    );
    expect(sidecarsOnlyText(replace, 'would')).toBe(
      'would write the subtitle files next to the video; the video is kept as it is',
    );
    expect(sidecarsOnlyText(replace, 'did')).toBe(
      'wrote the subtitle files next to the video; the video is kept as it is',
    );
    expect(sidecarsOnlyText('move the result to /out', 'did')).toBe(
      'copied the video as it is to /out, with its subtitle files',
    );
    expect(sidecarsOnlyText('copy the result to /out', 'would')).toBe(
      'would copy the video as it is to /out, with its subtitle files',
    );
    expect(sidecarsOnlyText('notify webhook (POST)', 'did')).toBeNull();
  });
});

describe('test-encode outcome', () => {
  const measured = (extra: Parameters<typeof job>[0] = {}) =>
    job({
      ...fx.dry,
      testEncode: true,
      reason: null,
      estimatedBytes: null,
      result: {
        outcome: 'dry_run',
        beforeBytes: 315_000_000,
        afterBytes: 190_000_000,
        replacedTo: null,
        sourceDamaged: false,
      },
      ...extra,
    });
  const keptWith = (reason: string) =>
    measured({
      state: 'kept_original',
      reason,
      result: {
        outcome: 'kept_original',
        beforeBytes: 315_000_000,
        afterBytes: 305_000_000,
        replacedTo: null,
        sourceDamaged: false,
      },
    });

  it('testEncodeOutcome parts the outcome word from what it rests on', () => {
    expect(testEncodeOutcome(measured())).toEqual({
      word: 'Would replace',
      detail: '315 MB → 190 MB (−40%)',
    });
    expect(testEncodeOutcome(keptWith('saved only 3.0%, below 10%'))).toEqual({
      word: 'Would keep the original',
      detail: 'saved only 3% (gate ≥ 10%)',
    });
    expect(testEncodeOutcome(measured({ testEncode: false }))).toBeNull();
  });

  it('a test-encode whose gate would write the track changes says so, with the saving and the gate', () => {
    const tracks = measured({
      reason: 'saved only 4.0%, below 20% → would write track changes without re-encoding',
    });
    expect(testEncodeOutcome(tracks)).toEqual({
      word: 'Would write track changes',
      detail: 're-encode saved only 4% (gate ≥ 20%)',
    });
    expect(testEncodeLine(tracks)).toBe(
      'Would write track changes · re-encode saved only 4% (gate ≥ 20%)',
    );
  });

  it('a test-encode that would replace says the measured sizes and percent', () => {
    expect(testEncodeLine(measured())).toBe('Would replace · 315 MB → 190 MB (−40%)');
  });

  it('a test-encode the gate kept says the saving and the gate, without a trailing .0', () => {
    expect(testEncodeLine(keptWith('saved only 3.0%, below 10%'))).toBe(
      'Would keep the original · saved only 3% (gate ≥ 10%)',
    );
    expect(testEncodeLine(keptWith('saved only 9.6%, below 12.5%'))).toBe(
      'Would keep the original · saved only 9.6% (gate ≥ 12.5%)',
    );
    expect(testEncodeLine(keptWith('saved only -2.0%, below 10.0%'))).toBe(
      'Would keep the original · grew by 2% (gate ≥ 10%)',
    );
  });

  it('is null for a plan-only dry run, a failed test-encode, a kept one without a gate reason and missing sizes', () => {
    expect(testEncodeLine(measured({ testEncode: false }))).toBeNull();
    expect(testEncodeLine(measured({ state: 'failed', reason: 'encode failed' }))).toBeNull();
    expect(testEncodeLine(keptWith('path never writes the result'))).toBeNull();
    expect(
      testEncodeLine(
        measured({
          result: {
            outcome: 'dry_run',
            beforeBytes: 315_000_000,
            afterBytes: null,
            replacedTo: null,
            sourceDamaged: false,
          },
        }),
      ),
    ).toBeNull();
    expect(testEncodeLine(measured({ result: null }))).toBeNull();
  });

  it('detailLine of a measured test-encode is its outcome, never "Plan ready"', () => {
    const withPlan = measured({ planSummary: 'convert 1 video track' });
    expect(detailLine(withPlan)).toBe('Would replace · 315 MB → 190 MB (−40%)');
    expect(
      detailLine(
        measured({
          planSummary: 'convert 1 video track',
          result: {
            outcome: 'dry_run',
            beforeBytes: null,
            afterBytes: null,
            replacedTo: null,
            sourceDamaged: false,
          },
        }),
      ),
    ).toBe('Would replace');
  });

  it('estimateTag of a test-encode is the measured change, not the estimate', () => {
    expect(estimateTag(measured())).toBe('−40%');
    expect(estimateTag(measured({ estimatedBytes: 300_000_000 }))).toBe('−40%');
  });
});

describe('verify progress', () => {
  const idle = { outTimeSeconds: 0, speed: null, fps: null, sizeBytes: null, etaSeconds: null };
  const checks = {
    ...fx.verifying,
    progress: { ...idle, percent: 21.4, verify: { stage: 'checks' as const, done: 3, total: 14 } },
  };
  const whole = {
    ...fx.verifying,
    progress: {
      percent: 43.2,
      outTimeSeconds: 3100,
      speed: 17,
      fps: 412,
      sizeBytes: null,
      etaSeconds: 240,
      verify: { stage: 'full-decode' as const, done: null, total: null },
    },
  };
  const source = {
    ...fx.verifying,
    progress: {
      ...idle,
      percent: null,
      verify: { stage: 'source' as const, done: null, total: null },
    },
  };

  it('the checks are counted, never given as a percent', () => {
    expect(activityLine(checks)).toBe('Verifying · 3 of 14 checks');
    expect(detailLine(checks)).toBe('Checking duration, streams and decode · 3 of 14 done');
  });

  it('the whole-file decode reads as its own percent, with speed and ETA', () => {
    expect(activityLine(whole)).toBe('Verifying · whole file 43%');
    expect(detailLine(whole)).toBe('Decoding the whole file · 43% · 412 fps · ETA 4 min');
  });

  it('re-checking the source has words only', () => {
    expect(activityLine(source)).toBe('Verifying · checking the source');
    expect(detailLine(source)).toBe('Decoding the same spots of the source');
  });

  it('a Quality gate scoring the result reads as its own percent', () => {
    const quality = {
      ...fx.verifying,
      progress: {
        ...idle,
        percent: 37.5,
        verify: { stage: 'quality' as const, done: null, total: null },
      },
    };
    expect(activityLine(quality)).toBe('Verifying · VMAF 38%');
    expect(detailLine(quality)).toBe('Measuring picture quality (VMAF) · 38%');
  });

  it('before the first check, and for other phases, the line is as before', () => {
    expect(activityLine(fx.verifying)).toBe('Verifying');
    expect(detailLine(fx.verifying)).toBe('Checking duration, streams and decode');
    expect(activityLine(fx.running)).toBe('Encoding · 42%');
    expect(activityLine({ ...fx.running, progress: null })).toBe('Encoding');
    expect(activityLine({ ...fx.running, paused: true })).toBe('Paused');
    expect(activityLine(fx.replaced)).toBeUndefined();
  });
});

describe('loudness measure progress', () => {
  const measuring = {
    ...fx.running,
    progress: {
      percent: 37.4,
      outTimeSeconds: 2000,
      speed: 85,
      fps: null,
      sizeBytes: null,
      etaSeconds: 40,
      measure: 'loudness' as const,
    },
  };

  it('reads as measuring, with its own percent and ETA', () => {
    expect(activityLine(measuring)).toBe('Encoding · measuring loudness 37%');
    expect(detailLine(measuring)).toBe('Measuring loudness · 37% · ETA 40 s');
    expect(phoneRunningLine(measuring)).toBe('Measuring loudness · ETA 40 s');
  });

  it('without a percent it says what it does', () => {
    const early = { ...measuring, progress: { ...measuring.progress, percent: null } };
    expect(activityLine(early)).toBe('Encoding · measuring loudness');
    expect(detailLine(early)).toBe('Measuring loudness · ETA 40 s');
  });
});

describe('quality search progress (Encode video in VMAF mode)', () => {
  const finding = {
    ...fx.running,
    progress: {
      percent: 52,
      outTimeSeconds: 0,
      speed: null,
      fps: null,
      sizeBytes: null,
      etaSeconds: null,
      measure: 'quality' as const,
    },
  };

  it('reads as finding the quality setting, with its percent', () => {
    expect(activityLine(finding)).toBe('Encoding · finding the quality setting 52%');
    expect(detailLine(finding)).toBe('Finding the quality setting · 52%');
    expect(phoneRunningLine(finding)).toBe('Finding the quality setting');
  });
});

describe('Dolby Vision conversion progress (Convert Dolby Vision)', () => {
  const converting = {
    ...fx.running,
    progress: {
      percent: null,
      outTimeSeconds: 0,
      speed: null,
      fps: null,
      sizeBytes: null,
      etaSeconds: null,
      measure: 'dolby-vision' as const,
    },
  };

  it('reads as converting Dolby Vision', () => {
    expect(activityLine(converting)).toBe('Encoding · converting Dolby Vision');
    expect(phoneRunningLine(converting)).toBe('Converting Dolby Vision');
  });
});

describe('fmtTimeLeft', () => {
  it('reads seconds, minutes, and hours with minutes', () => {
    expect(fmtTimeLeft(40)).toBe('40 s');
    expect(fmtTimeLeft(180)).toBe('3 min');
    expect(fmtTimeLeft(3600)).toBe('1 h');
    expect(fmtTimeLeft(4980)).toBe('1 h 23 min');
  });

  it('reads just under a minute as 1 min, not 60 s (found by fast-check)', () => {
    expect(fmtTimeLeft(59.5)).toBe('1 min');
    expect(fmtTimeLeft(59.4)).toBe('59 s');
  });
});

describe('a result waiting for approval', () => {
  const waiting = job({
    state: 'verifying',
    reason: 'waiting for approval',
    approval: {
      parkedAt: '2026-10-16T18:20:00.000Z',
      expiresAt: '2026-10-23T18:20:00.000Z',
      beforeBytes: 2_000_000_000,
      afterBytes: 1_200_000_000,
    },
  });

  it('reads as waiting for approval, not verifying, with its sizes and until when it waits', () => {
    expect(stateWord(waiting)).toBe('Waiting for approval');
    expect(activityLine(waiting)).toBe('Waiting for approval');
    expect(detailLine(waiting)).toBe(
      `2.00 GB → 1.20 GB, saved 800 MB · rejected on ${fmtDate('2026-10-23T18:20:00.000Z')} without an answer`,
    );
    expect(phoneRunningLine(waiting)).toBe(detailLine(waiting));
    // Paused while it waits: the pause says so first.
    expect(activityLine({ ...waiting, paused: true })).toBe('Paused');
  });

  it('a verifying job without a parked result reads as before', () => {
    expect(stateWord(job({ state: 'verifying' }))).toBe('Verifying');
  });
});
