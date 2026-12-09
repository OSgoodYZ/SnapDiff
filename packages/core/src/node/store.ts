import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import type { SnapshotManifest, SnapshotSummary } from '../types.js';
import { normalizeRoot, scanWorkingTree, type ScanOptions, type ScanResult, type StatCache } from './scan.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export interface Store {
  dir: string;
  /** Scan `root` and keep the content of every stored file. */
  snapshot(root: string, opts?: ScanOptions & { label?: string }): Promise<SnapshotManifest>;
  /** Scan `root` without keeping content — the "now" side of a diff. */
  scan(root: string, opts?: ScanOptions): Promise<ScanResult>;
  getSnapshot(id: string): Promise<SnapshotManifest | null>;
  listSnapshots(root?: string): Promise<SnapshotSummary[]>;
  readBlob(hash: string): Promise<Buffer | null>;
  deleteSnapshot(id: string): Promise<void>;
  /** Delete blobs no snapshot references. */
  gc(): Promise<{ removedBlobs: number }>;
}

const ID_RE = /^[0-9a-z]+-[0-9a-f]{8}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fsp.writeFile(tmp, data);
  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

export function openStore(dir: string): Store {
  const blobPath = (hash: string) => path.join(dir, 'blobs', hash.slice(0, 2), hash.slice(2));
  const snapPath = (id: string) => path.join(dir, 'snapshots', `${id}.json`);
  const cachePath = (root: string) =>
    path.join(dir, 'index', `${crypto.createHash('sha1').update(root).digest('hex')}.json`);

  // ponytail: one in-process queue per store so gc can't delete a blob a running
  // snapshot just wrote but hasn't referenced yet. Not safe across processes —
  // add a lock file if two processes ever share a store.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }

  async function loadCache(root: string): Promise<StatCache | undefined> {
    try { return JSON.parse(await fsp.readFile(cachePath(root), 'utf8')); } catch { return undefined; }
  }

  /** Hashes of the blobs on disk: a readdir per prefix folder, not a stat per file (50,000 sync stats blocked ~9 s). */
  async function storedBlobs(): Promise<Set<string>> {
    const blobsDir = path.join(dir, 'blobs');
    let prefixes: string[];
    try { prefixes = await fsp.readdir(blobsDir); } catch { return new Set(); }
    const lists = await Promise.all(prefixes.map(async (p) => (await fsp.readdir(path.join(blobsDir, p)).catch(() => [])).map((rest) => p + rest)));
    return new Set(lists.flat());
  }

  async function scanAndCache(root: string, opts: ScanOptions, keep: boolean): Promise<ScanResult> {
    const absRoot = normalizeRoot(root);
    const stored = keep ? await storedBlobs() : null;
    const cache = await loadCache(absRoot);
    const result = await scanWorkingTree(absRoot, opts, {
      cache,
      wantContent: stored ? (hash) => !stored.has(hash) : undefined,
      onContent: stored
        ? async (hash, content) => {
          if (stored.has(hash)) return;
          stored.add(hash);
          await writeAtomic(blobPath(hash), await gzip(content));
        }
        : undefined,
    });
    // Nothing re-hashed and no file gone: the cache is the same (megabytes for a big tree), so don't rewrite it.
    const unchanged = cache && result.hashed === 0 && Object.keys(result.cache).length === Object.keys(cache).length;
    if (!unchanged) await writeAtomic(cachePath(absRoot), JSON.stringify(result.cache));
    return result;
  }

  async function readManifest(file: string): Promise<SnapshotManifest | null> {
    try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
  }

  async function allManifests(): Promise<SnapshotManifest[]> {
    let names: string[];
    try { names = await fsp.readdir(path.join(dir, 'snapshots')); } catch { return []; }
    const out: SnapshotManifest[] = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      const m = await readManifest(path.join(dir, 'snapshots', n));
      if (m) out.push(m);
    }
    return out;
  }

  return {
    dir,

    snapshot: (root, opts = {}) => serial(async () => {
      const { label, ...scanOpts } = opts;
      const r = await scanAndCache(root, scanOpts, true);
      const manifest: SnapshotManifest = {
        id: `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
        root: r.root,
        ...(label ? { label } : {}),
        createdAt: new Date().toISOString(),
        files: r.files,
        skipped: r.skipped,
        truncated: r.truncated,
      };
      await writeAtomic(snapPath(manifest.id), JSON.stringify(manifest));
      return manifest;
    }),

    scan: (root, opts = {}) => serial(() => scanAndCache(root, opts, false)),

    async getSnapshot(id) {
      if (!ID_RE.test(id)) return null;
      return readManifest(snapPath(id));
    },

    // ponytail: reads every manifest per call — fine for tens of snapshots; keep a
    // summary index file if listings get slow.
    async listSnapshots(root) {
      const want = root ? normalizeRoot(root) : undefined;
      return (await allManifests())
        .filter((m) => !want || m.root === want)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
        .map((m) => ({ id: m.id, root: m.root, ...(m.label ? { label: m.label } : {}), createdAt: m.createdAt, fileCount: Object.keys(m.files).length }));
    },

    async readBlob(hash) {
      if (!HASH_RE.test(hash)) return null;
      try { return await gunzip(await fsp.readFile(blobPath(hash))); } catch { return null; }
    },

    deleteSnapshot: (id) => serial(async () => {
      if (!ID_RE.test(id)) return;
      await fsp.rm(snapPath(id), { force: true });
    }),

    gc: () => serial(async () => {
      const referenced = new Set<string>();
      for (const m of await allManifests()) for (const f of Object.values(m.files)) referenced.add(f.hash);
      let removedBlobs = 0;
      for (const name of await storedBlobs()) {
        if (referenced.has(name)) continue;
        await fsp.rm(path.join(dir, 'blobs', name.slice(0, 2), name.slice(2)), { force: true });
        removedBlobs++;
      }
      return { removedBlobs };
    }),
  };
}
