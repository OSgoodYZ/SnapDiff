import { createTwoFilesPatch, diffWordsWithSpace, structuredPatch } from 'diff';

export interface DiffSegment { text: string; changed: boolean }

export interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldNo?: number;
  newNo?: number;
  text: string;
  /** Word-level changes; only on a del/add line paired with a similar counterpart. */
  segments?: DiffSegment[];
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export type Eol = 'lf' | 'crlf' | 'mixed' | 'none';

export interface FileDiff {
  hunks: Hunk[];
  oldLineCount: number;
  newLineCount: number;
  additions: number;
  deletions: number;
  eol: { old: Eol; new: Eol };
  /**
   * Changed lines exceeded `maxChangedLines`, or the diff took longer than `timeout` (then additions and
   * deletions are 0: unknown); hunks are empty. Re-run with a higher limit to show.
   */
  truncated: boolean;
}

export interface DiffOptions {
  /** Context lines around each change. Default 3. */
  context?: number;
  /** Treat CRLF and LF as equal. Default false. */
  ignoreEol?: boolean;
  /** Ignore whitespace-only differences within lines. Default false. */
  ignoreWhitespace?: boolean;
  /** Default 20,000. */
  maxChangedLines?: number;
  /**
   * Give up after this many ms (the diff runs on the caller's thread; two very different 1.5 MB texts
   * take about a minute). Default 1,000.
   */
  timeout?: number;
  /** Word-level highlighting of paired del/add lines. Default true. */
  wordDiff?: boolean;
  /** Minimum shared-text ratio for a del/add pair to get word highlighting. Default 0.4. */
  wordSimilarity?: number;
  /** Skip word highlighting on lines longer than this. Default 2,000. */
  maxWordLineLength?: number;
}

const BOM = '﻿';

function stripBom(s: string): string {
  return s.startsWith(BOM) ? s.slice(1) : s;
}

export function detectEol(s: string): Eol {
  const crlf = (s.match(/\r\n/g) ?? []).length;
  const lf = (s.match(/\n/g) ?? []).length - crlf;
  if (crlf && lf) return 'mixed';
  if (crlf) return 'crlf';
  if (lf) return 'lf';
  return 'none';
}

function countLines(s: string): number {
  if (!s) return 0;
  const n = s.split('\n').length;
  return s.endsWith('\n') ? n - 1 : n;
}

function wordSegments(del: string, add: string, minSimilarity: number): [DiffSegment[], DiffSegment[]] | null {
  const parts = diffWordsWithSpace(del, add);
  const same = parts.filter((p) => !p.added && !p.removed).reduce((n, p) => n + p.value.length, 0);
  const total = del.length + add.length;
  if (total === 0 || (2 * same) / total < minSimilarity) return null;
  const left = parts.filter((p) => !p.added).map((p) => ({ text: p.value, changed: !!p.removed }));
  const right = parts.filter((p) => !p.removed).map((p) => ({ text: p.value, changed: !!p.added }));
  return [left, right];
}

