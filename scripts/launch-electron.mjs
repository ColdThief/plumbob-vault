import cp from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBinary = require('electron');

const env = { ...process.env };
// When launched from inside VS Code / Electron-based IDEs, ELECTRON_RUN_AS_NODE=1
// may be inherited, causing Electron to run as plain Node instead of a desktop app.
delete env.ELECTRON_RUN_AS_NODE;

const child = cp.spawn(electronBinary, ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
