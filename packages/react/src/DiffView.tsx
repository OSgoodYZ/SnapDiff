import { useEffect, useMemo, useState } from 'react';
import type { DiffLine, FileDiff } from '@snapdiff/core';
import { buildRows, type Reveal, type Row, type ViewMode } from './rows.js';
import { defaultLabels, type Labels } from './labels.js';

export interface DiffViewProps {
  diff: FileDiff;
  /** Full old text. Enables expanding hidden context. */
  oldText?: string;
  mode?: ViewMode;
  wrap?: boolean;
  /** Lines revealed per expand click. Default 20. */
  expandStep?: number;
  /** Called from the "show anyway" button on a truncated diff. */
  onShowTruncated?: () => void;
  labels?: Partial<Labels>;
}

const SIGN = { context: ' ', add: '+', del: '-' } as const;
/** Rows rendered at first and per "show more" click: a 20,000-row table freezes the page while it lays out. */
const ROW_STEP = 2000;

function Code({ line }: { line: DiffLine }) {
  return (
    <>
      <span className="sd-sign" aria-hidden="true">{SIGN[line.type]}</span>
      {line.segments
        ? line.segments.map((s, i) => (s.changed ? <span key={i} className="sd-word">{s.text}</span> : s.text))
        : line.text}
    </>
  );
}

function sideClass(line: DiffLine | undefined): string {
  return line ? `sd-${line.type}` : 'sd-empty';
}

function lineLabel(line: DiffLine): string | undefined {
  if (line.type === 'add') return `added line ${line.newNo}`;
  if (line.type === 'del') return `removed line ${line.oldNo}`;
  return undefined;
}

export function DiffView({ diff, oldText, mode = 'split', wrap = true, expandStep = 20, onShowTruncated, labels }: DiffViewProps) {
  const L = { ...defaultLabels, ...labels };
  const [reveal, setReveal] = useState<Reveal>({});
  const [shown, setShown] = useState(ROW_STEP);
  useEffect(() => { setReveal({}); setShown(ROW_STEP); }, [diff]);
  const rows = useMemo(() => buildRows(diff, mode, oldText, reveal), [diff, mode, oldText, reveal]);

  if (diff.truncated) {
    return (
      <div className="sd-message">
        {L.truncated}
        {diff.additions + diff.deletions > 0 && ` (+${diff.additions} −${diff.deletions})` /* 0: the diff timed out, counts unknown */}
        {onShowTruncated && <button type="button" className="sd-button" onClick={onShowTruncated}>{L.showAnyway}</button>}
      </div>
    );
  }
  if (diff.hunks.length === 0) {
    return <div className="sd-message">{diff.eol.old !== diff.eol.new ? L.eolOnly : L.noChanges}</div>;
  }

  const cols = mode === 'split' ? 4 : 3;
  const grow = (key: number, side: 'top' | 'bottom', n: number) =>
    setReveal((r) => {
      const cur = r[key] ?? { top: 0, bottom: 0 };
      return { ...r, [key]: { ...cur, [side]: cur[side] + n } };
    });

  const renderRow = (row: Row, i: number) => {
    switch (row.kind) {
      case 'hunk':
        return (
          <tr key={i} className="sd-hunk" data-hunk={row.index}>
            <td colSpan={cols}>{row.header}</td>
          </tr>
        );
      case 'expand':
        return (
          <tr key={i} className="sd-expand">
            <td colSpan={cols}>
              {row.canDown && (
                <button type="button" className="sd-button" title={L.expandDown} aria-label={L.expandDown}
                  onClick={() => grow(row.gapKey, 'top', expandStep)}>↓</button>
              )}
              {row.canUp && (
                <button type="button" className="sd-button" title={L.expandUp} aria-label={L.expandUp}
                  onClick={() => grow(row.gapKey, 'bottom', expandStep)}>↑</button>
              )}
              <button type="button" className="sd-button" onClick={() => grow(row.gapKey, row.canDown ? 'top' : 'bottom', row.hidden)}>
                {L.expandAll(row.hidden)}
              </button>
            </td>
          </tr>
        );
      case 'split':
        return (
          <tr key={i}>
            <td className={`sd-num ${sideClass(row.left)}`}>{row.left?.oldNo}</td>
            <td className={`sd-code ${sideClass(row.left)}`} aria-label={row.left && lineLabel(row.left)}>
              {row.left && <Code line={row.left} />}
            </td>
            <td className={`sd-num sd-num-right ${sideClass(row.right)}`}>{row.right?.newNo}</td>
            <td className={`sd-code ${sideClass(row.right)}`} aria-label={row.right && lineLabel(row.right)}>
              {row.right && <Code line={row.right} />}
            </td>
          </tr>
        );
      case 'unified':
        return (
          <tr key={i}>
            <td className={`sd-num ${sideClass(row.line)}`}>{row.line.oldNo}</td>
            <td className={`sd-num ${sideClass(row.line)}`}>{row.line.newNo}</td>
            <td className={`sd-code ${sideClass(row.line)}`} aria-label={lineLabel(row.line)}>
              <Code line={row.line} />
            </td>
          </tr>
        );
    }
  };

  return (
    <table className={`sd-table sd-${mode}`} data-wrap={wrap ? 'true' : 'false'}>
      <colgroup>
        {mode === 'split'
          ? <><col className="sd-col-num" /><col /><col className="sd-col-num" /><col /></>
          : <><col className="sd-col-num" /><col className="sd-col-num" /><col /></>}
      </colgroup>
      <tbody>
        {rows.slice(0, shown).map(renderRow)}
        {rows.length > shown && (
          <tr className="sd-expand">
            <td colSpan={cols}>
              <button type="button" className="sd-button" onClick={() => setShown((n) => n + ROW_STEP)}>{L.moreRows(rows.length - shown)}</button>
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
