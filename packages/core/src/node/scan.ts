import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import ignore, { type Ignore } from 'ignore';
import type { FileEntry, SnapshotManifest } from '../types.js';

export const DEFAULT_IGNORES = [
  '.git/', '.svn/', '.hg/', 'node_modules/', '.clitrigger/', 'dist/', 'build/', '.worktrees/',
  // IDE / .NET build output, and Unity's generated folders (root only: a nested "Library" may be source).
  '.vs/', '.idea/', 'obj/', '/Library/', '/Temp/', '/Logs/', '/UserSettings/',
];

export interface ScanOptions {
  /** Extra gitignore-style patterns, relative to the root. */
  ignore?: string[];
  /** Apply DEFAULT_IGNORES. Default true. */
  useDefaultIgnores?: boolean;
  /** Honor .gitignore files found in the tree. Default true. */
  useGitignore?: boolean;
  /** Files larger than this are hashed but their content is not kept. Default 2 MiB. */
  maxFileBytes?: number;
  /** Stop walking after this many files. Default 50,000. */
  maxFiles?: number;
  concurrency?: number;
}

export interface StatCacheEntry { size: number; mtimeMs: number; hash: string; binary: boolean }
export type StatCache = Record<string, StatCacheEntry>;

export interface ScanHooks {
  /** Previous scan's stat cache: unchanged size+mtime ⇒ reuse the hash without reading. */
  cache?: StatCache;
  /** Receives the content of every file whose content is kept and was read. */
  onContent?: (hash: string, content: Buffer) => Promise<void>;
  /** For a cache hit, return true to have the file read anyway and passed to onContent. */
  wantContent?: (hash: string) => boolean;
}

export interface ScanResult {
  root: string;
  files: SnapshotManifest['files'];
  skipped: SnapshotManifest['skipped'];
  truncated: boolean;
  /** Stat cache to pass to the next scan. */
  cache: StatCache;
  /** Files read and hashed vs. reused from the stat cache. */
  hashed: number;
  cached: number;
}

const BINARY_SNIFF_BYTES = 8000;

export function normalizeRoot(root: string): string {
  return path.resolve(root).replace(/\\/g, '/');
}

export function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

async function hashLargeFile(abs: string): Promise<{ hash: string; binary: boolean }> {
  const h = crypto.createHash('sha256');
  let binary = false;
  let first = true;
  for await (const chunk of fs.createReadStream(abs)) {
    if (first) { binary = isBinary(chunk as Buffer); first = false; }
    h.update(chunk as Buffer);
  }
  return { hash: h.digest('hex'), binary };
}

interface Rule { base: string; ig: Ignore }

function isIgnored(rules: Rule[], rel: string, isDir: boolean): boolean {
  for (const r of rules) {
    const sub = rel.slice(r.base.length);
    if (r.ig.ignores(isDir ? `${sub}/` : sub)) return true;
  }
  return false;
}

/** Walk `root` and hash every file. Never writes inside `root`. */
export async function scanWorkingTree(root: string, opts: ScanOptions = {}, hooks: ScanHooks = {}): Promise<ScanResult> {
  const absRoot = normalizeRoot(root);
  const maxFileBytes = opts.maxFileBytes ?? 2 * 1024 * 1024;
  const maxFiles = opts.maxFiles ?? 50_000;
  const useGitignore = opts.useGitignore ?? true;
  const startedAt = Date.now();

  const rootRule = ignore();
  if (opts.useDefaultIgnores ?? true) rootRule.add(DEFAULT_IGNORES);
  if (opts.ignore) rootRule.add(opts.ignore);

  const skipped: ScanResult['skipped'] = [];
  const found: Array<{ rel: string; symlink: boolean }> = [];
  let truncated = false;

  // Depth-first, entries sorted by name so the result is deterministic.
  async function walk(relDir: string, rules: Rule[]): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(path.join(absRoot, relDir), { withFileTypes: true });
    } catch {
      skipped.push({ path: relDir, reason: 'unreadable' });
      return;
    }
    let local = rules;
    if (useGitignore) {
      try {
        const text = await fsp.readFile(path.join(absRoot, relDir, '.gitignore'), 'utf8');
        local = [...rules, { base: relDir, ig: ignore().add(text) }];
      } catch { /* no .gitignore here */ }
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (truncated) return;
      const rel = relDir + e.name;
      const isDir = e.isDirectory();
      if (isIgnored(local, rel, isDir)) continue;
      if (isDir) {
        await walk(`${rel}/`, local);
      } else if (e.isFile() || e.isSymbolicLink()) {
        if (found.length >= maxFiles) { truncated = true; return; }
        found.push({ rel, symlink: e.isSymbolicLink() });
      }
    }
  }
  await walk('', [{ base: '', ig: rootRule }]);

  const files: ScanResult['files'] = {};
  const cache: StatCache = {};
  let hashed = 0;
  let cached = 0;

  async function processFile(rel: string, symlink: boolean): Promise<void> {
    const abs = path.join(absRoot, rel);
    try {
      if (symlink) {
        const st = await fsp.lstat(abs);
        const content = Buffer.from(await fsp.readlink(abs), 'utf8');
        const hash = sha256(content);
        hashed++;
        files[rel] = { hash, size: content.length, mtimeMs: st.mtimeMs, binary: false, stored: true, symlink: true };
        await hooks.onContent?.(hash, content);
        return;
      }
      const st = await fsp.stat(abs);
      const stored = st.size <= maxFileBytes;
      const hit = hooks.cache?.[rel];
      let entry: FileEntry;
      if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
        cached++;
        entry = { hash: hit.hash, size: st.size, mtimeMs: st.mtimeMs, binary: hit.binary, stored };
        if (stored && hooks.onContent && hooks.wantContent?.(hit.hash)) {
          await hooks.onContent(hit.hash, await fsp.readFile(abs));
        }
      } else if (stored) {
        const content = await fsp.readFile(abs);
        hashed++;
        entry = { hash: sha256(content), size: st.size, mtimeMs: st.mtimeMs, binary: isBinary(content), stored };
        await hooks.onContent?.(entry.hash, content);
      } else {
        const { hash, binary } = await hashLargeFile(abs);
        hashed++;
        entry = { hash, size: st.size, mtimeMs: st.mtimeMs, binary, stored };
        skipped.push({ path: rel, reason: 'too-large' });
      }
      files[rel] = entry;
      // ponytail: "racy" entries (mtime within 2s of this scan) are not cached, so a
      // write landing in the same mtime tick as the scan is re-hashed next time —
      // same idea as git's racily-clean check, with a coarse fixed window.
      if (entry.mtimeMs < startedAt - 2000) {
        cache[rel] = { size: entry.size, mtimeMs: entry.mtimeMs, hash: entry.hash, binary: entry.binary };
      }
    } catch {
      skipped.push({ path: rel, reason: 'unreadable' });
    }
  }

  let next = 0;
  const workers = Array.from({ length: Math.max(1, opts.concurrency ?? 16) }, async () => {
    while (next < found.length) {
      const f = found[next++];
      await processFile(f.rel, f.symlink);
    }
  });
  await Promise.all(workers);

  // Worker completion order is nondeterministic; rebuild in walk order.
  const ordered: ScanResult['files'] = {};
  for (const f of found) if (files[f.rel]) ordered[f.rel] = files[f.rel];
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return { root: absRoot, files: ordered, skipped, truncated, cache, hashed, cached };
}
