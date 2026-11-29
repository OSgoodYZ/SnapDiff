#!/usr/bin/env node
// stdio MCP server: `snapdiff-mcp` (or `npx -y -p @snapdiff/mcp snapdiff-mcp`).
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { buildServer } from './server.js';

export async function serveStdio(): Promise<void> {
  await buildServer().connect(new StdioServerTransport());
}

// Run when executed directly (also via the npm bin shim), not when imported by the CLI.
const entry = process.argv[1]?.replace(/\\/g, '/') ?? '';
if (/(^|\/)(mcp\.js|snapdiff-mcp)(\.cmd)?$/.test(entry)) {
  serveStdio().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
