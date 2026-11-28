// Mockup: SnapDiff as the Diff panel inside a CLITrigger session window.
// Colors are CLITrigger's light-theme tokens (index.css) and terminal palette (terminal-theme.ts).
// ?wide=1 shows the panel dragged wide (split view); default is the docked width (unified).
import { useMemo, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { compareManifests, diffText, type FileEntry } from '@snapdiff/core';
import { DiffView, FileList, type FileListItem, type Labels } from '@snapdiff/react';
import '@snapdiff/react/styles.css';

const load = (glob: Record<string, string>, prefix: string) =>
  Object.fromEntries(Object.entries(glob).map(([k, v]) => [k.slice(k.indexOf(prefix) + prefix.length), v]));
const before = load(import.meta.glob('../samples/before/**/*', { query: '?raw', import: 'default', eager: true }), 'before/');
const after = load(import.meta.glob('../samples/after/**/*', { query: '?raw', import: 'default', eager: true }), 'after/');
const manifest = (t: Record<string, string>) => ({
  files: Object.fromEntries(Object.entries(t).map(([p, v]): [string, FileEntry] => [p, { hash: v, size: v.length, mtimeMs: 0, binary: false, stored: true }])),
});

const wide = new URLSearchParams(location.search).has('wide');

const C = {
  bgPrimary: '#F5F5F7', bgSecondary: '#EDEDF0', bgTertiary: '#E2E2E8', card: '#FFFFFF', hover: '#E5E5EB',
  text: '#1D1D1F', text2: '#55585F', muted: '#6C717A', faint: '#8D929B', border: '#D0D2D7', accent: '#0071E3',
  termTitle: '#2d2d2d', termTitleText: '#999', termBg: '#0c0c0c', termText: '#cccccc', termDim: '#666666',
  termGreen: '#16c60c', termInfo: '#569cd6', termCyan: '#61d6d6', separator: '#333',
};

// SnapDiff variables mapped onto CLITrigger tokens.
const themeVars = {
  '--sd-bg': C.card, '--sd-text': C.text, '--sd-muted': C.muted, '--sd-border': C.border,
  '--sd-gutter': C.bgPrimary, '--sd-empty': C.bgPrimary, '--sd-hunk-bg': '#E8F1FC', '--sd-hunk-text': C.text2,
  '--sd-accent': C.accent, '--sd-selected': '#E8F1FC', '--sd-button-bg': C.bgPrimary, '--sd-button-hover': C.hover,
  '--sd-ui-font': '-apple-system, "Segoe UI", "Malgun Gothic", sans-serif', '--sd-font-size': '11.5px',
} as CSSProperties;

const ko: Partial<Labels> = {
  split: '분할', unified: '통합', wrap: '줄바꿈', noChanges: '변경 없음', noFiles: '바뀐 파일 없음',
  expandDown: '아래로 펼치기', expandUp: '위로 펼치기', expandAll: (n) => `${n}줄 모두 펼치기`,
};

function Icon({ d, title }: { d: string; title: string }) {
  return (
    <button title={title} style={{ border: 0, background: 'transparent', padding: 4, borderRadius: 6, color: C.muted, cursor: 'pointer', display: 'flex' }}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
    </button>
  );
}

const ICONS = {
  camera: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  refresh: 'M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5',
  maximize: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  close: 'M18 6 6 18M6 6l12 12',
};

function Chip({ label, active }: { label: string; active?: boolean }) {
  return (
    <span style={{
      padding: '2px 8px', borderRadius: 6, fontSize: 11, whiteSpace: 'nowrap',
      background: active ? C.text2 : C.bgTertiary, color: active ? '#fff' : C.text2,
    }}>{label}</span>
  );
}

function Terminal() {
  const L = (color: string, text: string) => <div style={{ color }}>{text}</div>;
  return (
    <div style={{ flex: 1, minWidth: 0, background: C.termBg, fontFamily: 'Consolas, monospace', fontSize: 12, lineHeight: '18px', padding: '8px 10px', color: C.termText, overflow: 'hidden' }}>
      {L(C.termCyan, '╭──────────────────────────────────────────╮')}
      {L(C.termCyan, '│ ✻ Claude Code                             │')}
      {L(C.termCyan, '╰──────────────────────────────────────────╯')}
      <br />
      {L(C.termText, '> ItemList에 로딩 상태 추가하고, 검색은 대소문자 무시하게 해줘.')}
      {L(C.termText, '  config 타임아웃도 5초로 늘리고.')}
      <br />
      {L(C.termGreen, '● Read(src/ItemList.tsx)')}
      {L(C.termGreen, '● Update(src/ItemList.tsx)')}
      {L(C.termDim, '  ⎿ Updated src/ItemList.tsx with 13 additions and 10 removals')}
      {L(C.termGreen, '● Update(src/config.ts)')}
      {L(C.termDim, '  ⎿ Updated src/config.ts with 3 additions and 2 removals')}
      {L(C.termGreen, '● Write(docs/README.md)')}
      {L(C.termGreen, '● Bash(rm docs/old-notes.md)')}
      <br />
      {L(C.termText, '● 변경을 마쳤습니다. 로딩 표시를 추가하고 검색을 대소문자')}
      {L(C.termText, '  무시로 바꿨습니다. 타임아웃은 5000ms로 늘렸습니다.')}
      <br />
      {L(C.termInfo, '> █')}
    </div>
  );
}

function DiffPanel() {
  const files = useMemo<FileListItem[]>(() => compareManifests(manifest(before), manifest(after)).map((f) => {
    const d = diffText(before[f.path] ?? '', after[f.path] ?? '');
    return { ...f, additions: d.additions, deletions: d.deletions };
  }), []);
  const [selected, setSelected] = useState<string | null>('src/ItemList.tsx');
  const oldText = selected ? before[selected] ?? '' : '';
  const diff = useMemo(() => (selected ? diffText(oldText, after[selected] ?? '') : null), [selected, oldText]);
  const mode = wide ? 'split' : 'unified';
  const total = files.reduce((n, f) => [n[0] + (f.additions ?? 0), n[1] + (f.deletions ?? 0)], [0, 0]);

  return (
    <div className="sd-root" data-theme="light" style={{ ...themeVars, height: '100%', display: 'flex', flexDirection: 'column', background: C.bgSecondary, fontFamily: 'var(--sd-ui-font)' }}>
      {/* Header — same slots as today's SessionDiffPanel, plus maximize / copy-patch */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderBottom: `1px solid ${C.border}` }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: C.text2 }}>Diff</span>
        <span style={{ fontSize: 11, color: C.muted }}>{files.length}개 파일 <span style={{ color: '#1a7f37' }}>+{total[0]}</span> <span style={{ color: '#d1242f' }}>−{total[1]}</span></span>
        <span style={{ flex: 1 }} />
        <Icon d={ICONS.camera} title="지금 상태 캡처" />
        <Icon d={ICONS.copy} title="패치 복사" />
        <Icon d={ICONS.refresh} title="새로고침" />
        <Icon d={ICONS.maximize} title="크게 보기" />
        <Icon d={ICONS.close} title="닫기" />
      </div>
      {/* Capture pages */}
      <div style={{ display: 'flex', gap: 4, padding: '6px 10px', borderBottom: `1px solid ${C.border}`, overflow: 'hidden' }}>
        <Chip label="시작부터" active />
        <Chip label="#1 14:32" />
        <Chip label="#2 14:41" />
      </div>
      {/* Narrow: file list stacked above the diff. Wide: file list on the left. */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: wide ? 'row' : 'column' }}>
        <div style={{
          ...(wide ? { width: 240, borderRight: `1px solid ${C.border}` } : { maxHeight: 118, borderBottom: `1px solid ${C.border}` }),
          overflow: 'auto', background: C.card, flexShrink: 0,
        }}>
          <FileList files={files} selected={selected} onSelect={setSelected} labels={ko} />
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: C.card }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderBottom: `1px solid ${C.border}` }}>
            <span style={{ flex: 1, fontFamily: 'Consolas, monospace', fontSize: 11.5, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selected}</span>
            <div className="sd-segmented">
              <button className="sd-button" aria-pressed={mode === 'split'}>분할</button>
              <button className="sd-button" aria-pressed={mode === 'unified'}>통합</button>
            </div>
            <button className="sd-button" aria-pressed>줄바꿈</button>
          </div>
          <div style={{ flex: 1, overflow: 'auto' }}>
            {diff && <DiffView diff={diff} oldText={oldText} mode={mode} labels={ko} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function SessionWindow() {
  return (
    <div style={{ height: '100vh', background: C.bgPrimary, padding: 16, boxSizing: 'border-box' }}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', borderRadius: 10, overflow: 'hidden', boxShadow: '0 8px 30px rgba(0,0,0,.18)', border: `1px solid ${C.border}` }}>
        <div style={{ background: C.termTitle, color: C.termTitleText, fontSize: 12, padding: '6px 12px', display: 'flex', gap: 8, alignItems: 'center', fontFamily: '-apple-system, "Segoe UI", "Malgun Gothic", sans-serif' }}>
          <span style={{ width: 8, height: 8, borderRadius: 4, background: C.termGreen }} />
          <span style={{ color: '#ddd' }}>세션 · ItemList 리팩터</span>
          <span>· my-project (git 아님)</span>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <Terminal />
          <div style={{ width: 5, background: C.separator, cursor: 'col-resize' }} />
          <div style={{ width: wide ? '68%' : 560, flexShrink: 0 }}><DiffPanel /></div>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<SessionWindow />);
