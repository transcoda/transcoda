import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NodeInfo, WorkflowSummary } from '@transcoda/contract';
import type { WorkflowGraph, WorkflowKind } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PortType } from '../../hooks/use-catalog.ts';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import { compatibleTargets, type NextRule, nextNodeRule } from '../model/connection.ts';
import { filterHint, NodeSearch } from './NodeSearch.tsx';

afterEach(cleanup);

function sub(id: string, name: string, kind: WorkflowSummary['kind'] = 'subworkflow') {
  return {
    id,
    name,
    kind,
    active: null,
    currentVersion: 3,
    valid: true,
    errorCount: 0,
    usesOutdatedSubworkflow: false,
    feedsLibrary: null,
    libraryInput: null,
    trigger: null,
    usedBy: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  } satisfies WorkflowSummary;
}

function renderSearch(props: {
  graphKind?: WorkflowKind;
  filter?: { portType: PortType; rule?: NextRule } | null;
  title: string;
  subworkflows?: WorkflowSummary[];
  selfId?: string;
}) {
  const onPick = vi.fn<(def: NodeInfo, workflow?: WorkflowSummary) => void>();
  const onClose = vi.fn();
  render(
    <NodeSearch
      open
      catalog={catalogFixture}
      graphKind={props.graphKind ?? 'workflow'}
      filter={props.filter ?? null}
      title={props.title}
      {...(props.subworkflows && { subworkflows: props.subworkflows })}
      {...(props.selfId && { selfId: props.selfId })}
      onPick={onPick}
      onClose={onClose}
    />,
  );
  return { onPick, onClose };
}

function optionNames(): string[] {
  return screen.getAllByRole('option').map((o) => o.getAttribute('aria-label') ?? '');
}

