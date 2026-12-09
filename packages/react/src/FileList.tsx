import { Fragment, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { ChangedFile } from '@snapdiff/core';
import { defaultLabels, type Labels } from './labels.js';

/** Where a file sits in a version-controlled folder; none = an ordinary change. excluded: a change set apart by the user's patterns. */
export type FileSection = 'unversioned' | 'missing' | 'ignored' | 'excluded';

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
  /**
   * Set: file rows (and a Shift / Ctrl selection) and folder rows (every file under it in that group)
   * drag onto the plain changes or a changelist group; `changelist` null = off any changelist. Files in a section don't drag.
   */
  onChangelistMove?: (items: FileListItem[], changelist: string | null) => void;
  labels?: Partial<Labels>;
}

/**
 * A right-clicked row. `group`: 'changes', 'changelist:<name>', or a section ('unversioned', 'missing', 'ignored').
 * `items` (file rows): the selected files when the row is part of a Shift / Ctrl multi-selection, else that file.
 */
export interface FileListTarget { kind: 'file' | 'dir'; path: string; group: string; items?: FileListItem[] }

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

/** Every file under a tree node. */
const filesIn = (n: TreeNode): FileListItem[] => (n.kind === 'file' ? [n.item] : n.children.flatMap(filesIn));

const CHANGELIST = 'changelist:';
/** Group of a file: a section, a changelist (sections win: a locally deleted file stays under "missing"), or plain changes. */
const groupOf = (f: FileListItem) => f.section ?? (f.changelist ? `${CHANGELIST}${f.changelist}` : 'changes');
const SECTION_LETTER: Partial<Record<FileSection, string>> = { unversioned: '?', missing: '!', ignored: 'I' }; // others: the status
const INDENT_PX = 14;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="sd-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
      style={{ transform: open ? 'rotate(90deg)' : undefined }} aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
  );
}

