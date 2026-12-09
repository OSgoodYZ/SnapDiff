// SnapDiff's session panel inside CLITrigger (bundled to client.js).
// `react` resolves to the host's React through src/shims (see vite.client.config.ts).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { diffText } from '@snapdiff/core';
import { DiffView, FileList, type FileListItem, type FileListTarget, type Labels, type ViewMode } from '@snapdiff/react';
import baseCss from '@snapdiff/react/styles.css?inline';
import type { SessionPanelProps } from './host-types.js';
import { findInDiff } from './find.js';

interface Capture { seq: number; id: string; at: string }
interface Pages { baseAt: string; captures: Capture[] }
interface ChangesResponse extends Partial<Pages> { files: FileListItem[]; truncated: boolean; base?: string }
interface FileContents { path: string; status: string; binary: boolean; tooLarge: boolean; oldText: string; newText: string }

/** What the panel compares with: the session-start snapshot, a git commit or an svn revision. */
type Source = 'snapshot' | 'git' | 'svn';
const SOURCES: Source[] = ['snapshot', 'git', 'svn'];
/** Per-project panel choices; `git` / `svn` hold the typed base (empty = HEAD / BASE). */
interface Prefs { source: Source; git: string; svn: string; tree: boolean; ignored: boolean }
const DEFAULT_PREFS: Prefs = { source: 'snapshot', git: '', svn: '', tree: true, ignored: false };
const prefsKey = (projectId: string) => `snapdiff:prefs:${projectId}`;
function loadPrefs(projectId: string): Prefs {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(prefsKey(projectId)) ?? '{}') }; } catch { return DEFAULT_PREFS; }
}

/** Below this panel width the file list stacks on top and the view defaults to unified. */
const WIDE_PX = 900;
/** Panel zoom (Ctrl+wheel over the panel), shared by every project. */
const ZOOM_KEY = 'snapdiff:zoom';
const LIST_WIDTH_KEY = 'snapdiff:listWidth';
const SPLIT_WIDTH_KEY = 'snapdiff:splitWidth';
const LIST_WIDTH = 240;
const zoomStep = (z: number, dir: 'in' | 'out') => Math.min(3, Math.max(0.5, Math.round((z + (dir === 'in' ? 0.1 : -0.1)) * 10) / 10));
/** Pause before re-listing for changes seen during a load, so a busy folder isn't listed back to back. */
const LIVE_REFRESH_GAP_MS = 2000;

// What the panel last showed, kept for the page's lifetime: reopening it (or switching back to a mode)
// shows that at once while the fresh list loads behind it — svn status on a big working copy takes seconds.
// ponytail: plain most-recent caps; a list can hold thousands of files and a file 2×maxFileBytes of text.
/** Last list per `${sessionId}?${query}`, with the file selected in it. */
const lists = new Map<string, ChangesResponse & { selected?: string }>();
/** Last contents per `${sessionId}?${query}#${path}`. */
const loadedFiles = new Map<string, FileContents>();
/** Which kinds of working copy each session's folder is (the list waits for it). */
const vcsKinds = new Map<string, Record<'git' | 'svn', boolean>>();
/** Ctrl+F matches, painted with the CSS Custom Highlight API (none in jsdom); each open panel adds and removes its own ranges. */
const findMarks = typeof Highlight === 'undefined' ? null : { all: new Highlight(), current: new Highlight() };
if (findMarks) {
  findMarks.current.priority = 1; // over `all`
  CSS.highlights.set('sdx-find', findMarks.all);
  CSS.highlights.set('sdx-find-current', findMarks.current);
}
/** `i` wrapped into 0..n-1, so stepping past either end goes round. */
const wrapIndex = (i: number, n: number) => ((i % n) + n) % n;

/** Map.set that keeps only the `max` most recent keys. */
function remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value as string);
}

