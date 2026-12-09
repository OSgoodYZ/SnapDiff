import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { SessionDiffs } from './sessions.js';

let tmp: string;
let work: string;
let diffs: SessionDiffs;

const write = (rel: string, text: string) => {
  const f = path.join(work, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snapdiff-ext-'));
  work = path.join(tmp, 'work');
  fs.mkdirSync(work);
  diffs = new SessionDiffs(path.join(tmp, 'data'), () => '', () => ({}));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function started(id = 's1') {
  await diffs.onSessionStart(id, 'p1', work);
  const state = await diffs.getState(id);
  if (!state) throw new Error('no state');
  return state;
}

describe('SessionDiffs', () => {
  test('changes since start, with +/- counts and both file sides', async () => {
    write('keep.txt', 'same\n');
    write('edit.txt', 'a\nb\n');
    const state = await started();
    write('edit.txt', 'a\nB\nc\n');
    write('new.txt', 'hello\n');

    const { files } = await diffs.listChanges(state, 'p1');
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['edit.txt', 'M', 2, 1],
      ['new.txt', 'A', 1, 0],
    ]);
    const c = await diffs.fileContents(state, 'p1', 'edit.txt');
    expect(c).toMatchObject({ oldText: 'a\nb\n', newText: 'a\nB\nc\n' });
  });

  test('+/- counts follow every edit (cached by content, not by path)', async () => {
    write('edit.txt', 'a\n');
    const state = await started();
    const counts = async () => (await diffs.listChanges(state, 'p1')).files.map((f) => [f.additions, f.deletions]);
    write('edit.txt', 'a\nb\n');
    expect(await counts()).toEqual([[1, 0]]);
    write('edit.txt', 'x\n');
    expect(await counts()).toEqual([[1, 1]]);
    write('edit.txt', 'a\nb\n'); // back to the first edit
    expect(await counts()).toEqual([[1, 0]]);
  });

  test('projects whose panel uses git / svn skip the start snapshot (kept across restarts); snapshot mode still gets one', async () => {
    write('a.txt', 'x\n');
    await diffs.setSource('p1', 'svn');
    await diffs.onSessionStart('s1', 'p1', work);
    expect(await diffs.getState('s1')).toBeNull();
    await diffs.onSessionStart('other', 'p2', work); // other projects unchanged
    expect(await diffs.getState('other')).not.toBeNull();

    const restarted = new SessionDiffs(path.join(tmp, 'data'), () => '', () => ({}));
    await restarted.onSessionStart('s2', 'p1', work);
    expect(await restarted.getState('s2')).toBeNull();
    // Switching that session to snapshot mode takes its baseline then.
    expect(await restarted.ensureState('s2', 'p1', work)).toMatchObject({ sessionId: 's2' });

    await restarted.setSource('p1', 'snapshot');
    await restarted.onSessionStart('s3', 'p1', work);
    expect(await restarted.getState('s3')).not.toBeNull();
  });

  test('the start promise resolves only after the baseline is saved (edits right after it are seen)', async () => {
    write('a.txt', 'before\n');
    await diffs.onSessionStart('fast', 'p1', work);
    // What a CLI does the instant it spawns:
    write('a.txt', 'after\n');
    write('boot.txt', 'new\n');
    const state = (await diffs.getState('fast'))!;
    expect((await diffs.listChanges(state, 'p1')).files.map((f) => `${f.status} ${f.path}`)).toEqual(['M a.txt', 'A boot.txt']);
  });

  test('a pattern added after the start hides its files (not shown as deleted) in list, contents and patch', async () => {
    const ignore: string[] = [];
    diffs = new SessionDiffs(path.join(tmp, 'data'), () => '', () => ({ ignore }));
    write('build/out.txt', 'o1\n');
    write('src.txt', 's1\n');
    const state = await started();
    write('build/out.txt', 'o2\n');
    write('src.txt', 's2\n');
    ignore.push('/build/');

    expect((await diffs.listChanges(state, 'p1')).files.map((f) => `${f.status} ${f.path}`)).toEqual(['M src.txt']);
    expect(await diffs.fileContents(state, 'p1', 'build/out.txt')).toBeNull();
    expect(await diffs.patch(state, 'p1')).not.toContain('build/out.txt');
  });

  test('a second start (restart/resume) keeps the original baseline', async () => {
    write('f.txt', 'v1\n');
    const first = await started();
    write('f.txt', 'v2\n');
    const second = await started();
    expect(second.base).toBe(first.base);
    expect((await diffs.listChanges(second, 'p1')).files.map((f) => f.path)).toEqual(['f.txt']);
  });

  test('capture pages compare from the capture; unknown ids are refused', async () => {
    write('f.txt', '1\n');
    await started();
    write('f.txt', '2\n');
    const state = await diffs.capture('s1', 'p1');
    expect(state.captures).toHaveLength(1);
    write('g.txt', 'new\n');

    const sinceCapture = await diffs.listChanges(state, 'p1', state.captures[0].id);
    expect(sinceCapture.files.map((f) => f.path)).toEqual(['g.txt']);
    const sinceStart = await diffs.listChanges(state, 'p1');
    expect(sinceStart.files.map((f) => f.path)).toEqual(['f.txt', 'g.txt']);
    await expect(diffs.listChanges(state, 'p1', 'some-other-snapshot')).rejects.toThrow(/unknown capture/);
  });

  test('fileContents only serves paths the comparison reports', async () => {
    write('a.txt', 'x\n');
    fs.writeFileSync(path.join(tmp, 'outside.txt'), 'secret');
    const state = await started();
    expect(await diffs.fileContents(state, 'p1', '../outside.txt')).toBeNull();
    expect(await diffs.fileContents(state, 'p1', 'a.txt')).toBeNull(); // unchanged
  });

  test('ensureState gives sessions that started before install a baseline', async () => {
    write('a.txt', 'x\n');
    const state = await diffs.ensureState('old', 'p1', work);
    expect(state.base).toBeTruthy();
    expect((await diffs.listChanges(state, 'p1')).files).toEqual([]);
  });

  test('patch covers every changed text file', async () => {
    write('a.txt', '1\n');
    const state = await started();
    write('a.txt', '2\n');
    write('b.txt', 'b\n');
    const patch = await diffs.patch(state, 'p1');
    expect(patch).toContain('--- a/a.txt');
    expect(patch).toContain('+++ b/b.txt');
  });

  test('deleting a session removes its state and snapshots', async () => {
    write('a.txt', 'x\n');
    await started();
    await diffs.capture('s1', 'p1');
    await diffs.deleteSession('s1');
    expect(await diffs.getState('s1')).toBeNull();
    const snaps = fs.readdirSync(path.join(tmp, 'data', 'store', 'snapshots'));
    expect(snaps).toEqual([]);
  });
});
