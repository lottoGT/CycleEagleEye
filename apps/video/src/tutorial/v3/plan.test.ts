import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { collectSlots } from '../../../scripts/v3-slots.js';
import { SHOTS, SLOTS } from './plan.js';
import { speak, splitAtStrava } from './speech.js';

describe('V3 分鏡資料', () => {
  it('17 鏡，字幕不超出安全寬度', () => {
    expect(SHOTS.map((s) => s.id)).toEqual(Array.from({ length: 17 }, (_, i) => 'S' + String(i + 1).padStart(2, '0')));
    for (const [zh, en] of SHOTS.flatMap((s) => s.sentences.flatMap((x) => x.cues))) {
      // 中文字寬 1、半形約 0.55；76px 時 23 個全形約 1750px
      expect([...zh].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 0.55 : 1), 0), zh).toBeLessThanOrEqual(23);
      expect(en.length, en).toBeLessThanOrEqual(75);
    }
  });

  it('素材格 id 不重複，focusCue 落在該鏡字幕內', () => {
    expect(new Set(SLOTS.map((s) => s.slotId)).size).toBe(10);
    for (const slot of SLOTS) {
      const cues = SHOTS.find((s) => s.id === slot.shot)!.sentences.flatMap((x) => x.cues);
      expect(slot.focusCue).toBeLessThan(cues.length);
    }
  });

  it('唸稿換掉縮寫，Strava 切開另外拼接', () => {
    expect(speak('用戶 ID 和密鑰、3D')).toBe('用戶 I D 和密鑰、三 D');
    expect(splitAtStrava(speak('Strava：可以匯入'))).toEqual([{ strava: true }, { text: '可以匯入' }]);
  });
});

describe('V3 素材格', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v3-slots-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const size = () => ({ width: 100, height: 50 });

  it('沒有檔案就用示意畫面；有檔案就取代', () => {
    expect(collectSlots(dir, size)).toEqual({});
    writeFileSync(join(dir, 'v3-s05-with.png'), '');
    expect(collectSlots(dir, size)['v3-s05-with']).toMatchObject({ file: 'slots/v3-s05-with.png', video: false, width: 100 });
  });

  it('申請網站截圖沒寫打碼區就拒絕', () => {
    writeFileSync(join(dir, 'v3-s06-cesium-apply.png'), '');
    expect(() => collectSlots(dir, size)).toThrow(/masks/);
    writeFileSync(join(dir, 'v3-s06-cesium-apply.json'), JSON.stringify({ masks: [[0, 0, 0.5, 0.5]] }));
    expect(collectSlots(dir, size)['v3-s06-cesium-apply']!.masks).toEqual([[0, 0, 0.5, 0.5]]);
    writeFileSync(join(dir, 'v3-s06-cesium-apply.json'), JSON.stringify({ masks: [[0, 0, 2, 0.5]] }));
    expect(() => collectSlots(dir, size)).toThrow(/0–1/);
  });
});
