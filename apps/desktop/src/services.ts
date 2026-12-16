import fs from 'node:fs';
import path from 'node:path';
import { SUPERVISED_ENV } from '@cgel/shared';
import { spawnLogged, type LoggedChild } from './childProcess.js';
import type { DesktopPaths } from './config.js';
import { detectExistingBrouter } from './probe.js';
import type { LaunchSpec } from './supervisor.js';

/**
 * 啟動 server 的指令。和根目錄 `npm start`（apps/server：`tsx --env-file-if-exists=../../.env src/index.ts`）相同效果，
 * 但用 `node --import tsx` 讓 server 就是我們直接啟動的那個 PID（tsx CLI 會再開一層子行程，SIGKILL 時孫行程會留下）。
 * .env 用 paths.envFile（支援 CGEL_ENV_FILE）；Node 的 --env-file 不會覆寫已存在的環境變數，所以測試用的 PORT=3650 優先。
 */
export function buildServerLaunch(
  paths: DesktopPaths,
  nodeBinary: string,
  baseEnv: NodeJS.ProcessEnv,
  port: number,
): LaunchSpec {
  return {
    command: nodeBinary,
    args: [`--env-file-if-exists=${paths.envFile}`, '--import', 'tsx', path.relative(paths.serverDir, paths.serverEntry)],
    cwd: paths.serverDir,
    env: { ...baseEnv, [SUPERVISED_ENV]: '1' },
    port,
  };
}

export function webDistExists(paths: DesktopPaths): boolean {
  return fs.existsSync(paths.webDistIndex);
}

/** 第一次開啟（apps/web/dist 不存在）時跑 `npm run build`；輸出寫到 data/logs/build.log。 */
export function startWebBuild(
  paths: DesktopPaths,
  npmBinary: string,
  env: NodeJS.ProcessEnv,
  onOutput: (text: string) => void,
): LoggedChild {
  return spawnLogged(npmBinary, ['run', 'build'], {
    cwd: paths.repoRoot,
    env,
    logFile: path.join(paths.logsDir, 'build.log'),
    onOutput,
  });
}

export type BrouterStartResult =
  | { status: 'missing' }
  | { status: 'conflict' }
  | { status: 'already-running' }
  | { status: 'started'; handle: LoggedChild };

/**
 * data/brouter 存在且埠沒人在聽 → 用 scripts/brouter-start.sh 啟動（腳本最後用 exec，PID 就是 Java）。
 * 不存在就略過（儀表板會顯示沒安裝）。
 */
export async function maybeStartBrouter(
  paths: DesktopPaths,
  port: number,
  env: NodeJS.ProcessEnv,
): Promise<BrouterStartResult> {
  const existing = await detectExistingBrouter(port);
  if (existing === 'conflict') return { status: 'conflict' };
  if (existing === 'external') return { status: 'already-running' };
  if (!fs.existsSync(paths.brouterDir)) return { status: 'missing' };
  const handle = spawnLogged('bash', [paths.brouterStartScript], {
    cwd: paths.repoRoot,
    env: { ...env, BROUTER_PORT: String(port) },
    logFile: paths.brouterLogFile,
  });
  return { status: 'started', handle };
}
