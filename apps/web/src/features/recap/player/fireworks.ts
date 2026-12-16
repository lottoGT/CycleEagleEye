/**
 * 終點盤旋的煙火疊層純計算（封閉解析式物理，完全是 elapsedMs 的純函式）。
 *
 * - 不使用 requestAnimationFrame 的真實時間或累積狀態，所以 ?render=1 任意 seek(ms)
 *   都能畫出完全一致的煙火瞬間。
 * - 顏色挑選高對比慶祝色票（暖金、晴空藍、珊瑚紅、翠綠、橘金、暖白），不使用紫色系。
 * - prefers-reduced-motion 為 true 時改畫柔和的靜態星芒亮光，不放動態粒子。
 */

export const FIREWORK_COLORS = [
  '#fbbf24', // 暖金
  '#38bdf8', // 晴空藍
  '#fb7185', // 珊瑚紅
  '#34d399', // 翠綠
  '#f97316', // 活力橘
  '#fef08a', // 暖白金
  '#22d3ee', // 冰青藍
] as const;

export interface FireworkSpark {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  color: string;
  alpha: number;
  size: number;
}

export interface FireworkFlash {
  x: number;
  y: number;
  radius: number;
  color: string;
  alpha: number;
}

export interface StaticGlow {
  x: number;
  y: number;
  radius: number;
  color: string;
  alpha: number;
}

export interface FireworksFrame {
  reducedMotion: boolean;
  sparks: FireworkSpark[];
  flashes: FireworkFlash[];
  staticGlows: StaticGlow[];
}

interface ShellSpec {
  burstMs: number;
  xFrac: number;
  yFrac: number;
  primaryColor: string;
  secondaryColor: string;
  sparkCount: number;
  radiusScale: number;
  seed: number;
}

/** 分布在 8 秒終點盤旋內的多發多色煙火（重疊施放，任一中段時刻皆可見多色齊放） */
const SHELLS: readonly ShellSpec[] = [
  { burstMs: 200, xFrac: 0.24, yFrac: 0.27, primaryColor: FIREWORK_COLORS[0], secondaryColor: FIREWORK_COLORS[5], sparkCount: 48, radiusScale: 1.05, seed: 101 },
  { burstMs: 700, xFrac: 0.74, yFrac: 0.22, primaryColor: FIREWORK_COLORS[1], secondaryColor: FIREWORK_COLORS[6], sparkCount: 52, radiusScale: 1.12, seed: 202 },
  { burstMs: 1250, xFrac: 0.48, yFrac: 0.19, primaryColor: FIREWORK_COLORS[2], secondaryColor: FIREWORK_COLORS[0], sparkCount: 56, radiusScale: 1.2, seed: 303 },
  { burstMs: 1850, xFrac: 0.2, yFrac: 0.34, primaryColor: FIREWORK_COLORS[3], secondaryColor: FIREWORK_COLORS[5], sparkCount: 46, radiusScale: 1.0, seed: 404 },
  { burstMs: 2450, xFrac: 0.78, yFrac: 0.3, primaryColor: FIREWORK_COLORS[4], secondaryColor: FIREWORK_COLORS[0], sparkCount: 50, radiusScale: 1.1, seed: 505 },
  { burstMs: 2950, xFrac: 0.38, yFrac: 0.23, primaryColor: FIREWORK_COLORS[1], secondaryColor: FIREWORK_COLORS[5], sparkCount: 56, radiusScale: 1.18, seed: 606 },
  { burstMs: 3400, xFrac: 0.68, yFrac: 0.21, primaryColor: FIREWORK_COLORS[2], secondaryColor: FIREWORK_COLORS[0], sparkCount: 54, radiusScale: 1.16, seed: 707 },
  { burstMs: 4050, xFrac: 0.26, yFrac: 0.25, primaryColor: FIREWORK_COLORS[0], secondaryColor: FIREWORK_COLORS[5], sparkCount: 52, radiusScale: 1.1, seed: 808 },
  { burstMs: 4700, xFrac: 0.74, yFrac: 0.28, primaryColor: FIREWORK_COLORS[3], secondaryColor: FIREWORK_COLORS[6], sparkCount: 50, radiusScale: 1.12, seed: 909 },
  { burstMs: 5350, xFrac: 0.5, yFrac: 0.21, primaryColor: FIREWORK_COLORS[2], secondaryColor: FIREWORK_COLORS[5], sparkCount: 60, radiusScale: 1.24, seed: 1010 },
  { burstMs: 6050, xFrac: 0.24, yFrac: 0.29, primaryColor: FIREWORK_COLORS[1], secondaryColor: FIREWORK_COLORS[0], sparkCount: 50, radiusScale: 1.08, seed: 1111 },
  { burstMs: 6650, xFrac: 0.7, yFrac: 0.24, primaryColor: FIREWORK_COLORS[0], secondaryColor: FIREWORK_COLORS[2], sparkCount: 56, radiusScale: 1.18, seed: 1212 },
];

