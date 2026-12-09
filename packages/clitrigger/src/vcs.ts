// Git / SVN modes: compare the session folder with a commit (git) or a revision
// (svn) instead of the session-start snapshot. The new side is always the file
// on disk; the old side comes from the git / svn command line.
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import ignore, { type Ignore } from 'ignore';
import type { ChangedFile } from '@snapdiff/core';
import type { FileChange, FileContents } from './sessions.js';

const exec = promisify(execFile);

export type VcsMode = 'git' | 'svn';
/** excluded: a versioned change matching SnapDiff's own ignore patterns (still listed and diffable, apart). */
export type Section = 'unversioned' | 'missing' | 'ignored' | 'excluded';

export interface VcsFile extends FileChange {
  section?: Section;
  /** svn changelist the file belongs to (`svn changelist NAME FILE`). */
  changelist?: string;
  /** svn: the item's BASE revision (needed to read a non-ASCII path through its URL). */
  rev?: string;
}

export interface VcsList {
  files: VcsFile[];
  truncated: boolean;
  /** What the list compares with, for display: "HEAD · 1a2b3c4", "BASE", "r1200". */
  base: string;
  /** git: commit hash; svn: 'BASE', 'HEAD' or a revision number. */
  resolved: string;
}

/** Unversioned / ignored entries past this many are dropped (a build folder can hold tens of thousands). */
const MAX_EXTRA_FILES = 5000;

async function run(cmd: string, args: string[], cwd: string): Promise<Buffer> {
  try {
    const { stdout } = await exec(cmd, args, { cwd, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, windowsHide: true });
    return stdout;
  } catch (err) {
    const e = err as Error & { code?: string; stderr?: Buffer };
    if (e.code === 'ENOENT') throw new Error(`${cmd} is not installed or not on PATH`);
    throw new Error(e.stderr?.toString('utf8').trim() || e.message);
  }
}

const svn = (args: string[], cwd: string) => run('svn', [...args, '--non-interactive'], cwd);
const lines0 = (b: Buffer) => b.toString('utf8').split('\0').filter(Boolean);
const entry = (p: string, status: ChangedFile['status'], section?: Section, rev?: string): VcsFile =>
  ({ path: p, status, binary: false, tooLarge: false, ...(section && { section }), ...(rev && { rev }) });

export async function detectVcs(workDir: string): Promise<Record<VcsMode, boolean>> {
  const ok = (p: Promise<unknown>) => p.then(() => true, () => false);
  const [git, svnOk] = await Promise.all([
    ok(run('git', ['rev-parse', '--is-inside-work-tree'], workDir)),
    ok(svn(['info', '--show-item', 'wc-root'], workDir)),
  ]);
  return { git, svn: svnOk };
}

/** Latest list per (mode, folder, base): `svn status` on a big working copy takes seconds, so opening a file reuses it. */
const recent = new Map<string, VcsList>();
const recentKey = (mode: VcsMode, workDir: string, base: string | undefined) => `${mode}\0${workDir}\0${base?.trim() ?? ''}`;

const running = new Map<string, Promise<unknown>>();
const queued = new Map<string, Promise<unknown>>();

/**
 * One run per key at a time. A call made during a run waits for the next run (so it never
 * gets a result from before the call), and every call made during that same run shares it.
 */
export function coalesce<T>(key: string, run: () => Promise<T>): Promise<T> {
  const current = running.get(key);
  if (!current) {
    const started = run().finally(() => running.delete(key));
    running.set(key, started);
    return started;
  }
  let next = queued.get(key) as Promise<T> | undefined;
  if (!next) {
    next = current.catch(() => undefined).then(() => { queued.delete(key); return coalesce(key, run); });
    queued.set(key, next);
  }
  return next;
}

/**
 * `svn status` on a big working copy takes seconds and file changes arrive faster than that: never run two at once.
 * `hidePatterns` (SnapDiff's own ignore setting, gitignore syntax) move matching unversioned files to the
 * ignored section, and matching versioned changes to the excluded one: set apart, but never hidden,
 * since they would still be committed.
 */
