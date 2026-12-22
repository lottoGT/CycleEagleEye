/**
 * Garmin 設定碼（`<origin>#<6 位數配對碼>`）純函式：格式化與解析。
 * 格式範例：`https://demo-mac.example.ts.net#071713`
 */

export interface GarminSetupCodeParts {
  serverUrl: string;
  pairingCode: string;
}

const HASH_PATTERN = /[#＃]/g;
const PAIRING_CODE_PATTERN = /^\d{6}$/;

function trimAllWhitespace(raw: string): string {
  return raw.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
}

/** 正規化伺服器網址：去前後空白與尾端斜線，限 http:// 或 https:// 且不可含空白或井號。 */
export function normalizeGarminServerUrl(raw: string): string | null {
  let s = trimAllWhitespace(raw);
  if (!s) return null;
  s = s.replace(/\/+$/, '');
  if (!s || /[\s\u3000#＃]/.test(s)) return null;
  const lower = s.toLowerCase();
  if (lower.startsWith('https://')) {
    return s.length > 8 ? s : null;
  }
  if (lower.startsWith('http://')) {
    return s.length > 7 ? s : null;
  }
  return null;
}

/** 正規化配對碼：去前後空白，限定剛好 6 位 ASCII 數字。 */
export function normalizeGarminPairingCode(raw: string): string | null {
  const s = trimAllWhitespace(raw);
  return PAIRING_CODE_PATTERN.test(s) ? s : null;
}

/** 組合 Garmin 設定碼：`<origin>#<6 位數配對碼>`。origin 或配對碼無效時回傳空字串。 */
export function formatGarminSetupCode(origin: string, pairingCode: string): string {
  const serverUrl = normalizeGarminServerUrl(origin);
  const code = normalizeGarminPairingCode(pairingCode);
  if (!serverUrl || !code) return '';
  return `${serverUrl}#${code}`;
}

/**
 * 解析 Garmin 設定碼，容忍前後空白、尾端斜線（如 `https://host/#123456`）與全形井號 `＃`。
 */
export function parseGarminSetupCode(raw: string): GarminSetupCodeParts | null {
  const s = trimAllWhitespace(raw);
  if (!s) return null;
  const matches = s.match(HASH_PATTERN);
  if (!matches || matches.length !== 1) return null;
  const idx = s.search(HASH_PATTERN);
  const serverUrl = normalizeGarminServerUrl(s.slice(0, idx));
  const pairingCode = normalizeGarminPairingCode(s.slice(idx + 1));
  if (!serverUrl || !pairingCode) return null;
  return { serverUrl, pairingCode };
}