const TEXT = {
  en: {
    title: 'Diff', files: (n: number) => `${n} files`, fromStart: 'Since start', capture: 'Capture now', copyPatch: 'Copy patch',
    copied: 'Patch copied', refresh: 'Refresh', close: 'Close', split: 'Split', unified: 'Unified', wrap: 'Wrap',
    loading: 'Loading…', noChanges: 'No changes since this point', truncatedScan: 'Folder has too many files; some are not compared.',
    binary: 'Binary file — not shown', tooLarge: 'File too large to diff',
    source: { snapshot: 'Snapshot', git: 'Git', svn: 'SVN' }, notWorkingCopy: 'This folder is not a working copy of this kind',
    base: 'Base', tree: 'Group by folder', showIgnored: 'Show ignored files', ignoredFile: 'Ignored — not compared',
    excludeFile: (n: number) => (n === 1 ? 'Exclude this file' : `Exclude ${n} selected files`),
    excludeFolder: (ds: string[]) => (ds.length === 1 ? `Exclude folder ${ds[0]}/` : `Exclude ${ds.length} folders`),
    excludeExt: (es: string[]) => (es.length <= 3 ? `Exclude ${es.map((e) => `*.${e}`).join(', ')}` : `Exclude ${es.length} extensions`),
    excluded: (ps: string[]) => `Excluded ${ps.length === 1 ? ps[0] : `${ps.length} patterns`} (undo: Settings → Extensions)`,
    find: 'Find', findPrevious: 'Previous match (Shift+Enter)', findNext: 'Next match (Enter)',
  },
  ko: {
    title: 'Diff', files: (n: number) => `${n}개 파일`, fromStart: '시작부터', capture: '지금 상태 캡처', copyPatch: '패치 복사',
    copied: '패치를 복사했습니다', refresh: '새로고침', close: '닫기', split: '분할', unified: '통합', wrap: '줄바꿈',
    loading: '불러오는 중…', noChanges: '이 시점 이후 바뀐 파일이 없습니다', truncatedScan: '파일이 너무 많아 일부는 비교하지 않았습니다.',
    binary: '바이너리 파일 — 표시하지 않음', tooLarge: '파일이 너무 커서 비교하지 않음',
    source: { snapshot: '스냅샷', git: 'Git', svn: 'SVN' }, notWorkingCopy: '이 폴더는 해당 작업 사본이 아닙니다',
    base: '기준', tree: '폴더별로 보기', showIgnored: '무시된 파일 표시', ignoredFile: '무시된 항목 — 비교하지 않음',
    excludeFile: (n: number) => (n === 1 ? '이 파일 제외' : `선택한 파일 ${n}개 제외`),
    excludeFolder: (ds: string[]) => (ds.length === 1 ? `폴더 제외: ${ds[0]}/` : `폴더 ${ds.length}개 제외`),
    excludeExt: (es: string[]) => (es.length <= 3 ? `확장자 제외: ${es.map((e) => `*.${e}`).join(', ')}` : `확장자 ${es.length}개 제외`),
    excluded: (ps: string[]) => `${ps.length === 1 ? ps[0] : `패턴 ${ps.length}개`} 제외함 (해제: 설정 → 확장)`,
    find: '찾기', findPrevious: '이전 (Shift+Enter)', findNext: '다음 (Enter)',
  },
};

const viewLabels: Record<'en' | 'ko', Partial<Labels>> = {
  en: {},
  ko: {
    split: '분할', unified: '통합', wrap: '줄바꿈', noChanges: '변경 없음', eolOnly: '줄 끝 문자만 바뀜',
    truncated: '변경이 너무 많아 숨겼습니다.', showAnyway: '그래도 보기', noFiles: '바뀐 파일 없음',
    expandDown: '아래로 펼치기', expandUp: '위로 펼치기', expandAll: (n) => `${n}줄 모두 펼치기`, moreRows: (n) => `${n}줄 더 보기`,
    fileCount: (n) => `${n}개 파일`,
    sections: { changes: '변경', unversioned: '버전 관리되지 않는 파일', missing: '로컬에서 삭제된 파일', excluded: '제외된 변경', ignored: '무시된 파일' },
  },
};

