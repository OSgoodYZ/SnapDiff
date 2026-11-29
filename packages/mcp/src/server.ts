import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { UserError, changedFiles, createSnapshot, deleteSnapshot, listSnapshots, patch } from './ops.js';

/** Tool output cap, so a huge diff can't flood the client's context. */
export const MAX_OUTPUT_CHARS = 200_000;

export function truncate(text: string, max = MAX_OUTPUT_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n\n… truncated (${text.length - max} more characters). Narrow it down with \`path\`.`;
}

async function run(fn: () => Promise<unknown>) {
  try {
    const out = await fn();
    const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
    return { content: [{ type: 'text' as const, text: truncate(text) }] };
  } catch (err) {
    const message = err instanceof UserError ? err.message : `snapdiff failed: ${err instanceof Error ? err.message : String(err)}`;
    return { content: [{ type: 'text' as const, text: message }], isError: true };
  }
}

const dir = z.string().describe('Absolute path of the folder (any folder — git, SVN or no version control).');
const from = z.string().optional().describe('Snapshot id to compare from. Default: the latest snapshot of the folder.');
const to = z.string().optional().describe('Snapshot id to compare to, or "now". Default: "now" (the folder as it is).');

export function buildServer(): McpServer {
  const server = new McpServer({ name: 'snapdiff', version: '0.1.0' });

  server.registerTool('snapshot_create', {
    description: 'Take a snapshot of a folder so later changes can be diffed against it. Works without git. The folder itself is never modified.',
    inputSchema: z.object({ dir, label: z.string().optional().describe('Optional note, e.g. "before refactor".') }),
  }, ({ dir, label }) => run(() => createSnapshot(dir, label)));

  server.registerTool('snapshot_list', {
    description: 'List snapshots of a folder, oldest first.',
    inputSchema: z.object({ dir }),
  }, ({ dir }) => run(() => listSnapshots(dir)));

  server.registerTool('diff_files', {
    description: 'Files changed between two points (default: latest snapshot → now), with status (A/M/D) and +/- line counts.',
    inputSchema: z.object({ dir, from, to }),
  }, ({ dir, from, to }) => run(() => changedFiles(dir, from, to)));

  server.registerTool('diff_file', {
    description: 'Unified diff (git-apply compatible) of one changed file, or of every changed file when path is omitted.',
    inputSchema: z.object({ dir, path: z.string().optional().describe('File path relative to dir.'), from, to }),
  }, ({ dir, path, from, to }) => run(() => patch(dir, { from, to, path })));

  server.registerTool('snapshot_delete', {
    description: 'Delete one snapshot of a folder and free the space it alone used.',
    inputSchema: z.object({ dir, id: z.string() }),
  }, ({ dir, id }) => run(() => deleteSnapshot(dir, id)));

  return server;
}
