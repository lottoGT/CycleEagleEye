import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findRepoRoot } from './config.js';
import { ensureMacAppBundle } from './macBundle.js';

const require = createRequire(import.meta.url);
const distDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(distDir, '..');
const repoRoot = findRepoRoot(distDir);

const electronBinary = require('electron') as string;
const binaryToLaunch =
  process.platform === 'darwin'
    ? ensureMacAppBundle({
        electronBinary,
        distDir,
        iconIcnsPath: path.join(repoRoot, 'assets', 'app-icon', 'AppIcon.icns'),
      })
    : electronBinary;

const child = spawn(binaryToLaunch, ['.', ...process.argv.slice(2)], {
  cwd: desktopDir,
  stdio: 'inherit',
  env: process.env,
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig);
  });
}

child.on('error', (err) => {
  console.error(`[desktop] 無法啟動 Electron：${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
