import type { ChangedFile, FileEntry, SnapshotManifest } from './types.js';

type Files = SnapshotManifest['files'];

/** Files whose content hash differs between two manifests, sorted by path. */
export function compareManifests(from: { files: Files }, to: { files: Files }): ChangedFile[] {
  const out: ChangedFile[] = [];
  const entry = (path: string, status: ChangedFile['status'], a?: FileEntry, b?: FileEntry): ChangedFile => ({
    path,
    status,
    binary: !!(a?.binary || b?.binary),
    tooLarge: (!!a && !a.stored) || (!!b && !b.stored),
  });
  for (const [path, a] of Object.entries(from.files)) {
    const b = to.files[path];
    if (!b) out.push(entry(path, 'D', a));
    else if (a.hash !== b.hash) out.push(entry(path, 'M', a, b));
  }
  for (const [path, b] of Object.entries(to.files)) {
    if (!from.files[path]) out.push(entry(path, 'A', undefined, b));
  }
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}
