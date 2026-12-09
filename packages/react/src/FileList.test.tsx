// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { buildTree, FileList, type FileListItem, type TreeNode } from './FileList.js';

afterEach(cleanup);

const item = (path: string, extra: Partial<FileListItem> = {}): FileListItem =>
  ({ path, status: 'M', binary: false, tooLarge: false, ...extra });

/** Tree as indented lines: "dir (count)" / "file". */
const outline = (nodes: TreeNode[], depth = 0): string[] => nodes.flatMap((n) =>
  n.kind === 'dir' ? [`${'  '.repeat(depth)}${n.name} (${n.count})`, ...outline(n.children, depth + 1)] : [`${'  '.repeat(depth)}${n.name}`]);

describe('buildTree', () => {
  test('merges single-child folder chains, counts files, lists folders before files', () => {
    const files = ['Assets/a.cs', 'Assets/b.cs', 'Packages/UIEffect/Presets/Textures/glitch.png.meta', 'readme.md', 'Assets/Sub/c.cs'].sort().map((p) => item(p));
    expect(outline(buildTree(files))).toEqual([
      'Assets (3)',
      '  Sub (1)',
      '    c.cs',
      '  a.cs',
      '  b.cs',
      'Packages/UIEffect/Presets/Textures (1)',
      '  glitch.png.meta',
      'readme.md',
    ]);
  });

  test('a trailing slash is a folder entry, not a folder level', () => {
    expect(outline(buildTree([item('lib/node_modules/', { section: 'ignored' }), item('lib/x.js')]))).toEqual([
      'lib (2)',
      '  node_modules/',
      '  x.js',
    ]);
  });
});

