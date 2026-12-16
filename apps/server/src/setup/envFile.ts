import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_PASSCODE_MIN_LENGTH, SETUP_FIELDS, type SetupFieldDef } from '@cgel/shared';

const ASSIGNMENT_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
const NEEDS_QUOTES_RE = /[\s#"'\\]/;
const CONTROL_CHAR_RE = /[\r\n\0]/;

const FIELD_BY_KEY = new Map<string, SetupFieldDef>(SETUP_FIELDS.map((f) => [f.key, f]));

/** 解析單一 .env 值（支援雙引號跳脫、單引號、未加引號與行尾註解） */
export function parseEnvValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') return '';

  if (trimmed.startsWith('"')) {
    let out = '';
    for (let i = 1; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (ch === '\\' && i + 1 < trimmed.length) {
        const next = trimmed[i + 1]!;
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === '"' || next === '\\') out += next;
        else out += '\\' + next;
        i++;
      } else if (ch === '"') {
        break;
      } else {
        out += ch;
      }
    }
    return out;
  }

  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end === -1 ? trimmed.slice(1) : trimmed.slice(1, end);
  }

  // 未加引號的值：遇到 # 之後視為註解（與 Node --env-file 一致）
  const commentIdx = trimmed.indexOf('#');
  const withoutComment = commentIdx === -1 ? trimmed : trimmed.slice(0, commentIdx);
  return withoutComment.trim();
}

/** 將值格式化成 .env 賦值右側；含空白、#、引號、反斜線時以雙引號包住並跳脫 */
export function formatEnvValue(value: string): string {
  if (!NEEDS_QUOTES_RE.test(value)) return value;
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

/** 解析 .env 內容為 key -> value Map（同名 key 以最後一行覆蓋） */
export function parseEnvContent(content: string): Map<string, string> {
  const result = new Map<string, string>();
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = ASSIGNMENT_RE.exec(line);
    if (!m) continue;
    const key = m[1]!;
    const rawVal = m[2] ?? '';
    result.set(key, parseEnvValue(rawVal));
  }
  return result;
}

/**
 * 套用更新到既有 .env 內容：
 * - 保留所有註解、空行、順序與不在 updates 中的未知 key
 * - 既有的 key 原地替換（若有重複定義則保留最後一個位置並移除前面重複行）
 * - 清除（值為 null 或 ''）＝刪掉那一行
 * - 原本不存在的 key 加在檔尾
 */
export function applyEnvUpdates(baseContent: string, updates: Record<string, string | null>): string {
  const rawLines = baseContent === '' ? [] : baseContent.replace(/\r\n/g, '\n').split('\n');
  // 去掉因結尾換行產生的最後一個空字串，寫回時統一補結尾換行
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  // 記錄每個要更新的 key 最後出現的行號
  const lastIndexByKey = new Map<string, number>();
  const lineKeys: Array<string | null> = rawLines.map((line, idx) => {
    if (!line.trim() || line.trimStart().startsWith('#')) return null;
    const m = ASSIGNMENT_RE.exec(line);
    if (!m) return null;
    const key = m[1]!;
    if (Object.hasOwn(updates, key)) {
      lastIndexByKey.set(key, idx);
    }
    return key;
  });

  const outLines: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const key = lineKeys[i];
    if (!key || !Object.hasOwn(updates, key)) {
      outLines.push(rawLines[i]!);
      continue;
    }
    const nextVal = updates[key];
    // 清除：刪掉這一行
    if (!nextVal) {
      continue;
    }
    // 同名 key 若有多行，只保留最後一個位置並原地替換
    if (lastIndexByKey.get(key) === i) {
      outLines.push(`${key}=${formatEnvValue(nextVal)}`);
    }
  }

  // 原本檔案裡沒有的 key 加在檔尾
  for (const [key, val] of Object.entries(updates)) {
    if (val === null || val === '') continue;
    if (!lastIndexByKey.has(key)) {
      outLines.push(`${key}=${formatEnvValue(val)}`);
    }
  }

  return outLines.length === 0 ? '' : `${outLines.join('\n')}\n`;
}

export interface EnvFsOps {
  existsSync: typeof fs.existsSync;
  readFileSync: (p: string, enc: BufferEncoding) => string;
  mkdirSync: typeof fs.mkdirSync;
  writeFileSync: typeof fs.writeFileSync;
  chmodSync: typeof fs.chmodSync;
  renameSync: typeof fs.renameSync;
  unlinkSync: typeof fs.unlinkSync;
}

const defaultFsOps: EnvFsOps = {
  existsSync: fs.existsSync,
  readFileSync: (p, enc) => fs.readFileSync(p, enc),
  mkdirSync: fs.mkdirSync,
  writeFileSync: fs.writeFileSync,
  chmodSync: fs.chmodSync,
  renameSync: fs.renameSync,
  unlinkSync: fs.unlinkSync,
};

/** 讀取 .env 檔；檔案不存在時回傳空 Map（不建立檔案） */
export function readEnvFile(envPath: string, fsOps: EnvFsOps = defaultFsOps): Map<string, string> {
  if (!fsOps.existsSync(envPath)) return new Map();
  return parseEnvContent(fsOps.readFileSync(envPath, 'utf8'));
}

