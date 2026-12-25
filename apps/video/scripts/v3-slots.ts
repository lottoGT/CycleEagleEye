/** 掃描素材格資料夾：有檔案就取代示意畫面。申請網站截圖一定要附打碼設定。 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SLOTS, type NormRect, type SlotAsset } from '../src/tutorial/v3/plan.js';

export const SLOT_DIR = resolve('apps/video/public/local-assets/tutorial/v3/slots');

const validRects = (value: unknown, where: string): NormRect[] => {
  if (!Array.isArray(value) || value.some((r) => !Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== 'number' || n < 0 || n > 1)))
    throw Error(`${where} 要是 [[x,y,w,h],…]，數值 0–1`);
  return value as unknown as NormRect[];
};

export function collectSlots(dir: string, size: (file: string) => { width: number; height: number }): Record<string, SlotAsset> {
  const out: Record<string, SlotAsset> = {};
  for (const def of SLOTS) {
    const name = ['mp4', 'png'].map((ext) => `${def.slotId}.${ext}`).find((n) => existsSync(join(dir, n)));
    if (!name) continue;
    const sidecar = join(dir, def.slotId + '.json');
    const meta: { focus?: unknown; masks?: unknown } = existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, 'utf8')) : {};
    if (def.kind === 'apply' && meta.masks === undefined)
      throw Error(`${name} 是申請網站截圖，要另附 ${def.slotId}.json 寫明打碼區 masks（圖已先打碼就寫 "masks": []），避免帳號或金鑰入鏡`);
    out[def.slotId] = {
      file: 'slots/' + name,
      video: name.endsWith('.mp4'),
      ...size(join(dir, name)),
      focus: meta.focus === undefined ? def.focus : validRects(meta.focus, def.slotId + ' focus'),
      masks: meta.masks === undefined ? def.masks : validRects(meta.masks, def.slotId + ' masks'),
    };
  }
  return out;
}