// SnapDiff colors mapped onto CLITrigger's theme tokens, so the panel follows
// the app's light/dark theme. Add/delete tints are translucent for both themes.
const HOST_CSS = `
.sdx.sd-root, .sdx .sd-table, .sdx .sd-root {
  --sd-bg: var(--color-bg-card); --sd-text: var(--color-text-primary); --sd-muted: var(--color-text-muted);
  --sd-border: var(--color-border); --sd-gutter: var(--color-bg-secondary); --sd-empty: var(--color-bg-secondary);
  --sd-hunk-bg: color-mix(in srgb, var(--color-accent) 10%, var(--color-bg-card)); --sd-hunk-text: var(--color-text-secondary);
  --sd-accent: var(--color-accent); --sd-selected: color-mix(in srgb, var(--color-accent) 14%, transparent);
  --sd-button-bg: var(--color-bg-secondary); --sd-button-hover: var(--color-bg-hover);
  --sd-add-bg: rgba(46,160,67,.14); --sd-add-num: rgba(46,160,67,.28); --sd-add-word: rgba(46,160,67,.40);
  --sd-del-bg: rgba(248,81,73,.13); --sd-del-num: rgba(248,81,73,.26); --sd-del-word: rgba(248,81,73,.40);
  --sd-add-text: #2ea043; --sd-del-text: #e5534b; --sd-mod-text: #c69026;
  --sd-ui-font: inherit; --sd-font-size: 11.5px;
}
.sdx { height: 100%; display: flex; flex-direction: column; background: var(--color-bg-secondary); color: var(--color-text-primary); font-size: 12px; }
.sdx-bar { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid var(--color-border); flex-shrink: 0; }
.sdx-title { font-weight: 600; color: var(--color-text-secondary); }
.sdx-meta { color: var(--color-text-muted); font-size: 11px; white-space: nowrap; }
.sdx-spacer { flex: 1; }
.sdx-icon { border: 0; background: transparent; color: var(--color-text-muted); padding: 4px; border-radius: 6px; cursor: pointer; display: flex; }
.sdx-icon:hover { background: var(--color-bg-hover); color: var(--color-text-primary); }
.sdx-icon:disabled { opacity: .4; cursor: default; }
.sdx-chips { display: flex; gap: 4px; padding: 5px 10px; border-bottom: 1px solid var(--color-border); overflow-x: auto; flex-shrink: 0; }
.sdx-chip { padding: 2px 8px; border-radius: 6px; font-size: 11px; white-space: nowrap; border: 0; cursor: pointer;
  background: var(--color-bg-tertiary); color: var(--color-text-secondary); }
.sdx-chip[aria-pressed="true"] { background: var(--color-text-secondary); color: var(--color-bg-card); }
.sdx-body { flex: 1; min-height: 0; display: flex; }
.sdx-body[data-wide="false"] { flex-direction: column; }
.sdx-list { overflow: auto; background: var(--color-bg-card); flex-shrink: 0; }
.sdx-body[data-wide="true"] .sdx-list { width: 240px; max-width: calc(100% - 200px); border-right: 1px solid var(--color-border); }
.sdx-sash { flex-shrink: 0; width: 5px; margin: 0 -3px 0 -2px; position: relative; z-index: 1; cursor: col-resize; touch-action: none; user-select: none; }
.sdx-sash:hover, .sdx-sash:active { background: var(--color-accent); }
.sdx-body[data-wide="false"] .sdx-list { max-height: 30%; border-bottom: 1px solid var(--color-border); }
.sdx-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--color-bg-card); }
.sdx-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; }
.sdx-scroll { flex: 1; overflow: auto; }
.sdx-scroll:focus { outline: none; }
::highlight(sdx-find) { background-color: rgba(255, 196, 0, .35); }
::highlight(sdx-find-current) { background-color: rgb(255, 150, 0); color: #000; }
.sdx-note { padding: 20px; text-align: center; color: var(--color-text-muted); }
.sdx-warn { padding: 4px 10px; font-size: 11px; color: var(--sd-mod-text); border-bottom: 1px solid var(--color-border); }
.sdx .sd-file { font-size: 12px; padding: 3px 10px; }
.sdx .sd-dir { font-size: 12px; padding-top: 3px; padding-bottom: 3px; }
.sdx-modes { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 4px 10px; border-bottom: 1px solid var(--color-border); flex-shrink: 0; }
.sdx .sd-button:disabled { opacity: .4; cursor: default; }
.sdx-input { width: 110px; padding: 2px 6px; font-size: 11px; font-family: ui-monospace, Consolas, monospace; color: var(--color-text-primary);
  background: var(--color-bg-card); border: 1px solid var(--color-border); border-radius: 5px; }
.sdx-input:focus { outline: none; border-color: var(--color-accent); }
.sdx-icon[aria-pressed="true"] { color: var(--color-accent); background: var(--color-bg-hover); }
.sdx-menu { position: fixed; min-width: 180px; padding: 4px; border-radius: 8px; font-size: 12px; color: var(--color-text-primary);
  background: var(--color-bg-card); border: 1px solid var(--color-border); box-shadow: 0 8px 24px rgba(0,0,0,.25); }
.sdx-menu-item { display: block; width: 100%; padding: 5px 10px; border: 0; border-radius: 5px; background: transparent; color: inherit;
  font: inherit; text-align: left; cursor: pointer; white-space: nowrap; }
.sdx-menu-item:hover { background: var(--color-bg-hover); }
`;

let cssInjected = false;
function injectCss(): void {
  if (cssInjected) return;
  cssInjected = true;
  const style = document.createElement('style');
  style.dataset.extension = 'snapdiff';
  style.textContent = baseCss + HOST_CSS;
  document.head.appendChild(style);
}

const ICON = {
  camera: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  refresh: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
  close: 'M18 6 6 18M6 6l12 12',
  tree: 'M21 12h-8M21 6H8M21 18h-8M3 6v4c0 1.1.9 2 2 2h3M3 10v6c0 1.1.9 2 2 2h3',
  eye: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
};

