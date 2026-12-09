import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { contextLines, diffText, gaps, splitLines, toUnifiedPatch } from './diff.js';

const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

describe('diffText', () => {
  test('hunk structure and line numbers', () => {
    const d = diffText('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n', { context: 1, wordDiff: false });
    expect(d.hunks).toEqual([
      {
        oldStart: 1, oldLines: 4, newStart: 1, newLines: 5,
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: 'a' },
          { type: 'del', oldNo: 2, text: 'b' },
          { type: 'add', newNo: 2, text: 'B' },
          { type: 'context', oldNo: 3, newNo: 3, text: 'c' },
          { type: 'context', oldNo: 4, newNo: 4, text: 'd' },
          { type: 'add', newNo: 5, text: 'e' },
        ],
      },
    ]);
    expect(d).toMatchObject({ additions: 2, deletions: 1, oldLineCount: 4, newLineCount: 5, truncated: false });
  });

  test('separate hunks keep independent numbering', () => {
    const oldT = lines(20);
    const newT = oldT.replace('line 2\n', 'line two\n').replace('line 18\n', 'line eighteen\n');
    const d = diffText(oldT, newT, { context: 1 });
    expect(d.hunks).toHaveLength(2);
    expect(d.hunks[1].lines.map((l) => [l.type, l.oldNo, l.newNo])).toEqual([
      ['context', 17, 17], ['del', 18, undefined], ['add', undefined, 18], ['context', 19, 19],
    ]);
  });

  test('empty file to content and back', () => {
    expect(diffText('', 'x\ny\n').hunks[0].lines).toEqual([
      { type: 'add', newNo: 1, text: 'x' },
      { type: 'add', newNo: 2, text: 'y' },
    ]);
    expect(diffText('x\n', '').hunks[0].lines).toEqual([{ type: 'del', oldNo: 1, text: 'x' }]);
    expect(diffText('same\n', 'same\n').hunks).toEqual([]);
  });

  test('missing final newline is a change and the marker is not a line', () => {
    const d = diffText('a\nb', 'a\nb\n', { wordDiff: false });
    expect(d.hunks[0].lines.map((l) => l.type)).toEqual(['context', 'del', 'add']);
    expect(d.hunks[0].lines.every((l) => !l.text.startsWith('\\'))).toBe(true);
  });

  test('CRLF vs LF: a change by default, equal with ignoreEol', () => {
    const lf = 'a\nb\n';
    const crlf = 'a\r\nb\r\n';
    const d = diffText(lf, crlf);
    expect(d.deletions).toBe(2);
    expect(d.eol).toEqual({ old: 'lf', new: 'crlf' });
    expect(diffText(lf, crlf, { ignoreEol: true }).hunks).toEqual([]);
  });

  test('ignoreWhitespace', () => {
    expect(diffText('a  b\n', 'a b\n', { ignoreWhitespace: true }).hunks).toEqual([]);
  });

  test('a leading BOM is not a change', () => {
    expect(diffText('﻿hello\n', 'hello\n').hunks).toEqual([]);
  });

  test('truncates past maxChangedLines', () => {
    const d = diffText(lines(30, 'a'), lines(30, 'b'), { maxChangedLines: 10 });
    expect(d).toMatchObject({ truncated: true, hunks: [], additions: 30, deletions: 30 });
  });

  test('gives up past the timeout: truncated with unknown (zero) counts', () => {
    const d = diffText(lines(3000, 'a'), lines(3000, 'b'), { timeout: 1 });
    expect(d).toMatchObject({ truncated: true, hunks: [], additions: 0, deletions: 0 });
  });
});

describe('word highlighting', () => {
  test('pairs del/add lines in order; extra lines get no segments', () => {
    const d = diffText('x\nconst a = 1;\nconst b = 2;\ny\n', 'x\nconst a = 10;\nconst b = 20;\nconst c = 30;\ny\n');
    const [del1, del2, add1, add2, add3] = d.hunks[0].lines.filter((l) => l.type !== 'context');
    expect(del1.segments).toEqual([{ text: 'const a = ', changed: false }, { text: '1', changed: true }, { text: ';', changed: false }]);
    expect(add1.segments).toEqual([{ text: 'const a = ', changed: false }, { text: '10', changed: true }, { text: ';', changed: false }]);
    expect(del2.segments).toBeDefined();
    expect(add2.segments).toBeDefined();
    expect(add3.segments).toBeUndefined();
  });

  test('dissimilar pairs are not highlighted', () => {
    const d = diffText('async function load() {\n', 'useEffect(() => {\n');
    expect(d.hunks[0].lines.every((l) => l.segments === undefined)).toBe(true);
  });

  test('wordDiff: false disables it', () => {
    const d = diffText('const a = 1;\n', 'const a = 2;\n', { wordDiff: false });
    expect(d.hunks[0].lines.every((l) => l.segments === undefined)).toBe(true);
  });
});

describe('context expansion', () => {
  test('gaps cover the hidden ranges before, between and after hunks', () => {
    const oldT = lines(30);
    const newT = oldT.replace('line 10\n', 'line ten\nextra\n').replace('line 20\n', 'line twenty\n');
    const d = diffText(oldT, newT, { context: 2 });
    expect(gaps(d)).toEqual([
      { beforeHunk: 0, oldFrom: 1, oldTo: 7, newFrom: 1 },
      { beforeHunk: 1, oldFrom: 13, oldTo: 17, newFrom: 14 },
      { beforeHunk: 2, oldFrom: 23, oldTo: 30, newFrom: 24 },
    ]);
  });

  test('pure insertion with zero context', () => {
    const d = diffText('a\nb\nc\n', 'a\nX\nb\nc\n', { context: 0 });
    expect(gaps(d)).toEqual([
      { beforeHunk: 0, oldFrom: 1, oldTo: 1, newFrom: 1 },
      { beforeHunk: 1, oldFrom: 2, oldTo: 3, newFrom: 3 },
    ]);
  });

  test('contextLines numbers both sides', () => {
    expect(contextLines('a\r\nb\r\nc\r\n', 2, 3, 5)).toEqual([
      { type: 'context', oldNo: 2, newNo: 5, text: 'b' },
      { type: 'context', oldNo: 3, newNo: 6, text: 'c' },
    ]);
    // Lines split once up front (BOM dropped) give the same rows.
    const withBom = '﻿a\r\nb\r\nc\r\n';
    expect(contextLines(splitLines(withBom), 1, 2, 5)).toEqual(contextLines(withBom, 1, 2, 5));
  });
});

describe('toUnifiedPatch', () => {
  let hasGit = true;
  try { execFileSync('git', ['--version']); } catch { hasGit = false; }

  test.skipIf(!hasGit)('git apply accepts the patch and reproduces the new text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapdiff-patch-'));
    try {
      const oldT = lines(20) + 'no newline at end';
      const newT = lines(20).replace('line 3\n', 'line three\n').replace('line 15\n', '') + 'tail\n';
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src/f.txt'), oldT);
      fs.writeFileSync(path.join(dir, 'p.patch'), toUnifiedPatch('src/f.txt', oldT, newT));
      // autocrlf off: otherwise git on Windows writes CRLF and the comparison fails for reasons unrelated to the patch.
      execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', '--check', 'p.patch'], { cwd: dir });
      execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', 'p.patch'], { cwd: dir });
      expect(fs.readFileSync(path.join(dir, 'src/f.txt'), 'utf8')).toBe(newT);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
