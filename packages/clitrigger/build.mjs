// Builds the CLITrigger extension folder: dist-extension/snapdiff/
//   clitrigger-extension.json  server.mjs  client.js  package.json  README.md
// That folder is what CLITrigger installs (folder / .tgz via `npm pack` / npm).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgs = path.resolve(here, '..');
const out = path.join(here, 'dist-extension', 'snapdiff');
const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

const sourceAliases = [
  { find: /^@snapdiff\/core\/node$/, replacement: path.join(pkgs, 'core/src/node/index.ts') },
  { find: /^@snapdiff\/core$/, replacement: path.join(pkgs, 'core/src/index.ts') },
  { find: /^@snapdiff\/react\/styles\.css/, replacement: path.join(pkgs, 'react/src/styles.css') },
  { find: /^@snapdiff\/react$/, replacement: path.join(pkgs, 'react/src/index.ts') },
];

fs.rmSync(out, { recursive: true, force: true });

// Server: one self-contained ESM file for Node (deps inlined, node: builtins external).
await build({
  configFile: false,
  logLevel: 'warn',
  root: here,
  resolve: { alias: sourceAliases },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: path.join(here, 'src/server.ts'),
    outDir: out,
    emptyOutDir: false,
    minify: false,
    rollupOptions: { output: { format: 'es', entryFileNames: 'server.mjs' } },
  },
});

// Client: one ESM file; React comes from the host via the shims.
await build({
  configFile: false,
  logLevel: 'warn',
  root: here,
  plugins: [react()],
  define: { 'process.env.NODE_ENV': '"production"' },
  resolve: {
    alias: [
      { find: /^react$/, replacement: path.join(here, 'src/shims/react.ts') },
      { find: /^react\/jsx-runtime$/, replacement: path.join(here, 'src/shims/jsx-runtime.ts') },
      ...sourceAliases,
    ],
  },
  build: {
    outDir: out,
    emptyOutDir: false,
    lib: { entry: path.join(here, 'src/client.tsx'), formats: ['es'], fileName: () => 'client.js' },
  },
});

const manifest = {
  id: 'snapdiff',
  version,
  apiVersion: 1,
  displayName: 'SnapDiff',
  description: 'Diff view for terminal sessions in any folder (git, SVN or none): what changed since the session started, with capture points.',
  descriptionKo: undefined,
  server: 'server.mjs',
  client: 'client.js',
  contributes: {
    sessionPanel: { id: 'diff', title: 'Diff', titleKo: 'Diff', replacesBuiltin: 'diff' },
    mcpTools: true,
    settings: [
      { key: 'ignore', type: 'string[]', default: [], title: 'Ignore patterns', titleKo: '제외 패턴',
        description: 'gitignore syntax, one per line. Added to .gitignore and the built-in excludes (node_modules, .git, .svn, dist, …).',
        descriptionKo: 'gitignore 문법, 한 줄에 하나. .gitignore와 기본 제외(node_modules, .git, .svn, dist 등)에 더해집니다.' },
      { key: 'maxFileBytes', type: 'number', default: 2097152, min: 1024, title: 'Max file size to diff (bytes)', titleKo: '비교할 최대 파일 크기 (바이트)',
        description: 'Larger files are only reported as changed.', descriptionKo: '더 큰 파일은 바뀌었다는 것만 표시합니다.' },
      { key: 'defaultMode', type: 'enum', enum: ['auto', 'split', 'unified'], default: 'auto', title: 'Default view', titleKo: '기본 보기',
        description: 'auto: unified when the panel is narrow, split when wide.', descriptionKo: 'auto: 패널이 좁으면 통합, 넓으면 분할.' },
      { key: 'storeDir', type: 'string', default: '', scope: 'app', title: 'Snapshot store folder', titleKo: '스냅샷 저장 폴더',
        description: 'Empty = inside CLITrigger\'s extension data folder.', descriptionKo: '비우면 CLITrigger 확장 데이터 폴더 안에 저장합니다.' },
    ],
  },
};
delete manifest.descriptionKo;
fs.writeFileSync(path.join(out, 'clitrigger-extension.json'), JSON.stringify(manifest, null, 2) + '\n');

fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({
  name: '@snapdiff/clitrigger',
  version,
  description: 'SnapDiff extension for CLITrigger',
  type: 'module',
  license: 'MIT',
  files: ['clitrigger-extension.json', 'server.mjs', 'client.js', 'README.md'],
}, null, 2) + '\n');

fs.writeFileSync(path.join(out, 'README.md'), `# SnapDiff for CLITrigger

Install in CLITrigger: Settings (bottom left) → Extensions → npm package → \`@snapdiff/clitrigger\`, then restart.
`);

console.log(`built ${path.relative(process.cwd(), out)} (v${version})`);