export function listVcs(mode: VcsMode, workDir: string, base: string | undefined, ignored: boolean, hidePatterns: string[] = []): Promise<VcsList> {
  return coalesce(`${recentKey(mode, workDir, base)}\0${ignored}\0${hidePatterns.join('\n')}`, async () => {
    const hide = ignore().add(hidePatterns);
    const raw = mode === 'git' ? await gitList(workDir, base, ignored) : await svnList(workDir, base, ignored, hide);
    const list = {
      ...raw,
      files: raw.files
        .map((f): VcsFile => {
          if (f.section === 'ignored' || !hide.ignores(f.path)) return f;
          return { ...f, section: f.section === 'unversioned' ? 'ignored' : 'excluded' };
        })
        .filter((f) => ignored || f.section !== 'ignored'),
    };
    const isExtra = (f: VcsFile) => f.section === 'unversioned' || f.section === 'ignored';
    const changes = list.files.filter((f) => !isExtra(f));
    const extra = list.files.filter(isExtra);
    const files = [...changes, ...extra.slice(0, MAX_EXTRA_FILES)].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const result = { ...list, files, truncated: extra.length > MAX_EXTRA_FILES };
    recent.set(recentKey(mode, workDir, base), result);
    return result;
  });
}

const isBinary = (b: Buffer | null) => !!b && b.subarray(0, 8000).includes(0);

/** Both sides of one file the list reports; null when it reports no such file (or an ignored one). */
export async function vcsFileContents(mode: VcsMode, workDir: string, base: string | undefined, rel: string, maxFileBytes: number, hidePatterns: string[] = []): Promise<FileContents | null> {
  // The panel re-lists on every file change, so the latest list is current; list again only for a path it doesn't know.
  let list = recent.get(recentKey(mode, workDir, base));
  if (!list?.files.some((x) => x.path === rel)) list = await listVcs(mode, workDir, base, false, hidePatterns);
  const f = list.files.find((x) => x.path === rel);
  if (!f || f.section === 'ignored') return null;
  const isLarge = (b: Buffer | null) => !!b && b.length > maxFileBytes;
  const newBuf = f.status === 'D' ? null : await fsp.readFile(path.join(workDir, rel)).catch(() => null);
  // A binary or oversized file on disk already decides the view: skip the old side (svn cat of a big asset takes seconds).
  const skipOld = f.status === 'A' || isBinary(newBuf) || isLarge(newBuf);
  const oldBuf = skipOld ? null : mode === 'git' ? await gitOld(workDir, list.resolved, rel) : await svnOld(workDir, list.resolved, f);
  const binary = isBinary(oldBuf) || isBinary(newBuf);
  const tooLarge = isLarge(oldBuf) || isLarge(newBuf);
  const text = (b: Buffer | null) => (binary || tooLarge ? '' : (b?.toString('utf8') ?? ''));
  return { path: rel, status: f.status, binary, tooLarge, oldText: text(oldBuf), newText: text(newBuf) };
}

// ── git ──────────────────────────────────────────────────────────────────────

