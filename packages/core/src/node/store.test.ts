import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { compareManifests } from '../compare.js';
import { openStore, type Store } from './store.js';
import { normalizeRoot, scanWorkingTree } from './scan.js';

let tmp: string;
let root: string;
let store: Store;

function write(rel: string, content: string | Buffer, ageMs = 60_000): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  // Backdate so the stat cache treats the file as settled (not "racy").
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(abs, t, t);
}

function listAll(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true }) as string[];
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snapdiff-test-'));
  root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  store = openStore(path.join(tmp, 'store'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('snapshot + compare in a plain (non-VCS) folder', () => {
  test('detects added, modified and deleted files', async () => {
    write('keep.txt', 'same\n');
    write('edit.txt', 'before\n');
    write('gone.txt', 'bye\n');
    const base = await store.snapshot(root, { label: 'start' });

    write('edit.txt', 'after\n');
    fs.rmSync(path.join(root, 'gone.txt'));
    write('sub/new.txt', 'hello\n');
    const now = await store.scan(root);

    expect(compareManifests(base, now)).toEqual([
      { path: 'edit.txt', status: 'M', binary: false, tooLarge: false },
      { path: 'gone.txt', status: 'D', binary: false, tooLarge: false },
      { path: 'sub/new.txt', status: 'A', binary: false, tooLarge: false },
    ]);
  });

  test('stored content round-trips through readBlob', async () => {
    write('a.txt', 'line 1\nline 2\n');
    const snap = await store.snapshot(root);
    const blob = await store.readBlob(snap.files['a.txt'].hash);
    expect(blob?.toString('utf8')).toBe('line 1\nline 2\n');
  });
});

describe('ignore rules', () => {
  test('default ignores, root and nested .gitignore', async () => {
    write('src/app.ts', 'x');
    write('node_modules/pkg/index.js', 'x');
    write('.git/HEAD', 'x');
    write('.svn/entries', 'x');
    write('.gitignore', '*.log\n');
    write('debug.log', 'x');
    write('src/.gitignore', 'secret.ts\n');
    write('src/secret.ts', 'x');
    write('secret.ts', 'x'); // nested rule must not apply at the root
    for (const p of ['Library/a.asset', 'Temp/t', 'Logs/l', 'UserSettings/u', 'obj/Debug/a.dll', '.vs/v', 'src/.idea/i']) write(p, 'x');
    write('src/Library/keep.ts', 'x'); // Unity's folders are ignored only at the root

    const snap = await store.snapshot(root);
    expect(Object.keys(snap.files).sort()).toEqual(['.gitignore', 'secret.ts', 'src/.gitignore', 'src/Library/keep.ts', 'src/app.ts']);
  });

  test('extra patterns and disabling defaults', async () => {
    write('node_modules/a.js', 'x');
    write('tmp/b.txt', 'x');
    const r = await scanWorkingTree(root, { useDefaultIgnores: false, ignore: ['tmp/'] });
    expect(Object.keys(r.files)).toEqual(['node_modules/a.js']);
  });
});

describe('limits and file kinds', () => {
  test('files over maxFileBytes are hashed but not stored', async () => {
    write('big.txt', 'x'.repeat(100));
    write('small.txt', 'x');
    const snap = await store.snapshot(root, { maxFileBytes: 10 });
    expect(snap.files['big.txt'].stored).toBe(false);
    expect(snap.files['small.txt'].stored).toBe(true);
    expect(snap.skipped).toEqual([{ path: 'big.txt', reason: 'too-large' }]);
    expect(await store.readBlob(snap.files['big.txt'].hash)).toBeNull();
  });

  test('NUL byte marks a file binary', async () => {
    write('img.bin', Buffer.from([0x89, 0x50, 0x00, 0x01]));
    write('text.txt', 'plain');
    const r = await scanWorkingTree(root);
    expect(r.files['img.bin'].binary).toBe(true);
    expect(r.files['text.txt'].binary).toBe(false);
  });

  test('maxFiles truncates the walk', async () => {
    for (let i = 0; i < 5; i++) write(`f${i}.txt`, String(i));
    const r = await scanWorkingTree(root, { maxFiles: 3 });
    expect(Object.keys(r.files)).toHaveLength(3);
    expect(r.truncated).toBe(true);
  });
});

describe('storage', () => {
  test('identical contents share one blob', async () => {
    write('a.txt', 'dup');
    write('b.txt', 'dup');
    const snap = await store.snapshot(root);
    expect(snap.files['a.txt'].hash).toBe(snap.files['b.txt'].hash);
    expect(listAll(path.join(store.dir, 'blobs')).filter((p) => p.includes(path.sep))).toHaveLength(1);
  });

  test('unchanged rescan reuses the stat cache instead of re-hashing', async () => {
    write('a.txt', '1');
    write('b.txt', '2');
    const first = await store.scan(root);
    expect(first.hashed).toBe(2);

    const second = await store.scan(root);
    expect(second.hashed).toBe(0);
    expect(second.cached).toBe(2);

    write('a.txt', 'changed');
    const third = await store.scan(root);
    expect(third.hashed).toBe(1);
    expect(third.cached).toBe(1);
  });

  test('the stat cache file is rewritten only when the scan changed it', async () => {
    write('a.txt', '1');
    await store.scan(root);
    const [index] = listAll(path.join(store.dir, 'index')).map((n) => path.join(store.dir, 'index', n));
    const old = new Date(2000, 0, 1);
    fs.utimesSync(index, old, old);
    await store.scan(root); // nothing changed: megabytes for a big tree are not rewritten
    expect(fs.statSync(index).mtimeMs).toBe(old.getTime());
    write('a.txt', 'changed');
    await store.scan(root);
    expect(fs.statSync(index).mtimeMs).toBeGreaterThan(old.getTime());
  });

  test('snapshot after a scan-only pass still stores cache-hit content', async () => {
    write('a.txt', 'content');
    await store.scan(root); // fills the stat cache, writes no blobs
    const snap = await store.snapshot(root);
    expect((await store.readBlob(snap.files['a.txt'].hash))?.toString()).toBe('content');
  });

  test('recently modified files are not cached (racy window)', async () => {
    write('a.txt', '1', 0);
    await store.scan(root);
    const again = await store.scan(root);
    expect(again.hashed).toBe(1);
  });

  test('gc removes only blobs no snapshot references', async () => {
    write('a.txt', 'one');
    const s1 = await store.snapshot(root);
    write('a.txt', 'two');
    const s2 = await store.snapshot(root);

    expect((await store.gc()).removedBlobs).toBe(0);
    await store.deleteSnapshot(s1.id);
    expect((await store.gc()).removedBlobs).toBe(1);
    expect((await store.readBlob(s2.files['a.txt'].hash))?.toString()).toBe('two');
    expect(await store.readBlob(s1.files['a.txt'].hash)).toBeNull();
  });

  test('listSnapshots filters by root and keeps creation order', async () => {
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    write('a.txt', 'x');
    const s1 = await store.snapshot(root, { label: 'one' });
    await store.snapshot(other);
    const s3 = await store.snapshot(root);
    const list = await store.listSnapshots(root);
    expect(list.map((s) => s.id)).toEqual([s1.id, s3.id]);
    expect(list[0]).toMatchObject({ label: 'one', fileCount: 1, root: normalizeRoot(root) });
  });

  test('rejects malformed ids and hashes', async () => {
    expect(await store.getSnapshot('../../etc/passwd')).toBeNull();
    expect(await store.readBlob('../x')).toBeNull();
  });
});

describe('safety and paths', () => {
  test('never writes inside the scanned folder', async () => {
    write('a.txt', 'x');
    write('dir/b.txt', 'y');
    const before = listAll(root).sort();
    await store.snapshot(root);
    await store.scan(root);
    await store.gc();
    expect(listAll(root).sort()).toEqual(before);
  });

  test('keys use forward slashes and root is normalized', async () => {
    write('a/b/c.txt', 'x');
    // Backslashes are separators only on Windows; elsewhere they are part of a file name.
    const r = await scanWorkingTree(process.platform === 'win32' ? root.replace(/\//g, '\\') : root);
    expect(Object.keys(r.files)).toEqual(['a/b/c.txt']);
    expect(r.root).not.toContain('\\');
  });
});
