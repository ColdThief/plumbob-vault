import * as esbuild from 'esbuild';
import fs from 'node:fs';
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
    entryPoints: ['src/main/webview-preload.ts'],
    outfile: 'dist-electron/webview-preload.cjs',
  }),
  esbuild.build({
    ...commonOptions,
    entryPoints: ['src/main/scan-worker.ts'],
    outfile: 'dist-electron/scan-worker.cjs',
  }),
]);

console.log('Built Electron main, preload, webview-preload, and scan-worker bundles.');
