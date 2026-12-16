/**
 * 坡度色階：下坡藍、平路綠、緩坡黃、陡坡粉紅、極陡深梅紅。
 * 刻意不用橘與紅：淺色主題的強調色是磚橘（--accent #c2410c），地圖上橘紅的陡坡段會跟它混在一起。
 * 3D 路線與海拔剖面共用，路線依這些區間切段上色。
 */
export interface GradeBand {
  /** 這個區間的下限（含），單位 % */
  minPct: number;
  color: string;
  label: string;
}

export const GRADE_BANDS: readonly GradeBand[] = [
  { minPct: -Infinity, color: '#38bdf8', label: '下坡' },
  { minPct: -2, color: '#4ade80', label: '平路' },
  { minPct: 3, color: '#facc15', label: '3–6%' },
  { minPct: 6, color: '#ec4899', label: '6–9%' },
  { minPct: 9, color: '#be185d', label: '9–12%' },
  { minPct: 12, color: '#6b1d4a', label: '12% 以上' },
];

export function gradeBandIndex(gradePct: number): number {
  let idx = 0;
  for (let i = 0; i < GRADE_BANDS.length; i++) if (gradePct >= GRADE_BANDS[i]!.minPct) idx = i;
  return idx;
}

export function gradeColor(gradePct: number): string {
  return GRADE_BANDS[gradeBandIndex(gradePct)]!.color;
}

/**
 * 把路線切成同色的連續段。相鄰段共用端點，畫出來不會斷開。
 * 短於 minRunM 的段併入前一段，避免 SRTM 雜訊造成閃爍的碎段。
 */
export function gradeRuns<T extends { distM: number; gradePct: number }>(
  points: readonly T[],
  minRunM = 60,
): { band: number; points: T[] }[] {
  const runs: { band: number; points: T[] }[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const band = gradeBandIndex(p.gradePct);
    const cur = runs.at(-1);
    if (!cur) {
      runs.push({ band, points: [p] });
      continue;
    }
    cur.points.push(p);
    const runLen = p.distM - cur.points[0]!.distM;
    if (band !== cur.band && runLen >= minRunM && i < points.length - 1) {
      runs.push({ band, points: [p] });
    }
  }
  return runs.filter((r) => r.points.length >= 2);
}
