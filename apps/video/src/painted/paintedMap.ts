const hash01 = (n: number): number => {
  let h = Math.imul(n + 1, 0x9e3779b1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export const PAINTED_WALL_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.96, 0.88, 0.74],
  [0.93, 0.8, 0.66],
  [0.9, 0.9, 0.82],
  [0.95, 0.83, 0.78],
  [0.82, 0.88, 0.84],
  [0.97, 0.93, 0.82],
];
export const PAINTED_ROOF_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0.78, 0.36, 0.26],
  [0.62, 0.42, 0.34],
  [0.81, 0.52, 0.32],
  [0.7, 0.3, 0.22],
];

/** 把 buildBuildingsMesh 的頂點色換成手繪風的暖色牆與陶瓦屋頂（同一棟用同一個 seed，顏色固定） */
export function recolorBuildingsPainted(colors: Float32Array, wall: Float32Array, seeds: Float32Array): void {
  for (let v = 0; v < wall.length; v++) {
    const s = seeds[v]!;
    const pal = wall[v]! > 0.5 ? PAINTED_WALL_PALETTE : PAINTED_ROOF_PALETTE;
    const c = pal[Math.min(pal.length - 1, Math.floor(s * pal.length))]!;
    const shade = 0.94 + hash01(Math.floor(s * 1e6)) * 0.1;
    colors[v * 3] = Math.min(1, c[0] * shade);
    colors[v * 3 + 1] = Math.min(1, c[1] * shade);
    colors[v * 3 + 2] = Math.min(1, c[2] * shade);
  }
}

export function insideFootprint(x: number, z: number, ring: Float32Array) {
  let hit = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = ring[i]!, az = ring[i + 1]!, bx = ring[j]!, bz = ring[j + 1]!;
    if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) hit = !hit;
  }
  return hit;
}
