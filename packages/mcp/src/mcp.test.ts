import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { buildServer, truncate } from './server.js';

let tmp: string;
let work: string;
let client: Client;

const write = (rel: string, text: string) => {
  const f = path.join(work, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean };
  return { text: r.content[0].text, isError: !!r.isError };
}
const json = async (name: string, args: Record<string, unknown>) => JSON.parse((await call(name, args)).text);

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snapdiff-mcp-'));
  process.env.SNAPDIFF_HOME = path.join(tmp, 'home');
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await buildServer().connect(st);
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(ct);
});

afterAll(async () => {
  await client.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  work = fs.mkdtempSync(path.join(tmp, 'work-'));
});

describe('snapdiff MCP tools', () => {
  test('lists the five tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['diff_file', 'diff_files', 'snapshot_create', 'snapshot_delete', 'snapshot_list']);
  });

  test('snapshot → edit → diff_files / diff_file, in a folder without git', async () => {
    write('a.txt', 'one\ntwo\n');
    write('gone.txt', 'bye\n');
    const snap = await json('snapshot_create', { dir: work, label: 'before' });
    expect(snap).toMatchObject({ label: 'before', fileCount: 2 });

    write('a.txt', 'one\nTWO\nthree\n');
    fs.rmSync(path.join(work, 'gone.txt'));
    write('new/b.txt', 'hello\n');

    const diff = await json('diff_files', { dir: work });
    expect(diff.from).toBe(snap.id);
    expect(diff.to).toBe('now');
    expect(diff.files.map((f: { status: string; path: string; additions: number; deletions: number }) => [f.status, f.path, f.additions, f.deletions]))
      .toEqual([['M', 'a.txt', 2, 1], ['D', 'gone.txt', 0, 1], ['A', 'new/b.txt', 1, 0]]);

    const one = await call('diff_file', { dir: work, path: 'a.txt' });
    expect(one.text).toContain('--- a/a.txt');
    expect(one.text).toContain('+TWO');
    const all = await call('diff_file', { dir: work });
    expect(all.text).toContain('+++ b/new/b.txt');
  });

  test('snapshot → snapshot comparison, list and delete', async () => {
    write('f.txt', '1\n');
    const s1 = await json('snapshot_create', { dir: work });
    write('f.txt', '2\n');
    const s2 = await json('snapshot_create', { dir: work });
    write('f.txt', '3\n');

    const between = await json('diff_files', { dir: work, from: s1.id, to: s2.id });
    expect(between.files.map((f: { path: string }) => f.path)).toEqual(['f.txt']);
    expect((await call('diff_file', { dir: work, path: 'f.txt', from: s1.id, to: s2.id })).text).toContain('+2');

    expect((await json('snapshot_list', { dir: work })).map((s: { id: string }) => s.id)).toEqual([s1.id, s2.id]);
    expect(await json('snapshot_delete', { dir: work, id: s1.id })).toEqual({ deleted: true });
    expect((await json('snapshot_list', { dir: work })).map((s: { id: string }) => s.id)).toEqual([s2.id]);
  });

  test('rejects relative dirs, unknown snapshots and paths outside the folder', async () => {
    expect(await call('snapshot_create', { dir: 'relative/path' })).toEqual({ text: 'dir must be an absolute path', isError: true });
    expect((await call('diff_files', { dir: work })).text).toMatch(/no snapshots of this folder yet/);

    write('x.txt', 'x\n');
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
    await json('snapshot_create', { dir: work });
    expect((await call('diff_files', { dir: work, from: 'nope' })).isError).toBe(true);
    const out = await call('diff_file', { dir: work, path: '../secret.txt' });
    expect(out.text).toBe('(no changes in ../secret.txt)');
    expect(out.text).not.toContain('secret\n');
  });

  test('a snapshot of another folder cannot be used as a comparison side', async () => {
    write('x.txt', 'x\n');
    const other = fs.mkdtempSync(path.join(tmp, 'other-'));
    fs.writeFileSync(path.join(other, 'y.txt'), 'y\n');
    const foreign = await json('snapshot_create', { dir: other });
    await json('snapshot_create', { dir: work });
    const r = await call('diff_files', { dir: work, from: foreign.id });
    expect(r).toEqual({ text: `unknown snapshot for this folder: ${foreign.id}`, isError: true });
  });

  test('never writes inside the target folder', async () => {
    write('a.txt', 'a\n');
    const before = fs.readdirSync(work, { recursive: true }).sort();
    await json('snapshot_create', { dir: work });
    await call('diff_files', { dir: work });
    expect(fs.readdirSync(work, { recursive: true }).sort()).toEqual(before);
  });
});

test('truncate caps output and says so', () => {
  const t = truncate('x'.repeat(50), 10);
  expect(t.startsWith('x'.repeat(10))).toBe(true);
  expect(t).toMatch(/truncated \(40 more characters\)/);
  expect(truncate('short', 10)).toBe('short');
});