async function gitList(workDir: string, base: string | undefined, ignored: boolean): Promise<VcsList> {
  const ref = base?.trim() || 'HEAD';
  if (ref.startsWith('-')) throw new Error(`Invalid git ref: ${ref}`);
  const hash = (await run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], workDir).catch(() => null))?.toString('utf8').trim();
  if (!hash) throw new Error(`Unknown git ref: ${ref}`);
  const git = (args: string[]) => run('git', args, workDir).then(lines0);
  const [diff, untracked, deleted, ignoredPaths] = await Promise.all([
    git(['diff', '--name-status', '-z', '--no-renames', '--relative', hash, '--']),
    git(['ls-files', '-z', '--others', '--exclude-standard']),
    git(['ls-files', '-z', '--deleted']),
    ignored ? git(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']) : Promise.resolve([]),
  ]);
  const missing = new Set(deleted);
  const files: VcsFile[] = [];
  for (let i = 0; i + 1 < diff.length; i += 2) {
    const letter = diff[i][0];
    const p = diff[i + 1];
    files.push(entry(p, letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', missing.has(p) ? 'missing' : undefined));
  }
  for (const p of untracked) files.push(entry(p, 'A', 'unversioned'));
  for (const p of ignoredPaths) files.push(entry(p, 'A', 'ignored'));
  return { files, truncated: false, base: `${ref} · ${hash.slice(0, 7)}`, resolved: hash };
}

/** The file as `git checkout` would write it (eol / filters applied), so it compares cleanly with the disk. */
const gitOld = (workDir: string, hash: string, rel: string) => run('git', ['cat-file', '--filters', `${hash}:./${rel}`], workDir);

// ── svn ──────────────────────────────────────────────────────────────────────

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const xmlText = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => XML_ENTITIES[e]);
const attr = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
const svnPath = (s: string) => xmlText(s).replace(/\\/g, '/');

function svnRevision(base: string | undefined): string {
  const b = base?.trim() ?? '';
  if (!b || /^base$/i.test(b)) return 'BASE';
  if (/^head$/i.test(b)) return 'HEAD';
  const m = /^r?(\d+)$/i.exec(b);
  if (!m) throw new Error(`Invalid svn revision: ${b}`);
  return m[1];
}

async function svnList(workDir: string, base: string | undefined, ignored: boolean, hide: Ignore): Promise<VcsList> {
  const rev = svnRevision(base);
  const [statusXml, summaryXml] = await Promise.all([
    svn(['status', '--xml', ...(ignored ? ['--no-ignore'] : [])], workDir).then((b) => b.toString('utf8')),
    rev === 'BASE' ? Promise.resolve('') : svn(['diff', '--summarize', '--xml', '-r', rev], workDir).then((b) => b.toString('utf8')),
  ]);
  const status = [...statusXml.matchAll(/<entry\s+path="([^"]*)"\s*>\s*<wc-status([^>]*)>/g)]
    .map((m) => ({ path: svnPath(m[1]), item: attr(m[2], 'item') ?? '', rev: attr(m[2], 'revision') }))
    .filter((s) => s.path !== '.');
  // A path with entries below it is a folder (svn status lists added / deleted folders and their files).
  // Sets, not a scan per entry: 10,000 entries took 3 s (O(n²)) and one stat at a time took seconds more.
  const parents = new Set<string>();
  for (const { path: p } of status) for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) parents.add(p.slice(0, i));
  const isParent = (p: string) => parents.has(p);
  const dirList = await Promise.all(status.map((s) => fsp.stat(path.join(workDir, s.path)).then((st) => st.isDirectory() && s.path, () => false)));
  const dirs = new Set(dirList.filter((p): p is string => !!p));
  const isDir = (p: string) => dirs.has(p);

  const files = new Map<string, VcsFile>();
  if (rev === 'BASE') {
    for (const s of status) {
      const letter = s.item === 'added' ? 'A' : s.item === 'deleted' ? 'D' : ['modified', 'replaced', 'merged', 'conflicted'].includes(s.item) ? 'M' : null;
      if (letter && !isParent(s.path) && !isDir(s.path)) files.set(s.path, entry(s.path, letter, undefined, s.rev));
    }
  } else {
    for (const m of summaryXml.matchAll(/<path([^>]*)>([^<]*)<\/path>/g)) {
      const item = attr(m[1], 'item');
      const letter = item === 'added' ? 'A' : item === 'deleted' ? 'D' : item === 'modified' || item === 'replaced' ? 'M' : null;
      const p = svnPath(m[2]);
      if (letter && attr(m[1], 'kind') !== 'dir' && p !== '.') files.set(p, entry(p, letter));
    }
  }
  for (const s of status) {
    if (s.item === 'missing' && !isParent(s.path)) {
      files.set(s.path, entry(s.path, 'D', 'missing', s.rev));
    } else if (s.item === 'unversioned') {
      // svn status reports an unversioned folder as one entry; list what is inside it, unless SnapDiff hides the folder.
      const dir = isDir(s.path);
      if (dir && hide.ignores(`${s.path}/`)) {
        files.set(`${s.path}/`, entry(`${s.path}/`, 'A', 'ignored'));
        continue;
      }
      const inside = dir ? await filesUnder(workDir, s.path) : [s.path];
      for (const p of inside) files.set(p, entry(p, 'A', 'unversioned'));
    } else if (s.item === 'ignored') {
      const p = isDir(s.path) ? `${s.path}/` : s.path;
      files.set(p, entry(p, 'A', 'ignored'));
    }
  }
  // Changelist members are listed inside <changelist name="..."> blocks after the main target.
  for (const block of statusXml.matchAll(/<changelist\s+name="([^"]*)"\s*>([\s\S]*?)<\/changelist>/g)) {
    for (const e of block[2].matchAll(/<entry\s+path="([^"]*)"/g)) {
      const f = files.get(svnPath(e[1]));
      if (f) f.changelist = xmlText(block[1]);
    }
  }
  return { files: [...files.values()], truncated: false, base: /^\d+$/.test(rev) ? `r${rev}` : rev, resolved: rev };
}

