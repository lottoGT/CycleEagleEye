/**
 * 終點慶祝的粒子：彩帶從上方飄落、煙花在空中炸開。純計算，畫在 Celebration.tsx 的 canvas 上。
 * 用可重現的亂數，方便測試。
 */
export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  /** 剩餘壽命（秒） */
  life: number;
  maxLife: number;
  kind: 'confetti' | 'spark';
  /** 彩帶的翻轉角度 */
  spin: number;
  size: number;
}

export const CELEBRATION_COLORS = ['#38bdf8', '#f59e0b', '#22c55e', '#ef4444', '#a855f7', '#ec4899', '#facc15', '#ffffff'];

/** mulberry32：小而快的可重現亂數 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)] as T;

export function spawnConfetti(r: () => number, count: number, width: number, colors = CELEBRATION_COLORS): Particle[] {
  return Array.from({ length: count }, () => {
    const life = 4 + r() * 3;
    return {
      x: r() * width,
      y: -20 - r() * 200,
      vx: (r() - 0.5) * 80,
      vy: 60 + r() * 120,
      color: pick(r, colors),
      life,
      maxLife: life,
      kind: 'confetti' as const,
      spin: r() * Math.PI * 2,
      size: 6 + r() * 6,
    };
  });
}

export function spawnBurst(r: () => number, x: number, y: number, count = 60, colors = CELEBRATION_COLORS): Particle[] {
  const color = pick(r, colors);
  return Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2 + r() * 0.2;
    const speed = 120 + r() * 160;
    const life = 1.2 + r() * 0.8;
    return { x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, color, life, maxLife: life, kind: 'spark' as const, spin: 0, size: 2 + r() * 2 };
  });
}

/** 前進 dt 秒：重力、空氣阻力、壽命遞減；死掉的移除 */
export function stepParticles(ps: readonly Particle[], dt: number, height: number): Particle[] {
  const out: Particle[] = [];
  for (const p of ps) {
    const life = p.life - dt;
    if (life <= 0) continue;
    const drag = p.kind === 'spark' ? 0.96 : 0.99;
    const g = p.kind === 'spark' ? 140 : 30;
    const vx = p.vx * drag ** (dt * 60);
    const vy = p.vy * drag ** (dt * 60) + g * dt;
    const y = p.y + vy * dt;
    if (p.kind === 'confetti' && y > height + 30) continue;
    out.push({ ...p, x: p.x + vx * dt + (p.kind === 'confetti' ? Math.sin(p.spin) * 20 * dt : 0), y, vx, vy, life, spin: p.spin + dt * 6 });
  }
  return out;
}

/** 慶祝的時間表：前 durationS 秒每隔一段時間放一發煙花 */
export function burstTimes(durationS: number, everyS = 0.7): number[] {
  const out: number[] = [];
  for (let t = 0.2; t < durationS; t += everyS) out.push(Math.round(t * 100) / 100);
  return out;
}
