import { Fragment, useState, type MouseEvent, type ReactNode } from 'react';
import type { ChangedFile } from '@snapdiff/core';
import { defaultLabels, type Labels } from './labels.js';

/** Where a file sits in a version-controlled folder; none = an ordinary change. */
export type FileSection = 'unversioned' | 'missing' | 'ignored';

export interface FileListItem extends ChangedFile {
  additions?: number;
  deletions?: number;
  section?: FileSection;
  /** Named change group (svn changelist); shown as its own group after the plain changes. */
  changelist?: string;
}

export interface FileListProps {
  files: FileListItem[];
  selected: string | null;
  onSelect: (path: string) => void;
  /** Group by directory (single-child folders merged into one row). Default false: one row per file. */
  tree?: boolean;
  /** Right-click on a file row or a folder row (the browser menu is suppressed only when this is set). */
  onContextMenu?: (event: MouseEvent, target: FileListTarget) => void;
  labels?: Partial<Labels>;
}

/** A right-clicked row. `group`: 'changes', 'changelist:<name>', or a section ('unversioned', 'missing', 'ignored'). */
export interface FileListTarget { kind: 'file' | 'dir'; path: string; group: string; item?: FileListItem }

export interface TreeDir { kind: 'dir'; name: string; path: string; count: number; children: TreeNode[] }
export interface TreeFile { kind: 'file'; name: string; item: FileListItem }
export type TreeNode = TreeDir | TreeFile;

/**
 * Folder tree of `files` (paths with '/'; a trailing '/' marks a folder entry).
 * Folders come before files, and a folder whose only child is a folder is merged
 * into one node ("a/b/c").
 */
export function buildTree(files: FileListItem[]): TreeNode[] {
  const root: TreeDir = { kind: 'dir', name: '', path: '', count: 0, children: [] };
  for (const item of files) {
    const parts = item.path.replace(/\/$/, '').split('/');
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      const path = dir.path ? `${dir.path}/${part}` : part;
      let next = dir.children.find((c): c is TreeDir => c.kind === 'dir' && c.path === path);
      if (!next) {
        next = { kind: 'dir', name: part, path, count: 0, children: [] };
        dir.children.push(next);
      }
      next.count++;
      dir = next;
    }
    dir.children.push({ kind: 'file', name: parts[parts.length - 1] + (item.path.endsWith('/') ? '/' : ''), item });
  }
  const finish = (node: TreeNode): TreeNode => {
    if (node.kind === 'file') return node;
    let dir: TreeDir = node;
    while (dir.children.length === 1 && dir.children[0].kind === 'dir') {
      const only = dir.children[0] as TreeDir;
      dir = { ...only, name: `${dir.name}/${only.name}` };
    }
    const kids = dir.children.map(finish);
    return { ...dir, children: [...kids.filter((k) => k.kind === 'dir'), ...kids.filter((k) => k.kind === 'file')] };
  };
  const top = root.children.map(finish);
  return [...top.filter((k) => k.kind === 'dir'), ...top.filter((k) => k.kind === 'file')];
}

const CHANGELIST = 'changelist:';
/** Group of a file: a section, a changelist (sections win: a locally deleted file stays under "missing"), or plain changes. */
const groupOf = (f: FileListItem) => f.section ?? (f.changelist ? `${CHANGELIST}${f.changelist}` : 'changes');
const SECTION_LETTER: Record<FileSection, string> = { unversioned: '?', missing: '!', ignored: 'I' };
const INDENT_PX = 14;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="sd-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
      style={{ transform: open ? 'rotate(90deg)' : undefined }} aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
  );
}

export function FileList({ files, selected, onSelect, tree = false, onContextMenu, labels }: FileListProps) {
  const L = { ...defaultLabels, ...labels };
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  if (files.length === 0) return <div className="sd-message">{L.noFiles}</div>;

  const toggle = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const menu = (target: FileListTarget) => onContextMenu && ((e: MouseEvent) => { e.preventDefault(); onContextMenu(e, target); });

  const fileRow = (f: FileListItem, depth: number, name?: string) => {
    const slash = f.path.replace(/\/$/, '').lastIndexOf('/');
    const letter = f.section ? SECTION_LETTER[f.section] : f.status;
    return (
      <li key={f.path} role="option" aria-selected={f.path === selected}>
        <button type="button" className="sd-file" data-selected={f.path === selected} onClick={() => onSelect(f.path)} title={f.path}
          onContextMenu={menu({ kind: 'file', path: f.path, group: groupOf(f), item: f })}
          style={depth ? { paddingLeft: depth * INDENT_PX + 10 } : undefined}>
          <span className={`sd-status sd-status-${f.section === 'ignored' ? 'I' : f.status}`}>{letter}</span>
          <span className="sd-file-name">
            {name ?? f.path.slice(slash + 1)}
            {name === undefined && slash > 0 && <span className="sd-file-dir">{f.path.slice(0, slash)}</span>}
          </span>
          {(f.additions !== undefined || f.deletions !== undefined) && (
            <span className="sd-stat">
              {!!f.additions && <span className="sd-stat-add">+{f.additions}</span>}
              {!!f.deletions && <span className="sd-stat-del">−{f.deletions}</span>}
            </span>
          )}
        </button>
      </li>
    );
  };

  const nodes = (list: TreeNode[], depth: number, scope: string): ReactNode => list.map((n) => {
    if (n.kind === 'file') return fileRow(n.item, depth, n.name);
    const key = `${scope}/${n.path}`;
    const open = !collapsed.has(key);
    return (
      <Fragment key={key}>
        <li>
          <button type="button" className="sd-dir" aria-expanded={open} onClick={() => toggle(key)} title={n.path}
            onContextMenu={menu({ kind: 'dir', path: n.path, group: scope })}
            style={{ paddingLeft: depth * INDENT_PX + 6 }}>
            <Chevron open={open} />
            <span className="sd-dir-name">{n.name}</span>
            <span className="sd-dir-count">{L.fileCount(n.count)}</span>
          </button>
        </li>
        {open && nodes(n.children, depth + 1, scope)}
      </Fragment>
    );
  });

  const group = (items: FileListItem[], depth: number, scope: string) =>
    tree ? nodes(buildTree(items), depth, scope) : items.map((f) => fileRow(f, depth));

  // Group headers only once something is outside the plain "changes" group.
  const grouped = files.some((f) => f.section || f.changelist);
  const changelists = [...new Set(files.map(groupOf).filter((g) => g.startsWith(CHANGELIST)))].sort((a, b) => a.localeCompare(b));
  const order = ['changes', ...changelists, 'unversioned', 'missing', 'ignored'];
  const title = (g: string) => (g.startsWith(CHANGELIST) ? g.slice(CHANGELIST.length) : L.sections[g as keyof Labels['sections']]);
  return (
    <ul className="sd-files" role="listbox" aria-label="Changed files">
      {!grouped ? group(files, 0, 'changes') : order.map((g) => {
        const items = files.filter((f) => groupOf(f) === g);
        if (!items.length) return null;
        const open = !collapsed.has(g);
        return (
          <Fragment key={g}>
            <li>
              <button type="button" className="sd-dir sd-section" aria-expanded={open} onClick={() => toggle(g)}>
                <Chevron open={open} />
                <span className="sd-dir-name">{title(g)}</span>
                <span className="sd-dir-count">{L.fileCount(items.length)}</span>
              </button>
            </li>
            {open && group(items, 1, g)}
          </Fragment>
        );
      })}
    </ul>
  );
}