/** Paths per svn call, so a big selection stays under Windows' 32K command line. */
const CHANGELIST_BATCH = 100;

/**
 * Moves files onto the svn changelist `changelist`, or off any changelist when it is null.
 * ponytail: paths go on the command line, which svn reads in the ANSI code page (949 covers Korean);
 * a name outside it fails with "not found". A --targets file has the same limit.
 */
export async function svnSetChangelist(workDir: string, paths: string[], changelist: string | null): Promise<void> {
  // Paths come from the client: keep svn inside the session folder.
  const outside = paths.find((p) => path.isAbsolute(p) || /^[a-z]:/i.test(p) || p.split(/[\\/]/).includes('..'));
  if (outside !== undefined) throw new Error(`Invalid path: ${outside}`);
  for (let i = 0; i < paths.length; i += CHANGELIST_BATCH) {
    // './' keeps a leading '-' from reading as an option; the trailing '@' keeps an '@' in the name from reading as a peg revision.
    const targets = paths.slice(i, i + CHANGELIST_BATCH).map((p) => `./${p}@`);
    await svn(['changelist', ...(changelist === null ? ['--remove'] : [changelist]), ...targets], workDir);
  }
}

async function filesUnder(workDir: string, rel: string): Promise<string[]> {
  // ponytail: reads the whole folder before the MAX_EXTRA_FILES cut; walk lazily if huge unversioned folders show up.
  const entries = await fsp.readdir(path.join(workDir, rel), { recursive: true, withFileTypes: true });
  return entries
    .filter((d) => d.isFile())
    .map((d) => path.relative(workDir, path.join(d.parentPath, d.name)).replace(/\\/g, '/'))
    .filter((p) => !/(^|\/)\.(svn|git)\//.test(p));
}

async function svnUrl(workDir: string): Promise<string> {
  const xml = (await svn(['info', '--xml'], workDir)).toString('utf8');
  const url = /<url>([^<]*)<\/url>/.exec(xml)?.[1];
  if (!url) throw new Error('svn info did not report a URL');
  return xmlText(url).replace(/[^\x00-\x7f]+/g, encodeURIComponent);
}

async function svnOld(workDir: string, rev: string, f: VcsFile): Promise<Buffer> {
  // Offline, from the working copy's pristine copy. The trailing '@' keeps an '@' in the name from reading as a peg revision.
  if (rev === 'BASE' && /^[\x20-\x7e]+$/.test(f.path)) return svn(['cat', '-r', 'BASE', `./${f.path}@`], workDir);
  // svn on Windows can't take a non-ASCII path argument, and an explicit revision may name a path
  // that is no longer in the working copy: read it through its (percent-encoded) URL instead.
  const peg = rev === 'BASE' ? f.rev : rev;
  if (!peg) throw new Error(`No base revision for ${f.path}`);
  const url = `${await svnUrl(workDir)}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
  return svn(['cat', `${url}@${peg}`], workDir);
}
