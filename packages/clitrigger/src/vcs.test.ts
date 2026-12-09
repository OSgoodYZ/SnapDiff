import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { coalesce, detectVcs, listVcs, svnSetChangelist, vcsFileContents } from './vcs.js';

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snapdiff-vcs-')); });
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const write = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const summary = (files: Array<{ path: string; status: string; section?: string }>) =>
  files.map((f) => `${f.status} ${f.path}${f.section ? ` (${f.section})` : ''}`);
const MAX = 1024 * 1024;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('coalesce', () => {
  test('one run per key at a time; calls during a run share the next run', async () => {
    let runs = 0;
    const finish: Array<() => void> = [];
    const run = () => new Promise<number>((resolve) => { const n = ++runs; finish.push(() => resolve(n)); });

    const a = coalesce('k', run);
    const b = coalesce('k', run);
    const c = coalesce('k', run);
    const other = coalesce('other', run);
    expect(runs).toBe(2); // 'k' once, 'other' once
    finish[0]();
    expect(await a).toBe(1);
    await tick();
    expect(runs).toBe(3); // b and c started one more run, after a's
    finish[2]();
    expect([await b, await c]).toEqual([3, 3]);
    finish[1]();
    expect(await other).toBe(2);
    expect(runs).toBe(3);
  });
});

describe('git mode', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo }).toString().trim();

  beforeEach(() => {
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    for (const [rel, text] of [['a.txt', 'a1\n'], ['한글.txt', 'k1\n'], ['gone.txt', 'g\n'], ['staged.txt', 's\n'], ['sub/b.txt', 'b1\n'], ['.gitignore', '*.log\n']]) write(repo, rel, text);
    git('add', '-A');
    git('commit', '-q', '-m', 'c1');
  });

  test('lists changes, unversioned, locally deleted and (on request) ignored files', async () => {
    write(repo, 'a.txt', 'a2\n');
    write(repo, '한글.txt', 'k2\n');
    write(repo, 'new/n.txt', 'n\n');
    write(repo, 'x.log', 'log\n');
    fs.rmSync(path.join(repo, 'gone.txt'));
    git('rm', '-q', 'staged.txt');

    expect(await detectVcs(repo)).toMatchObject({ git: true });
    const list = await listVcs('git', repo, undefined, true);
    expect(list.base).toMatch(/^HEAD · [0-9a-f]{7}$/);
    expect(summary(list.files)).toEqual([
      'M a.txt', 'D gone.txt (missing)', 'A new/n.txt (unversioned)', 'D staged.txt', 'A x.log (ignored)', 'M 한글.txt',
    ]);
    expect((await listVcs('git', repo, undefined, false)).files.some((f) => f.section === 'ignored')).toBe(false);

    expect(await vcsFileContents('git', repo, undefined, '한글.txt', MAX)).toMatchObject({ status: 'M', oldText: 'k1\n', newText: 'k2\n' });
    expect(await vcsFileContents('git', repo, undefined, 'gone.txt', MAX)).toMatchObject({ status: 'D', oldText: 'g\n', newText: '' });
    expect(await vcsFileContents('git', repo, undefined, 'new/n.txt', MAX)).toMatchObject({ status: 'A', oldText: '', newText: 'n\n' });
    expect(await vcsFileContents('git', repo, undefined, 'sub/b.txt', MAX)).toBeNull();
  });

  test('hide patterns move matching untracked files to ignored, and tracked changes to excluded (still listed)', async () => {
    write(repo, 'a.txt', 'a2\n');
    write(repo, 'Library/cache.bin', 'c\n');
    write(repo, 'new.txt', 'n\n');
    const hide = ['/Library/', '/a.txt'];

    expect(summary((await listVcs('git', repo, undefined, true, hide)).files)).toEqual([
      'A Library/cache.bin (ignored)', 'M a.txt (excluded)', 'A new.txt (unversioned)',
    ]);
    expect(summary((await listVcs('git', repo, undefined, false, hide)).files)).toEqual(['M a.txt (excluded)', 'A new.txt (unversioned)']);
    expect(await vcsFileContents('git', repo, undefined, 'Library/cache.bin', MAX, hide)).toBeNull();
    // An excluded change can still be opened.
    expect(await vcsFileContents('git', repo, undefined, 'a.txt', MAX, hide)).toMatchObject({ newText: 'a2\n' });
  });

  test('a binary file on disk is reported as binary without text', async () => {
    write(repo, 'tex.bin', 'old\0bytes');
    git('add', 'tex.bin');
    git('commit', '-q', '-m', 'bin');
    write(repo, 'tex.bin', 'new\0bytes!');
    expect(await vcsFileContents('git', repo, undefined, 'tex.bin', MAX)).toMatchObject({ status: 'M', binary: true, oldText: '', newText: '' });
  });

  test('compares with any ref, and from a subfolder with paths relative to it', async () => {
    const first = git('rev-parse', 'HEAD');
    write(repo, 'sub/b.txt', 'b2\n');
    git('commit', '-q', '-am', 'c2');
    expect((await listVcs('git', repo, undefined, false)).files).toEqual([]);

    const sub = path.join(repo, 'sub');
    const list = await listVcs('git', sub, first.slice(0, 10), false);
    expect(summary(list.files)).toEqual(['M b.txt']);
    expect(await vcsFileContents('git', sub, first, 'b.txt', MAX)).toMatchObject({ oldText: 'b1\n', newText: 'b2\n' });

    await expect(listVcs('git', repo, 'no-such-branch', false)).rejects.toThrow(/Unknown git ref/);
    await expect(listVcs('git', repo, '--output=x', false)).rejects.toThrow(/Invalid git ref/);
  });
});

const hasSvn = spawnSync('svnadmin', ['--version', '--quiet']).status === 0;

