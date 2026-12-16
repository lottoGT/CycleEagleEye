export interface LabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 優先放頭頂，前方有車手時沿左右兩側錯開。沒有空位時保留光點。 */
export function placeLabel(
  x: number, y: number, width: number, height: number,
  viewWidth: number, viewHeight: number, occupied: readonly LabelBox[],
): LabelBox | null {
  const above = y - height - 20;
  const center = Math.max(4, Math.min(x - Math.round(width / 2), viewWidth - width - 4));
  const right = x + 20;
  const left = x - width - 20;
  const side = y - Math.min(16, Math.round(height / 2));
  const below = Math.max(y + 20, side + height + 4);
  const fits = (px: number, py: number) => {
    if (px < 4 || py < 4 || px + width > viewWidth - 4 || py + height > viewHeight - 4) return false;
    for (const box of occupied) {
      if (px < box.x + box.width + 4 && px + width + 4 > box.x &&
          py < box.y + box.height + 4 && py + height + 4 > box.y) return false;
    }
    return true;
  };
  if (fits(center, above)) return { x: center, y: above, width, height };
  if (fits(right, side)) return { x: right, y: side, width, height };
  if (fits(left, side)) return { x: left, y: side, width, height };
  // 斜列前後車卡住正上方和兩側時，讓標籤靠近光點的斜角。
  const corner = y - height - 4;
  if (fits(right, corner)) return { x: right, y: corner, width, height };
  if (fits(left, corner)) return { x: left, y: corner, width, height };
  if (fits(center, below)) return { x: center, y: below, width, height };
  return null;
}
