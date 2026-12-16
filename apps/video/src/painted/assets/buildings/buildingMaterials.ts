/**
 * 建築與地標素材共用的手繪風材質與固定種子 Canvas 貼圖產生器：
 * - 沿用 `getPainterlyGradientMap()` 的柔和四階水彩明暗色階（無粗黑描邊）；
 * - 所有貼圖均以固定種子（createRng）由 Canvas 程式繪製，絕不使用 Math.random() 或外部圖檔；
 * - 在 Node 測試環境（無 document）自動安全降級為 1x1 DataTexture。
 */
import * as THREE from 'three';
import { createRng } from '../../../toon/prng.js';
import { getPainterlyGradientMap } from '../../../toon/toonMaterial.js';

const textureCache = new Map<string, THREE.Texture>();

function makeFallbackTex(hex: string): THREE.DataTexture {
  const c = new THREE.Color(hex);
  const data = new Uint8Array([
    Math.round(c.r * 255),
    Math.round(c.g * 255),
    Math.round(c.b * 255),
    255,
  ]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getOrCreateCanvasTexture(
  key: string,
  fallbackHex: string,
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  repeatX = 1,
  repeatY = 1,
): THREE.Texture {
  const cached = textureCache.get(key);
  if (cached) return cached;

  if (typeof document === 'undefined') {
    const fb = makeFallbackTex(fallbackHex);
    textureCache.set(key, fb);
    return fb;
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.needsUpdate = true;
  textureCache.set(key, tex);
  return tex;
}

/** 依固定種子從陣列選出項目 */
export function pickBySeed<T>(items: readonly T[], seed: number, salt = 0): T {
  const rng = createRng((seed * 2654435761 + salt * 40503) >>> 0);
  const idx = Math.floor(rng() * items.length);
  return items[Math.min(items.length - 1, Math.max(0, idx))]!;
}

/** 依固定種子回傳 [0, 1) 確定性數值 */
export function randBySeed(seed: number, salt: number): number {
  return createRng((seed * 1597334677 + salt * 3812015801) >>> 0)();
}

/** 柔和手繪粉牆／灰泥筆觸貼圖（無縫平鋪，避免 ExtrudeGeometry 出現重複橫條） */
export function getStuccoTexture(baseHex: string, tintHex: string, seed = 101): THREE.Texture {
  const key = `stucco:${baseHex}:${tintHex}:${seed & 7}`;
  return getOrCreateCanvasTexture(key, baseHex, 128, (ctx, size) => {
    const rng = createRng((seed & 7) * 911 + 17);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    // 柔和廣告顏料筆觸色塊（均勻分布，平鋪自然）
    for (let i = 0; i < 64; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const w = 14 + rng() * 34;
      const h = 6 + rng() * 16;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((rng() - 0.5) * 0.45);
      ctx.fillStyle = rng() > 0.45 ? tintHex : '#ffffff';
      ctx.globalAlpha = 0.06 + rng() * 0.08;
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  });
}

/** 台灣街屋常見二丁掛／小口磁磚柔和手繪貼圖 */
export function getTileFacadeTexture(baseHex: string, groutHex: string, seed = 202): THREE.Texture {
  const key = `tile:${baseHex}:${groutHex}:${seed & 7}`;
  return getOrCreateCanvasTexture(key, baseHex, 128, (ctx, size) => {
    const rng = createRng((seed & 7) * 1301 + 29);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    const rows = 12;
    const cols = 6;
    const cellH = size / rows;
    const cellW = size / cols;

    for (let r = 0; r < rows; r++) {
      const offset = (r % 2) * (cellW * 0.5);
      for (let c = -1; c <= cols; c++) {
        const x = c * cellW + offset;
        const y = r * cellH;
        ctx.fillStyle = rng() > 0.5 ? '#ffffff' : groutHex;
        ctx.globalAlpha = 0.04 + rng() * 0.07;
        ctx.fillRect(x + 1, y + 1, cellW - 2, cellH - 2);
      }
    }

    ctx.strokeStyle = groutHex;
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = 1;
    for (let r = 0; r <= rows; r++) {
      const y = r * cellH;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
    for (let r = 0; r < rows; r++) {
      const offset = (r % 2) * (cellW * 0.5);
      for (let c = 0; c <= cols; c++) {
        const x = c * cellW + offset;
        ctx.beginPath();
        ctx.moveTo(x, r * cellH);
        ctx.lineTo(x, (r + 1) * cellH);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  });
}

/** 手繪浪板／琉璃瓦條紋屋頂貼圖 */
export function getRoofRibTexture(baseHex: string, shadeHex: string, seed = 303): THREE.Texture {
  const key = `roof:${baseHex}:${shadeHex}:${seed & 7}`;
  return getOrCreateCanvasTexture(key, baseHex, 128, (ctx, size) => {
    const rng = createRng((seed & 7) * 719 + 43);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    const stripes = 14;
    const step = size / stripes;
    for (let i = 0; i < stripes; i++) {
      const x = i * step;
      ctx.fillStyle = shadeHex;
      ctx.globalAlpha = 0.24 + rng() * 0.1;
      ctx.fillRect(x, 0, step * 0.42, size);

      ctx.fillStyle = '#fff9eb';
      ctx.globalAlpha = 0.11 + rng() * 0.06;
      ctx.fillRect(x + step * 0.52, 0, step * 0.24, size);
    }

    // 橫向柔和瓦片層次線
    ctx.strokeStyle = shadeHex;
    ctx.globalAlpha = 0.15;
    ctx.lineWidth = 1.5;
    for (let y = 16; y < size; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y + (rng() - 0.5) * 1.5);
      ctx.lineTo(size, y + (rng() - 0.5) * 1.5);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });
}

/** 手繪暖木板貼圖（武嶺觀景平台、山區超商木作） */
export function getWoodPlankTexture(baseHex: string, grainHex: string, seed = 404): THREE.Texture {
  const key = `wood:${baseHex}:${grainHex}:${seed & 7}`;
  return getOrCreateCanvasTexture(key, baseHex, 128, (ctx, size) => {
    const rng = createRng((seed & 7) * 521 + 61);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    const planks = 8;
    const h = size / planks;
    for (let i = 0; i < planks; i++) {
      const y = i * h;
      ctx.fillStyle = i % 2 === 0 ? '#fff6e0' : grainHex;
      ctx.globalAlpha = 0.08 + rng() * 0.07;
      ctx.fillRect(0, y, size, h);

      ctx.strokeStyle = grainHex;
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();

      // 細木紋筆觸
      ctx.globalAlpha = 0.14;
      for (let g = 0; g < 3; g++) {
        const gy = y + (g + 0.5) * (h / 3);
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.quadraticCurveTo(size * 0.5, gy + (rng() - 0.5) * 3, size, gy);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  });
}

/** 手繪花崗石／天然岩面貼圖（武嶺石碑、廟宇基座） */
export function getStoneTexture(baseHex: string, fleckHex: string, seed = 505): THREE.Texture {
  const key = `stone:${baseHex}:${fleckHex}:${seed & 7}`;
  return getOrCreateCanvasTexture(key, baseHex, 128, (ctx, size) => {
    const rng = createRng((seed & 7) * 857 + 73);
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 120; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rx = 3 + rng() * 14;
      const ry = 2 + rng() * 9;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rng() * Math.PI);
      ctx.fillStyle = rng() > 0.42 ? fleckHex : '#f5f2ea';
      ctx.globalAlpha = 0.09 + rng() * 0.14;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  });
}

/** 暖光店面櫥窗／室內窗戶手繪貼圖（無文字，呈現柔和室內暖光與天空斜影反光） */
export function getWindowTexture(glassHex: string, warmGlowHex: string, seed = 606): THREE.Texture {
  const key = `win:${glassHex}:${warmGlowHex}:${seed & 7}`;
  return getOrCreateCanvasTexture(key, glassHex, 128, (ctx, size) => {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, glassHex);
    grad.addColorStop(0.55, warmGlowHex);
    grad.addColorStop(1, glassHex);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // 柔和斜向天空高光反光帶
    ctx.fillStyle = 'rgba(255, 254, 245, 0.34)';
    ctx.beginPath();
    ctx.moveTo(size * 0.12, 0);
    ctx.lineTo(size * 0.34, 0);
    ctx.lineTo(0, size * 0.56);
    ctx.lineTo(0, size * 0.32);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 254, 245, 0.2)';
    ctx.beginPath();
    ctx.moveTo(size * 0.44, 0);
    ctx.lineTo(size * 0.54, 0);
    ctx.lineTo(size * 0.08, size * 0.78);
    ctx.lineTo(0, size * 0.78);
    ctx.closePath();
    ctx.fill();
  });
}

/** 建立統一手繪水彩明暗風格的 MeshToonMaterial（無粗黑描邊；帶貼圖時以純白底色避免重複乘暗） */
export function createPainterlyMaterial(
  color: string,
  options?: {
    map?: THREE.Texture;
    transparent?: boolean;
    opacity?: number;
    emissive?: string;
    emissiveIntensity?: number;
    side?: THREE.Side;
  },
): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({
    color: options?.map ? '#ffffff' : color,
    gradientMap: getPainterlyGradientMap(),
    map: options?.map ?? null,
    transparent: options?.transparent ?? false,
    opacity: options?.opacity ?? 1,
    emissive: options?.emissive ? new THREE.Color(options.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: options?.emissiveIntensity ?? 0,
    side: options?.side ?? THREE.FrontSide,
  });
}
