// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { diffText } from '@snapdiff/core';
import { DiffView } from '@snapdiff/react';
import { findInDiff } from './find.js';

afterEach(cleanup);

const diff = diffText('const alpha = 1;\nshared line\n', 'const alpha = 2;\nshared line\n');
const texts = (root: Element, query: string) => findInDiff(root, query).map((r) => r.toString());

test('finds every match in the code, case-insensitively, across word-highlight spans', () => {
  const { container } = render(<DiffView diff={diff} mode="unified" />);
  expect(texts(container, 'CONST')).toEqual(['const', 'const']); // the removed and the added line
  expect(texts(container, '= 2')).toEqual(['= 2']); // "= " and the highlighted "2" are separate nodes
  expect(texts(container, 'a.b')).toEqual([]); // plain text, not a pattern
  expect(texts(container, '')).toEqual([]);
});

test('a context line shown on both sides of a split row counts once; signs and line numbers are not searched', () => {
  const { container } = render(<DiffView diff={diff} mode="split" />);
  expect(texts(container, 'shared')).toEqual(['shared']);
  expect(texts(container, '+')).toEqual([]);
  expect(texts(container, '2')).toEqual(['2']);
});
