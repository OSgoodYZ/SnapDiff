// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { diffText } from '@snapdiff/core';
import { DiffView } from './DiffView.js';
import { DiffWorkspace } from './DiffWorkspace.js';
import { buildRows, pairSplit } from './rows.js';

afterEach(cleanup);

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

describe('buildRows (split)', () => {
  test('a deletion run sits beside the following additions; the shorter side is padded', () => {
    const d = diffText('a\nb\nc\nz\n', 'a\nB\nC\nD\nz\n', { wordDiff: false });
    const rows = pairSplit(d.hunks[0].lines).map((r) =>
      r.kind === 'split' ? [r.left?.type ?? '-', r.left?.text ?? '', r.right?.type ?? '-', r.right?.text ?? ''] : r.kind);
    expect(rows).toEqual([
      ['context', 'a', 'context', 'a'],
      ['del', 'b', 'add', 'B'],
      ['del', 'c', 'add', 'C'],
      ['-', '', 'add', 'D'],
      ['context', 'z', 'context', 'z'],
    ]);
  });

  test('hunk headers use git numbering, including an empty side', () => {
    const d = diffText('', 'x\n');
    expect(buildRows(d, 'split')[0]).toEqual({ kind: 'hunk', index: 0, header: '@@ -0,0 +1,1 @@' });
  });
});

describe('DiffView', () => {
  test('split and unified render different layouts for the same diff', () => {
    const d = diffText('a\nb\n', 'a\nc\n');
    const { container, rerender } = render(<DiffView diff={d} mode="split" />);
    expect(container.querySelector('table.sd-split')).not.toBeNull();
    // Split: del and add share one row.
    const delRow = container.querySelector('td.sd-code.sd-del')!.closest('tr')!;
    expect(delRow.querySelector('td.sd-code.sd-add')).not.toBeNull();

    rerender(<DiffView diff={d} mode="unified" />);
    expect(container.querySelector('table.sd-unified')).not.toBeNull();
    const uDelRow = container.querySelector('td.sd-code.sd-del')!.closest('tr')!;
    expect(uDelRow.querySelector('td.sd-code.sd-add')).toBeNull();
  });

  test('word segments are highlighted', () => {
    const d = diffText('const a = 1;\n', 'const a = 2;\n');
    const { container } = render(<DiffView diff={d} />);
    expect([...container.querySelectorAll('.sd-word')].map((e) => e.textContent)).toEqual(['1', '2']);
  });

  test('expanding hidden context keeps line numbers continuous', () => {
    const oldT = lines(60);
    const newT = oldT.replace('line 30\n', 'line thirty\n');
    const d = diffText(oldT, newT, { context: 3 });
    const { container, getAllByRole } = render(<DiffView diff={d} oldText={oldT} mode="unified" expandStep={10} />);
    const oldNos = () =>
      [...container.querySelectorAll('tr')]
        .map((tr) => tr.querySelector('td.sd-num')?.textContent)
        .filter((t): t is string => !!t)
        .map(Number);

    expect(oldNos()).toEqual([27, 28, 29, 30, 31, 32, 33]);
    // Leading gap (lines 1–26) only offers "expand up"; trailing gap (34–60) only "expand down".
    fireEvent.click(getAllByRole('button', { name: 'Expand up' })[0]);
    expect(oldNos()).toEqual([17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33]);
    fireEvent.click(getAllByRole('button', { name: /Expand all/ }).at(-1)!);
    const nos = oldNos();
    expect(nos.at(-1)).toBe(60);
    // Strictly consecutive from the first visible line to the end.
    expect(nos).toEqual(Array.from({ length: nos.length }, (_, i) => nos[0] + i));
  });

  test('without oldText there are no expand controls', () => {
    const oldT = lines(60);
    const d = diffText(oldT, oldT.replace('line 30\n', 'x\n'));
    const { container } = render(<DiffView diff={d} />);
    expect(container.querySelector('.sd-expand')).toBeNull();
  });

  test('messages for no changes, EOL-only and truncated diffs', () => {
    const { container, rerender } = render(<DiffView diff={diffText('a\n', 'a\n')} />);
    expect(container.textContent).toContain('No changes');
    rerender(<DiffView diff={diffText('a\n', 'a\r\n', { ignoreEol: true })} />);
    expect(container.textContent).toContain('Only line endings changed');
    rerender(<DiffView diff={diffText(lines(5), 'x\n', { maxChangedLines: 2 })} />);
    expect(container.textContent).toContain('hidden');
    expect(container.textContent).toContain('(+1 −5)');
    // Timed out: counts are unknown, so none are shown.
    rerender(<DiffView diff={diffText(lines(3000), lines(3000).replace(/line/g, 'row'), { timeout: 1 })} />);
    expect(container.textContent).toContain('hidden');
    expect(container.textContent).not.toContain('+0');
  });

  test('a huge diff renders 2,000 rows at first, then more on demand', () => {
    const { container, getByRole } = render(<DiffView diff={diffText('', lines(2500))} mode="unified" />);
    expect(container.querySelectorAll('td.sd-code')).toHaveLength(1999); // + the hunk header row
    fireEvent.click(getByRole('button', { name: 'Show 501 more rows' }));
    expect(container.querySelectorAll('td.sd-code')).toHaveLength(2500);
    expect(container.querySelector('.sd-expand')).toBeNull();
  });

  test('split view: the left code column takes splitWidth; double-click the right gutter for halves again', () => {
    const changes: (number | undefined)[] = [];
    const { container } = render(<DiffView diff={diffText('a\n', 'b\n')} mode="split" splitWidth={30} onSplitWidthChange={(p) => changes.push(p)} />);
    expect(container.querySelectorAll('col')[1].style.width).toBe('30%');
    fireEvent.doubleClick(container.querySelector('td.sd-num-right')!);
    fireEvent.doubleClick(container.querySelector('td.sd-code')!); // not the gutter
    expect(changes).toEqual([undefined]);
    // Without the callback, or in unified view, nothing is resizable.
    const plain = render(<DiffView diff={diffText('a\n', 'b\n')} mode="split" splitWidth={30} />);
    expect(plain.container.querySelector('table')!.dataset.resizable).toBeUndefined();
  });
});

describe('DiffWorkspace', () => {
  const files = [
    { path: 'a.ts', status: 'M' as const, binary: false, tooLarge: false, additions: 1, deletions: 1 },
    { path: 'img.png', status: 'A' as const, binary: true, tooLarge: false },
  ];

  test('mode toggle and keyboard shortcuts', () => {
    const selected: string[] = [];
    const d = diffText('a\n', 'b\n');
    const { container, getByRole } = render(
      <DiffWorkspace files={files} selected="a.ts" onSelect={(p) => selected.push(p)} diff={d} />,
    );
    expect(container.querySelector('table.sd-split')).not.toBeNull();
    fireEvent.click(getByRole('button', { name: 'Unified' }));
    expect(container.querySelector('table.sd-unified')).not.toBeNull();

    const root = container.querySelector('.sd-workspace')!;
    fireEvent.keyDown(root, { key: 's' });
    expect(container.querySelector('table.sd-split')).not.toBeNull();
    fireEvent.keyDown(root, { key: 'j' });
    expect(selected).toEqual(['img.png']);
  });

  test('binary files show a message instead of a diff', () => {
    const { container } = render(<DiffWorkspace files={files} selected="img.png" onSelect={() => {}} diff={null} />);
    expect(container.textContent).toContain('Binary file');
  });
});
