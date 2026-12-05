import * as esbuild from 'esbuild';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';

const outDir = path.resolve('dist-electron');
fs.mkdirSync(outDir, { recursive: true });

const commonOptions = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: [
    'electron',
    'sql.js',
    '7zip-bin',
    'node-unrar-js',
    'adm-zip',
    '@ghostery/adblocker',
  ],
};

await Promise.all([
  esbuild.build({
    ...commonOptions,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist-electron/main.cjs',
  }),
  esbuild.build({
    ...commonOptions,
    entryPoints: ['src/main/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
  }),
  esbuild.build({
    ...commonOptions,
    external: ['electron'],
    entryPoints: ['src/main/webview-preload.ts'],
    outfile: 'dist-electron/webview-preload.cjs',
  }),
  esbuild.build({
    ...commonOptions,
    // scan-worker.cjs runs unpacked from app.asar.unpacked/dist-electron/ inside a Node
    // worker_thread where app.asar/node_modules is NOT resolvable. Bundle every non-builtin
    // dependency (such as pure-JS adm-zip) directly into scan-worker.cjs.
    external: [],
    entryPoints: ['src/main/scan-worker.ts'],
    outfile: 'dist-electron/scan-worker.cjs',
  }),
]);

// Build-time safety guard: ensure scan-worker.cjs only ever require()s Node built-in modules
const workerBundle = fs.readFileSync(path.join(outDir, 'scan-worker.cjs'), 'utf8');
const allowedBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith('node:') ? m.slice(5) : `node:${m}`)),
]);
const externalRequires = [];
for (const match of workerBundle.matchAll(/\brequire\(\s*(['"])([^'"]+)\1\s*\)/g)) {
  const mod = match[2];
  if (!allowedBuiltins.has(mod)) {
    externalRequires.push(mod);
  }
}
if (externalRequires.length > 0) {
  throw new Error(
    `dist-electron/scan-worker.cjs contains non-builtin require() calls that will fail inside app.asar.unpacked: ${[...new Set(externalRequires)].join(', ')}`
  );
}

console.log('Built Electron main, preload, webview-preload, and scan-worker bundles.');
