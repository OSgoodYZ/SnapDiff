import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import ignore from 'ignore';
import { compareManifests, diffText, toUnifiedPatch, type ChangedFile, type SnapshotManifest } from '@snapdiff/core';
import { openStore, type ScanOptions, type Store } from '@snapdiff/core/node';

// Per-session diff state: the base snapshot taken at session start plus the
// capture points ("pages") the user took later. Kept as one small JSON file per
// session under the extension's data folder.

export interface Capture { seq: number; id: string; at: string }
export interface SessionState { sessionId: string; workDir: string; base: string; baseAt: string; captures: Capture[] }

export interface FileChange extends ChangedFile { additions?: number; deletions?: number }

export interface FileContents {
  path: string;
  status: ChangedFile['status'];
  binary: boolean;
  tooLarge: boolean;
  oldText: string;
  newText: string;
}

/** Above this many changed files, +/- counts are skipped (each needs a read + diff). */
const MAX_COUNTED_FILES = 300;
/** ponytail: the count cache is simply emptied at this size; an LRU if long sessions keep missing it. */
const MAX_CACHED_COUNTS = 10_000;

export class SessionDiffs {
  private store: Store | null = null;
  private storeDir = '';
  private pending = new Map<string, Promise<void>>();
  /** +/- counts by "old hash:new hash" (null: the diff timed out): a refresh re-diffs only files whose content changed. */
  private counts = new Map<string, { additions: number; deletions: number } | null>();

  /**
   * Projects whose Diff panel compares with git / svn: their sessions skip the start snapshot (on a big
   * working copy it took seconds and kept gigabytes). Snapshot mode there takes the baseline when opened.
   */
  private vcsProjects: Set<string>;

  constructor(private dataDir: string, private resolveStoreDir: () => string, private scanOptions: (projectId?: string) => ScanOptions) {
    try { this.vcsProjects = new Set(JSON.parse(fs.readFileSync(this.vcsProjectsPath(), 'utf8'))); } catch { this.vcsProjects = new Set(); }
  }

  private vcsProjectsPath(): string {
    return path.join(this.dataDir, 'vcs-projects.json');
  }

  /** The mode a project's panel shows (the panel reports it). */
  async setSource(projectId: string, source: 'snapshot' | 'git' | 'svn'): Promise<void> {
    const vcs = source !== 'snapshot';
    if (vcs === this.vcsProjects.has(projectId)) return;
    if (vcs) this.vcsProjects.add(projectId);
    else this.vcsProjects.delete(projectId);
    await fsp.mkdir(this.dataDir, { recursive: true });
    await fsp.writeFile(this.vcsProjectsPath(), JSON.stringify([...this.vcsProjects]));
  }

  private getStore(): Store {
    const dir = this.resolveStoreDir() || path.join(this.dataDir, 'store');
    if (!this.store || dir !== this.storeDir) {
      this.store = openStore(dir);
      this.storeDir = dir;
    }
    return this.store;
  }