describe.skipIf(!hasSvn)('svn mode', () => {
  let wc: string;
  const svn = (...args: string[]) => execFileSync('svn', [...args, '--non-interactive'], { cwd: wc }).toString().trim();

  beforeEach(() => {
    execFileSync('svnadmin', ['create', path.join(tmp, 'repo')]);
    execFileSync('svn', ['checkout', '-q', `file:///${path.join(tmp, 'repo').replace(/\\/g, '/').replace(/^\//, '')}`, path.join(tmp, 'wc')]);
    wc = path.join(tmp, 'wc');
    for (const [rel, text] of [['a.txt', 'a1\n'], ['한글.txt', 'k1\n'], ['icon@2x.txt', 'i1\n'], ['sub/b.txt', 'b1\n']]) write(wc, rel, text);
    svn('add', '-q', '--force', '.'); // by folder: svn here can't take non-ASCII path arguments
    svn('propset', '-q', 'svn:ignore', 'ign*', '.');
    svn('commit', '-q', '-m', 'r1');
  });

  test('BASE: lists changes and sections, reads old text offline and through the URL for non-ASCII paths', async () => {
    write(wc, 'a.txt', 'a2\n');
    write(wc, '한글.txt', 'k2\n');
    write(wc, 'icon@2x.txt', 'i2\n');
    write(wc, 'newdir/x/n.txt', 'n\n');
    write(wc, 'ign.log', 'log\n');
    fs.rmSync(path.join(wc, 'sub/b.txt'));

    expect(await detectVcs(wc)).toMatchObject({ svn: true });
    const list = await listVcs('svn', wc, undefined, true);
    expect(list.base).toBe('BASE');
    expect(summary(list.files)).toEqual([
      'M a.txt', 'M icon@2x.txt', 'A ign.log (ignored)', 'A newdir/x/n.txt (unversioned)', 'D sub/b.txt (missing)', 'M 한글.txt',
    ]);

    svn('changelist', '-q', 'mylist', 'a.txt');
    const grouped = await listVcs('svn', wc, undefined, false);
    expect(grouped.files.filter((f) => f.changelist).map((f) => `${f.path} [${f.changelist}]`)).toEqual(['a.txt [mylist]']);

    expect(await vcsFileContents('svn', wc, undefined, 'a.txt', MAX)).toMatchObject({ oldText: 'a1\n', newText: 'a2\n' });
    expect(await vcsFileContents('svn', wc, undefined, 'icon@2x.txt', MAX)).toMatchObject({ oldText: 'i1\n', newText: 'i2\n' });
    expect(await vcsFileContents('svn', wc, undefined, '한글.txt', MAX)).toMatchObject({ oldText: 'k1\n', newText: 'k2\n' });
    expect(await vcsFileContents('svn', wc, undefined, 'sub/b.txt', MAX)).toMatchObject({ status: 'D', oldText: 'b1\n' });
  });

  test('moves files onto a changelist, between changelists and off them', async () => {
    for (const rel of ['a.txt', '한글.txt', 'icon@2x.txt']) write(wc, rel, 'changed\n');
    const lists = async () => (await listVcs('svn', wc, undefined, false)).files.map((f) => `${f.path} [${f.changelist ?? ''}]`);

    await svnSetChangelist(wc, ['a.txt', '한글.txt', 'icon@2x.txt'], '작업');
    expect(await lists()).toEqual(['a.txt [작업]', 'icon@2x.txt [작업]', '한글.txt [작업]']);
    await svnSetChangelist(wc, ['한글.txt'], 'other');
    await svnSetChangelist(wc, ['icon@2x.txt'], null);
    expect(await lists()).toEqual(['a.txt [작업]', 'icon@2x.txt []', '한글.txt [other]']);
    await expect(svnSetChangelist(wc, ['no-such.txt'], 'other')).rejects.toThrow(/not found|don't exist/);
    // Only paths inside the session folder: no climbing out, no absolute paths.
    for (const bad of ['../a.txt', 'sub/../../a.txt', 'sub\\..\\..\\a.txt', path.join(wc, 'a.txt'), '/etc/x', '\\\\server\\share\\x']) {
      await expect(svnSetChangelist(wc, [bad], 'other')).rejects.toThrow(/Invalid path/);
    }
  });

  test('a hidden unversioned folder is one ignored entry, not listed file by file', async () => {
    write(wc, 'Temp/a/1.txt', '1\n');
    write(wc, 'Temp/2.txt', '2\n');
    write(wc, 'new.txt', 'n\n');
    write(wc, 'a.txt', 'a2\n');
    const hide = ['/Temp/', 'a.txt'];

    expect(summary((await listVcs('svn', wc, undefined, true, hide)).files)).toEqual(['A Temp/ (ignored)', 'M a.txt (excluded)', 'A new.txt (unversioned)']);
    expect(summary((await listVcs('svn', wc, undefined, false, hide)).files)).toEqual(['M a.txt (excluded)', 'A new.txt (unversioned)']);
  });

  test('a revision number compares with that revision, including committed changes', async () => {
    write(wc, '한글.txt', 'k2\n');
    svn('commit', '-q', '-m', 'r2');
    expect((await listVcs('svn', wc, undefined, false)).files).toEqual([]);

    const list = await listVcs('svn', wc, 'r1', false);
    expect(list.base).toBe('r1');
    expect(summary(list.files)).toEqual(['M 한글.txt']);
    expect(await vcsFileContents('svn', wc, '1', '한글.txt', MAX)).toMatchObject({ oldText: 'k1\n', newText: 'k2\n' });
    await expect(listVcs('svn', wc, 'yesterday', false)).rejects.toThrow(/Invalid svn revision/);
  });
});
