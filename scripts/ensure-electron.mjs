import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { downloadArtifact } = require('@electron/get');
const { path7za } = require('7zip-bin');
const pkg = require('electron/package.json');
const checksums = require('electron/checksums.json');

const distDir = path.resolve('node_modules/electron/dist');
const exePath = path.join(distDir, 'electron.exe');

if (fs.existsSync(exePath)) {
  console.log('Electron binary already present:', exePath);
  process.exit(0);
}

console.log(`Downloading/extracting Electron v${pkg.version}...`);
const zipPath = await downloadArtifact({
  version: pkg.version,
  artifactName: 'electron',
  checksums,
  platform: process.platform,
  arch: process.arch,
});

fs.mkdirSync(distDir, { recursive: true });
cp.execFileSync(path7za, ['x', zipPath, `-o${distDir}`, '-y'], { stdio: 'inherit' });
fs.writeFileSync(path.resolve('node_modules/electron/path.txt'), 'electron.exe');
console.log('Electron ready at:', exePath);
