import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FileDiff } from '@snapdiff/core';
import { DiffView } from './DiffView.js';
import { FileList, type FileListItem } from './FileList.js';
import { defaultLabels, type Labels } from './labels.js';
import type { ViewMode } from './rows.js';

export interface DiffWorkspaceProps {
  files: FileListItem[];
  selected: string | null;
  onSelect: (path: string) => void;
  /** Diff of the selected file; null while loading or when not diffable. */
  diff: FileDiff | null;
  oldText?: string;
  loading?: boolean;
  defaultMode?: ViewMode;
  defaultWrap?: boolean;
  onShowTruncated?: () => void;
  /** Extra toolbar content (e.g. refresh, capture, copy-patch buttons). */
  toolbar?: ReactNode;
  theme?: 'light' | 'dark' | 'auto';
  labels?: Partial<Labels>;
}

export function DiffWorkspace(props: DiffWorkspaceProps) {
  const { files, selected, onSelect, diff, oldText, loading, toolbar, theme = 'auto' } = props;
  const L = { ...defaultLabels, ...props.labels };
  const [mode, setMode] = useState<ViewMode>(props.defaultMode ?? 'split');
  const [wrap, setWrap] = useState(props.defaultWrap ?? true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const hunkCursor = useRef(-1);

  const file = files.find((f) => f.path === selected);

  const moveFile = (delta: number) => {
    if (!files.length) return;
    const idx = files.findIndex((f) => f.path === selected);
    const next = Math.min(files.length - 1, Math.max(0, idx + delta));
    if (next !== idx) { hunkCursor.current = -1; onSelect(files[next].path); }
  };
  const moveHunk = (delta: number) => {
    const hunks = bodyRef.current?.querySelectorAll<HTMLElement>('[data-hunk]');
    if (!hunks?.length) return;
    hunkCursor.current = Math.min(hunks.length - 1, Math.max(0, hunkCursor.current + delta));
    hunks[hunkCursor.current].scrollIntoView({ block: 'start' });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    const act: Record<string, () => void> = {
      j: () => moveFile(1),
      k: () => moveFile(-1),
      n: () => moveHunk(1),
      p: () => moveHunk(-1),
      s: () => setMode((m) => (m === 'split' ? 'unified' : 'split')),
      w: () => setWrap((w) => !w),
    };
    const fn = act[e.key];
    if (fn) { e.preventDefault(); fn(); }
  };

  let body: ReactNode;
  if (!file) body = <div className="sd-message">{files.length ? L.selectFile : L.noFiles}</div>;
  else if (file.binary) body = <div className="sd-message">{L.binary}</div>;
  else if (file.tooLarge) body = <div className="sd-message">{L.tooLarge}</div>;
  else if (loading || !diff) body = <div className="sd-message">{L.loading}</div>;
  else body = <DiffView diff={diff} oldText={oldText} mode={mode} wrap={wrap} onShowTruncated={props.onShowTruncated} labels={props.labels} />;

  return (
    <div className="sd-root sd-workspace" data-theme={theme === 'auto' ? undefined : theme} tabIndex={0} onKeyDown={onKeyDown}>
      <div className="sd-sidebar">
        <FileList files={files} selected={selected} onSelect={(p) => { hunkCursor.current = -1; onSelect(p); }} labels={props.labels} />
      </div>
      <div className="sd-main">
        <div className="sd-toolbar">
          <span className="sd-toolbar-path" title={selected ?? undefined}>{selected}</span>
          <div className="sd-segmented" role="group">
            <button type="button" className="sd-button" aria-pressed={mode === 'split'} onClick={() => setMode('split')}>{L.split}</button>
            <button type="button" className="sd-button" aria-pressed={mode === 'unified'} onClick={() => setMode('unified')}>{L.unified}</button>
          </div>
          <button type="button" className="sd-button" aria-pressed={wrap} onClick={() => setWrap((w) => !w)}>{L.wrap}</button>
          {toolbar}
        </div>
        <div className="sd-body" ref={bodyRef}>{body}</div>
      </div>
    </div>
  );
}
