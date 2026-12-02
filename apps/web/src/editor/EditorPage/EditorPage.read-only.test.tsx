import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { RoleId } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route } from 'wouter';
import { AuthContext } from '../../auth/AuthProvider.tsx';
import { authValue } from '../../testing/auth.ts';
import { chainMainReplace } from '../../testing/fixtures/graphs.ts';
import { renderAt } from '../../testing/render.tsx';
import { EditorPage } from './EditorPage.tsx';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  validate: vi.fn(),
  save: vi.fn(),
  rename: vi.fn(),
  versions: vi.fn(),
  activate: vi.fn(),
  deactivate: vi.fn(),
  jobsList: vi.fn(),
  nodesList: vi.fn(),
  queue: vi.fn(),
  librariesList: vi.fn(),
  browse: vi.fn(),
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return {
    api: {
      workflows: {
        get: mocks.get,
        list: mocks.list,
        validate: mocks.validate,
        save: mocks.save,
        rename: mocks.rename,
        versions: mocks.versions,
        activate: mocks.activate,
        deactivate: mocks.deactivate,
      },
      nodes: { list: mocks.nodesList },
      jobs: { queue: mocks.queue, list: mocks.jobsList },
      libraries: { list: mocks.librariesList, browse: mocks.browse },
    },
    isDefinedError: orpc.isDefinedError,
    safe: orpc.safe,
  };
});

import { detail, flowNode, setupEditorPageMocks, stubNarrow } from './testing.tsx';

setupEditorPageMocks(mocks);
afterEach(cleanup);

/** The editor at `path`, signed in with `role`, once the canvas has drawn. */
async function editorAs(role: RoleId, path = '/workflows/wf1') {
  const view = renderAt(
    path,
    <AuthContext.Provider value={authValue({ role })}>
      <Route path="/workflows/:id" component={EditorPage} />
    </AuthContext.Provider>,
  );
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-testid="tc-node-keep"]')?.getAttribute('aria-label'),
    ).toMatch(/^Action Keep languages/),
  );
  return view;
}

/** Selects the Keep languages card and returns the inspector it opens. */
async function inspectKeep(container: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(flowNode(container, 'keep'));
  const inspector = await screen.findByRole('complementary', { name: 'Inspector' });
  await within(inspector).findByRole('heading', { name: 'Keep languages', level: 2 });
  return inspector;
}

// A read-only editor shows a node's settings but offers no Duplicate or Remove node (#520).
describe('EditorPage: the read-only inspector', () => {
  it('an editor on the current version can duplicate and remove the node', async () => {
    const { container } = await editorAs('editor');
    const inspector = await inspectKeep(container);
    expect(within(inspector).getByRole('button', { name: 'Duplicate' })).toBeTruthy();
    expect(within(inspector).getByRole('button', { name: 'Remove node' })).toBeTruthy();
  });

  it('a role without workflows:write sees neither button', async () => {
    const { container } = await editorAs('operator');
    const inspector = await inspectKeep(container);
    expect(within(inspector).queryByRole('button', { name: 'Duplicate' })).toBeNull();
    expect(within(inspector).queryByRole('button', { name: 'Remove node' })).toBeNull();
  });

  it('an older version shows neither button, even to an editor', async () => {
    mocks.get.mockResolvedValue({ ...detail(chainMainReplace(), 2), currentVersion: 3 });
    const { container } = await editorAs('editor', '/workflows/wf1?version=2');
    expect(screen.getByText('Viewing v2 — current is v3')).toBeTruthy();
    const inspector = await inspectKeep(container);
    expect(within(inspector).queryByRole('button', { name: 'Duplicate' })).toBeNull();
    expect(within(inspector).queryByRole('button', { name: 'Remove node' })).toBeNull();
  });

  it('below 1024 px the bottom sheet shows neither button', async () => {
    stubNarrow(true);
    const { container } = await editorAs('editor');
    const sheet = await inspectKeep(container);
    expect(sheet.classList.contains('is-sheet')).toBe(true);
    expect(within(sheet).queryByRole('button', { name: 'Duplicate' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: 'Remove node' })).toBeNull();
  });
});
