# SnapDiff

Snapshot any folder and see what changed since — **with or without git**. GitHub-style diff view (split / unified, word-level highlights, expandable context), an MCP server for coding agents, and an extension for [CLITrigger](https://github.com/HyperAITeam/CLITrigger) terminal sessions.

> **한국어 요약** — 아무 폴더(git, SVN, 버전관리 없음)나 스냅샷을 찍어 두고 이후 바뀐 내용을 GitHub PR 화면처럼(좌우 분할/통합, 단어 강조, 문맥 펼치기) 보여줍니다. 에이전트용 MCP 서버·CLI와 CLITrigger 세션 Diff 확장을 함께 제공합니다.

![SnapDiff in a CLITrigger session, wide panel](docs/images/clitrigger-panel-wide.png)

## Why

`git diff` answers "what changed since the last commit" — only inside a git repo, and only relative to commits. When an AI agent works in a folder you often want "what did *this session* change", in folders that may not be git repos at all (SVN working copies, plain folders, generated projects). SnapDiff keeps its own content-addressed snapshots outside the folder and diffs against them.

## Packages

| Package | What it is |
|---|---|
| [`@snapdiff/core`](packages/core) | Snapshot store (content-addressed, gzip, dedup, stat cache, `.gitignore` aware) and diff computation (hunks, word highlights, context expansion, git-apply compatible patches). |
| [`@snapdiff/react`](packages/react) | React diff viewer: `DiffView`, `FileList`, `DiffWorkspace`. Themeable through `--sd-*` CSS variables, light/dark built in. |
| [`@snapdiff/mcp`](packages/mcp) | `snapdiff-mcp` (stdio MCP server) and `snapdiff` (CLI). |
| [`packages/clitrigger`](packages/clitrigger) | Builds the CLITrigger extension folder: per-session baseline at start, capture points, responsive Diff panel. |

> Status: early (0.x). Not published to npm — use it from source (below).

## Build

```bash
git clone https://github.com/OSgoodYZ/SnapDiff.git
cd SnapDiff
npm install
npm run build      # all packages, the CLITrigger extension folder and the playground
npm test           # vitest
```

Requires Node.js 22+.

## CLI

```bash
node packages/mcp/dist/cli.js snap  /path/to/folder --label "before"
# … edit files …
node packages/mcp/dist/cli.js diff  /path/to/folder            # changed files, +/- counts
node packages/mcp/dist/cli.js diff  /path/to/folder --patch    # unified diff
node packages/mcp/dist/cli.js diff  /path/to/folder --path src/app.ts
node packages/mcp/dist/cli.js list  /path/to/folder
```

Snapshots are stored in `~/.snapdiff` (override with `SNAPDIFF_HOME`). The folder itself is never written to.

## MCP server

Register with Claude Code (any MCP client works the same way — it is a stdio server):

```bash
claude mcp add snapdiff -- node /absolute/path/to/SnapDiff/packages/mcp/dist/mcp.js
```

| Tool | Description |
|---|---|
| `snapshot_create` | Snapshot a folder (optional label). |
| `snapshot_list` | Snapshots of a folder, oldest first. |
| `diff_files` | Changed files between two points (default: latest snapshot → now) with status and +/- counts. |
| `diff_file` | Unified diff of one file, or of all changed files. |
| `snapshot_delete` | Delete a snapshot and free the space only it used. |

Only absolute folder paths are accepted, a snapshot of one folder can't be compared with another folder, and only paths that the comparison reports are ever read. Output is capped at 200 KB.

## CLITrigger extension

**Install** (CLITrigger v0.2.87+): open a session window's **Diff** and click **Install SnapDiff** — or **Settings (bottom left) → Extensions → Install from GitHub** → `OSgoodYZ/SnapDiff`. Turn it on, restart. CLITrigger downloads the latest [release](https://github.com/OSgoodYZ/SnapDiff/releases) zip; **Check for updates / Update** and an opt-in **Auto-update** toggle keep it current (updates apply on restart).

**Manually** (CLITrigger v0.2.85+): download `snapdiff-clitrigger-<version>.zip` from the releases page, unzip, then **Settings → Extensions** → enter the full path of the unzipped `snapdiff` folder → **Add**, turn it on, restart.

**From source** (while developing SnapDiff):

```bash
npm run build     # at the repo root; the extension folder is packages/clitrigger/dist-extension/snapdiff
```

Add that folder by its full path with *load in place* checked; rebuild and restart CLITrigger to pick up changes.

The session window's **Diff** button then shows what the session changed since it started, in any project folder.

- The baseline snapshot is taken right before the CLI process starts (CLITrigger waits up to 3 s for it), so the CLI's first edits are never baked into the baseline. Projects whose Diff panel was last shown in Git or SVN mode skip it (a big working copy took seconds and gigabytes); switching such a session to Snapshot mode takes its baseline at that moment.
- 📷 captures a point in time; each capture becomes a page ("since capture #n").
- **Snapshot | Git | SVN** (one at a time, remembered per project): Git compares the folder with `HEAD` or any ref you type (branch, tag, hash); SVN with the working copy's `BASE` (offline) or a revision number you type (`1200` / `r1200`, needs the server). Uses the `git` / `svn` command line; a mode is off when the folder isn't that kind of working copy. Captures, patch copy and +/− counts are snapshot-only.
- File list: flat or grouped by folder (single-child folders merged; groups and folders start collapsed), with *Unversioned*, *Locally deleted* and (optionally, Git/SVN) *Ignored* sections. In SVN mode, files in an svn changelist (`svn changelist NAME FILE`, or TortoiseSVN's *Move to changelist*) get a group per changelist; drag files (or the selection, or a folder) onto another changelist group to move them there, or onto *Changes* to take them off (`svn changelist` / `--remove`).
- Shift-click selects a range of files, Ctrl-click adds or removes one; ↑/↓ move through the list, Shift+↑/↓ extend the selection. Right-click a file (or the selection) or a folder to exclude it (the files, their folders, or their extensions): the pattern is added to this project's *Ignore patterns* setting (remove it there). In Git/SVN mode the patterns hide unversioned files (a hidden unversioned folder isn't walked) and move versioned changes to a collapsed *Excluded changes* group at the bottom — they would still be committed, so they are set apart, never hidden.
- Ctrl+F finds text in the shown diff (Enter / Shift+Enter: next / previous, Esc closes; the selected text is the query). Ctrl+wheel zooms the panel only.
- Narrow panel: file list on top + unified view. Wide (≥ 900 px): file list on the left + split view. Drag the file list's right edge, or the split view's right line-number gutter, to resize; double-click resets.
- Settings (app-wide, overridable per project): ignore patterns, max file size, default view; snapshot store folder (app-wide).
- MCP tools inside CLITrigger: `snapdiff_changed_files`, `snapdiff_diff`, `snapdiff_capture` (by session id).

| Docked | Wide |
|---|---|
| ![docked](docs/images/clitrigger-panel-docked.png) | ![wide](docs/images/clitrigger-panel-wide.png) |

## Library use

```ts
import { compareManifests, diffText } from '@snapdiff/core';
import { openStore } from '@snapdiff/core/node';
import { DiffView } from '@snapdiff/react';
import '@snapdiff/react/styles.css';

const store = openStore('/somewhere/outside/the/folder');
const base = await store.snapshot('/my/folder');
// … later …
const now = await store.scan('/my/folder');
const changed = compareManifests(base, now);          // [{ path, status: 'A'|'M'|'D', binary, tooLarge }]
const diff = diffText(oldText, newText);              // hunks with line numbers + word segments
// <DiffView diff={diff} oldText={oldText} mode="split" />
```

`examples/playground` (`cd examples/playground && npx vite`) renders two sample folders side by side.

## How it works

- **Snapshots**: every file's content is stored once by SHA-256 (gzip), and a snapshot is a JSON manifest of path → hash. Unchanged files are not re-hashed (size + mtime stat cache, with a racy-write window like git's).
- **Ignores**: `.git`, `.svn`, `.hg`, `node_modules`, `dist`, `build`, `.vs`, `.idea`, `obj`, Unity's `Library`/`Temp`/`Logs`/`UserSettings` (at the root), … plus every `.gitignore` in the tree, plus your own patterns. Files over the size limit (default 2 MiB) are tracked by hash only.
- **Diff**: line diff via [jsdiff](https://github.com/kpdecker/jsdiff); word highlights only on paired lines that are actually similar; whitespace-insensitive mode matches `git diff -w`.

## Releasing the CLITrigger extension

1. Bump `version` in `packages/clitrigger/package.json` and commit.
2. Tag `v<version>` and push the tag. The `Release CLITrigger extension` workflow checks the tag matches the version, runs the tests, builds `snapdiff-clitrigger-<version>.zip` (one top-level `snapdiff/` folder) and creates the GitHub Release with it attached. CLITrigger picks the release asset whose name contains `clitrigger`.

`npm run release:extension` builds the same zip locally (`packages/clitrigger/release/`).

## License

[MIT](LICENSE)
