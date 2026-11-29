import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { downloadArtifact } = require('@electron/get');
const { path7za } = require('7zip-bin');
const pkg = require('electron/package.json');

let checksums;
try {
  checksums = require('electron/checksums.json');
} catch {
  checksums = undefined;
}

const distDir = path.resolve('node_modules/electron/dist');
const relBinaryPath =
  process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? 'Electron.app/Contents/MacOS/Electron'
      : 'electron';
const exePath = path.join(distDir, relBinaryPath);
const versionFile = path.join(distDir, 'version');

const installedVersion = fs.existsSync(versionFile)
  ? fs.readFileSync(versionFile, 'utf8').trim().replace(/^v/i, '')
  : null;

if (fs.existsSync(exePath) && installedVersion === pkg.version) {
  console.log(`Electron v${pkg.version} binary already present:`, exePath);
  process.exit(0);
}

console.log(
  installedVersion && installedVersion !== pkg.version
    ? `Replacing Electron binary v${installedVersion} -> v${pkg.version}...`
    : `Downloading/extracting Electron v${pkg.version}...`
);

const zipPath = await downloadArtifact({
  version: pkg.version,
  artifactName: 'electron',
  checksums,
  platform: process.platform,
  arch: process.arch,
});

if (fs.existsSync(distDir)) {
  fs.rmSync(distDir, { recursive: true, force: true });
}
fs.mkdirSync(distDir, { recursive: true });
cp.execFileSync(path7za, ['x', zipPath, `-o${distDir}`, '-y'], { stdio: 'inherit' });
fs.writeFileSync(path.resolve('node_modules/electron/path.txt'), relBinaryPath);
console.log(`Electron v${pkg.version} ready at:`, exePath);
