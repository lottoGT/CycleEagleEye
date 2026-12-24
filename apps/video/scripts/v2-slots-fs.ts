import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { V2_SLOTS, V2_SLOTS_REPO_REL_DIR, type V2SlotId, type V2SlotMap } from '../src/tutorial/v2/slots.js';

const CANDIDATE_EXTS: readonly { ext: string; kind: 'video' | 'image' }[] = [
  { ext: '.mp4', kind: 'video' },
  { ext: '.png', kind: 'image' },
  { ext: '.jpg', kind: 'image' },
  { ext: '.jpeg', kind: 'image' },
  { ext: '.webp', kind: 'image' },
];

export interface ResolvedSlotEntry {
  slotId: V2SlotId;
  sourcePath: string;
  kind: 'image' | 'video';
  /** 相對於 publicDir 的路徑 */
  publicRelFile: string;
}

/**
 * 掃描 slot 素材目錄（預設 `apps/video/public/local-assets/tutorial/v2/slots`），
 * 找到對應 `<slotId>.mp4|.png|.jpg|.webp` 後自動回傳清單。
 */
export function scanV2SlotFiles(slotsDir: string = resolve(V2_SLOTS_REPO_REL_DIR)): ResolvedSlotEntry[] {
  const found: ResolvedSlotEntry[] = [];
  if (!existsSync(slotsDir)) return found;
  for (const spec of V2_SLOTS) {
    for (const { ext, kind } of CANDIDATE_EXTS) {
      const candidate = join(slotsDir, `${spec.slotId}${ext}`);
      if (existsSync(candidate)) {
        found.push({
          slotId: spec.slotId,
          sourcePath: candidate,
          kind,
          publicRelFile: `slots/${spec.slotId}${ext}`,
        });
        break;
      }
    }
  }
  return found;
}

/**
 * 將偵測到的 slot 素材準備進 Remotion publicDir，並回傳傳給 Composition 的 `V2SlotMap`。
 */
export function stageV2SlotsToPublicDir(
  publicDir: string,
  slotsDir: string = resolve(V2_SLOTS_REPO_REL_DIR),
): { slots: V2SlotMap; entries: ResolvedSlotEntry[] } {
  const targetSlotsDir = join(publicDir, 'slots');
  rmSync(targetSlotsDir, { recursive: true, force: true });
  mkdirSync(targetSlotsDir, { recursive: true });

  const entries = scanV2SlotFiles(slotsDir);
  const slots: V2SlotMap = {};
  for (const entry of entries) {
    const dest = join(publicDir, entry.publicRelFile);
    copyFileSync(entry.sourcePath, dest);
    slots[entry.slotId] = {
      kind: entry.kind,
      file: entry.publicRelFile,
    };
  }
  return { slots, entries };
}
