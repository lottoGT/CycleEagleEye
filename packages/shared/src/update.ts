/**
 * 程式內更新的契約：發布端（scripts/release）簽出的 update.json、桌面主行程↔server 的 IPC 訊息、
 * 以及主辦人頁面用的 REST 回應。不依賴 Node 或 DOM。
 */
import { z } from 'zod';

export const UPDATE_SCHEMA_VERSION = 1;
export const UPDATE_APP_ID = 'com.cycleeagleeye.desktop';
/** 發布簽章的 Ed25519 公鑰（SPKI DER 的 base64）。私鑰只在發布者的電腦上。 */
export const UPDATE_PUBLIC_KEY_SPKI_B64 = 'MCowBQYDK2VwAyEApJmPKDdUUASts25uP0gFmPYjF7rUjDc/vXpL4CatrjQ=';
export const UPDATE_MANIFEST_FILE = 'update.json';
export const UPDATE_SIGNATURE_FILE = 'update.json.sig';
export const UPDATE_MANIFEST_MAX_BYTES = 64 * 1024;
export const UPDATE_NOTES_MAX_CHARS = 4000;
export const UPDATE_DMG_MAX_BYTES = 4 * 1024 * 1024 * 1024;

const SEMVER_RE =
  /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-([0-9A-Za-z]{1,20}(?:\.[0-9A-Za-z]{1,20}){0,4}))?$/;

/** 完整 semver 比較（含預發行版）；任一邊格式認不得回 null */
export function compareSemver(a: string, b: string): number | null {
  const pa = SEMVER_RE.exec(a);
  const pb = SEMVER_RE.exec(b);
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return Math.sign(d);
  }
  const x = pa[4]?.split('.');
  const y = pb[4]?.split('.');
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const l = x[i];
    const r = y[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const ln = /^\d+$/.test(l);
    const rn = /^\d+$/.test(r);
    if (ln && rn) return Math.sign(Number(l) - Number(r));
    if (ln !== rn) return ln ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

export function updateDmgName(version: string, arch: string): string {
  return `CycleEagleEye-${version}-${arch}.dmg`;
}

export const UpdateManifest = z
  .object({
    schemaVersion: z.literal(UPDATE_SCHEMA_VERSION),
    appId: z.string().min(1).max(200),
    version: z.string().regex(SEMVER_RE),
    arch: z.enum(['arm64', 'x64']),
    minMacOS: z.string().regex(/^\d{1,3}(\.\d{1,3}){0,2}$/),
    dmgName: z.string().max(200),
    size: z.number().int().positive().max(UPDATE_DMG_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    publishedAt: z.string().datetime(),
    notes: z.string().max(UPDATE_NOTES_MAX_CHARS),
  })
  // 網址由程式組出，檔名只接受由版本與架構推得的固定格式
  .refine((m) => m.dmgName === updateDmgName(m.version, m.arch), { message: 'dmgName 與版本／架構不符' });
export type UpdateManifest = z.infer<typeof UpdateManifest>;

export const UpdateBlocker = z.enum(['live_event', 'video_rendering']);
export type UpdateBlocker = z.infer<typeof UpdateBlocker>;

export const UPDATE_BLOCKER_TEXT: Record<UpdateBlocker, string> = {
  live_event: '有進行中或 30 分鐘內要開始的活動，活動結束後才能安裝更新',
  video_rendering: '正在產生紀念影片，影片完成後才能安裝更新',
};

export const UpdatePhase = z.enum(['idle', 'checking', 'downloading', 'verifying', 'installing']);
export type UpdatePhase = z.infer<typeof UpdatePhase>;

export const UpdateProblem = z.object({ message: z.string(), next: z.string() });
export type UpdateProblem = z.infer<typeof UpdateProblem>;

export const DesktopUpdateStatus = z.object({
  currentVersion: z.string(),
  autoCheck: z.boolean(),
  phase: UpdatePhase,
  available: z
    .object({ version: z.string(), notes: z.string(), publishedAt: z.string(), size: z.number() })
    .nullable(),
  lastCheckedAt: z.number().nullable(),
  progress: z.object({ receivedBytes: z.number(), totalBytes: z.number() }).nullable(),
  error: UpdateProblem.nullable(),
  /** 沒辦法就地替換時的說明（已下載並打開 dmg） */
  manualInstall: z.string().nullable(),
});
export type DesktopUpdateStatus = z.infer<typeof DesktopUpdateStatus>;

/** GET API.update。supported=false：不是由安裝包版桌面程式啟動的 server，頁面不顯示任何更新介面 */
export const UpdateStatusResponse = z.object({
  supported: z.boolean(),
  status: DesktopUpdateStatus.nullable(),
  installBlocked: UpdateBlocker.nullable(),
});
export type UpdateStatusResponse = z.infer<typeof UpdateStatusResponse>;

export const InstallUpdateRequest = z.object({ version: z.string().regex(SEMVER_RE) });
export type InstallUpdateRequest = z.infer<typeof InstallUpdateRequest>;
export const UpdateSettingsRequest = z.object({ autoCheck: z.boolean() });
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequest>;

export const UpdateCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('check') }),
  z.object({ kind: z.literal('install'), version: z.string() }),
  z.object({ kind: z.literal('cancel') }),
  z.object({ kind: z.literal('autoCheck'), enabled: z.boolean() }),
]);
export type UpdateCommand = z.infer<typeof UpdateCommand>;

/** 桌面主行程 → server（Node IPC） */
export const UpdateDesktopMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cgel-update:status'), status: DesktopUpdateStatus }),
  z.object({ type: z.literal('cgel-update:blockers-query'), id: z.number() }),
]);
export type UpdateDesktopMessage = z.infer<typeof UpdateDesktopMessage>;

/** server → 桌面主行程（Node IPC） */
export const UpdateServerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cgel-update:ready') }),
  z.object({ type: z.literal('cgel-update:command'), command: UpdateCommand }),
  z.object({ type: z.literal('cgel-update:blockers'), id: z.number(), blocker: UpdateBlocker.nullable() }),
]);
export type UpdateServerMessage = z.infer<typeof UpdateServerMessage>;