function IconButton({ d, label, onClick, disabled, spin, pressed }: { d: string; label: string; onClick: () => void; disabled?: boolean; spin?: boolean; pressed?: boolean }) {
  return (
    <button type="button" className="sdx-icon" title={label} aria-label={label} onClick={onClick} disabled={disabled} aria-pressed={pressed}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
        style={spin ? { animation: 'spin 1s linear infinite' } : undefined}><path d={d} /></svg>
    </button>
  );
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** Git ref / svn revision field; applies on Enter or when it loses focus. */
function BaseInput({ value, placeholder, label, onCommit }: { value: string; placeholder: string; label: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  return (
    <input className="sdx-input" value={draft} placeholder={placeholder} aria-label={label} title={label} spellCheck={false}
      onChange={(e) => setDraft(e.target.value)} onBlur={() => onCommit(draft.trim())}
      onKeyDown={(e) => { if (e.key === 'Enter') onCommit(draft.trim()); else if (e.key === 'Escape') setDraft(value); }} />
  );
}

interface MenuItem { label: string; onSelect: () => void }

/**
 * Right-click menu. Rendered into document.body (panel ancestors clip and transform), clamped to the
 * viewport, closed by an outside click, Escape, scroll, resize or the window losing focus.
 */
function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const margin = 8;
    setPos({
      left: Math.max(margin, Math.min(x, window.innerWidth - width - margin)),
      top: y + height + margin > window.innerHeight ? Math.max(margin, y - height) : y,
    });
  }, [x, y]);
  useEffect(() => {
    const outside = (e: Event) => { if (!(e.target instanceof Node && ref.current?.contains(e.target))) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="sdx-menu z-tooltip" role="menu" style={{ left: pos.left, top: pos.top }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" className="sdx-menu-item"
          onClick={() => { onClose(); it.onSelect(); }}>{it.label}</button>
      ))}
    </div>,
    document.body,
  );
}

/** A path as a literal gitignore pattern (glob characters escaped). */
const literal = (p: string) => p.replace(/[*?[\]\\]/g, '\\$&');

/**
 * Appends a pattern to this project's `ignore` setting through the host's settings API (the one
 * Settings → Extensions uses; not part of the extension contract). A project value replaces the
 * app-wide one, so the new list starts from the effective value.
 */
async function addIgnorePatterns(projectId: string, patterns: string[]): Promise<void> {
  const url = `/api/extensions/snapdiff/settings?projectId=${encodeURIComponent(projectId)}`;
  const got = await fetch(url, { credentials: 'include' });
  if (!got.ok) throw new Error(`settings: HTTP ${got.status}`);
  const current: string[] = (await got.json()).effective?.ignore ?? [];
  const added = patterns.filter((p) => !current.includes(p));
  if (!added.length) return;
  const put = await fetch(url, {
    method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values: { ignore: [...current, ...added] } }),
  });
  if (!put.ok) throw new Error((await put.json().catch(() => null))?.error ?? `settings: HTTP ${put.status}`);
}