/** 可重現偽亂數（mulberry32） */
function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DRAG_K = 1.75; // 空氣阻力係數 (1/s)
const GRAVITY_FRAC = 0.14; // 重力佔 min(w, h) 比例 (px/s^2)
const SPARK_LIFE_S = 2.25;
const TAIL_DT_S = 0.08;

/** 含指數阻力與重力的封閉解析位置 */
function ballisticPos(
  x0: number,
  y0: number,
  vx0: number,
  vy0: number,
  g: number,
  t: number,
): { x: number; y: number } {
  const ct = Math.max(0, t);
  const expTerm = 1 - Math.exp(-DRAG_K * ct);
  const invK = 1 / DRAG_K;
  return {
    x: x0 + vx0 * invK * expTerm,
    y: y0 + vy0 * invK * expTerm + g * invK * (ct - expTerm * invK),
  };
}

export function computeFireworksFrame(
  elapsedMs: number,
  width: number,
  height: number,
  reducedMotion: boolean,
): FireworksFrame {
  if (width <= 0 || height <= 0 || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return { reducedMotion, sparks: [], flashes: [], staticGlows: [] };
  }

  const baseScale = Math.min(width, height);

  if (reducedMotion) {
    // 減少動態模式：顯示柔和靜態亮光（無粒子飛散與閃爍）
    const fadeIn = Math.min(1, elapsedMs / 400);
    const staticGlows: StaticGlow[] = SHELLS.slice(0, 6).map((s) => ({
      x: s.xFrac * width,
      y: s.yFrac * height,
      radius: baseScale * 0.11 * s.radiusScale,
      color: s.primaryColor,
      alpha: 0.42 * fadeIn,
    }));
    return { reducedMotion: true, sparks: [], flashes: [], staticGlows };
  }

  const sparks: FireworkSpark[] = [];
  const flashes: FireworkFlash[] = [];
  const g = baseScale * GRAVITY_FRAC;
  const baseSpeed = baseScale * 0.48;
  const sparkSizeBase = Math.max(1.8, baseScale * 0.0046);

  for (const shell of SHELLS) {
    const ageS = (elapsedMs - shell.burstMs) / 1000;
    if (ageS < 0 || ageS > SPARK_LIFE_S + 0.35) continue;

    const cx = shell.xFrac * width;
    const cy = shell.yFrac * height;

    // 爆開瞬間的光暈閃光
    if (ageS < 0.28) {
      const k = 1 - ageS / 0.28;
      flashes.push({
        x: cx,
        y: cy,
        radius: baseScale * (0.04 + 0.12 * (1 - k)) * shell.radiusScale,
        color: shell.primaryColor,
        alpha: 0.72 * k * k,
      });
    }

    const r = seededRng(shell.seed);
    for (let i = 0; i < shell.sparkCount; i++) {
      const ring = i % 3 === 0 ? 0.58 : 1.0;
      const angle = (i / shell.sparkCount) * Math.PI * 2 + (r() - 0.5) * 0.18;
      const speed = baseSpeed * shell.radiusScale * ring * (0.72 + r() * 0.46);
      const life = SPARK_LIFE_S * (0.76 + r() * 0.36);
      const size = sparkSizeBase * (0.75 + r() * 0.75);
      const color = i % 4 === 0 ? shell.secondaryColor : shell.primaryColor;
      const phase = r() * Math.PI * 2;

      if (ageS > life) continue;

      const vx0 = Math.cos(angle) * speed;
      const vy0 = Math.sin(angle) * speed;
      const cur = ballisticPos(cx, cy, vx0, vy0, g, ageS);
      const prev = ballisticPos(cx, cy, vx0, vy0, g, Math.max(0, ageS - TAIL_DT_S));

      const normLife = ageS / life;
      let alpha = normLife < 0.1 ? normLife / 0.1 : Math.pow(1 - (normLife - 0.1) / 0.9, 1.35);
      // 尾段細微閃爍（純函數，不依賴真實時間）
      if (normLife > 0.55) {
        alpha *= 0.65 + 0.35 * Math.sin(ageS * 28 + phase);
      }

      if (alpha <= 0.01) continue;
      sparks.push({
        x: cur.x,
        y: cur.y,
        prevX: prev.x,
        prevY: prev.y,
        color,
        alpha: Math.min(1, Math.max(0, alpha)),
        size,
      });
    }
  }

  return { reducedMotion: false, sparks, flashes, staticGlows: [] };
}

