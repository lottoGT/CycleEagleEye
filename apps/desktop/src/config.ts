import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_PORT = 3300;
export const BROUTER_DEFAULT_PORT = 17777;

/**
 * 從 startDir 往上尋找包含 package.json 且有 workspaces 欄位的專案根目錄。
 */
export function findRepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  while (true) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const raw = fs.readFileSync(pkgPath, 'utf8');
        const pkg = JSON.parse(raw) as { workspaces?: unknown };
        if (Array.isArray(pkg.workspaces)) {
          return current;
        }
      } catch {
        // 忽略損壞的 package.json，繼續往上找
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`找不到專案根目錄（含 workspaces 的 package.json），起始路徑：${startDir}`);
    }
    current = parent;
  }
}

/**
 * 解析 .env 檔案內容為鍵值對。
 * 支援空行、# 註解、export 前綴、單引號與雙引號值（含常見跳脫）以及非引號內的行尾註解。
 */
export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const cleaned = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIndex = cleaned.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = cleaned.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    const rawVal = cleaned.slice(eqIndex + 1).trim();
    if (!rawVal) {
      result[key] = '';
      continue;
    }

    if (rawVal.startsWith('"')) {
      let val = '';
      let escaped = false;
      for (let i = 1; i < rawVal.length; i++) {
        const ch = rawVal[i]!;
        if (escaped) {
          if (ch === 'n') val += '\n';
          else if (ch === 'r') val += '\r';
          else if (ch === 't') val += '\t';
          else val += ch;
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          break;
        } else {
          val += ch;
        }
      }
      result[key] = val;
    } else if (rawVal.startsWith("'")) {
      const end = rawVal.indexOf("'", 1);
      result[key] = end === -1 ? rawVal.slice(1) : rawVal.slice(1, end);
    } else {
      // 非引號值：移除 " #..." 行尾註解
      const commentIdx = rawVal.search(/\s+#/);
      const val = commentIdx === -1 ? rawVal : rawVal.slice(0, commentIdx);
      result[key] = val.trim();
    }
  }
  return result;
}

/**
 * .env 位置：與 apps/server/src/config.ts 相同規則（環境變數 CGEL_ENV_FILE 優先，相對路徑以專案根目錄為準）。
 */
export function resolveEnvFile(repoRoot: string, env: NodeJS.ProcessEnv): string {
  const custom = env.CGEL_ENV_FILE?.trim();
  return custom ? path.resolve(repoRoot, custom) : path.join(repoRoot, '.env');
}

/**
 * 讀取 .env 檔（不存在或讀不到時回傳空物件）。
 */