/**
 * 第一次以 .env.example 建立 .env 時，把範本裡有預設值的設定行（例如 PORT=3300、HOST、BROUTER_URL）改成註解，
 * 避免「未自訂」卻被當成「已設定」，讓預設值維持在未設定狀態。
 */
export function commentOutExampleDefaults(content: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  return lines
    .map((line) => {
      if (!line.trim() || line.trimStart().startsWith('#')) return line;
      const m = ASSIGNMENT_RE.exec(line);
      if (!m) return line;
      return parseEnvValue(m[2] ?? '') === '' ? line : `# ${line}`;
    })
    .join('\n');
}

/**
 * 原子化更新 .env（同目錄暫存檔 + 0600 權限 + rename）。
 * .env 不存在時以 examplePath（.env.example）為底；寫入或 rename 失敗時清除暫存檔，不留半個檔。
 */
export function updateEnvFile(opts: {
  envPath: string;
  examplePath?: string;
  updates: Record<string, string | null>;
  fsOps?: EnvFsOps;
}): Map<string, string> {
  const fsOps = opts.fsOps ?? defaultFsOps;
  let baseContent = '';
  if (fsOps.existsSync(opts.envPath)) {
    baseContent = fsOps.readFileSync(opts.envPath, 'utf8');
  } else if (opts.examplePath && fsOps.existsSync(opts.examplePath)) {
    baseContent = commentOutExampleDefaults(fsOps.readFileSync(opts.examplePath, 'utf8'));
  }

  const nextContent = applyEnvUpdates(baseContent, opts.updates);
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

  return parseEnvContent(nextContent);
}

export type ValidationResult =
  | { ok: true; normalized: Record<string, string | null> }
  | { ok: false; code: 'setup_unknown_key' | 'setup_invalid_value'; message: string };

/**
 * 驗證並正規化 PUT /api/setup/fields 的 values：
 * - 只接受 SETUP_FIELDS 白名單內的 key
 * - 前後空白去掉；空字串轉為 null（代表清除）
 * - ADMIN_PASSCODE 不可清除、至少 ADMIN_PASSCODE_MIN_LENGTH 字元；首次設定必填
 * - PORT 若有值必須是 1024–65535 整數
 * - GARMIN_STORE_URL 若有值必須是 https 網址
 */
export function validateSetupValues(
  values: Record<string, string>,
  opts: { firstRun: boolean },
): ValidationResult {
  const normalized: Record<string, string | null> = {};

  for (const [key, rawValue] of Object.entries(values)) {
    const def = FIELD_BY_KEY.get(key);
    if (!def) {
      return { ok: false, code: 'setup_unknown_key', message: `不認識的設定欄位：${key}` };
    }
    if (CONTROL_CHAR_RE.test(rawValue)) {
      return { ok: false, code: 'setup_invalid_value', message: `${def.label} 不可包含換行字元` };
    }
    // Node 的 --env-file 解析不支援雙引號內的 \" 跳脫，含 " 或 \ 的值重啟後會被截斷，直接拒收
    if (/["\\]/.test(rawValue)) {
      return { ok: false, code: 'setup_invalid_value', message: `${def.label} 不可包含雙引號 " 或反斜線 \\` };
    }

    const trimmed = rawValue.trim();

    if (key === 'ADMIN_PASSCODE') {
      if (trimmed === '') {
        return { ok: false, code: 'setup_invalid_value', message: '主辦人密碼不可清除' };
      }
      if (trimmed.length < ADMIN_PASSCODE_MIN_LENGTH) {
        return {
          ok: false,
          code: 'setup_invalid_value',
          message: `主辦人密碼至少需要 ${ADMIN_PASSCODE_MIN_LENGTH} 個字`,
        };
      }
      normalized[key] = trimmed;
      continue;
    }

    if (trimmed === '') {
      normalized[key] = null;
      continue;
    }

    if (key === 'PORT') {
      if (!/^\d+$/.test(trimmed)) {
        return { ok: false, code: 'setup_invalid_value', message: '伺服器埠號必須是 1024 到 65535 的整數' };
      }
      const port = Number(trimmed);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return { ok: false, code: 'setup_invalid_value', message: '伺服器埠號必須是 1024 到 65535 的整數' };
      }
      normalized[key] = String(port);
      continue;
    }

    if (key === 'GARMIN_STORE_URL') {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(trimmed);
      } catch {
        return {
          ok: false,
          code: 'setup_invalid_value',
          message: 'Garmin 商店網址必須是 https:// 開頭的正確網址',
        };
      }
      if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname) {
        return {
          ok: false,
          code: 'setup_invalid_value',
          message: 'Garmin 商店網址必須是 https:// 開頭的正確網址',
        };
      }
      normalized[key] = trimmed;
      continue;
    }

    normalized[key] = trimmed;
  }

  if (opts.firstRun && !normalized['ADMIN_PASSCODE']) {
    return { ok: false, code: 'setup_invalid_value', message: '首次設定必須填寫主辦人密碼' };
  }

  return { ok: true, normalized };
}