/** Line diff of two texts, shaped for rendering. */
export function diffText(oldText: string, newText: string, opts: DiffOptions = {}): FileDiff {
  let a = stripBom(oldText);
  let b = stripBom(newText);
  const eol = { old: detectEol(a), new: detectEol(b) };
  if (opts.ignoreEol) {
    a = a.replace(/\r\n/g, '\n');
    b = b.replace(/\r\n/g, '\n');
  }
  // jsdiff's own ignoreWhitespace only trims line ends; this matches `git diff -w`
  // (all whitespace). Lines equal under it render as context with the new side's text.
  const patch = structuredPatch('a', 'b', a, b, '', '', {
    context: opts.context ?? 3,
    timeout: opts.timeout ?? 1000,
    ...(opts.ignoreWhitespace ? { comparator: (l: string, r: string) => l.replace(/\s+/g, '') === r.replace(/\s+/g, '') } : {}),
  });
  if (!patch) {
    return { hunks: [], oldLineCount: countLines(a), newLineCount: countLines(b), additions: 0, deletions: 0, eol, truncated: true };
  }

  const wordDiff = opts.wordDiff ?? true;
  const minSim = opts.wordSimilarity ?? 0.4;
  const maxWordLen = opts.maxWordLineLength ?? 2000;
  let additions = 0;
  let deletions = 0;

  const hunks: Hunk[] = patch.hunks.map((h) => {
    const lines: DiffLine[] = [];
    let o = h.oldStart;
    let n = h.newStart;
    let i = 0;
    const raw = h.lines.filter((l) => !l.startsWith('\\')); // "\ No newline at end of file"
    while (i < raw.length) {
      if (raw[i][0] === ' ') {
        lines.push({ type: 'context', oldNo: o++, newNo: n++, text: raw[i].slice(1) });
        i++;
        continue;
      }
      // A run of deletions followed by additions: pair them line by line for word diff.
      const dels: DiffLine[] = [];
      const adds: DiffLine[] = [];
      while (i < raw.length && raw[i][0] === '-') dels.push({ type: 'del', oldNo: o++, text: raw[i++].slice(1) });
      while (i < raw.length && raw[i][0] === '+') adds.push({ type: 'add', newNo: n++, text: raw[i++].slice(1) });
      deletions += dels.length;
      additions += adds.length;
      if (wordDiff) {
        for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
          if (dels[k].text.length > maxWordLen || adds[k].text.length > maxWordLen) continue;
          const seg = wordSegments(dels[k].text, adds[k].text, minSim);
          if (seg) [dels[k].segments, adds[k].segments] = seg;
        }
      }
      lines.push(...dels, ...adds);
    }
    return { oldStart: h.oldStart, oldLines: h.oldLines, newStart: h.newStart, newLines: h.newLines, lines };
  });

  const truncated = additions + deletions > (opts.maxChangedLines ?? 20_000);
  return {
    hunks: truncated ? [] : hunks,
    oldLineCount: countLines(a),
    newLineCount: countLines(b),
    additions,
    deletions,
    eol,
    truncated,
  };
}

export interface Gap {
  /** Index of the hunk this gap precedes; equals hunks.length for the gap after the last hunk. */
  beforeHunk: number;
  oldFrom: number;
  oldTo: number;
  newFrom: number;
}

/** Unchanged line ranges hidden between (and around) hunks — the "expand context" targets. */
export function gaps(diff: FileDiff): Gap[] {
  const out: Gap[] = [];
  let oldNext = 1;
  let newNext = 1;
  diff.hunks.forEach((h, idx) => {
    // jsdiff's start is the 1-based position of the hunk's first line even when that
    // side is empty (unified output prints it minus one), so no adjustment is needed.
    if (h.oldStart > oldNext) out.push({ beforeHunk: idx, oldFrom: oldNext, oldTo: h.oldStart - 1, newFrom: newNext });
    oldNext = h.oldStart + h.oldLines;
    newNext = h.newStart + h.newLines;
  });
  if (diff.hunks.length && oldNext <= diff.oldLineCount) {
    out.push({ beforeHunk: diff.hunks.length, oldFrom: oldNext, oldTo: diff.oldLineCount, newFrom: newNext });
  }
  return out;
}

/** A text's lines as contextLines reads them; split once when asking for many ranges of a big text. */
export function splitLines(text: string): string[] {
  return stripBom(text).split('\n');
}

/** Context lines for old-side line numbers [oldFrom, oldTo] (1-based, inclusive). `old`: the text, or splitLines of it. */
export function contextLines(old: string | string[], oldFrom: number, oldTo: number, newFrom: number): DiffLine[] {
  const all = typeof old === 'string' ? splitLines(old) : old;
  const out: DiffLine[] = [];
  for (let no = oldFrom; no <= oldTo && no <= all.length; no++) {
    out.push({ type: 'context', oldNo: no, newNo: newFrom + (no - oldFrom), text: all[no - 1].replace(/\r$/, '') });
  }
  return out;
}

/** Standard unified patch (git-apply compatible) for one file. */
export function toUnifiedPatch(path: string, oldText: string, newText: string, opts: { context?: number } = {}): string {
  return createTwoFilesPatch(`a/${path}`, `b/${path}`, oldText, newText, '', '', { context: opts.context ?? 3 })
    .replace(/^=+\n/, '');
}
