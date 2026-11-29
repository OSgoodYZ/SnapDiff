#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { UserError, changedFiles, createSnapshot, deleteSnapshot, listSnapshots, patch } from './ops.js';

const HELP = `snapdiff — snapshot any folder (git, SVN or none) and diff it later

Usage:
  snapdiff snap   <dir> [--label <text>]       take a snapshot
  snapdiff list   <dir>                        list snapshots, oldest first
  snapdiff diff   <dir> [--from <id>] [--to <id>|now] [--patch] [--path <file>]
                                               changed files (default: latest snapshot → now);
                                               --patch prints a unified diff, --path one file
  snapdiff delete <dir> <id>                   delete a snapshot
  snapdiff mcp                                 run the MCP server on stdio

Snapshots are stored in ~/.snapdiff (override with SNAPDIFF_HOME); the folder is never modified.`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      label: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
      patch: { type: 'boolean' }, path: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, dirArg, extra] = positionals;
  if (!cmd || values.help) { console.log(HELP); return cmd ? 0 : 1; }
  if (cmd === 'mcp') {
    const { serveStdio } = await import('./mcp.js');
    await serveStdio();
    return -1; // keep running
  }
  if (!dirArg) throw new UserError(`missing <dir>\n\n${HELP}`);
  const dir = path.resolve(dirArg);

  switch (cmd) {
    case 'snap': {
      const s = await createSnapshot(dir, values.label);
      console.log(`${s.id}  ${s.fileCount} files${s.label ? `  "${s.label}"` : ''}${s.skipped ? `  (${s.skipped} skipped)` : ''}${s.truncated ? '  (file limit reached)' : ''}`);
      return 0;
    }
    case 'list': {
      const list = await listSnapshots(dir);
      if (!list.length) console.log('(no snapshots)');
      for (const s of list) console.log(`${s.id}  ${s.createdAt}  ${s.fileCount} files${s.label ? `  "${s.label}"` : ''}`);
      return 0;
    }
    case 'diff': {
      if (values.patch || values.path) {
        process.stdout.write(await patch(dir, { from: values.from, to: values.to, path: values.path }));
        return 0;
      }
      const c = await changedFiles(dir, values.from, values.to);
      console.log(`${c.from} → ${c.to}`);
      if (!c.files.length) console.log('(no changes)');
      for (const f of c.files) {
        const counts = f.binary ? 'binary' : f.tooLarge ? 'too large' : `+${f.additions ?? '?'} -${f.deletions ?? '?'}`;
        console.log(`${f.status} ${f.path}  ${counts}`);
      }
      return 0;
    }
    case 'delete': {
      if (!extra) throw new UserError('missing <id>');
      console.log((await deleteSnapshot(dir, extra)).deleted ? 'deleted' : 'no such snapshot');
      return 0;
    }
    default:
      throw new UserError(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => { if (code >= 0) process.exitCode = code; },
  (err) => {
    console.error(err instanceof UserError || err?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? `snapdiff: ${err.message}` : err);
    process.exitCode = 1;
  },
);