  private statePath(sessionId: string): string {
    return path.join(this.dataDir, 'sessions', `${sessionId.replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
  }

  async getState(sessionId: string): Promise<SessionState | null> {
    await this.pending.get(sessionId);
    try { return JSON.parse(await fsp.readFile(this.statePath(sessionId), 'utf8')); } catch { return null; }
  }

  private async saveState(state: SessionState): Promise<void> {
    const file = this.statePath(state.sessionId);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    await fsp.writeFile(tmp, JSON.stringify(state, null, 2));
    await fsp.rename(tmp, file);
  }

  /**
   * Called before the CLI spawns; the host waits on the returned promise (capped)
   * so the baseline is complete before the CLI can write. Takes the base
   * snapshot once per session; a restart or resume keeps the original base.
   */
  onSessionStart(sessionId: string, projectId: string, workDir: string): Promise<void> {
    return this.vcsProjects.has(projectId) ? Promise.resolve() : this.takeBaseline(sessionId, projectId, workDir);
  }

  private takeBaseline(sessionId: string, projectId: string, workDir: string): Promise<void> {
    const inFlight = this.pending.get(sessionId);
    if (inFlight) return inFlight;
    if (fs.existsSync(this.statePath(sessionId))) return Promise.resolve();
    const run = (async () => {
      const snap = await this.getStore().snapshot(workDir, { ...this.scanOptions(projectId), label: `session ${sessionId} start` });
      await this.saveState({ sessionId, workDir, base: snap.id, baseAt: snap.createdAt, captures: [] });
    })().finally(() => this.pending.delete(sessionId));
    this.pending.set(sessionId, run);
    // A failed baseline surfaces on the next read as "no state"; don't reject the host's wait.
    return run.catch(() => {});
  }

  /** Baseline for sessions that started before the extension was installed, or skipped it (git / svn projects). */
  async ensureState(sessionId: string, projectId: string, workDir: string): Promise<SessionState> {
    const existing = await this.getState(sessionId);
    if (existing) return existing;
    this.takeBaseline(sessionId, projectId, workDir);
    await this.pending.get(sessionId);
    const state = await this.getState(sessionId);
    if (!state) throw new Error('could not take a baseline snapshot');
    return state;
  }

  async capture(sessionId: string, projectId: string): Promise<SessionState> {
    const state = await this.getState(sessionId);
    if (!state) throw new Error('no baseline for this session');
    const snap = await this.getStore().snapshot(state.workDir, { ...this.scanOptions(projectId), label: `session ${sessionId} capture` });
    const seq = (state.captures.at(-1)?.seq ?? 0) + 1;
    state.captures.push({ seq, id: snap.id, at: snap.createdAt });
    await this.saveState(state);
    return state;
  }

  /** The snapshot a page compares from: the base, or one of this session's captures. Never an arbitrary id. */
  private async fromManifest(state: SessionState, from?: string): Promise<SnapshotManifest> {
    const id = !from || from === 'base' ? state.base : state.captures.find((c) => c.id === from)?.id;
    if (!id) throw new Error('unknown capture');
    const m = await this.getStore().getSnapshot(id);
    if (!m) throw new Error('snapshot is missing from the store');
    return m;
  }

  /** Changes between two scans, minus paths the current ignore setting hides (the base may predate a pattern). */
  private changed(fromM: SnapshotManifest, now: { files: SnapshotManifest['files'] }, projectId: string): ChangedFile[] {
    const hide = ignore().add(this.scanOptions(projectId).ignore ?? []);
    return compareManifests(fromM, now).filter((f) => !hide.ignores(f.path));
  }

  private async readNow(state: SessionState, rel: string): Promise<Buffer | null> {
    try { return await fsp.readFile(path.join(state.workDir, rel)); } catch { return null; }
  }

  async listChanges(state: SessionState, projectId: string, from?: string): Promise<{ files: FileChange[]; truncated: boolean }> {
    const fromM = await this.fromManifest(state, from);
    const now = await this.getStore().scan(state.workDir, this.scanOptions(projectId));
    const files: FileChange[] = this.changed(fromM, now, projectId);
    if (files.length <= MAX_COUNTED_FILES) {
      await Promise.all(files.map(async (f) => {
        if (f.binary || f.tooLarge) return;
        const key = `${fromM.files[f.path]?.hash ?? ''}:${now.files[f.path]?.hash ?? ''}`;
        let n = this.counts.get(key);
        if (n === undefined) {
          const c = await this.contents(state, f, fromM);
          const d = diffText(c.oldText, c.newText, { wordDiff: false });
          n = d.truncated && !d.additions && !d.deletions ? null : { additions: d.additions, deletions: d.deletions };
          if (this.counts.size >= MAX_CACHED_COUNTS) this.counts.clear();
          this.counts.set(key, n);
        }
        if (n) { f.additions = n.additions; f.deletions = n.deletions; }
      }));
    }
    return { files, truncated: now.truncated };
  }

  private async contents(state: SessionState, f: ChangedFile, fromM: SnapshotManifest): Promise<FileContents> {
    const before = fromM.files[f.path];
    const oldBuf = before && before.stored ? await this.getStore().readBlob(before.hash) : null;
    const newBuf = f.status === 'D' ? null : await this.readNow(state, f.path);
    return {
      path: f.path,
      status: f.status,
      binary: f.binary,
      tooLarge: f.tooLarge,
      oldText: f.binary || f.tooLarge ? '' : (oldBuf?.toString('utf8') ?? ''),
      newText: f.binary || f.tooLarge ? '' : (newBuf?.toString('utf8') ?? ''),
    };
  }

  /** Both sides of one changed file. `rel` must be a path the comparison actually reports. */
  async fileContents(state: SessionState, projectId: string, rel: string, from?: string): Promise<FileContents | null> {
    const fromM = await this.fromManifest(state, from);
    const now = await this.getStore().scan(state.workDir, this.scanOptions(projectId));
    const f = this.changed(fromM, now, projectId).find((c) => c.path === rel);
    return f ? this.contents(state, f, fromM) : null;
  }

  /** git-apply compatible patch of every changed text file. */
  async patch(state: SessionState, projectId: string, from?: string): Promise<string> {
    const fromM = await this.fromManifest(state, from);
    const now = await this.getStore().scan(state.workDir, this.scanOptions(projectId));
    const parts: string[] = [];
    for (const f of this.changed(fromM, now, projectId)) {
      if (f.binary || f.tooLarge) continue;
      const c = await this.contents(state, f, fromM);
      parts.push(toUnifiedPatch(f.path, c.oldText, c.newText));
    }
    return parts.join('');
  }

  async deleteSession(sessionId: string): Promise<void> {
    const state = await this.getState(sessionId);
    if (!state) return;
    const store = this.getStore();
    for (const id of [state.base, ...state.captures.map((c) => c.id)]) await store.deleteSnapshot(id);
    await fsp.rm(this.statePath(sessionId), { force: true });
    await store.gc();
  }
}