describe('FileList', () => {
  test('sections appear only when some file has one; groups and folders start collapsed and expand on click', () => {
    const files = [item('src/a.ts'), item('src/b.ts', { status: 'A', section: 'unversioned' }), item('gone.txt', { status: 'D', section: 'missing' })];
    const { getByText, queryByText, container } = render(
      <FileList files={files} selected={null} onSelect={() => {}} tree labels={{ fileCount: (n) => `${n}f` }} />);
    expect(container.querySelectorAll('.sd-section')).toHaveLength(3);
    expect(container.querySelectorAll('.sd-file')).toHaveLength(0);
    fireEvent.click(getByText('Unversioned files'));
    expect(queryByText('b.ts')).toBeNull(); // its folder is still collapsed
    fireEvent.click(getByText('src'));
    expect(container.textContent).toContain('?b.ts');
    fireEvent.click(getByText('Locally deleted files'));
    expect(container.textContent).toContain('!gone.txt');
    expect(queryByText('a.ts')).toBeNull();
    fireEvent.click(getByText('Unversioned files'));
    expect(queryByText('b.ts')).toBeNull();

    cleanup();
    const plain = render(<FileList files={[item('src/a.ts')]} selected={null} onSelect={() => {}} />);
    expect(plain.container.querySelectorAll('.sd-section')).toHaveLength(0);
  });

  test('changelists are groups between plain changes and the sections, sorted by name', () => {
    const files = [
      item('a.ts'), item('b.ts', { changelist: 'zeta' }), item('c.ts', { changelist: 'alpha' }),
      item('d.ts', { status: 'A', section: 'unversioned' }), item('e.ts', { status: 'D', section: 'missing', changelist: 'alpha' }),
    ];
    const { container } = render(<FileList files={files} selected={null} onSelect={() => {}} />);
    const headers = [...container.querySelectorAll('.sd-section .sd-dir-name')].map((h) => h.textContent);
    expect(headers).toEqual(['Changes', 'alpha', 'zeta', 'Unversioned files', 'Locally deleted files']);
    expect([...container.querySelectorAll('.sd-section .sd-dir-count')].map((h) => h.textContent)).toEqual(['1 file', '1 file', '1 file', '1 file', '1 file']);
  });

  test('excluded changes are their own group near the end, show their status letter and don\'t drag', () => {
    const files = [item('a.ts'), item('b.asset', { section: 'excluded' }), item('n.ts', { status: 'A', section: 'unversioned' }), item('x.log', { status: 'A', section: 'ignored' })];
    const { container, getByText } = render(<FileList files={files} selected={null} onSelect={() => {}} onChangelistMove={() => {}} />);
    expect([...container.querySelectorAll('.sd-section .sd-dir-name')].map((h) => h.textContent))
      .toEqual(['Changes', 'Unversioned files', 'Excluded changes', 'Ignored files']);
    fireEvent.click(getByText('Excluded changes'));
    const row = container.querySelector('.sd-file[title="b.asset"]')!;
    expect(row.textContent).toBe('Mb.asset');
    expect(row.getAttribute('draggable')).toBe('false');
  });

  test('right-click reports the file or folder row and its group', () => {
    const targets: unknown[] = [];
    const files = [item('a.ts'), item('lib/x/b.ts', { status: 'A', section: 'unversioned' })];
    const { getByText } = render(
      <FileList files={files} selected={null} onSelect={() => {}} tree onContextMenu={(_, t) => targets.push({ ...t, items: t.items?.map((f) => f.path) })} />);
    fireEvent.click(getByText('Unversioned files'));
    fireEvent.click(getByText('lib/x'));
    expect(fireEvent.contextMenu(getByText('b.ts'))).toBe(false); // browser menu suppressed
    fireEvent.contextMenu(getByText('lib/x'));
    expect(targets).toEqual([
      { kind: 'file', path: 'lib/x/b.ts', group: 'unversioned', items: ['lib/x/b.ts'] },
      { kind: 'dir', path: 'lib/x', group: 'unversioned', items: undefined },
    ]);
  });

  test('file rows drag between the plain changes and changelist groups', () => {
    const files = [item('a.ts'), item('b.ts'), item('c.ts', { changelist: 'alpha' }), item('n.ts', { status: 'A', section: 'unversioned' })];
    const moves: Array<[string[], string | null]> = [];
    let selected: string | null = 'a.ts';
    const ui = (list = files) => <FileList files={list} selected={selected} onSelect={(p) => { selected = p; }}
      onChangelistMove={(items, cl) => moves.push([items.map((f) => f.path), cl])} />;
    const { getByText, rerender, container } = render(ui());
    const dataTransfer = { setData: () => {}, effectAllowed: '', dropEffect: '' };
    const drag = (from: string, to: string) => {
      fireEvent.dragStart(getByText(from), { dataTransfer });
      const over = fireEvent.dragOver(getByText(to), { dataTransfer });
      fireEvent.drop(getByText(to), { dataTransfer });
      return !over; // false = the drop was refused (dragover not cancelled)
    };
    fireEvent.click(getByText('Changes'));
    fireEvent.click(getByText('alpha'));
    fireEvent.click(getByText('Unversioned files'));
    rerender(ui());

    fireEvent.click(getByText('b.ts'), { shiftKey: true }); // select a.ts + b.ts
    rerender(ui());
    expect(drag('b.ts', 'alpha')).toBe(true);
    expect(drag('c.ts', 'a.ts')).toBe(true); // a row of the group works as well as its header
    expect(drag('a.ts', 'Changes')).toBe(false); // already there
    expect(drag('c.ts', 'Unversioned files')).toBe(false);
    expect(container.querySelector('.sd-file[title="n.ts"]')!.getAttribute('draggable')).toBe('false');
    expect(moves).toEqual([[['a.ts', 'b.ts'], 'alpha'], [['c.ts'], null]]);

    rerender(ui([item('c.ts', { changelist: 'alpha' })])); // nothing left in plain changes: its header stays as a drop target
    expect(drag('c.ts', 'Changes')).toBe(true);
    expect(moves.at(-1)).toEqual([['c.ts'], null]);
  });

  test('a folder row drags every file under it in its group', () => {
    const files = [item('src/a.ts', { changelist: 'alpha' }), item('src/sub/b.ts', { changelist: 'alpha' }), item('src/c.ts'), item('lib/n.ts', { status: 'A', section: 'unversioned' })];
    const moves: Array<[string[], string | null]> = [];
    const { getByText, container } = render(<FileList files={files} selected={null} onSelect={() => {}} tree
      onChangelistMove={(items, cl) => moves.push([items.map((f) => f.path), cl])} />);
    const dataTransfer = { setData: () => {}, effectAllowed: '', dropEffect: '' };
    fireEvent.click(getByText('alpha')); // "Changes" stays collapsed: the only "src" row is alpha's
    fireEvent.click(getByText('Unversioned files'));
    fireEvent.dragStart(getByText('src'), { dataTransfer });
    expect(fireEvent.dragOver(getByText('Changes'), { dataTransfer })).toBe(false); // accepted
    fireEvent.drop(getByText('Changes'), { dataTransfer });
    expect(moves).toEqual([[['src/sub/b.ts', 'src/a.ts'], null]]);
    expect(container.querySelector('.sd-dir[title="lib"]')!.getAttribute('draggable')).toBe('false');
  });

  test('Shift selects a range in display order, Ctrl toggles; right-click on the selection reports all of it', () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((p) => item(p));
    let selected: string | null = 'a.ts';
    const targets: string[][] = [];
    const ui = () => <FileList files={files} selected={selected} onSelect={(p) => { selected = p; }}
      onContextMenu={(_, t) => targets.push(t.items!.map((f) => f.path))} />;
    const { getByText, rerender, container } = render(ui());
    const marked = () => [...container.querySelectorAll('.sd-file[data-selected="true"]')].map((b) => (b as HTMLElement).title);
    const click = (name: string, init?: object) => { fireEvent.click(getByText(name), init); rerender(ui()); };

    click('c.ts', { shiftKey: true });
    expect(marked()).toEqual(['a.ts', 'b.ts', 'c.ts']);
    click('b.ts', { ctrlKey: true });
    expect(marked()).toEqual(['a.ts', 'c.ts']);
    fireEvent.contextMenu(getByText('c.ts'));
    expect(targets.at(-1)).toEqual(['a.ts', 'c.ts']);

    fireEvent.contextMenu(getByText('d.ts')); // outside the selection: selects just that file
    rerender(ui());
    expect(targets.at(-1)).toEqual(['d.ts']);
    expect(marked()).toEqual(['d.ts']);
  });

  test('↑/↓ move the selection and focus, Shift+↑/↓ extend it from the same anchor', () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((p) => item(p));
    let selected: string | null = 'a.ts';
    const ui = () => <FileList files={files} selected={selected} onSelect={(p) => { selected = p; }} />;
    const { getByText, rerender, container } = render(ui());
    const marked = () => [...container.querySelectorAll('.sd-file[data-selected="true"]')].map((b) => (b as HTMLElement).title);
    const key = (k: string, shiftKey = false) => { fireEvent.keyDown(document.activeElement!, { key: k, shiftKey }); rerender(ui()); };

    getByText('a.ts').closest('button')!.focus();
    key('ArrowDown', true);
    key('ArrowDown', true);
    expect(marked()).toEqual(['a.ts', 'b.ts', 'c.ts']);
    key('ArrowUp', true);
    expect(marked()).toEqual(['a.ts', 'b.ts']);
    key('ArrowDown');
    key('ArrowDown');
    key('ArrowDown'); // stops at the last row
    expect(marked()).toEqual(['d.ts']);
    expect((document.activeElement as HTMLElement).title).toBe('d.ts');
  });
});