function SnapDiffPanel(props: SessionPanelProps) {
  const { sessionId, projectId, fetchJson, lang } = props;
  const T = TEXT[lang];
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useWidth(rootRef);
  const wide = width >= WIDE_PX;

  const [pages, setPages] = useState<Pages | null>(null);
  const [from, setFrom] = useState<string>('base');
  const [files, setFiles] = useState<FileListItem[]>([]);
  const [truncatedScan, setTruncatedScan] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [contents, setContents] = useState<FileContents | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [userMode, setUserMode] = useState<ViewMode | null>(null);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(projectId));
  const [vcs, setVcs] = useState<Record<'git' | 'svn', boolean> | null>(() => vcsKinds.get(sessionId) ?? null);
  const [baseLabel, setBaseLabel] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; target: FileListTarget } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const configured = props.settings.defaultMode;
  const mode: ViewMode = userMode ?? (configured === 'split' || configured === 'unified' ? configured : wide ? 'split' : 'unified');
  // A saved git / svn choice falls back to the snapshot when the folder isn't that kind of working copy.
  const source: Source = prefs.source !== 'snapshot' && vcs?.[prefs.source] ? prefs.source : 'snapshot';
  const query = new URLSearchParams();
  if (source === 'snapshot') {
    if (from !== 'base') query.set('from', from);
  } else {
    query.set('mode', source);
    if (prefs[source]) query.set('base', prefs[source]);
    if (prefs.ignored) query.set('ignored', '1');
  }
  const q = query.toString();
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const updatePrefs = (patch: Partial<Prefs>) => setPrefs((p) => ({ ...p, ...patch }));

  useEffect(() => { localStorage.setItem(prefsKey(projectId), JSON.stringify(prefs)); }, [projectId, prefs]);

  // Ctrl+wheel over the panel zooms the panel only (CSS zoom on the root), not the whole page.
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem(ZOOM_KEY)) || 1);
  useEffect(() => { localStorage.setItem(ZOOM_KEY, String(zoom)); }, [zoom]);

  // Widths: drag the list's right edge (wide layout) or the split view's right gutter; double-click resets. App-wide, like zoom.
  const [listWidth, setListWidth] = useState(() => Number(localStorage.getItem(LIST_WIDTH_KEY)) || LIST_WIDTH);
  const [splitWidth, setSplitWidth] = useState(() => Number(localStorage.getItem(SPLIT_WIDTH_KEY)) || undefined);
  useEffect(() => { localStorage.setItem(LIST_WIDTH_KEY, String(listWidth)); }, [listWidth]);
  useEffect(() => {
    if (splitWidth) localStorage.setItem(SPLIT_WIDTH_KEY, String(splitWidth));
    else localStorage.removeItem(SPLIT_WIDTH_KEY);
  }, [splitWidth]);
  const listRef = useRef<HTMLDivElement>(null);
  const listDrag = useRef<{ x: number; width: number; max: number; scale: number } | null>(null);
  useEffect(() => {
    const el = rootRef.current!;
    // Browser: a DOM wheel event. React's onWheel is passive, so it couldn't stop the page zoom.
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return;
      e.preventDefault();
      setZoom((z) => zoomStep(z, e.deltaY < 0 ? 'in' : 'out'));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    // Desktop app: Chromium never sends that DOM event; the host forwards the gesture as 'terminal:zoom'
    // and zooms the page unless a [data-term-container] is hovered, so the root carries that attribute
    // (host internals, not the extension contract).
    const api = (window as { electronAPI?: { onTerminalZoom?: (cb: (dir: 'in' | 'out') => void) => () => void } }).electronAPI;
    const off = api?.onTerminalZoom?.((dir) => { if (el.matches(':hover')) setZoom((z) => zoomStep(z, dir)); });
    return () => { el.removeEventListener('wheel', onWheel); off?.(); };
  }, []);

  // Ctrl+F: find in the shown diff (the desktop app has no find of its own).
  const [find, setFind] = useState<{ query: string; index: number } | null>(null); // null: the find bar is closed
  const [findCount, setFindCount] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!find || !el) return;
    let ranges: Range[] = [];
    const unpaint = () => ranges.forEach((r) => { findMarks?.all.delete(r); findMarks?.current.delete(r); });
    // ponytail: searches what is rendered, like a browser: not collapsed unchanged lines or rows past "show more".
    const paint = (scroll: boolean) => {
      unpaint();
      ranges = findInDiff(el, find.query);
      setFindCount(ranges.length);
      const current = ranges[wrapIndex(find.index, ranges.length)];
      if (!findMarks || !current) return;
      ranges.forEach((r) => findMarks.all.add(r));
      findMarks.current.add(current);
      const at = current.getBoundingClientRect(), box = el.getBoundingClientRect();
      if (scroll && (at.top < box.top || at.bottom > box.bottom || at.left < box.left || at.right > box.right)) {
        current.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    };
    paint(true);
    const observer = new MutationObserver(() => paint(false)); // another file, a live refresh, more rows: keep the marks, don't jump
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); unpaint(); };
  }, [find]);
  const openFind = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return;
    e.preventDefault();
    const picked = window.getSelection()?.toString() ?? ''; // like a browser: the selected text is the query
    setFind((f) => (picked && !picked.includes('\n') ? { query: picked, index: 0 } : f ?? { query: '', index: 0 }));
    setTimeout(() => findInput.current?.select()); // once the bar is rendered
  };
  const stepFind = (by: number) => setFind((f) => f && { ...f, index: f.index + by });
  const closeFind = () => { setFind(null); scrollRef.current?.focus(); };

  useEffect(() => {
    let alive = true;
    fetchJson<Record<'git' | 'svn', boolean>>(`sessions/${sessionId}/vcs`)
      .then((v) => {
        vcsKinds.set(sessionId, v);
        if (alive) setVcs((prev) => (prev?.git === v.git && prev?.svn === v.svn ? prev : v)); // same answer: no re-list
      })
      .catch(() => { if (alive) setVcs((prev) => prev ?? { git: false, svn: false }); });
    return () => { alive = false; };
  }, [fetchJson, sessionId]);

  // Tells the server which mode this project is viewed in: git / svn projects skip the session-start snapshot.
  useEffect(() => {
    if (!vcs) return; // until then the source falls back to snapshot
    fetchJson(`sessions/${sessionId}/source`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source }),
    }).catch(() => {}); // best effort: worst case the next session takes a snapshot it didn't need
  }, [fetchJson, sessionId, source, vcs]);

  // Live refresh on file changes (host coalesces events at ~500ms). A list can take seconds (svn status
  // on a big working copy) while an open editor keeps writing files: changes seen during a load are
  // folded into one refresh after it, instead of restarting it each time (which never finishes).
  const loadingRef = useRef(false);
  const changedRef = useRef(false);
  useEffect(() => {
    props.sendWs({ type: 'git:watch', projectId });
    const off = props.onWsEvent((ev) => {
      if (ev.type !== 'git:changed' || ev.projectId !== projectId) return;
      if (loadingRef.current) changedRef.current = true;
      else refresh();
    });
    return () => { off(); props.sendWs({ type: 'git:unwatch', projectId }); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, refresh]);

  const shownKey = useRef<string | null>(null); // the list key on screen: restore from the cache only when it changes
  useEffect(() => {
    if (!vcs) return; // the source isn't settled until we know which working copies the folder is
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const key = `${sessionId}?${q}`;
    const show = (r: ChangesResponse) => {
      if (r.baseAt && r.captures) setPages({ baseAt: r.baseAt, captures: r.captures });
      setBaseLabel(r.base ?? null);
      setFiles(r.files);
      setTruncatedScan(r.truncated);
    };
    const firstOf = (r: ChangesResponse) => r.files.find((f) => f.section !== 'ignored' && f.section !== 'excluded')?.path ?? null;
    const cached = lists.get(key);
    if (cached && shownKey.current !== key) {
      show(cached);
      setSelected(cached.selected ?? firstOf(cached));
    }
    shownKey.current = key;
    loadingRef.current = true;
    setLoading(true);
    fetchJson<ChangesResponse>(`sessions/${sessionId}/changes${q ? `?${q}` : ''}`)
      .then((r) => {
        remember(lists, key, { ...r, selected: lists.get(key)?.selected }, 10);
        if (!alive) return;
        setError(null);
        show(r);
        setSelected((prev) => (prev && r.files.some((f) => f.path === prev) ? prev : firstOf(r)));
      })
      .catch((e: Error) => { if (alive) { setError(e.message); setFiles([]); } })
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        loadingRef.current = false;
        if (changedRef.current) {
          changedRef.current = false;
          again = setTimeout(refresh, LIVE_REFRESH_GAP_MS);
        }
      });
    return () => { alive = false; clearTimeout(again); };
  }, [fetchJson, sessionId, q, nonce, vcs, refresh]);

  const file = files.find((f) => f.path === selected);
  const skipFile = !file || file.section === 'ignored';

  // The cached list remembers the selection, so a reopen lands on the same file.
  useEffect(() => {
    const list = lists.get(`${sessionId}?${q}`);
    if (list && selected && list.files.some((f) => f.path === selected)) list.selected = selected;
  }, [sessionId, q, selected, files]);

  useEffect(() => {
    setFileError(null);
    if (!selected || skipFile) { setContents(null); return; }
    let alive = true;
    const key = `${sessionId}?${q}#${selected}`;
    const cached = loadedFiles.get(key);
    if (cached) setContents(cached); // shown at once, replaced below if the file changed
    const params = new URLSearchParams(q);
    params.set('path', selected);
    fetchJson<FileContents>(`sessions/${sessionId}/file?${params}`)
      .then((c) => {
        const same = cached && cached.status === c.status && cached.binary === c.binary && cached.tooLarge === c.tooLarge
          && cached.oldText === c.oldText && cached.newText === c.newText;
        remember(loadedFiles, key, same ? cached : c, 20);
        // Unchanged: keep the same object, so the diff isn't recomputed on every live refresh.
        if (alive) setContents(same ? cached : c);
      })
      .catch((e: Error) => { if (alive) { setContents(null); setFileError(e.message); } });
    return () => { alive = false; };
  }, [fetchJson, sessionId, selected, skipFile, q, nonce]);

  const loaded = contents?.path === selected ? contents : null;
  const diff = useMemo(() => (contents && !contents.binary && !contents.tooLarge ? diffText(contents.oldText, contents.newText) : null), [contents]);
  const counted = files.some((f) => f.additions !== undefined || f.deletions !== undefined);
  const totals = files.reduce((n, f) => [n[0] + (f.additions ?? 0), n[1] + (f.deletions ?? 0)], [0, 0]);

  const capture = async () => {
    setBusy(true);
    try {
      const p = await fetchJson<Pages>(`sessions/${sessionId}/capture`, { method: 'POST' });
      setPages(p);
      setFrom(p.captures.at(-1)?.id ?? 'base');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copyPatch = async () => {
    try {
      const { patch } = await fetchJson<{ patch: string }>(`sessions/${sessionId}/patch${q ? `?${q}` : ''}`);
      await navigator.clipboard.writeText(patch);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const exclude = async (patterns: string[]) => {
    try {
      await addIgnorePatterns(projectId, patterns);
      setNotice(T.excluded(patterns));
      refresh();
    } catch (e) {
      setNotice((e as Error).message);
    }
    setTimeout(() => setNotice(null), 4000);
  };

  // Shows the move at once: the re-list (svn status) can take seconds on a big working copy.
  const moveToChangelist = async (items: FileListItem[], changelist: string | null) => {
    try {
      await fetchJson(`sessions/${sessionId}/changelist`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: items.map((f) => f.path), changelist }),
      });
      const moved = new Set(items.map((f) => f.path));
      setFiles((list) => list.map((f) => (moved.has(f.path) ? { ...f, changelist: changelist ?? undefined } : f)));
    } catch (e) {
      setNotice((e as Error).message);
      setTimeout(() => setNotice(null), 4000);
    }
    refresh();
  };

  // Snapshot mode hides any path; git / svn modes hide only unversioned files (versioned changes stay listed).
  // Snapshot mode hides what matches; git / svn modes hide unversioned files and set versioned changes apart ("excluded").
  const menuOf = (t: FileListTarget): { items: MenuItem[] } | null => {
    if (t.group === 'ignored' || t.group === 'excluded') return null; // already out of the way
    const on = (patterns: string[]) => () => void exclude(patterns);
    if (t.kind === 'dir') return { items: [{ label: T.excludeFolder([t.path]), onSelect: on([`/${literal(t.path)}/`]) }] };
    const paths = (t.items ?? []).filter((f) => f.section !== 'ignored' && f.section !== 'excluded').map((f) => f.path);
    if (!paths.length) return null;
    const unique = (list: string[]) => [...new Set(list.filter(Boolean))];
    const dirs = unique(paths.map((p) => p.slice(0, Math.max(0, p.lastIndexOf('/')))));
    const exts = unique(paths.map((p) => { const name = p.slice(p.lastIndexOf('/') + 1); const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot + 1) : ''; }));
    const items: MenuItem[] = [{ label: T.excludeFile(paths.length), onSelect: on(paths.map((p) => `/${literal(p)}`)) }];
    if (dirs.length) items.push({ label: T.excludeFolder(dirs), onSelect: on(dirs.map((d) => `/${literal(d)}/`)) });
    if (exts.length) items.push({ label: T.excludeExt(exts), onSelect: on(exts.map((e) => `*.${literal(e)}`)) });
    return { items };
  };
  const openMenu = menu && menuOf(menu.target);

  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const note = (text: string) => <div className="sdx-note">{text}</div>;

  let view: React.ReactNode;
  if (error) view = note(error);
  else if (!file) view = note(loading ? T.loading : T.noChanges);
  else if (file.section === 'ignored') view = note(T.ignoredFile);
  else if (fileError) view = note(fileError);
  else if (file.binary || loaded?.binary) view = note(T.binary);
  else if (file.tooLarge || loaded?.tooLarge) view = note(T.tooLarge);
  else if (!diff || !loaded) view = note(T.loading);
  else view = <DiffView diff={diff} oldText={loaded.oldText} mode={mode} wrap={wrap} labels={viewLabels[lang]}
    splitWidth={splitWidth} onSplitWidthChange={setSplitWidth} />;

  return (
    <div ref={rootRef} className="sd-root sdx" data-term-container style={{ zoom }} onKeyDown={openFind}>
      <div className="sdx-bar">
        <span className="sdx-title">{T.title}</span>
        <span className="sdx-meta">
          {T.files(files.length)}
          {counted && <>{' '}
            <span style={{ color: 'var(--sd-add-text)' }}>+{totals[0]}</span>{' '}
            <span style={{ color: 'var(--sd-del-text)' }}>−{totals[1]}</span>
          </>}
          {copied && ` · ${T.copied}`}
          {notice && ` · ${notice}`}
        </span>
        <span className="sdx-spacer" />
        {source === 'snapshot' && <>
          <IconButton d={ICON.camera} label={T.capture} onClick={capture} disabled={busy} />
          <IconButton d={ICON.copy} label={T.copyPatch} onClick={copyPatch} disabled={!files.length} />
        </>}
        <IconButton d={ICON.refresh} label={T.refresh} onClick={refresh} spin={loading} />
        <IconButton d={ICON.close} label={T.close} onClick={props.onClose} />
      </div>
      <div className="sdx-modes">
        <div className="sd-segmented" role="group">
          {SOURCES.map((s) => {
            const available = s === 'snapshot' || !!vcs?.[s];
            return (
              <button key={s} type="button" className="sd-button" aria-pressed={source === s} disabled={!available}
                title={available ? undefined : T.notWorkingCopy} onClick={() => updatePrefs({ source: s })}>{T.source[s]}</button>
            );
          })}
        </div>
        {source !== 'snapshot' && <>
          <BaseInput key={source} value={prefs[source]} placeholder={source === 'git' ? 'HEAD' : 'BASE'} label={T.base}
            onCommit={(v) => { if (v !== prefs[source]) updatePrefs(source === 'git' ? { git: v } : { svn: v }); }} />
          {baseLabel && <span className="sdx-meta">{baseLabel}</span>}
        </>}
        <span className="sdx-spacer" />
        <IconButton d={ICON.tree} label={T.tree} pressed={prefs.tree} onClick={() => updatePrefs({ tree: !prefs.tree })} />
        <IconButton d={ICON.eye} label={T.showIgnored} pressed={source !== 'snapshot' && prefs.ignored} disabled={source === 'snapshot'}
          onClick={() => updatePrefs({ ignored: !prefs.ignored })} />
      </div>
      {source === 'snapshot' && pages && pages.captures.length > 0 && (
        <div className="sdx-chips">
          <button type="button" className="sdx-chip" aria-pressed={from === 'base'} onClick={() => setFrom('base')}>{T.fromStart}</button>
          {pages.captures.map((c) => (
            <button key={c.id} type="button" className="sdx-chip" aria-pressed={from === c.id} onClick={() => setFrom(c.id)}>
              #{c.seq} {time(c.at)}
            </button>
          ))}
        </div>
      )}
      {truncatedScan && <div className="sdx-warn">{T.truncatedScan}</div>}
      <div className="sdx-body" data-wide={wide ? 'true' : 'false'}>
        {files.length > 0 && (
          <div ref={listRef} className="sdx-list" style={wide ? { width: listWidth } : undefined}>
            <FileList files={files} selected={selected} onSelect={setSelected} tree={prefs.tree} labels={viewLabels[lang]}
              onContextMenu={(e, target) => setMenu({ x: e.clientX, y: e.clientY, target })}
              onChangelistMove={source === 'svn' ? moveToChangelist : undefined} />
          </div>
        )}
        {files.length > 0 && wide && (
          // Layout px and screen px differ under CSS zoom: the pointer's movement is scaled by their ratio.
          <div className="sdx-sash" role="separator" aria-orientation="vertical"
            onPointerDown={(e) => {
              const list = listRef.current!;
              const max = list.parentElement!.offsetWidth - 200; // as the CSS max-width
              listDrag.current = { x: e.clientX, width: Math.min(listWidth, max), max, scale: list.offsetWidth / list.getBoundingClientRect().width };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = listDrag.current;
              if (d && e.currentTarget.hasPointerCapture(e.pointerId)) {
                setListWidth(Math.round(Math.max(120, Math.min(d.max, d.width + (e.clientX - d.x) * d.scale))));
              }
            }}
            onDoubleClick={() => setListWidth(LIST_WIDTH)} />
        )}
        {menu && openMenu && <ContextMenu x={menu.x} y={menu.y} items={openMenu.items} onClose={closeMenu} />}
        <div className="sdx-main">
          {file && (
            <div className="sdx-bar">
              <span className="sdx-path" title={selected ?? undefined}>{selected}</span>
              <div className="sd-segmented">
                <button type="button" className="sd-button" aria-pressed={mode === 'split'} onClick={() => setUserMode('split')}>{T.split}</button>
                <button type="button" className="sd-button" aria-pressed={mode === 'unified'} onClick={() => setUserMode('unified')}>{T.unified}</button>
              </div>
              <button type="button" className="sd-button" aria-pressed={wrap} onClick={() => setWrap((w) => !w)}>{T.wrap}</button>
            </div>
          )}
          {find && (
            <div className="sdx-bar">
              <input ref={findInput} className="sdx-input" style={{ width: 180 }} value={find.query} placeholder={T.find} aria-label={T.find}
                spellCheck={false} onChange={(e) => setFind({ query: e.target.value, index: 0 })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') stepFind(e.shiftKey ? -1 : 1);
                  else if (e.key === 'Escape') closeFind();
                }} />
              <span className="sdx-meta">{find.query && (findCount ? `${wrapIndex(find.index, findCount) + 1}/${findCount}` : '0/0')}</span>
              <span className="sdx-spacer" />
              <button type="button" className="sd-button" title={T.findPrevious} aria-label={T.findPrevious} onClick={() => stepFind(-1)}>↑</button>
              <button type="button" className="sd-button" title={T.findNext} aria-label={T.findNext} onClick={() => stepFind(1)}>↓</button>
              <IconButton d={ICON.close} label={T.close} onClick={closeFind} />
            </div>
          )}
          {/* Focusable, so Ctrl+F reaches the panel after a click in the diff. */}
          <div ref={scrollRef} className="sdx-scroll" tabIndex={-1}>{view}</div>
        </div>
      </div>
    </div>
  );
}

export function activate() {
  injectCss();
  return { sessionPanel: SnapDiffPanel };
}
