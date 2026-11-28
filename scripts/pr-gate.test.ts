import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  approvedOnHead,
  authorOf,
  CODERABBIT,
  coderabbitOnHead,
  decide,
  type Facts,
  headSeenAt,
  type IssueEvent,
  inputsKey,
  LABEL,
  labelAdded,
  labelPredatesPush,
  OWNER,
  PUSH_TITLE,
  type Pull,
  RENOVATE,
  type Review,
  type ReviewThread,
  type Run,
  riskyPaths,
  targets,
  unresolvedCodeRabbitThreads,
} from './pr-gate.ts';

const REPO = 'transcoda/transcoda';
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const PUSHED = '2026-11-28T10:00:00Z';
const BEFORE = '2026-11-28T09:59:59Z';
const AFTER = '2026-11-28T10:05:00Z';

const facts = (over: Partial<Facts> = {}): Facts => ({
  risky: [],
  truncated: false,
  label: null,
  headSeenAt: PUSHED,
  author: 'owner',
  coderabbit: { review: 'none', unresolved: 0 },
  ownerApproved: false,
  ...over,
});
const label = (at = AFTER, maintainer = true) => ({ at, by: OWNER, maintainer });
const review = (login: string, state: string, commit = HEAD, at = AFTER): Review => ({
  user: { login },
  state,
  commit_id: commit,
  submitted_at: at,
});
const thread = (resolved: boolean, login = 'coderabbitai', outdated = false): ReviewThread => ({
  isResolved: resolved,
  isOutdated: outdated,
  comments: { nodes: [{ author: { login } }] },
});
const approvals = (reviews: Review[], threads: ReviewThread[] = []) => ({
  coderabbit: {
    review: coderabbitOnHead(reviews, HEAD),
    unresolved: unresolvedCodeRabbitThreads(threads),
  },
  ownerApproved: approvedOnHead(reviews, HEAD, OWNER),
});

