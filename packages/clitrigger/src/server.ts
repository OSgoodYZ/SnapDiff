// SnapDiff's server side inside CLITrigger (bundled to server.mjs).
import type { Request, Response } from 'express';
import { toUnifiedPatch } from '@snapdiff/core';
import type { ExtensionContext } from './host-types.js';
import { SessionDiffs, type SessionState } from './sessions.js';
import { detectVcs, listVcs, svnSetChangelist, vcsFileContents, type VcsMode } from './vcs.js';

export function activate(ctx: ExtensionContext): void {
  const scanOptions = (projectId?: string) => ({
    ignore: ctx.settings.get<string[]>('ignore', projectId) ?? [],
    maxFileBytes: ctx.settings.get<number>('maxFileBytes', projectId),
  });
  const diffs = new SessionDiffs(ctx.dataDir, () => ctx.settings.get<string>('storeDir') ?? '', scanOptions);

  ctx.sessions.onStart((s) => diffs.onSessionStart(s.id, s.projectId, s.workDir));
  ctx.sessions.onDeleted((id) => diffs.deleteSession(id));

  function sessionOf(sessionId: string) {
    const session = ctx.sessions.get(sessionId);
    if (!session) throw Object.assign(new Error('Session not found'), { status: 404 });
    return session;
  }

  /** Session + its diff state; sessions that predate the install get a baseline now. */
  async function resolve(sessionId: string): Promise<{ projectId: string; state: SessionState }> {
    const session = sessionOf(sessionId);
    return { projectId: session.projectId, state: await diffs.ensureState(session.id, session.projectId, session.workDir) };
  }

  const handle = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    fn(req, res).catch((err: Error & { status?: number }) => {
      res.status(err.status ?? 400).json({ error: err.message });
    });
  };
  const fromParam = (req: Request) => (typeof req.query.from === 'string' && req.query.from ? req.query.from : undefined);
  const pages = (s: SessionState) => ({ baseAt: s.baseAt, captures: s.captures });
  /** ?mode=git|svn compares with a commit / revision (?base=, default HEAD / BASE); no mode = the session snapshot. */
  const vcsParams = (req: Request) => ({
    mode: req.query.mode === 'git' || req.query.mode === 'svn' ? (req.query.mode as VcsMode) : null,
    base: typeof req.query.base === 'string' ? req.query.base : undefined,
    ignored: req.query.ignored === '1',
  });

  ctx.router.get('/sessions/:id/vcs', handle(async (req, res) => {
    res.json(await detectVcs(sessionOf(req.params.id).workDir));
  }));

  ctx.router.get('/sessions/:id/changes', handle(async (req, res) => {
    const vcs = vcsParams(req);
    if (vcs.mode) {
      const session = sessionOf(req.params.id);
      const { files, truncated, base } = await listVcs(vcs.mode, session.workDir, vcs.base, vcs.ignored, scanOptions(session.projectId).ignore);
      res.json({ files, truncated, base });
      return;
    }
    const { projectId, state } = await resolve(req.params.id);
    const { files, truncated } = await diffs.listChanges(state, projectId, fromParam(req));
    res.json({ ...pages(state), files, truncated });
  }));

  ctx.router.get('/sessions/:id/file', handle(async (req, res) => {
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    const vcs = vcsParams(req);
    let contents;
    if (vcs.mode) {
      const session = sessionOf(req.params.id);
      const maxFileBytes = ctx.settings.get<number>('maxFileBytes', session.projectId) ?? 2 * 1024 * 1024;
      contents = rel ? await vcsFileContents(vcs.mode, session.workDir, vcs.base, rel, maxFileBytes, scanOptions(session.projectId).ignore) : null;
    } else {
      const { projectId, state } = await resolve(req.params.id);
      contents = rel ? await diffs.fileContents(state, projectId, rel, fromParam(req)) : null;
    }
    if (!contents) { res.status(404).json({ error: 'File has no changes' }); return; }
    res.json(contents);
  }));

  /** Body { paths, changelist }: moves the files onto that svn changelist; changelist null takes them off. */
  ctx.router.post('/sessions/:id/changelist', handle(async (req, res) => {
    const { paths, changelist } = (req.body ?? {}) as { paths?: unknown; changelist?: unknown };
    const validName = changelist === null || (typeof changelist === 'string' && changelist !== '' && !changelist.startsWith('-'));
    if (!Array.isArray(paths) || !paths.length || !paths.every((p) => typeof p === 'string' && p) || !validName) {
      throw new Error('Expected { paths: string[], changelist: string | null }');
    }
    await svnSetChangelist(sessionOf(req.params.id).workDir, paths as string[], changelist as string | null);
    res.json({ ok: true });
  }));

  /** Body { source }: the mode the panel shows for this session's project; git / svn projects skip the start snapshot. */
  ctx.router.post('/sessions/:id/source', handle(async (req, res) => {
    const source = (req.body ?? {}).source;
    if (source !== 'snapshot' && source !== 'git' && source !== 'svn') throw new Error('Expected { source: "snapshot" | "git" | "svn" }');
    await diffs.setSource(sessionOf(req.params.id).projectId, source);
    res.json({ ok: true });
  }));

  ctx.router.get('/sessions/:id/patch', handle(async (req, res) => {
    const { projectId, state } = await resolve(req.params.id);
    res.json({ patch: await diffs.patch(state, projectId, fromParam(req)) });
  }));

  ctx.router.post('/sessions/:id/capture', handle(async (req, res) => {
    const { projectId } = await resolve(req.params.id);
    res.json(pages(await diffs.capture(req.params.id, projectId)));
  }));

  // MCP: what a session changed, for agents (works on any folder, git or not).
  const sessionArg = { session_id: { type: 'string' as const, description: 'CLITrigger session id' } };
  const fromArg = { from: { type: 'string' as const, optional: true, description: 'capture id; omitted = since the session started' } };
  ctx.mcp.registerTool('changed_files', {
    description: 'Files a CLITrigger session changed since it started (or since a capture). Works without git.',
    args: { ...sessionArg, ...fromArg },
  }, async (a) => {
    const { projectId, state } = await resolve(String(a.session_id));
    const { files } = await diffs.listChanges(state, projectId, a.from as string | undefined);
    return { files: files.map((f) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions, binary: f.binary })), captures: state.captures };
  });
  ctx.mcp.registerTool('diff', {
    description: 'Unified diff of a CLITrigger session\'s changes (one file, or all files when path is omitted).',
    args: { ...sessionArg, ...fromArg, path: { type: 'string', optional: true, description: 'file path relative to the session folder' } },
  }, async (a) => {
    const { projectId, state } = await resolve(String(a.session_id));
    if (!a.path) return (await diffs.patch(state, projectId, a.from as string | undefined)) || '(no changes)';
    const c = await diffs.fileContents(state, projectId, String(a.path), a.from as string | undefined);
    if (!c) return '(no changes in this file)';
    return c.binary || c.tooLarge ? `${c.path}: ${c.binary ? 'binary' : 'too large'} file changed` : toUnifiedPatch(c.path, c.oldText, c.newText);
  });
  ctx.mcp.registerTool('capture', {
    description: 'Take a capture point for a CLITrigger session, so later diffs can start from now.',
    args: sessionArg,
  }, async (a) => {
    const { projectId } = await resolve(String(a.session_id));
    return pages(await diffs.capture(String(a.session_id), projectId));
  });
}