export function FileList({ files, selected, onSelect, tree = false, onContextMenu, onChangelistMove, labels }: FileListProps) {
  const L = { ...defaultLabels, ...labels };
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set()); // groups and folders start collapsed
  // Shift / Ctrl multi-selection (empty: just `selected`); `anchor` is where a Shift range starts.
  const [marked, setMarked] = useState<readonly string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const dragged = useRef<FileListItem[]>([]);
  const [dropGroup, setDropGroup] = useState<string | null>(null);
  if (files.length === 0) return <div className="sd-message">{L.noFiles}</div>;

  const toggle = (key: string) => setExpanded((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const menu = (target: FileListTarget) => onContextMenu && ((e: MouseEvent) => { e.preventDefault(); onContextMenu(e, target); });

  const byPath = new Map(files.map((f) => [f.path, f]));
  const marks = marked.filter((p) => byPath.has(p)); // a refresh may have dropped some
  const markSet = new Set(marks); // asked once per row: a Shift range can hold thousands
  const isSelected = (p: string) => (marks.length ? markSet.has(p) : p === selected);
  const visible: string[] = []; // file rows in display order, filled while rendering below (Shift ranges, arrow keys)

  const pick = (p: string, how: 'one' | 'range' | 'toggle') => {
    if (how === 'range') {
      let from = visible.indexOf(anchor ?? selected ?? p);
      if (from < 0) from = visible.indexOf(p); // the anchor is hidden in a collapsed folder
      const to = visible.indexOf(p);
      setAnchor(visible[from]); // later ranges start from the same row
      setMarked(visible.slice(Math.min(from, to), Math.max(from, to) + 1));
    } else if (how === 'toggle') {
      const next = marks.length ? [...marks] : selected ? [selected] : [];
      const at = next.indexOf(p);
      setAnchor(p);
      if (at >= 0) { next.splice(at, 1); setMarked(next); return; }
      setMarked([...next, p]);
    } else {
      setMarked([]);
      setAnchor(p);
    }
    onSelect(p);
  };
  const click = (e: MouseEvent, p: string) => pick(p, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one');
  // ↑ / ↓ move to the next file row, Shift+↑ / ↓ extend the selection; focus follows (and scrolls it into view).
  const keyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step || !visible.length) return;
    e.preventDefault();
    const at = selected ? visible.indexOf(selected) : -1;
    const to = at < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, at + step));
    pick(visible[to], e.shiftKey ? 'range' : 'one');
    e.currentTarget.querySelectorAll<HTMLElement>('.sd-file')[to]?.focus();
  };
  const fileMenu = (f: FileListItem) => onContextMenu && ((e: MouseEvent) => {
    e.preventDefault();
    const inSelection = isSelected(f.path);
    if (!inSelection) { setMarked([]); setAnchor(f.path); onSelect(f.path); }
    const items = inSelection && marks.length > 1 ? marks.map((p) => byPath.get(p)!) : [f];
    onContextMenu(e, { kind: 'file', path: f.path, group: groupOf(f), items });
  });

  // Drag: the dragged file, the whole selection when the file is in it, or every file under a dragged folder.
  // Drop: any row of the plain changes or a changelist group.
  const dragStart = (items: () => FileListItem[]) => (e: DragEvent) => {
    dragged.current = items().filter((x) => !x.section);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragged.current.map((x) => x.path).join('\n'));
  };
  const changelistOf = (g: string) => (g === 'changes' ? null : g.startsWith(CHANGELIST) ? g.slice(CHANGELIST.length) : undefined);
  const dropTarget = (e: DragEvent) => {
    const g = (e.target as Element).closest('[data-group]')?.getAttribute('data-group');
    return g && changelistOf(g) !== undefined && dragged.current.some((f) => groupOf(f) !== g) ? g : null;
  };
  const dragEnd = () => { dragged.current = []; setDropGroup(null); };
  const drop = onChangelistMove && {
    onDragOver: (e: DragEvent) => {
      const g = dropTarget(e);
      if (g) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
      if (g !== dropGroup) setDropGroup(g);
    },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropGroup(null); },
    onDrop: (e: DragEvent) => {
      const g = dropTarget(e);
      const items = dragged.current.filter((f) => groupOf(f) !== g);
      dragEnd();
      if (!g) return;
      e.preventDefault();
      onChangelistMove(items, changelistOf(g)!);
    },
  };

  const fileRow = (f: FileListItem, depth: number, name?: string) => {
    visible.push(f.path);
    const slash = f.path.replace(/\/$/, '').lastIndexOf('/');
    const letter = (f.section && SECTION_LETTER[f.section]) || f.status;
    const on = isSelected(f.path);
    const canDrag = !!onChangelistMove && !f.section;
    return (
      <li key={f.path} role="option" aria-selected={on} data-group={groupOf(f)}>
        <button type="button" className="sd-file" data-selected={on} onClick={(e) => click(e, f.path)} title={f.path}
          onContextMenu={fileMenu(f)} draggable={canDrag} onDragEnd={canDrag ? dragEnd : undefined}
          onDragStart={canDrag ? dragStart(() => (isSelected(f.path) && marks.length > 1 ? marks.map((p) => byPath.get(p)!) : [f])) : undefined}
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
    const open = expanded.has(key);
    const canDrag = !!onChangelistMove && changelistOf(scope) !== undefined;
    return (
      <Fragment key={key}>
        <li data-group={scope}>
          <button type="button" className="sd-dir" aria-expanded={open} onClick={() => toggle(key)} title={n.path}
            onContextMenu={menu({ kind: 'dir', path: n.path, group: scope })}
            draggable={canDrag} onDragStart={canDrag ? dragStart(() => filesIn(n)) : undefined} onDragEnd={canDrag ? dragEnd : undefined}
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
  const order = ['changes', ...changelists, 'unversioned', 'missing', 'excluded', 'ignored'];
  const title = (g: string) => (g.startsWith(CHANGELIST) ? g.slice(CHANGELIST.length) : L.sections[g as keyof Labels['sections']]);
  return (
    <ul className="sd-files" role="listbox" aria-label="Changed files" aria-multiselectable="true" onKeyDown={keyDown} {...drop}>
      {!grouped ? group(files, 0, 'changes') : order.map((g) => {
        const items = files.filter((f) => groupOf(f) === g);
        // An empty "changes" header stays while changelists exist: the drop target for taking files off them.
        if (!items.length && !(g === 'changes' && onChangelistMove && changelists.length)) return null;
        const open = expanded.has(g);
        return (
          <Fragment key={g}>
            <li data-group={g}>
              <button type="button" className="sd-dir sd-section" aria-expanded={open} onClick={() => toggle(g)} data-drop={dropGroup === g || undefined}>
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