describe('decide', () => {
  it('passes our own pull request with no high-risk paths', () => {
    expect(decide(facts())).toEqual({ state: 'success', description: 'no high-risk paths' });
  });

  it('fails a high-risk path without the label', () => {
    const v = decide(facts({ risky: ['.github/workflows/ci.yml'] }));
    expect(v.state).toBe('failure');
    expect(v.description).toBe(`changes .github/workflows/ci.yml: needs the ${LABEL} label`);
  });

  it('passes a high-risk path with the label added after the last push', () => {
    expect(decide(facts({ risky: ['pnpm-lock.yaml'], label: label() }))).toEqual({
      state: 'success',
      description: `${LABEL} by ${OWNER}`,
    });
  });

  it('fails when the label predates the last push', () => {
    const v = decide(facts({ risky: ['pnpm-lock.yaml'], label: label(BEFORE) }));
    expect(v).toEqual({
      state: 'failure',
      description: `${LABEL} predates the last push: add it again`,
    });
  });

  it('fails a label added by someone who is not a maintainer', () => {
    expect(decide(facts({ risky: ['scripts/x.ts'], label: label(AFTER, false) })).state).toBe(
      'failure',
    );
  });

  it('treats a cut-short file list as high-risk', () => {
    expect(decide(facts({ truncated: true })).description).toMatch(
      /too many files to check: needs the/,
    );
  });

  it("fails an external pull request CodeRabbit reviewed without the owner's approval", () => {
    const v = decide(
      facts({ author: 'external', ...approvals([review(CODERABBIT, 'COMMENTED')]) }),
    );
    expect(v).toEqual({
      state: 'failure',
      description: `external: needs ${OWNER} to approve the head commit`,
    });
  });

  it('fails an external pull request CodeRabbit has not reviewed', () => {
    const v = decide(facts({ author: 'external', ...approvals([review(OWNER, 'APPROVED')]) }));
    expect(v).toEqual({
      state: 'failure',
      description: 'external: needs CodeRabbit to review the head commit',
    });
  });

  it('fails an external pull request with no review', () => {
    expect(decide(facts({ author: 'external' })).description).toBe(
      `external: needs CodeRabbit to review and ${OWNER} to approve the head commit`,
    );
  });

  it("passes an external pull request CodeRabbit reviewed with no threads, with the owner's approval", () => {
    for (const state of ['COMMENTED', 'APPROVED']) {
      const both = approvals([review(CODERABBIT, state), review(OWNER, 'APPROVED')]);
      expect(decide(facts({ author: 'external', ...both })), state).toEqual({
        state: 'success',
        description: `no high-risk paths; CodeRabbit reviewed, ${OWNER} approved`,
      });
    }
  });

  it('passes when every CodeRabbit thread is resolved, and ignores threads others started', () => {
    const both = approvals(
      [review(CODERABBIT, 'COMMENTED'), review(OWNER, 'APPROVED')],
      [thread(true), thread(true, 'coderabbitai', true), thread(false, OWNER)],
    );
    expect(decide(facts({ author: 'external', ...both })).state).toBe('success');
  });

  it('fails an unresolved CodeRabbit thread, an outdated one included', () => {
    const reviews = [review(CODERABBIT, 'APPROVED'), review(OWNER, 'APPROVED')];
    expect(decide(facts({ author: 'external', ...approvals(reviews, [thread(false)]) }))).toEqual({
      state: 'failure',
      description: 'external: CodeRabbit has 1 unresolved thread',
    });
    expect(
      decide(
        facts({
          author: 'external',
          ...approvals(reviews, [thread(false, 'coderabbitai', true), thread(false)]),
        }),
      ).description,
    ).toBe('external: CodeRabbit has 2 unresolved threads');
  });

  it('fails when CodeRabbit reviewed only an older commit', () => {
    const old = approvals([review(CODERABBIT, 'APPROVED', OLD), review(OWNER, 'APPROVED', OLD)]);
    expect(old).toEqual({ coderabbit: { review: 'none', unresolved: 0 }, ownerApproved: false });
    const ownerNow = approvals([review(CODERABBIT, 'COMMENTED', OLD), review(OWNER, 'APPROVED')]);
    expect(decide(facts({ author: 'external', ...ownerNow })).description).toBe(
      'external: needs CodeRabbit to review the head commit',
    );
  });

  it("fails when CodeRabbit's latest review of the head requests changes", () => {
    const reviews = [
      review(CODERABBIT, 'COMMENTED', HEAD, BEFORE),
      review(CODERABBIT, 'CHANGES_REQUESTED', HEAD, AFTER),
      review(OWNER, 'APPROVED'),
    ];
    expect(decide(facts({ author: 'external', ...approvals(reviews) })).description).toBe(
      'external: CodeRabbit requests changes on the head commit',
    );
    // A later review on the head replaces it.
    const later = [...reviews, review(CODERABBIT, 'COMMENTED', HEAD, '2026-11-28T10:10:00Z')];
    expect(decide(facts({ author: 'external', ...approvals(later) })).state).toBe('success');
  });

  it('an external pull request on a high-risk path needs the label too', () => {
    const both = approvals([review(CODERABBIT, 'COMMENTED'), review(OWNER, 'APPROVED')]);
    expect(decide(facts({ author: 'external', risky: ['docker/Dockerfile'], ...both })).state).toBe(
      'failure',
    );
    expect(
      decide(facts({ author: 'external', risky: ['docker/Dockerfile'], label: label(), ...both }))
        .state,
    ).toBe('success');
  });

  it("passes Renovate with the owner's approval and the label on a high-risk path", () => {
    const owner = approvals([review(OWNER, 'APPROVED')]);
    expect(
      decide(facts({ author: 'renovate', risky: ['pnpm-lock.yaml'], label: label(), ...owner })),
    ).toEqual({
      state: 'success',
      description: `${LABEL} by ${OWNER}; ${OWNER} approved`,
    });
  });

  it('fails Renovate on a high-risk path without the label', () => {
    const owner = approvals([review(OWNER, 'APPROVED')]);
    expect(decide(facts({ author: 'renovate', risky: ['pnpm-lock.yaml'], ...owner }))).toEqual({
      state: 'failure',
      description: `changes pnpm-lock.yaml: needs the ${LABEL} label`,
    });
  });

  it("fails Renovate without the owner's approval, even with CodeRabbit's review", () => {
    const coderabbit = approvals([review(CODERABBIT, 'APPROVED')]);
    expect(
      decide(
        facts({ author: 'renovate', risky: ['pnpm-lock.yaml'], label: label(), ...coderabbit }),
      ),
    ).toEqual({
      state: 'failure',
      description: `Renovate: needs ${OWNER} to approve the head commit`,
    });
  });

  it('a renovate-named user from a fork stays external and needs both approvals', () => {
    const fake: Pull = {
      number: 1,
      state: 'open',
      user: { login: 'renovate', type: 'User' },
      head: { sha: HEAD, repo: { full_name: 'renovate/transcoda' } },
      labels: [],
      changed_files: 1,
    };
    const owner = approvals([review(OWNER, 'APPROVED')]);
    expect(decide(facts({ author: authorOf(fake, REPO), ...owner }))).toEqual({
      state: 'failure',
      description: 'external: needs CodeRabbit to review the head commit',
    });
  });

  it('reports both rules when both fail, within 140 characters', () => {
    const v = decide(facts({ author: 'external', risky: ['renovate.json'] }));
    expect(v.description).toBe(
      `changes renovate.json: needs the ${LABEL} label; external: needs CodeRabbit to review and ${OWNER} to approve the head commit`,
    );
    expect(v.description.length).toBeLessThanOrEqual(140);
    // A longer one is cut at 140 characters.
    const long = decide(
      facts({ author: 'external', risky: ['.github/CODEOWNERS', 'renovate.json'] }),
    ).description;
    expect(long).toHaveLength(140);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('approvedOnHead', () => {
  it('takes the latest verdict on the head commit, ignoring comments', () => {
    expect(
      approvedOnHead(
        [
          review(CODERABBIT, 'APPROVED', HEAD, BEFORE),
          review(CODERABBIT, 'COMMENTED', HEAD, AFTER),
        ],
        HEAD,
        CODERABBIT,
      ),
    ).toBe(true);
    expect(
      approvedOnHead(
        [
          review(CODERABBIT, 'APPROVED', HEAD, BEFORE),
          review(CODERABBIT, 'CHANGES_REQUESTED', HEAD, AFTER),
        ],
        HEAD,
        CODERABBIT,
      ),
    ).toBe(false);
    expect(approvedOnHead([review(CODERABBIT, 'DISMISSED')], HEAD, CODERABBIT)).toBe(false);
  });

  it('ignores another account approving', () => {
    expect(approvedOnHead([review('someone', 'APPROVED')], HEAD, CODERABBIT)).toBe(false);
  });
});

describe('riskyPaths', () => {
  it('finds high-risk paths, renames by either name', () => {
    expect(
      riskyPaths([
        { filename: 'apps/server/src/engine/x.ts' },
        { filename: 'apps/web/package.json' },
        { filename: 'e2e/Dockerfile' },
        { filename: 'docs/x.md', previous_filename: 'scripts/x.md' },
        { filename: 'apps/server/src/platform/official-plugins.ts' },
        { filename: '.coderabbit.yaml' },
        { filename: '.npmrc' },
      ]),
    ).toEqual([
      'apps/web/package.json',
      'e2e/Dockerfile',
      'scripts/x.md',
      'apps/server/src/platform/official-plugins.ts',
      '.coderabbit.yaml',
      '.npmrc',
    ]);
  });

  it('finds tool configs, agent and editor settings, git attributes and the plugin trust chain', () => {
    const paths = [
      'vitest.config.ts',
      'apps/web/vite.config.ts',
      'packages/sdk/tsdown.config.ts',
      'playwright.config.mjs',
      'AGENTS.md',
      'apps/web/CLAUDE.md',
      '.claude/settings.json',
      '.vscode/tasks.json',
      '.cursor/rules/x.mdc',
      '.devcontainer/devcontainer.json',
      '.mcp.json',
      '.gitattributes',
      'apps/web/.gitattributes',
      '.gitmodules',
      'apps/server/src/platform/signing-keys.ts',
      'apps/server/src/platform/signing-keys.test.ts',
      'apps/server/src/plugins/trust/signature.ts',
      'apps/server/src/plugins/trust/official-keys.ts',
    ];
    expect(riskyPaths(paths.map((filename) => ({ filename })))).toEqual(paths);
  });

  it('leaves app code, docs and tests alone', () => {
    expect(
      riskyPaths([
        { filename: 'apps/web/src/App.tsx' },
        { filename: 'docs/dev/ci-release.md' },
        { filename: 'README.md' },
        { filename: 'apps/server/src/plugins/install.ts' },
        { filename: 'apps/server/src/config.ts' },
        { filename: 'docs/agents.md' },
        { filename: 'apps/web/src/claude.md.ts' },
      ]),
    ).toEqual([]);
  });
});

describe('authorOf', () => {
  const pr = (login: string, headRepo: string | null, type = 'User'): Pull => ({
    number: 1,
    state: 'open',
    user: { login, type },
    head: { sha: HEAD, repo: headRepo === null ? null : { full_name: headRepo } },
    labels: [],
    changed_files: 1,
  });

  it('the owner from any head, a fork included; another author is external', () => {
    expect(authorOf(pr(OWNER, REPO), REPO)).toBe('owner');
    expect(authorOf(pr(OWNER, `${OWNER}/transcoda`), REPO)).toBe('owner');
    expect(authorOf(pr(OWNER, null), REPO)).toBe('owner');
    expect(authorOf(pr('someone', REPO), REPO)).toBe('external');
  });

  it('a look-alike of the owner stays external, from a fork or not', () => {
    for (const login of [OWNER.toUpperCase(), `${OWNER}-bot`, ` ${OWNER}`, `${OWNER}[bot]`]) {
      expect(authorOf(pr(login, `${login}/transcoda`), REPO), login).toBe('external');
      expect(authorOf(pr(login, REPO), REPO), login).toBe('external');
    }
    expect(authorOf(pr(OWNER, 'someone/transcoda', 'Bot'), REPO)).toBe('external');
    expect(authorOf(pr(OWNER, 'someone/transcoda', 'Organization'), REPO)).toBe('external');
  });

  it('Renovate only as the renovate[bot] app on a branch of this repository', () => {
    expect(authorOf(pr(RENOVATE, REPO, 'Bot'), REPO)).toBe('renovate');
    expect(authorOf(pr(RENOVATE, 'someone/transcoda', 'Bot'), REPO)).toBe('external');
    expect(authorOf(pr(RENOVATE, REPO, 'User'), REPO)).toBe('external');
    expect(authorOf(pr('renovate', 'renovate/transcoda'), REPO)).toBe('external');
    expect(authorOf(pr('renovate', REPO), REPO)).toBe('external');
  });
});

describe('labelAdded', () => {
  const withLabel: Pull = {
    number: 1,
    state: 'open',
    user: { login: OWNER, type: 'User' },
    head: { sha: HEAD, repo: { full_name: REPO } },
    labels: [{ name: LABEL }],
    changed_files: 1,
  };
  const labeled = (at: string, login = OWNER, type = 'User'): IssueEvent => ({
    event: 'labeled',
    created_at: at,
    actor: { login, type },
    label: { name: LABEL },
  });

  it('takes the last time the label was added, only while it is on', () => {
    expect(labelAdded(withLabel, [labeled(BEFORE), labeled(AFTER)])).toEqual({
      at: AFTER,
      by: OWNER,
      bot: false,
    });
    expect(labelAdded({ ...withLabel, labels: [] }, [labeled(AFTER)])).toBeNull();
    expect(labelAdded(withLabel, [labeled(AFTER, 'some-app[bot]', 'Bot')])?.bot).toBe(true);
  });
});

describe('labelPredatesPush', () => {
  it('removes only a label added no later than the push that started the run', () => {
    expect(labelPredatesPush({ at: BEFORE }, PUSHED)).toBe(true);
    expect(labelPredatesPush({ at: PUSHED }, PUSHED)).toBe(true);
    // A run that starts late must not remove a label added after a newer push.
    expect(labelPredatesPush({ at: AFTER }, PUSHED)).toBe(false);
    expect(labelPredatesPush(null, PUSHED)).toBe(false);
  });
});

describe('headSeenAt', () => {
  const pr: Pull = {
    number: 7,
    state: 'open',
    user: { login: OWNER, type: 'User' },
    head: { sha: HEAD, ref: 'feature', repo: { full_name: REPO } },
    labels: [],
    changed_files: 1,
  };
  const run = (title: string, at: string, sha = HEAD, over: Partial<Run> = {}): Run => ({
    display_title: title,
    created_at: at,
    head_sha: sha,
    event: 'pull_request_target',
    head_repository: { full_name: REPO },
    ...over,
  });

  it("takes the newest push run of this pull request, not the commit's first sighting", () => {
    // The head commit was this pull request's head before (BEFORE), then pushed again (PUSHED).
    expect(
      headSeenAt(
        [
          run('PR gate #7 opened', BEFORE),
          run('PR gate #7 synchronize', PUSHED),
          run('PR gate #7 labeled', AFTER),
        ],
        pr,
      ),
    ).toBe(PUSHED);
    expect(headSeenAt([run('PR gate #7 reopened', PUSHED)], pr)).toBe(PUSHED);
    expect(headSeenAt([run('PR gate #7 base', PUSHED)], pr)).toBe(PUSHED);
  });

  it('ignores runs of other pull requests, forks, events and look-alike titles', () => {
    for (const other of [
      run('PR gate #8 synchronize', AFTER),
      run('PR gate #70 synchronize', AFTER),
      run('PR gate #7 synchronize', AFTER, HEAD, { head_repository: { full_name: 'x/transcoda' } }),
      run('PR gate #7 synchronize', AFTER, HEAD, { event: 'workflow_dispatch' }),
      run('PR gate #7 labeled', AFTER),
      run('PR gate #7 edited', AFTER),
      run('x PR gate #7 synchronize', AFTER),
      run('PR gate #7 synchronize ', AFTER),
    ]) {
      expect(
        headSeenAt([run('PR gate #7 synchronize', PUSHED), other], pr),
        other.display_title,
      ).toBe(PUSHED);
    }
  });

  it('is unknown when the newest push run is for another commit, or there is none', () => {
    expect(headSeenAt([run('PR gate #7 synchronize', PUSHED, OLD)], pr)).toBeNull();
    expect(
      headSeenAt(
        [run('PR gate #7 synchronize', BEFORE), run('PR gate #7 synchronize', PUSHED, OLD)],
        pr,
      ),
    ).toBeNull();
    expect(headSeenAt([], pr)).toBeNull();
  });

  it("matches the titles pr-gate.yml's run-name gives", () => {
    const workflow = readFileSync(
      new URL('../.github/workflows/pr-gate.yml', import.meta.url),
      'utf8',
    );
    expect(workflow).toContain("format('PR gate #{0} {1}', github.event.pull_request.number,");
    expect(workflow).toContain("github.event.changes.base && 'base' || github.event.action");
    // The label removal never waits in a concurrency group; evaluations queue per pull request.
    const invalidate = workflow.slice(
      workflow.indexOf('  invalidate:'),
      workflow.indexOf('  evaluate:'),
    );
    expect(invalidate).not.toContain('concurrency');
    expect(workflow).toContain('group: pr-gate-${{ github.event.pull_request.number');
    for (const action of ['opened', 'reopened', 'synchronize', 'base']) {
      expect(PUSH_TITLE.test(`PR gate #12 ${action}`), action).toBe(true);
    }
    expect(PUSH_TITLE.test('PR gate #12 labeled')).toBe(false);
  });
});

describe('targets', () => {
  it('takes the number from a pull_request_target event and removes the label after a push', () => {
    expect(
      targets(
        'pull_request_target',
        { action: 'synchronize', pull_request: { number: 7 } },
        undefined,
      ),
    ).toEqual({
      numbers: [7],
      removeLabel: true,
    });
    expect(
      targets('pull_request_target', { action: 'labeled', pull_request: { number: 7 } }, undefined),
    ).toEqual({
      numbers: [7],
      removeLabel: false,
    });
    expect(
      targets(
        'pull_request_target',
        { action: 'edited', changes: { base: {} }, pull_request: { number: 7 } },
        undefined,
      ).removeLabel,
    ).toBe(true);
    expect(
      targets('pull_request_target', { action: 'reopened', pull_request: { number: 7 } }, undefined)
        .removeLabel,
    ).toBe(true);
    expect(
      targets('pull_request_target', { action: 'opened', pull_request: { number: 7 } }, undefined)
        .removeLabel,
    ).toBe(true);
    expect(
      targets(
        'pull_request_target',
        { action: 'edited', changes: { title: {} }, pull_request: { number: 7 } },
        undefined,
      ).removeLabel,
    ).toBe(false);
  });

  it('takes only a well-formed commit from a workflow_run event', () => {
    expect(targets('workflow_run', { workflow_run: { head_sha: HEAD } }, undefined)).toEqual({
      headSha: HEAD,
      removeLabel: false,
    });
    expect(() =>
      targets('workflow_run', { workflow_run: { head_sha: 'main; rm -rf /' } }, undefined),
    ).toThrow();
  });

  it('takes only a positive integer by hand', () => {
    expect(targets('workflow_dispatch', {}, '12')).toEqual({ numbers: [12], removeLabel: false });
    for (const bad of ['0', '-1', '1.5', '12 && x', '']) {
      expect(() => targets('workflow_dispatch', {}, bad), bad).toThrow();
    }
    expect(() => targets('push', {}, undefined)).toThrow();
  });
});

describe('inputsKey', () => {
  const pr: Pull = {
    number: 7,
    state: 'open',
    user: { login: 'someone', type: 'User' },
    head: { sha: HEAD, repo: { full_name: 'someone/transcoda' } },
    base: { ref: 'main' },
    labels: [{ name: 'b' }, { name: 'a' }],
    changed_files: 1,
  };
  const approval: Review = { id: 1, user: { login: OWNER }, state: 'APPROVED', commit_id: HEAD };
  const reviews = [approval];
  it('is the same for the same inputs, in any label order', () => {
    expect(inputsKey({ ...pr, labels: [{ name: 'a' }, { name: 'b' }] }, reviews)).toBe(
      inputsKey(pr, reviews),
    );
  });
  it('changes with the base, the head, a label or a review', () => {
    const key = inputsKey(pr, reviews);
    expect(inputsKey({ ...pr, base: { ref: 'next' } }, reviews)).not.toBe(key);
    expect(inputsKey({ ...pr, head: { ...pr.head, sha: 'f'.repeat(40) } }, reviews)).not.toBe(key);
    expect(inputsKey({ ...pr, labels: [{ name: 'a' }] }, reviews)).not.toBe(key);
    expect(
      inputsKey(pr, [...reviews, { id: 2, user: null, state: 'COMMENTED', commit_id: HEAD }]),
    ).not.toBe(key);
    expect(inputsKey(pr, [{ ...approval, state: 'DISMISSED' }])).not.toBe(key);
  });
});