describe('NodeSearch', () => {
  it('filterHint says which nodes a filtered search lists', () => {
    expect(filterHint('file')).toBe('Only nodes that accept a file are listed');
    expect(filterHint('data:language')).toBe('Only nodes with a language input are listed');
    expect(filterHint('data:track')).toBe('Only nodes with a track input are listed');
  });

  it("filterHint names a compound data type by the port's label, else its id, with a or an", () => {
    expect(filterHint('data:audio-track')).toBe('Only nodes with an audio-track input are listed');
    expect(filterHint('data:audio-track', 'Audio track')).toBe(
      'Only nodes with an audio track input are listed',
    );
    expect(filterHint('data:audio-track', '')).toBe(
      'Only nodes with an audio-track input are listed',
    );
    expect(filterHint('data:language', 'Language')).toBe(
      'Only nodes with a language input are listed',
    );
    expect(filterHint('data:codec', 'HDR format')).toBe(
      'Only nodes with a HDR format input are listed',
    );
  });

  /** One node of `type` (id `src`), renamed or with settings, for `nextNodeRule`. */
  function single(
    type: string,
    extra: { label?: string; settings?: { qualityCheck: boolean } } = {},
  ): WorkflowGraph {
    const { settings = {}, ...rest } = extra;
    return {
      formatVersion: 2,
      kind: 'workflow',
      nodes: [{ id: 'src', type, typeVersion: 1, settings, position: { x: 0, y: 0 }, ...rest }],
      edges: [],
      groups: [],
    };
  }

  // #323: every output after which the "+" search lists fewer nodes names that node and output
  // and the rule that applies there, as `nextNodeRule` works it out.
  it.each([
    [
      'core:replace-original',
      {},
      'file',
      'After Replace original, only finish steps that run at this point or later are listed',
    ],
    [
      'core:notify-webhook',
      {},
      'file',
      'After Notify webhook, only finish steps that run at this point or later are listed',
    ],
    [
      'core:size-gate',
      {},
      'pass',
      "After Size gate's Yes, only finish steps that run at this point or later are listed",
    ],
    [
      'core:size-gate',
      {},
      'else',
      "After Size gate's No, only notifications and other non-writing steps are listed",
    ],
    [
      'core:size-gate',
      { label: 'Big files' },
      'else',
      "After Big files' No, only notifications and other non-writing steps are listed",
    ],
    [
      'core:approval',
      {},
      'pass',
      "After Approval's Approved, only finish steps that run at this point or later are listed",
    ],
    [
      'core:approval',
      {},
      'else',
      "After Approval's Rejected, only notifications and other non-writing steps are listed",
    ],
    ['core:approval', {}, 'waiting', "After Approval's Waiting, only notifications are listed"],
    [
      'core:render',
      {},
      'done',
      'After Render, only finish steps that run at this point or later are listed',
    ],
    [
      'core:render',
      { settings: { qualityCheck: true } },
      'done',
      "After Render's Done, only finish steps that run at this point or later are listed",
    ],
    [
      'core:render',
      { settings: { qualityCheck: true } },
      'damaged',
      'On the Damaged side, only notifications and other non-writing steps are listed',
    ],
  ] as const)('filterHint after %s %o (%s) says: %s', (type, extra, port, hint) => {
    const rule = nextNodeRule(single(type, extra), 'src', port, catalogFixture);
    expect(rule.kind).toBe('finish-after');
    expect(filterHint('file', 'File', rule)).toBe(hint);
  });

  it('filterHint after an output that filters nothing names only the port type', () => {
    expect(filterHint('file', 'File', { kind: 'any' })).toBe(
      'Only nodes that accept a file are listed',
    );
  });

  it('with a finish-after rule lists only those finish nodes and says why under the list', () => {
    const rule: NextRule = {
      kind: 'finish-after',
      minRank: 2,
      noWrite: false,
      afterTitle: 'Replace original',
    };
    renderSearch({ filter: { portType: 'file', rule }, title: 'Add the next node' });
    expect(optionNames()).toEqual(['Replace original', 'Move or copy', 'Notify webhook']);
    expect(screen.getByRole('dialog', { name: 'Add the next node · 3 matches' })).toBeTruthy();
    expect(
      screen.getByRole('combobox', {
        description:
          'After Replace original, only finish steps that run at this point or later are listed',
      }),
    ).toBeTruthy();
  });

  it('NodeSearch with a file filter shows "Add the next node · N matches" and only compatible nodes', () => {
    renderSearch({ filter: { portType: 'file' }, title: 'Add the next node' });
    const expected = compatibleTargets(catalogFixture, 'file', 'workflow');
    const dialog = screen.getByRole('dialog', {
      name: `Add the next node · ${expected.length} matches`,
    });
    expect(dialog).toBeTruthy();
    expect(optionNames()).toEqual(
      expected.map((n) => (n.source.kind === 'plugin' ? `${n.title}, plugin` : n.title)),
    );
    expect(optionNames()).not.toContain('Library input');
    expect(optionNames()).not.toContain('End');
    // Unavailable nodes are listed, disabled, with the reason.
    const subtitles = screen.getByRole('option', { name: 'Generate subtitles, plugin' });
    expect(subtitles.getAttribute('aria-disabled')).toBe('true');
    expect(subtitles.textContent).toContain('Needs the Whisper plugin');
  });

  it('with a filter, says under the list which nodes are listed and describes the combobox with it', () => {
    renderSearch({ filter: { portType: 'file' }, title: 'Add the next node' });
    const hint = screen.getByText('Only nodes that accept a file are listed');
    expect(hint.classList).toContain('node-search-hint');
    // Spec N4: the line sits under the list.
    const list = screen.getByRole('listbox');
    expect(list.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const input = screen.getByRole('combobox', { name: 'Search nodes' });
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
    expect(
      screen.getByRole('combobox', { description: 'Only nodes that accept a file are listed' }),
    ).toBe(input);
  });

  it('names the data type in the hint for a data filter', () => {
    renderSearch({ filter: { portType: 'data:language' }, title: 'Add the next node' });
    expect(
      screen.getByRole('combobox', { description: 'Only nodes with a language input are listed' }),
    ).toBeTruthy();
  });

  it('shows no hint and no description without a filter', () => {
    renderSearch({ title: 'Add a node' });
    expect(screen.queryByText(/^Only nodes/)).toBeNull();
    expect(screen.getByRole('combobox').hasAttribute('aria-describedby')).toBe(false);
  });

  it('counts one match in the singular and narrows by the typed text', () => {
    renderSearch({ filter: { portType: 'data:language' }, title: 'Add the next node' });
    const input = screen.getByRole('combobox', { name: 'Search nodes' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'default' } });
    expect(screen.getByRole('dialog', { name: 'Add the next node · 1 match' })).toBeTruthy();
    expect(optionNames()).toEqual(['Set default track']);
  });

  it('without a filter lists the nodes the graph allows, under the plain title', () => {
    renderSearch({ graphKind: 'subworkflow', title: 'Add a node' });
    expect(screen.getByRole('dialog', { name: 'Add a node' })).toBeTruthy();
    const names = optionNames();
    expect(names).toContain('End');
    expect(names).toContain('Remux');
    expect(names).not.toContain('Start');
    expect(names).not.toContain('Library input');
    expect(names).not.toContain('Size gate');
  });

  it('picks with arrow keys and Enter, skipping disabled nodes, and closes on Escape', () => {
    const { onPick, onClose } = renderSearch({
      filter: { portType: 'file' },
      title: 'Add the next node',
    });
    const input = screen.getByRole('combobox', { name: 'Search nodes' });
    fireEvent.change(input, { target: { value: 'encod' } });
    // "Check source" (before anything is encoded), "Encode video", "Encode audio", "Remux" and
    // "Render" (re-encoding) and the unavailable "Generate subtitles".
    expect(optionNames()).toEqual([
      'Check source',
      'Encode video',
      'Encode audio',
      'Remux',
      'Render',
      'Generate subtitles, plugin',
    ]);
    const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
    expect(active()?.getAttribute('aria-label')).toBe('Check source');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(active()?.getAttribute('aria-label')).toBe('Encode video');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(active()?.getAttribute('aria-label')).toBe('Render');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(active()?.getAttribute('aria-label')).toBe('Encode audio');
    // Enter that confirms an IME composition is not a pick (final review M15).
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith(catalogFixture.byType.get('core:encode-audio'));

    fireEvent.click(screen.getByRole('option', { name: 'Generate subtitles, plugin' }));
    expect(onPick).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('option', { name: 'Remux' }));
    expect(onPick).toHaveBeenLastCalledWith(catalogFixture.byType.get('core:remux'));

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers named sub-workflows (not itself, not workflows); picking one adds a Run node for it', () => {
    const language = sub('s1', 'Language cleanup');
    const { onPick } = renderSearch({
      filter: { portType: 'file' },
      title: 'Add the next node',
      subworkflows: [language, sub('s2', 'Audio tidy'), sub('w1', 'TV cleanup', 'workflow')],
      selfId: 's2',
    });
    expect(optionNames()).toContain('Language cleanup, sub-workflow');
    expect(optionNames()).not.toContain('Audio tidy, sub-workflow');
    expect(optionNames()).not.toContain('TV cleanup, sub-workflow');
    const input = screen.getByRole('combobox', { name: 'Search nodes' });
    fireEvent.change(input, { target: { value: 'language cl' } });
    expect(optionNames()).toEqual(['Language cleanup, sub-workflow']);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'core:run-subworkflow' }),
      language,
    );
  });

  it('shows each node’s description under its title, named by the title and described by the text', () => {
    renderSearch({ title: 'Add a node' });
    const keep = screen.getByRole('option', { name: 'Keep languages' });
    const text = 'Removes audio and subtitle tracks that are not in the chosen languages.';
    const desc = keep.querySelector('.node-search-desc');
    expect(desc?.textContent).toBe(text);
    // Cut to one line on screen; the full text stays in the title and the option's description.
    expect(desc?.getAttribute('title')).toBe(text);
    expect(screen.getByRole('option', { name: 'Keep languages', description: text })).toBe(keep);
  });

  it('marks the typed text in titles and descriptions, as often as it occurs', () => {
    renderSearch({ title: 'Add a node', subworkflows: [sub('s1', 'Language cleanup')] });
    const input = screen.getByRole('combobox', { name: 'Search nodes' });
    expect(document.querySelector('.search-hit')).toBeNull();
    fireEvent.change(input, { target: { value: 'LANGUAGE' } });
    const keep = screen.getByRole('option', { name: 'Keep languages' });
    const hits = (el: Element | null | undefined) =>
      [...(el?.querySelectorAll('mark.search-hit') ?? [])].map((m) => m.textContent);
    expect(hits(keep.querySelector('.node-search-title'))).toEqual(['language']);
    expect(hits(keep.querySelector('.node-search-desc'))).toEqual(['language']);
    // The marks change only the look: the title reads as before.
    expect(keep.querySelector('.node-search-title')?.textContent).toBe('Keep languages');
    const named = screen.getByRole('option', { name: 'Language cleanup, sub-workflow' });
    expect(hits(named)).toEqual(['Language']);
    // A named sub-workflow has no description line (the Run node's would not describe it).
    expect(named.querySelector('.node-search-desc')).toBeNull();
  });

  it('renders nothing while closed', () => {
    render(
      <NodeSearch
        open={false}
        catalog={catalogFixture}
        graphKind="workflow"
        title="Add a node"
        onPick={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole('option')).toBeNull();
  });
});
