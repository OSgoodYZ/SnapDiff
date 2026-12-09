import { contextLines, gaps as computeGaps, splitLines, type DiffLine, type FileDiff, type Gap } from '@snapdiff/core';

export type ViewMode = 'split' | 'unified';

/** Lines revealed per gap (keyed by Gap.beforeHunk): `top` from the gap's start, `bottom` from its end. */
export type Reveal = Record<number, { top: number; bottom: number }>;

export type Row =
  | { kind: 'hunk'; index: number; header: string }
  | { kind: 'expand'; gapKey: number; hidden: number; canDown: boolean; canUp: boolean }
  | { kind: 'split'; left?: DiffLine; right?: DiffLine }
  | { kind: 'unified'; line: DiffLine };

function hunkHeader(h: FileDiff['hunks'][number]): string {
  // Same numbering git prints: an empty side shows the line it follows.
  const o = h.oldLines === 0 ? h.oldStart - 1 : h.oldStart;
  const n = h.newLines === 0 ? h.newStart - 1 : h.newStart;
  return `@@ -${o},${h.oldLines} +${n},${h.newLines} @@`;
}

/** Side-by-side pairing: each run of deletions sits next to the run of additions that follows it. */
export function pairSplit(lines: DiffLine[]): Row[] {
  const rows: Row[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type === 'context') {
      rows.push({ kind: 'split', left: lines[i], right: lines[i] });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      rows.push({ kind: 'split', left: dels[k], right: adds[k] });
    }
  }
  return rows;
}

export function buildRows(diff: FileDiff, mode: ViewMode, oldText?: string, reveal: Reveal = {}): Row[] {
  const emit = (lines: DiffLine[]): Row[] =>
    mode === 'unified' ? lines.map((line) => ({ kind: 'unified' as const, line })) : pairSplit(lines);
  const gapBefore = new Map<number, Gap>(oldText !== undefined ? computeGaps(diff).map((g) => [g.beforeHunk, g]) : []);
  const oldLines = gapBefore.size ? splitLines(oldText!) : []; // once, not per gap: a big file has hundreds
  const last = diff.hunks.length;
  const rows: Row[] = [];

  for (let i = 0; i <= last; i++) {
    const g = gapBefore.get(i);
    if (g) {
      const total = g.oldTo - g.oldFrom + 1;
      const r = reveal[i] ?? { top: 0, bottom: 0 };
      const canDown = i !== 0; // lines right below the previous hunk
      const canUp = i !== last; // lines right above the next hunk
      const top = canDown ? Math.min(r.top, total) : 0;
      const bottom = canUp ? Math.min(r.bottom, total - top) : 0;
      const hidden = total - top - bottom;
      rows.push(...emit(contextLines(oldLines, g.oldFrom, g.oldFrom + top - 1, g.newFrom)));
      if (hidden > 0) rows.push({ kind: 'expand', gapKey: i, hidden, canDown, canUp });
      rows.push(...emit(contextLines(oldLines, g.oldTo - bottom + 1, g.oldTo, g.newFrom + total - bottom)));
    }
    if (i < last) {
      rows.push({ kind: 'hunk', index: i, header: hunkHeader(diff.hunks[i]) });
      rows.push(...emit(diff.hunks[i].lines));
    }
  }
  return rows;
}
