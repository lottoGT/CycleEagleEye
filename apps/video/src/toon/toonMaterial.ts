/**
 * 手繪動畫風共用材質與程式產生筆觸貼圖（固定種子 Canvas，完全無外部素材依賴、無粗黑描邊）。
 */
import * as THREE from 'three';
import { createRng } from './prng.js';

let cachedPainterlyGradient: THREE.DataTexture | null = null;

/** 柔和手繪 4 階水彩明暗色階貼圖（LinearFilter 呈現柔和筆觸過渡而非生硬賽璐珞硬邊） */
export function getPainterlyGradientMap(): THREE.DataTexture {
  if (cachedPainterlyGradient) return cachedPainterlyGradient;
  const data = new Uint8Array([
    118, 128, 145, 255, // 冷調柔和陰影
    176, 182, 188, 255, // 中暗調
    224, 224, 218, 255, // 柔和亮面
    255, 252, 240, 255, // 暖陽光高光
  ]);
  const tex = new THREE.DataTexture(data, 4, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  cachedPainterlyGradient = tex;
  return tex;
}

let cachedLeafTexture: THREE.Texture | null = null;

/**
 * 程式產生「一簇一簇筆觸葉團」Canvas 貼圖（固定種子）：
 * 多層重疊的廣告顏料／水彩橢圓筆觸葉片，中心飽滿、邊緣有機散開，
 * 以灰階亮度編碼葉片明暗層次（方便在 shader／材質中與各樹色調相乘）。
 */
export function getPainterlyLeafTexture(seed = 8842): THREE.Texture {
  if (cachedLeafTexture) return cachedLeafTexture;

  if (typeof document === 'undefined') {
    const fallback = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    fallback.needsUpdate = true;
    cachedLeafTexture = fallback;
    return fallback;
  }

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = createRng(seed);
  const cx = size * 0.5;
  const cy = size * 0.5;

  // 第一層：底部深陰影葉團打底（較大、偏下方）
  for (let i = 0; i < 42; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * size * 0.34;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad + size * 0.05;
    const rx = 18 + rng() * 24;
    const ry = 10 + rng() * 14;
    const rot = (rng() - 0.5) * Math.PI;
    const v = Math.round(135 + rng() * 35);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = `rgba(${v - 14}, ${v}, ${v - 4}, ${0.72 + rng() * 0.22})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 第二層：中調豐富筆觸葉片（環繞整體並伸出柔和鋸齒邊緣）
  for (let i = 0; i < 78; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = Math.pow(rng(), 0.62) * size * 0.42;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    const rx = 12 + rng() * 18;
    const ry = 7 + rng() * 11;
    const rot = ang + (rng() - 0.5) * 1.1;
    // 越靠上方越明亮，模擬天光受光
    const topBias = Math.max(0, Math.min(1, 0.55 - (y - cy) / (size * 0.7)));
    const v = Math.round(175 + topBias * 55 + rng() * 22);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = `rgba(${Math.min(255, v)}, ${Math.min(255, v + 6)}, ${Math.min(255, v - 10)}, ${0.76 + rng() * 0.22})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 第三層：細碎亮點受光筆觸（偏上半部，做出手繪動畫葉簇高光）
  for (let i = 0; i < 46; i++) {
    const ang = -Math.PI * 0.15 - rng() * Math.PI * 0.7;
    const rad = Math.sqrt(rng()) * size * 0.36;
    const x = cx + Math.cos(ang) * rad + (rng() - 0.5) * 26;
    const y = cy + Math.sin(ang) * rad - size * 0.04;
    const rx = 7 + rng() * 12;
    const ry = 4 + rng() * 7;
    const rot = (rng() - 0.5) * Math.PI;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = `rgba(255, 255, 232, ${0.58 + rng() * 0.3})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedLeafTexture = tex;
  return tex;
}

let cachedCloudPuffTexture: THREE.Texture | null = null;

/**
 * 程式產生手繪積雲柔邊雲團 Canvas 貼圖（固定種子）：
 * 以多層柔和圓蓬筆觸疊加出不規則蓬鬆雲緣，用於遠距巨大積雲的軟邊層次。
 */
export function getPainterlyCloudTexture(seed = 5519): THREE.Texture {
  if (cachedCloudPuffTexture) return cachedCloudPuffTexture;

  if (typeof document === 'undefined') {
    const fallback = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    fallback.needsUpdate = true;
    cachedCloudPuffTexture = fallback;
    return fallback;
  }

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = createRng(seed);
  const cx = size * 0.5;
  const cy = size * 0.52;

  // 數十團蓬鬆圓球交疊出厚實、頂部鼓起、底部略平的積雲剪影
  const puffs = 34;
  for (let i = 0; i < puffs; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = Math.pow(rng(), 0.72) * size * 0.3;
    const x = cx + Math.cos(ang) * dist * 1.15;
    const y = cy + Math.sin(ang) * dist * 0.88 - (rng() * 0.08 * size);
    const r = 28 + rng() * 44;

    const grad = ctx.createRadialGradient(x, y - r * 0.12, r * 0.15, x, y, r);
    // R 通道存上方受光強度，G 通道存厚度，A 通道存柔邊不透明度
    const topLight = Math.max(0.25, Math.min(1.0, 0.72 - (y - cy) / (size * 0.55)));
    const lum = Math.round(topLight * 255);
    grad.addColorStop(0, `rgba(${lum}, ${lum}, 255, 0.92)`);
    grad.addColorStop(0.68, `rgba(${lum}, ${lum}, 255, 0.68)`);
    grad.addColorStop(1, `rgba(${lum}, ${lum}, 255, 0.0)`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedCloudPuffTexture = tex;
  return tex;
}
