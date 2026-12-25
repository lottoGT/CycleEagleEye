/**
 * update.json 的驗證。順序固定：大小 → Ed25519 簽章（原始位元組）→ 解析 → schema。
 * 簽章沒過的內容一律不解析。
 */
import { createPublicKey, verify } from 'node:crypto';
import {
  compareSemver,
  UPDATE_APP_ID,
  UPDATE_MANIFEST_FILE,
  UPDATE_MANIFEST_MAX_BYTES,
  UPDATE_SIGNATURE_FILE,
  UpdateManifest,
  updateDmgName,
} from '@cgel/shared';
import { UpdateError } from './errors.js';

const LATER = '目前版本照常可用，請稍後再試';

export function verifyManifest(raw: Buffer, signatureText: string, publicKeyB64: string): UpdateManifest {
  if (raw.length > UPDATE_MANIFEST_MAX_BYTES) throw new UpdateError('更新清單太大，不處理', LATER);
  const sigB64 = signatureText.trim();
  // Ed25519 簽章固定 64 位元組＝88 個 base64 字元
  const signature = /^[A-Za-z0-9+/]{86}==$/.test(sigB64) ? Buffer.from(sigB64, 'base64') : null;
  const key = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  if (!signature || !verify(null, raw, key, signature)) {
    throw new UpdateError('更新清單的簽章不正確，已拒絕', LATER);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new UpdateError('更新清單格式不正確', LATER);
  }
  const parsed = UpdateManifest.safeParse(json);
  if (!parsed.success) throw new UpdateError('更新清單格式不正確', LATER);
  return parsed.data;
}

export type Evaluation = { kind: 'update' } | { kind: 'current' } | { kind: 'incompatible'; reason: string };

function olderThan(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

export function evaluateUpdate(
  manifest: UpdateManifest,
  env: { currentVersion: string; arch: string; osVersion: string },
): Evaluation {
  if (manifest.appId !== UPDATE_APP_ID) return { kind: 'incompatible', reason: '更新清單不是這個程式的' };
  const order = compareSemver(manifest.version, env.currentVersion);
  if (order === null) return { kind: 'incompatible', reason: '版本號格式認不得' };
  if (order <= 0) return { kind: 'current' };
  if (manifest.arch !== env.arch) return { kind: 'incompatible', reason: '新版不支援這台電腦的晶片' };
  if (olderThan(env.osVersion, manifest.minMacOS)) {
    return { kind: 'incompatible', reason: `新版需要 macOS ${manifest.minMacOS} 以上` };
  }
  return { kind: 'update' };
}

/** base 是 https://github.com/<owner>/<repo>；清單裡的任何網址都不使用 */
export function updateUrls(base: string) {
  return {
    manifest: `${base}/releases/latest/download/${UPDATE_MANIFEST_FILE}`,
    signature: `${base}/releases/latest/download/${UPDATE_SIGNATURE_FILE}`,
    dmg: (version: string, arch: string) => `${base}/releases/download/v${version}/${updateDmgName(version, arch)}`,
  };
}
