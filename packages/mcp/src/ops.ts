// Operations shared by the MCP server and the CLI: snapshot a folder, list and
// delete snapshots, and diff a snapshot against "now" or another snapshot.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compareManifests, diffText, toUnifiedPatch, type ChangedFile, type SnapshotManifest } from '@snapdiff/core';
import { normalizeRoot, openStore, type Store } from '@snapdiff/core/node';

/** Errors caused by the caller's input; shown as-is, never with a stack. */
export class UserError extends Error {}

/** Above this many changed files, +/- counts are skipped (each needs a read + diff). */
const MAX_COUNTED_FILES = 300;

/** Snapshots live outside the target folder so it is never modified. */
export function snapdiffHome(): string {
  return process.env.SNAPDIFF_HOME || path.join(os.homedir(), '.snapdiff');
}

export function resolveDir(dir: string): string {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new UserError('dir must be an absolute path');
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new UserError(`not a folder: ${abs}`);
  return abs;
}

function storeFor(abs: string): Store {
  const key = crypto.createHash('sha1').update(normalizeRoot(abs)).digest('hex').slice(0, 16);
  return openStore(path.join(snapdiffHome(), 'stores', key));
}

export interface SnapshotInfo { id: string; label?: string; createdAt: string; fileCount: number }

export async function createSnapshot(dir: string, label?: string): Promise<SnapshotInfo & { skipped: number; truncated: boolean }> {
  const abs = resolveDir(dir);
  const m = await storeFor(abs).snapshot(abs, label ? { label } : {});
  return { id: m.id, ...(m.label ? { label: m.label } : {}), createdAt: m.createdAt, fileCount: Object.keys(m.files).length, skipped: m.skipped.length, truncated: m.truncated };
}

export async function listSnapshots(dir: string): Promise<SnapshotInfo[]> {
  const abs = resolveDir(dir);
  return (await storeFor(abs).listSnapshots(abs)).map(({ id, label, createdAt, fileCount }) => ({ id, ...(label ? { label } : {}), createdAt, fileCount }));
}

export async function deleteSnapshot(dir: string, id: string): Promise<{ deleted: boolean }> {
  const abs = resolveDir(dir);
  const store = storeFor(abs);
  const m = await store.getSnapshot(id);
  if (!m || m.root !== normalizeRoot(abs)) return { deleted: false };
  await store.deleteSnapshot(id);
  await store.gc();
  return { deleted: true };
}

/** One side of a comparison: a stored snapshot of this folder, or the folder as it is now. */
interface Side {
  label: string;
  manifest: Pick<SnapshotManifest, 'files'>;
  read(rel: string): Promise<Buffer | null>;
}

async function resolveSide(store: Store, abs: string, ref: string | undefined, fallback: 'latest' | 'now'): Promise<Side> {
  const want = ref ?? fallback;
  if (want === 'now') {
    const scan = await store.scan(abs);
    return {
      label: 'now',
      manifest: scan,
      read: async (rel) => { try { return await fsp.readFile(path.join(abs, rel)); } catch { return null; } },
    };
  }
  let m: SnapshotManifest | null;
  if (want === 'latest') {
    const latest = (await store.listSnapshots(abs)).at(-1);
    if (!latest) throw new UserError('no snapshots of this folder yet — take one first (snapshot_create / `snapdiff snap`)');
    m = await store.getSnapshot(latest.id);
  } else {
    m = await store.getSnapshot(want);
  }
  // A snapshot of a different folder would compare unrelated trees.
  if (!m || m.root !== normalizeRoot(abs)) throw new UserError(`unknown snapshot for this folder: ${want}`);
  const snap = m;
  return {
    label: snap.id,
    manifest: snap,
    read: async (rel) => {
      const e = snap.files[rel];
      return e && e.stored ? store.readBlob(e.hash) : null;
    },
  };
}

export interface Comparison { from: string; to: string; files: Array<ChangedFile & { additions?: number; deletions?: number }> }

async function sides(dir: string, from?: string, to?: string) {
  const abs = resolveDir(dir);
  const store = storeFor(abs);
  return { a: await resolveSide(store, abs, from, 'latest'), b: await resolveSide(store, abs, to, 'now') };
}

async function texts(a: Side, b: Side, f: ChangedFile): Promise<[string, string]> {
  if (f.binary || f.tooLarge) return ['', ''];
  const [x, y] = await Promise.all([f.status === 'A' ? null : a.read(f.path), f.status === 'D' ? null : b.read(f.path)]);
  return [x?.toString('utf8') ?? '', y?.toString('utf8') ?? ''];
}

/** Changed files between `from` (default: latest snapshot) and `to` (default: now). */
export async function changedFiles(dir: string, from?: string, to?: string): Promise<Comparison> {
  const { a, b } = await sides(dir, from, to);
  const files: Comparison['files'] = compareManifests(a.manifest, b.manifest);
  if (files.length <= MAX_COUNTED_FILES) {
    await Promise.all(files.map(async (f) => {
      if (f.binary || f.tooLarge) return;
      const d = diffText(...(await texts(a, b, f)), { wordDiff: false });
      if (d.truncated && !d.additions && !d.deletions) return; // timed out: counts unknown
      f.additions = d.additions;
      f.deletions = d.deletions;
    }));
  }
  return { from: a.label, to: b.label, files };
}

/** Unified patch for one changed file, or for all of them when `rel` is omitted. */
export async function patch(dir: string, opts: { from?: string; to?: string; path?: string } = {}): Promise<string> {
  const { a, b } = await sides(dir, opts.from, opts.to);
  let files = compareManifests(a.manifest, b.manifest);
  if (opts.path !== undefined) {
    const rel = opts.path.replace(/\\/g, '/').replace(/^\.\//, '');
    // Only paths the comparison reports are served — this is also the traversal guard.
    files = files.filter((f) => f.path === rel);
    if (!files.length) return `(no changes in ${rel})`;
  }
  const out: string[] = [];
  for (const f of files) {
    if (f.binary || f.tooLarge) { out.push(`# ${f.path}: ${f.binary ? 'binary' : 'too large to diff'} (${f.status})\n`); continue; }
    out.push(toUnifiedPatch(f.path, ...(await texts(a, b, f))));
  }
  return out.join('') || '(no changes)';
}
