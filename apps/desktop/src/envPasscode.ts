import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_PASSCODE_MIN_LENGTH } from '@cgel/shared';

const ASSIGNMENT_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const NEEDS_QUOTES_RE = /[\s#"'\\]/;
const CONTROL_CHAR_RE = /[\r\n\0]/;
const ADMIN_PASSCODE_KEY = 'ADMIN_PASSCODE';

export type PasscodeValidationResult =
  | { ok: true; passcode: string }
  | { ok: false; message: string };

/**
 * 驗證桌面版「重設主辦人密碼」輸入的新密碼與確認密碼。
 * 規則與 packages/shared（ADMIN_PASSCODE_MIN_LENGTH）及 server setup/envFile.ts 一致。
 */
export function validateNewPasscode(passcode: unknown, confirm: unknown): PasscodeValidationResult {
  if (typeof passcode !== 'string' || typeof confirm !== 'string') {
    return { ok: false, message: '請輸入新密碼並再輸入一次確認' };
  }
  if (CONTROL_CHAR_RE.test(passcode) || CONTROL_CHAR_RE.test(confirm)) {
    return { ok: false, message: '主辦人密碼不可包含換行字元' };
  }
  // Node --env-file 不支援雙引號內的 \" 跳脫，含 " 或 \ 會造成重啟後截斷
  if (/["\\]/.test(passcode)) {
    return { ok: false, message: '主辦人密碼不可包含雙引號 " 或反斜線 \\' };
  }
  const trimmed = passcode.trim();
  if (trimmed === '') {
    return { ok: false, message: '請輸入主辦人密碼' };
  }
  if (trimmed.length < ADMIN_PASSCODE_MIN_LENGTH) {
    return { ok: false, message: `主辦人密碼至少需要 ${ADMIN_PASSCODE_MIN_LENGTH} 個字` };
  }
  if (trimmed !== confirm.trim()) {
    return { ok: false, message: '兩次輸入的密碼不一樣' };
  }
  return { ok: true, passcode: trimmed };
}

/** 格式化 .env 值；含空白、#、引號或反斜線時以雙引號包住 */
export function formatEnvValue(value: string): string {
  if (!NEEDS_QUOTES_RE.test(value)) return value;
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

/** 第一次從 .env.example 建立 .env 時，將範本有預設值的設定改為註解 */
export function commentOutExampleDefaults(content: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  return lines
    .map((line) => {
      if (!line.trim() || line.trimStart().startsWith('#')) return line;
      const m = ASSIGNMENT_RE.exec(line);
      if (!m) return line;
      const rawVal = (m[2] ?? '').trim();
      const withoutInlineComment = rawVal.startsWith('"') || rawVal.startsWith("'")
        ? rawVal
        : rawVal.split('#')[0]!.trim();
      return withoutInlineComment === '' ? line : `# ${line}`;
    })
    .join('\n');
}

/**
 * 只更新 .env 內容中的 ADMIN_PASSCODE：
 * - 保留其他所有設定行、註解、空行與順序
 * - 既有 ADMIN_PASSCODE 原地替換（重複定義時只保留最後一個位置）
 * - 原本沒有 ADMIN_PASSCODE 時加在檔尾
 */
export function applyAdminPasscodeToEnv(baseContent: string, passcode: string): string {
  const rawLines = baseContent === '' ? [] : baseContent.replace(/\r\n/g, '\n').split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  let lastPasscodeIndex = -1;
  const lineKeys: Array<string | null> = rawLines.map((line, idx) => {
    if (!line.trim() || line.trimStart().startsWith('#')) return null;
    const m = ASSIGNMENT_RE.exec(line);
    if (!m) return null;
    const key = m[1]!;
    if (key === ADMIN_PASSCODE_KEY) lastPasscodeIndex = idx;
    return key;
  });

  const formattedLine = `${ADMIN_PASSCODE_KEY}=${formatEnvValue(passcode)}`;
  const outLines: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (lineKeys[i] !== ADMIN_PASSCODE_KEY) {
      outLines.push(rawLines[i]!);
      continue;
    }
    if (i === lastPasscodeIndex) {
      outLines.push(formattedLine);
    }
  }

  if (lastPasscodeIndex === -1) {
    outLines.push(formattedLine);
  }

  return `${outLines.join('\n')}\n`;
}

export interface EnvWriteFsOps {
  existsSync: typeof fs.existsSync;
  readFileSync: (p: string, enc: BufferEncoding) => string;
  mkdirSync: typeof fs.mkdirSync;
  writeFileSync: typeof fs.writeFileSync;
  chmodSync: typeof fs.chmodSync;
  renameSync: typeof fs.renameSync;
  unlinkSync: typeof fs.unlinkSync;
}

const defaultFsOps: EnvWriteFsOps = {
  existsSync: fs.existsSync,
  readFileSync: (p, enc) => fs.readFileSync(p, enc),
  mkdirSync: fs.mkdirSync,
  writeFileSync: fs.writeFileSync,
  chmodSync: fs.chmodSync,
  renameSync: fs.renameSync,
  unlinkSync: fs.unlinkSync,
};

/**
 * 原子化更新 .env 裡的 ADMIN_PASSCODE（同目錄暫存檔 + 0600 權限 + rename）。
 * 若 .env 尚未存在且提供了 examplePath，會以 .env.example 為底（預設值改為註解）。
 */
export function writeAdminPasscodeEnvFile(opts: {
  envPath: string;
  examplePath?: string;
  passcode: string;
  fsOps?: EnvWriteFsOps;
}): void {
  updateEnvFile(opts, (content) => applyAdminPasscodeToEnv(content, opts.passcode));
}

export type PortKey = 'PORT' | 'BROUTER_PORT';

/** 只替換指定埠號，保留其他行、原始換行格式及行尾註解。 */
export function writePortEnvFile(envPath: string, key: PortKey, port: number): void {
  updateEnvFile({ envPath }, (content) => {
    const line = /^([ \t]*(?:export[ \t]+)?(PORT|BROUTER_PORT)[ \t]*=[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^#\r\n]*?)([ \t]*(?:#.*)?)$/gm;
    let found = false;
    const updated = content.replace(line, (whole, prefix, name, suffix) => {
      if (name !== key) return whole;
      found = true;
      return prefix + port + suffix;
    });
    if (found) return updated;
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const separator = content && !content.endsWith('\n') ? eol : '';
    return content + separator + key + '=' + port + eol;
  });
}

function updateEnvFile(
  opts: { envPath: string; examplePath?: string; fsOps?: EnvWriteFsOps },
  update: (content: string) => string,
): void {
  const fsOps = opts.fsOps ?? defaultFsOps;
  let baseContent = '';
  if (fsOps.existsSync(opts.envPath)) {
    baseContent = fsOps.readFileSync(opts.envPath, 'utf8');
  } else if (opts.examplePath && fsOps.existsSync(opts.examplePath)) {
    baseContent = commentOutExampleDefaults(fsOps.readFileSync(opts.examplePath, 'utf8'));
  }

  const nextContent = update(baseContent);
  const dir = path.dirname(opts.envPath);
  fsOps.mkdirSync(dir, { recursive: true });

  const tmpPath = path.join(dir, `.env.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    fsOps.writeFileSync(tmpPath, nextContent, { encoding: 'utf8', mode: 0o600 });
    fsOps.chmodSync(tmpPath, 0o600);
    fsOps.renameSync(tmpPath, opts.envPath);
  } catch (err) {
    try {
      fsOps.unlinkSync(tmpPath);
    } catch {
      // 暫存檔可能還沒建立，略過
    }
    throw err;
  }
}
