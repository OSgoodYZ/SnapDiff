// Compares samples/before with samples/after in the browser — same flow a host
// app runs with real snapshots, minus the Node-only store.
import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { compareManifests, diffText, type FileEntry } from '@snapdiff/core';
import { DiffWorkspace, type FileListItem } from '@snapdiff/react';
import '@snapdiff/react/styles.css';

const load = (glob: Record<string, string>, prefix: string) =>
  Object.fromEntries(Object.entries(glob).map(([k, v]) => [k.slice(k.indexOf(prefix) + prefix.length), v]));

const before = load(import.meta.glob('../samples/before/**/*', { query: '?raw', import: 'default', eager: true }), 'before/');
const after = load(import.meta.glob('../samples/after/**/*', { query: '?raw', import: 'default', eager: true }), 'after/');

// Content identity stands in for the store's sha256.
const manifest = (texts: Record<string, string>) => ({
  files: Object.fromEntries(
    Object.entries(texts).map(([p, t]): [string, FileEntry] => [p, { hash: t, size: t.length, mtimeMs: 0, binary: false, stored: true }]),
  ),
});

const params = new URLSearchParams(location.search);

function App() {
  const files = useMemo<FileListItem[]>(
    () =>
      compareManifests(manifest(before), manifest(after)).map((f) => {
        const d = diffText(before[f.path] ?? '', after[f.path] ?? '');
        return { ...f, additions: d.additions, deletions: d.deletions };
      }),
    [],
  );
  const [selected, setSelected] = useState<string | null>(params.get('file') ?? files[0]?.path ?? null);
  const oldText = selected ? before[selected] ?? '' : '';
  const diff = useMemo(() => (selected ? diffText(oldText, after[selected] ?? '') : null), [selected, oldText]);
  const theme = (params.get('theme') as 'light' | 'dark' | null) ?? 'auto';

  return (
    <div style={{ height: '100vh' }}>
      <DiffWorkspace
        files={files}
        selected={selected}
        onSelect={setSelected}
        diff={diff}
        oldText={oldText}
        theme={theme}
        defaultMode={params.get('mode') === 'unified' ? 'unified' : 'split'}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
