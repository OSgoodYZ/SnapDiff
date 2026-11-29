// SnapDiff's session panel inside CLITrigger (bundled to client.js).
// `react` resolves to the host's React through src/shims (see vite.client.config.ts).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { diffText, type ChangedFile } from '@snapdiff/core';
import { DiffView, FileList, type FileListItem, type Labels, type ViewMode } from '@snapdiff/react';
import baseCss from '@snapdiff/react/styles.css?inline';
import type { SessionPanelProps } from './host-types.js';

interface Capture { seq: number; id: string; at: string }
interface Pages { baseAt: string; captures: Capture[] }
interface ChangesResponse extends Pages { files: Array<ChangedFile & { additions?: number; deletions?: number }>; truncated: boolean }
interface FileContents { path: string; status: string; binary: boolean; tooLarge: boolean; oldText: string; newText: string }

/** Below this panel width the file list stacks on top and the view defaults to unified. */
const WIDE_PX = 900;

const TEXT = {
  en: {
    title: 'Diff', files: (n: number) => `${n} files`, fromStart: 'Since start', capture: 'Capture now', copyPatch: 'Copy patch',
    copied: 'Patch copied', refresh: 'Refresh', close: 'Close', split: 'Split', unified: 'Unified', wrap: 'Wrap',
    loading: 'Loading…', noChanges: 'No changes since this point', truncatedScan: 'Folder has too many files; some are not compared.',
    binary: 'Binary file — not shown', tooLarge: 'File too large to diff',
  },
  ko: {
    title: 'Diff', files: (n: number) => `${n}개 파일`, fromStart: '시작부터', capture: '지금 상태 캡처', copyPatch: '패치 복사',
    copied: '패치를 복사했습니다', refresh: '새로고침', close: '닫기', split: '분할', unified: '통합', wrap: '줄바꿈',
    loading: '불러오는 중…', noChanges: '이 시점 이후 바뀐 파일이 없습니다', truncatedScan: '파일이 너무 많아 일부는 비교하지 않았습니다.',
    binary: '바이너리 파일 — 표시하지 않음', tooLarge: '파일이 너무 커서 비교하지 않음',
  },
};

const viewLabels: Record<'en' | 'ko', Partial<Labels>> = {
  en: {},
  ko: {
    split: '분할', unified: '통합', wrap: '줄바꿈', noChanges: '변경 없음', eolOnly: '줄 끝 문자만 바뀜',
    truncated: '변경이 너무 많아 숨겼습니다.', showAnyway: '그래도 보기', noFiles: '바뀐 파일 없음',
    expandDown: '아래로 펼치기', expandUp: '위로 펼치기', expandAll: (n) => `${n}줄 모두 펼치기`,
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
.sdx-body[data-wide="true"] .sdx-list { width: 240px; border-right: 1px solid var(--color-border); }
.sdx-body[data-wide="false"] .sdx-list { max-height: 30%; border-bottom: 1px solid var(--color-border); }
.sdx-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--color-bg-card); }
.sdx-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; }
.sdx-scroll { flex: 1; overflow: auto; }
.sdx-note { padding: 20px; text-align: center; color: var(--color-text-muted); }
.sdx-warn { padding: 4px 10px; font-size: 11px; color: var(--sd-mod-text); border-bottom: 1px solid var(--color-border); }
.sdx .sd-file { font-size: 12px; padding: 3px 10px; }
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
};

function IconButton({ d, label, onClick, disabled, spin }: { d: string; label: string; onClick: () => void; disabled?: boolean; spin?: boolean }) {
  return (
    <button type="button" className="sdx-icon" title={label} aria-label={label} onClick={onClick} disabled={disabled}>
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [userMode, setUserMode] = useState<ViewMode | null>(null);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);

  const configured = props.settings.defaultMode;
  const mode: ViewMode = userMode ?? (configured === 'split' || configured === 'unified' ? configured : wide ? 'split' : 'unified');
  const q = from === 'base' ? '' : `from=${encodeURIComponent(from)}`;
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  // Live refresh on file changes (host coalesces events at ~500ms).
  useEffect(() => {
    props.sendWs({ type: 'git:watch', projectId });
    const off = props.onWsEvent((ev) => { if (ev.type === 'git:changed' && ev.projectId === projectId) refresh(); });
    return () => { off(); props.sendWs({ type: 'git:unwatch', projectId }); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, refresh]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchJson<ChangesResponse>(`sessions/${sessionId}/changes${q ? `?${q}` : ''}`)
      .then((r) => {
        if (!alive) return;
        setError(null);
        setPages({ baseAt: r.baseAt, captures: r.captures });
        setFiles(r.files);
        setTruncatedScan(r.truncated);
        setSelected((prev) => (prev && r.files.some((f) => f.path === prev) ? prev : r.files[0]?.path ?? null));
      })
      .catch((e: Error) => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [fetchJson, sessionId, q, nonce]);

  useEffect(() => {
    if (!selected) { setContents(null); return; }
    let alive = true;
    const params = new URLSearchParams({ path: selected, ...(from === 'base' ? {} : { from }) });
    fetchJson<FileContents>(`sessions/${sessionId}/file?${params}`)
      .then((c) => { if (alive) setContents(c); })
      .catch(() => { if (alive) setContents(null); });
    return () => { alive = false; };
  }, [fetchJson, sessionId, selected, from, nonce]);

  const diff = useMemo(() => (contents && !contents.binary && !contents.tooLarge ? diffText(contents.oldText, contents.newText) : null), [contents]);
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

  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const file = files.find((f) => f.path === selected);

  let view: React.ReactNode;
  if (error) view = <div className="sdx-note">{error}</div>;
  else if (!file) view = <div className="sdx-note">{loading ? T.loading : T.noChanges}</div>;
  else if (file.binary) view = <div className="sdx-note">{T.binary}</div>;
  else if (file.tooLarge) view = <div className="sdx-note">{T.tooLarge}</div>;
  else if (!diff || contents?.path !== selected) view = <div className="sdx-note">{T.loading}</div>;
  else view = <DiffView diff={diff} oldText={contents.oldText} mode={mode} wrap={wrap} labels={viewLabels[lang]} />;

  return (
    <div ref={rootRef} className="sd-root sdx">
      <div className="sdx-bar">
        <span className="sdx-title">{T.title}</span>
        <span className="sdx-meta">
          {T.files(files.length)}{' '}
          <span style={{ color: 'var(--sd-add-text)' }}>+{totals[0]}</span>{' '}
          <span style={{ color: 'var(--sd-del-text)' }}>−{totals[1]}</span>
          {copied && ` · ${T.copied}`}
        </span>
        <span className="sdx-spacer" />
        <IconButton d={ICON.camera} label={T.capture} onClick={capture} disabled={busy} />
        <IconButton d={ICON.copy} label={T.copyPatch} onClick={copyPatch} disabled={!files.length} />
        <IconButton d={ICON.refresh} label={T.refresh} onClick={refresh} spin={loading} />
        <IconButton d={ICON.close} label={T.close} onClick={props.onClose} />
      </div>
      {pages && pages.captures.length > 0 && (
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
          <div className="sdx-list">
            <FileList files={files} selected={selected} onSelect={setSelected} labels={viewLabels[lang]} />
          </div>
        )}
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
          <div className="sdx-scroll">{view}</div>
        </div>
      </div>
    </div>
  );
}

export function activate() {
  injectCss();
  return { sessionPanel: SnapDiffPanel };
}