export function readDotEnvFile(envFile: string): Record<string, string> {
  if (!fs.existsSync(envFile)) return {};
  try {
    return parseDotEnv(fs.readFileSync(envFile, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 解析埠號：優先使用環境變數 PORT，其次 .env 的 PORT，最後預設 3300。
 */
export function resolvePort(
  env: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
  defaultPort: number = DEFAULT_PORT,
): number {
  const candidates = [env.PORT, dotEnv.PORT];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.trim() === '') continue;
    const parsed = Number(candidate.trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return defaultPort;
}

/**
 * 解析資料目錄：與 apps/server/src/config.ts 規則一致（環境變數 DATA_DIR 優先，再 .env，預設 <repoRoot>/data）。
 */
export function resolveDataDir(
  repoRoot: string,
  env: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
): string {
  const raw = env.DATA_DIR?.trim() || dotEnv.DATA_DIR?.trim() || 'data';
  return path.resolve(repoRoot, raw);
}

/**
 * 解析 BRouter 埠號（支援環境變數或 .env 覆寫 BROUTER_PORT / BROUTER_URL，預設 17777）。
 */
export function resolveBrouterPort(
  env: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
): number {
  const portCandidate = env.BROUTER_PORT ?? dotEnv.BROUTER_PORT;
  if (portCandidate && portCandidate.trim() !== '') {
    const parsed = Number(portCandidate.trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  const urlCandidate = env.BROUTER_URL ?? dotEnv.BROUTER_URL;
  if (urlCandidate) {
    try {
      const u = new URL(urlCandidate);
      if (u.port) {
        const parsed = Number(u.port);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
          return parsed;
        }
      }
    } catch {
      // 忽略格式不正確的 URL
    }
  }
  return BROUTER_DEFAULT_PORT;
}

export interface DesktopPaths {
  repoRoot: string;
  envFile: string;
  dataDir: string;
  logsDir: string;
  serverLogFile: string;
  brouterLogFile: string;
  appIconFile: string;
  webDistDir: string;
  webDistIndex: string;
  serverDir: string;
  serverEntry: string;
  brouterDir: string;
  brouterJar: string;
  brouterStartScript: string;
}

export function resolveDesktopPaths(
  repoRoot: string,
  env: NodeJS.ProcessEnv,
  dotEnv: Record<string, string>,
): DesktopPaths {
  const dataDir = resolveDataDir(repoRoot, env, dotEnv);
  const logsDir = path.join(dataDir, 'logs');
  const webDistDir = env.CGEL_WEB_DIST?.trim()
    ? path.resolve(repoRoot, env.CGEL_WEB_DIST.trim())
    : path.join(repoRoot, 'apps', 'web', 'dist');
  return {
    repoRoot,
    envFile: resolveEnvFile(repoRoot, env),
    dataDir,
    logsDir,
    serverLogFile: path.join(logsDir, 'server.log'),
    brouterLogFile: path.join(logsDir, 'brouter.log'),
    appIconFile: path.join(repoRoot, 'assets', 'app-icon', 'icon-1024.png'),
    webDistDir,
    webDistIndex: path.join(webDistDir, 'index.html'),
    serverDir: path.join(repoRoot, 'apps', 'server'),
    serverEntry: path.join(repoRoot, 'apps', 'server', 'src', 'index.ts'),
    // scripts/brouter-start.sh 固定使用 <專案>/data/brouter，不跟 DATA_DIR 走
    brouterDir: path.join(repoRoot, 'data', 'brouter'),
    brouterJar: path.join(repoRoot, 'data', 'brouter', 'brouter.jar'),
    brouterStartScript: path.join(repoRoot, 'scripts', 'brouter-start.sh'),
  };
}

/** 從 Finder／Dock 開啟時 PATH 只有系統目錄，Homebrew 等常見安裝位置要自己補上 */
export const EXTRA_BIN_DIRS: readonly string[] = ['/opt/homebrew/bin', '/usr/local/bin'];

/**
 * 找系統的 node 執行檔（server 需要 Node 24 的 node:sqlite，不用 Electron 內建的 Node）。
 * 順序：CGEL_NODE_PATH → PATH → Homebrew／/usr/local。找不到回傳 null。
 */
export function findNodeBinary(
  env: NodeJS.ProcessEnv,
  isExecutable: (file: string) => boolean,
  extraDirs: readonly string[] = EXTRA_BIN_DIRS,
): string | null {
  const custom = env.CGEL_NODE_PATH?.trim();
  if (custom) return isExecutable(custom) ? custom : null;
  const dirs = [...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...extraDirs];
  for (const dir of dirs) {
    const candidate = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/**
 * 子行程用的 PATH：原本的 PATH 加上 node 所在目錄與常見安裝目錄（不重複、保留順序）。
 */
export function buildChildPath(
  currentPath: string | undefined,
  nodeBinary: string | null,
  extraDirs: readonly string[] = EXTRA_BIN_DIRS,
): string {
  const parts = (currentPath ?? '').split(path.delimiter).filter(Boolean);
  const wanted = [...(nodeBinary ? [path.dirname(nodeBinary)] : []), ...extraDirs];
  for (const dir of wanted) {
    if (!parts.includes(dir)) parts.push(dir);
  }
  return parts.join(path.delimiter);
}

export function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** server 讀 BROUTER_URL。改過本機埠時同步更新啟動參數，不改使用者的 URL 設定或遠端主機。 */
export function serverBrouterUrl(env: NodeJS.ProcessEnv, port: number): string {
  const raw = env.BROUTER_URL?.trim();
  if (!raw) return `http://127.0.0.1:${port}`;
  if (env.BROUTER_PORT?.trim()) {
    try {
      const url = new URL(raw);
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]') {
        url.port = String(port);
        return url.href.replace(/\/$/, '');
      }
    } catch {
      // 沿用原本設定，由 server 回報網址錯誤。
    }
  }
  return raw;
}