/** 將計算好的煙火影格繪製到 2D canvas（兼顧亮色日間底圖與深色 3D 實景的可見度） */
export function drawFireworksFrame(
  ctx: CanvasRenderingContext2D,
  frame: FireworksFrame,
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);
  if (width <= 0 || height <= 0) return;

  ctx.save();

  // 上方輕微夜幕漸層，讓煙火在日間 OSM 亮色地圖上依然飽滿耀眼
  const skyGrad = ctx.createLinearGradient(0, 0, 0, height * 0.55);
  skyGrad.addColorStop(0, 'rgba(7, 12, 24, 0.42)');
  skyGrad.addColorStop(0.65, 'rgba(7, 12, 24, 0.16)');
  skyGrad.addColorStop(1, 'rgba(7, 12, 24, 0)');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, width, height * 0.55);

  if (frame.reducedMotion) {
    for (const glow of frame.staticGlows) {
      const grad = ctx.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, glow.radius);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.28, glow.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = Math.min(1, glow.alpha * 1.4);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(glow.x, glow.y, glow.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  for (const flash of frame.flashes) {
    const grad = ctx.createRadialGradient(flash.x, flash.y, 0, flash.x, flash.y, flash.radius);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.35, flash.color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = flash.alpha;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(flash.x, flash.y, flash.radius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.lineCap = 'round';
  for (const s of frame.sparks) {
    // 細微深色外緣，避免在白／淺綠底圖上被吃色
    ctx.globalAlpha = s.alpha * 0.52;
    ctx.strokeStyle = '#0b1120';
    ctx.lineWidth = s.size * 2.2;
    ctx.beginPath();
    ctx.moveTo(s.prevX, s.prevY);
    ctx.lineTo(s.x, s.y);
    ctx.stroke();

    // 彩色彗星拖尾
    ctx.globalAlpha = s.alpha * 0.92;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.size * 1.35;
    ctx.beginPath();
    ctx.moveTo(s.prevX, s.prevY);
    ctx.lineTo(s.x, s.y);
    ctx.stroke();

    // 飽和外核
    ctx.globalAlpha = s.alpha;
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.size * 1.15, 0, Math.PI * 2);
    ctx.fill();

    // 白熾中心點
    ctx.globalAlpha = s.alpha * 0.9;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.size * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}
