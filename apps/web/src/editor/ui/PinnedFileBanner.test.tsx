import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PinnedFileBanner, pinnedVersionText } from './PinnedFileBanner.tsx';
import type { PinnedJob } from './pinned-job.ts';

afterEach(cleanup);

const job = {
  id: 'j1',
  fileName: 'Harbor Lights.mkv',
  filePath: '/media/Movies/Harbor Lights/Harbor Lights.mkv',
  workflowId: 'w1',
  workflowName: 'Save space',
  workflowVersion: 2,
  versionReadable: true,
};
const ok: PinnedJob = { status: 'ok', jobId: 'j1', job };
const workflow = { id: 'w1', kind: 'workflow' as const, currentVersion: 4 };

function banner(over: Partial<Parameters<typeof PinnedFileBanner>[0]> = {}) {
  const props = {
    pinned: ok,
    workflow,
    shown: 4,
    past: false,
    pinError: null,
    onChoose: vi.fn(),
    onRetry: vi.fn(),
    onUnpin: vi.fn(),
    ...over,
  };
  render(<PinnedFileBanner {...props} />);
  return props;
}

describe('pinnedVersionText', () => {
  it('says which version the job ran next to the one shown', () => {
    expect(pinnedVersionText(job, 'w1', 4, false)).toBe(
      "It ran v2; you're editing v4, the newest.",
    );
    expect(pinnedVersionText(job, 'w1', 2, false)).toBe("It ran v2, the version you're editing.");
    expect(pinnedVersionText(job, 'w1', 3, true)).toBe("It ran v2; you're viewing v3.");
    expect(pinnedVersionText(job, 'w1', 2, true)).toBe("You're viewing v2, the version it ran.");
  });

  it("names the workflow another workflow's job ran through", () => {
    expect(pinnedVersionText(job, 'w9', 4, false)).toBe('It ran through Save space.');
  });
});

describe('PinnedFileBanner', () => {
  it('names the file, links its job and the version it ran, and unpins', () => {
    const props = banner();
    expect(screen.getByRole('status').textContent).toContain(
      "Dry runs use Harbor Lights.mkv, from its job. It ran v2; you're editing v4, the newest.",
    );
    expect(screen.getByRole('link', { name: 'Harbor Lights.mkv' }).getAttribute('href')).toBe(
      '/jobs/j1',
    );
    expect(screen.getByRole('link', { name: 'Open v2' }).getAttribute('href')).toBe(
      '/workflows/w1?version=2&job=j1',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    expect(props.onUnpin).toHaveBeenCalledTimes(1);
  });

  it('offers no "Open vN" on that version, or when it can no longer be read', () => {
    banner({ shown: 2 });
    expect(screen.queryByRole('link', { name: /^Open v/ })).toBeNull();
    cleanup();
    banner({ pinned: { ...ok, job: { ...job, versionReadable: false } } });
    expect(screen.queryByRole('link', { name: /^Open v/ })).toBeNull();
  });

  it('opens the newest version without ?version= from a past one', () => {
    banner({
      pinned: { ...ok, job: { ...job, workflowVersion: 4 } },
      shown: 3,
      past: true,
    });
    expect(screen.getByRole('link', { name: 'Open v4' }).getAttribute('href')).toBe(
      '/workflows/w1?job=j1',
    );
  });

  it('a refused dry run (the file is gone) says so and offers another file', () => {
    const props = banner({ pinError: 'Harbor Lights.mkv is no longer there' });
    expect(screen.getByRole('status').textContent).toContain(
      'Harbor Lights.mkv is no longer there. Choose another file to dry run.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file' }));
    expect(props.onChoose).toHaveBeenCalledTimes(1);
  });

  it('in a sub-workflow, leads back to the workflow the file ran through, still pinned', () => {
    banner({ workflow: { id: 's1', kind: 'subworkflow', currentVersion: 3 } });
    expect(screen.getByRole('status').textContent).toContain(
      'Harbor Lights.mkv ran through Save space. A sub-workflow dry runs inside the workflow that uses it',
    );
    expect(screen.getByRole('link', { name: 'Back to Save space' }).getAttribute('href')).toBe(
      '/workflows/w1?job=j1',
    );
  });

  it('a removed job, a failed load and a loading one', () => {
    banner({ pinned: { status: 'missing', jobId: 'j1' } });
    expect(screen.getByRole('status').textContent).toContain(
      'The job this file was pinned from no longer exists.',
    );
    cleanup();
    const props = banner({ pinned: { status: 'failed', jobId: 'j1', message: 'Server error' } });
    expect(screen.getByRole('status').textContent).toContain(
      'Could not load the pinned job: Server error',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    cleanup();
    banner({ pinned: { status: 'loading', jobId: 'j1' } });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
