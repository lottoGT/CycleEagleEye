/**
 * 車手取回密碼的雜湊、比對與名字正規化。
 * 只用 Node 內建 crypto.scrypt，每位車手獨立隨機 salt，比對用 timingSafeEqual。
 * 絕不把明文密碼寫進 log 或錯誤訊息。
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SALT_BYTES = 16;
const MAX_MEM = 64 * 1024 * 1024;
const HASH_PREFIX = 'scrypt';

// 用於找不到車手或未設密碼時的等時運算，避免從回應時間推測帳號是否存在
const DUMMY_SALT = Buffer.alloc(SALT_BYTES, 0x5a);
const DUMMY_HASH = Buffer.alloc(KEY_LEN, 0xa5);

/** 名字比對規則：前後空白去掉、不分大小寫 */
export function normalizeRiderName(name: string): string {
  return name.trim().toLowerCase();
}

function deriveKey(password: string, salt: Buffer, keylen: number, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N, r, p, maxmem: MAX_MEM }, (err, derived) => {
      if (err) reject(new Error('password derivation failed'));
      else resolve(derived);
    });
  });
}

/** 產生含獨立 salt 的 scrypt 雜湊字串 */
export async function hashRecoveryPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await deriveKey(password, salt, KEY_LEN, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `${HASH_PREFIX}$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

interface ParsedHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== HASH_PREFIX) return null;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N <= 0 || r <= 0 || p <= 0) {
    return null;
  }
  const saltHex = parts[4]!;
  const hashHex = parts[5]!;
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return null;
  if (saltHex.length % 2 !== 0 || hashHex.length % 2 !== 0) return null;
  const salt = Buffer.from(saltHex, 'hex');
  const hash = Buffer.from(hashHex, 'hex');
  if (salt.length === 0 || hash.length === 0) return null;
  return { N, r, p, salt, hash };
}

/** 比對取回密碼。storedHash 為 null 或格式不符時仍執行一次 scrypt 以減少時序差異 */
export async function verifyRecoveryPassword(password: string, storedHash: string | null): Promise<boolean> {
  const parsed = storedHash ? parseHash(storedHash) : null;
  if (!parsed) {
    const dummy = await deriveKey(password, DUMMY_SALT, KEY_LEN, SCRYPT_N, SCRYPT_R, SCRYPT_P);
    timingSafeEqual(dummy, DUMMY_HASH);
    return false;
  }
  const derived = await deriveKey(password, parsed.salt, parsed.hash.length, parsed.N, parsed.r, parsed.p);
  return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
}
