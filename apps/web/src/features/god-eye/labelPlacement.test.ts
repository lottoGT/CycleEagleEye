import { describe, expect, it } from 'vitest';
import { placeLabel, type LabelBox } from './labelPlacement.js';

describe('placeLabel', () => {
  const place = (x: number, y: number, busy: LabelBox[] = []) => placeLabel(x, y, 140, 44, 390, 800, busy);

  it('頭頂置中，靠邊時收進手機畫面', () => {
    expect(place(195, 200)).toMatchObject({ x: 125, y: 136 });
    expect(place(8, 200)?.x).toBe(4);
    expect(place(390, 200)?.x).toBe(246);
  });

  it('避開縱向排隊的光點，即使前車沒有標籤', () => {
    const front = { x: 180, y: 135, width: 30, height: 30 };
    expect(place(195, 200, [front])).toMatchObject({ x: 215, y: 184 });
  });

  it('手機斜列的車手可用側上方的空間', () => {
    const busy = [
      { x: 242, y: 157, width: 30, height: 30 },
      { x: 110, y: 215, width: 30, height: 30 },
    ];
    expect(place(195, 200, busy)).toMatchObject({ x: 35, y: 152 });
  });

  it('同位置不疊字，不夠空間時才隱藏多出的標籤', () => {
    const busy: LabelBox[] = [];
    for (let i = 0; i < 4; i++) {
      const box = place(195, 200, busy);
      expect(box).not.toBeNull();
      busy.push(box!);
    }
    expect(place(195, 200, busy)).toBeNull();
  });
});
