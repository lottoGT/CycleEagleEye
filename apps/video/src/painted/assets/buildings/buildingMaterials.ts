/**
 * 建築與地標素材共用的手繪風材質與固定種子 Canvas 貼圖產生器：
 * - 沿用 `getPainterlyGradientMap()` 的柔和四階水彩明暗色階（無粗黑描邊）；
 * - 所有貼圖均以固定種子（createRng）由 Canvas 程式繪製，絕不使用 Math.random() 或外部圖檔；
 * - 在 Node 測試環境（無 document）自動安全降級為 1x1 DataTexture。
 */
import * as THREE from 'three';
import { createRng } from '../../../toon/prng.js';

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

/** 建立統一低多邊形卡通街景風格的 MeshLambertMaterial（承接與投射真實太陽陰影、無黑邊） */
export function createPainterlyMaterial(
  color: string,
  options?: {
    map?: THREE.Texture;
    transparent?: boolean;
    opacity?: number;
    emissive?: string;
    emissiveIntensity?: number;
    side?: THREE.Side;
    depthWrite?: boolean;
  },
): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    color: options?.map ? '#ffffff' : color,
    map: options?.map ?? null,
    flatShading: !options?.map,
    transparent: options?.transparent ?? false,
    opacity: options?.opacity ?? 1,
    emissive: options?.emissive ? new THREE.Color(options.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: options?.emissiveIntensity ?? 0,
    side: options?.side ?? THREE.FrontSide,
    depthWrite: options?.depthWrite ?? true,
  });
}

function getOrCreateRectCanvasTexture(
  key: string,
  fallbackHex: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  opts?: { repeatX?: number; repeatY?: number },
): THREE.Texture {
  const cached = textureCache.get(key);
  if (cached) return cached;

  if (typeof document === 'undefined') {
    const fb = makeFallbackTex(fallbackHex);
    textureCache.set(key, fb);
    return fb;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, width, height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (opts?.repeatX || opts?.repeatY) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(opts.repeatX ?? 1, opts.repeatY ?? 1);
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  tex.needsUpdate = true;
  textureCache.set(key, tex);
  return tex;
}

/** 人字形紅磚或灰暖磚鋪面貼圖（供武嶺平台與台灣地理中心碑廣場） */
export function getHerringboneBrickTexture(
  baseHex: string,
  altHex: string,
  groutHex: string,
  repeatX = 4,
  repeatY = 3,
): THREE.Texture {
  const key = `herringbone:${baseHex}:${altHex}:${groutHex}:${repeatX}:${repeatY}`;
  return getOrCreateRectCanvasTexture(
    key,
    baseHex,
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = groutHex;
      ctx.fillRect(0, 0, w, h);
      const step = 32;
      for (let row = -2; row < h / step + 2; row++) {
        for (let col = -2; col < w / step + 2; col++) {
          const x = col * step;
          const y = row * step;
          const phase = (row - col + 16) % 4;
          if (phase > 1) continue;
          const horiz = phase === 0;
          ctx.fillStyle = (row * 3 + col) % 3 === 0 ? altHex : baseHex;
          if (horiz) {
            ctx.fillRect(x + 2, y + 2, step * 2 - 4, step - 4);
          } else {
            ctx.fillRect(x + 2, y + 2, step - 4, step * 2 - 4);
          }
        }
      }
    },
    { repeatX, repeatY },
  );
}

/** 武嶺牌樓中央大理石白面板貼圖（正向無鏡像：上排由右至左「武嶺」、下排由右至左「標高3275公尺」） */
export function getWulingPlaqueTexture(): THREE.Texture {
  return getOrCreateRectCanvasTexture('wuling:plaque:v4', '#ecebe6', 512, 340, (ctx, w, h) => {
    const rng = createRng(20263275);
    // 淺灰白大理石底色
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#eef0ee');
    grad.addColorStop(0.5, '#e2e5e6');
    grad.addColorStop(1, '#d6dcde');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 柔和天然大理石灰藍紋理
    for (let i = 0; i < 24; i++) {
      ctx.save();
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(95, 110, 122, 0.22)' : 'rgba(255, 255, 255, 0.38)';
      ctx.lineWidth = 4 + rng() * 14;
      ctx.beginPath();
      const x0 = rng() * w;
      const y0 = rng() * h;
      ctx.moveTo(x0, y0);
      ctx.bezierCurveTo(
        x0 + (rng() - 0.5) * 180,
        y0 + (rng() - 0.5) * 140,
        x0 + (rng() - 0.5) * 220,
        y0 + (rng() - 0.5) * 140,
        x0 + (rng() - 0.5) * 260,
        y0 + (rng() - 0.5) * 160,
      );
      ctx.stroke();
      ctx.restore();
    }

    // 淡灰邊框
    ctx.strokeStyle = 'rgba(72, 82, 88, 0.35)';
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, w - 16, h - 16);

    // 大字「武嶺」由右至左排列（左「嶺」、右「武」，書法黑字清晰無鏡像）
    ctx.fillStyle = '#181e24';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = "700 156px 'Songti TC', 'Kaiti TC', 'BiauKaiTC', 'PingFang TC', serif";
    ctx.fillText('嶺', w * 0.29, h * 0.43);
    ctx.fillText('武', w * 0.71, h * 0.43);

    // 下排由右至左排列「標高3275公尺」（畫面左至右為「尺公 3275 高標」）
    ctx.fillStyle = '#252e36';
    ctx.font = "700 44px 'Songti TC', 'PingFang TC', serif";
    ctx.fillText('尺公 3275 高標', w * 0.5, h * 0.82);
  });
}

/** 武嶺牌樓上下彩繪飾帶貼圖（藍、黃、紅、綠傳統菱形彩繪） */
export function getWulingFriezeTexture(): THREE.Texture {
  return getOrCreateRectCanvasTexture('wuling:frieze:v4', '#2e7ba6', 512, 96, (ctx, w, h) => {
    // 藍底
    ctx.fillStyle = '#2c79a6';
    ctx.fillRect(0, 0, w, h);

    // 上下金綠邊線
    ctx.fillStyle = '#e7c33d';
    ctx.fillRect(0, 0, w, 10);
    ctx.fillRect(0, h - 10, w, 10);
    ctx.fillStyle = '#3f8a52';
    ctx.fillRect(0, 10, w, 7);
    ctx.fillRect(0, h - 17, w, 7);

    // 中央長條黃綠邊飾
    ctx.fillStyle = '#478f54';
    ctx.fillRect(w * 0.24, 18, w * 0.52, h - 36);
    ctx.fillStyle = '#efd045';
    ctx.fillRect(w * 0.27, 25, w * 0.46, h - 50);

    // 左右紅白藍菱形傳統幾何紋
    for (const cx of [w * 0.11, w * 0.89]) {
      ctx.fillStyle = '#d1483b';
      ctx.beginPath();
      ctx.moveTo(cx, 14);
      ctx.lineTo(cx + 38, h * 0.5);
      ctx.lineTo(cx, h - 14);
      ctx.lineTo(cx - 38, h * 0.5);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#f4f0e4';
      ctx.beginPath();
      ctx.moveTo(cx, 26);
      ctx.lineTo(cx + 22, h * 0.5);
      ctx.lineTo(cx, h - 26);
      ctx.lineTo(cx - 22, h * 0.5);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#2c79a6';
      ctx.beginPath();
      ctx.moveTo(cx, 35);
      ctx.lineTo(cx + 12, h * 0.5);
      ctx.lineTo(cx, h - 35);
      ctx.lineTo(cx - 12, h * 0.5);
      ctx.closePath();
      ctx.fill();
    }
  });
}

/** 台灣地理中心碑直向岩紋貼圖 */
export function getRockMonolithTexture(seed = 808): THREE.Texture {
  return getOrCreateRectCanvasTexture(`geo:rock:${seed & 7}`, '#8c918d', 256, 512, (ctx, w, h) => {
    const rng = createRng((seed & 7) * 631 + 19);
    ctx.fillStyle = '#8f938e';
    ctx.fillRect(0, 0, w, h);

    // 直向片岩與天然裂紋
    for (let i = 0; i < 95; i++) {
      const x = rng() * w;
      const y = rng() * h;
      const bw = 4 + rng() * 14;
      const bh = 40 + rng() * 140;
      ctx.fillStyle = rng() > 0.52 ? '#707570' : rng() > 0.3 ? '#acb0a9' : '#65715c';
      ctx.globalAlpha = 0.16 + rng() * 0.22;
      ctx.fillRect(x, y, bw, bh);
    }
    ctx.strokeStyle = '#4e524e';
    ctx.globalAlpha = 0.26;
    for (let i = 0; i < 38; i++) {
      const x = rng() * w;
      ctx.lineWidth = 1.2 + rng() * 2.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + (rng() - 0.5) * 18, h * 0.35, x + (rng() - 0.5) * 18, h * 0.7, x + (rng() - 0.5) * 12, h);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });
}

/** 台灣地理中心碑正面金色直書「台灣地理中心」透明貼圖（正向無鏡像，無小字落款） */
export function getGeoCenterTextTexture(): THREE.Texture {
  return getOrCreateRectCanvasTexture('geo:text:v4', '#f5c52b', 256, 640, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const chars = ['台', '灣', '地', '理', '中', '心'];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = "900 84px 'Kaiti TC', 'BiauKaiTC', 'Songti TC', 'PingFang TC', serif";
    chars.forEach((ch, idx) => {
      const y = 78 + idx * 96;
      // 陰刻深影讓金字在灰岩上立體清晰
      ctx.fillStyle = 'rgba(42, 34, 16, 0.72)';
      ctx.fillText(ch, w * 0.5 + 3, y + 4);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#996d12';
      ctx.strokeText(ch, w * 0.5, y);
      ctx.fillStyle = '#ffd53d';
      ctx.fillText(ch, w * 0.5, y);
    });
  });
}

/** 檳榔攤超大粗體通用招牌貼圖（正向無鏡像，僅用通用詞：檳榔／菁仔／包葉／結冰水，絕無真實店名或品牌） */
export function getBetelSignTexture(opts: {
  id: string;
  bgHex: string;
  borderHex: string;
  textHex: string;
  strokeHex: string;
  lines: readonly string[];
  vertical?: boolean;
}): THREE.Texture {
  const { id, bgHex, borderHex, textHex, strokeHex, lines, vertical = false } = opts;
  const w = vertical ? 256 : 512;
  const h = vertical ? 512 : 200;
  return getOrCreateRectCanvasTexture(`betel:sign:${id}`, bgHex, w, h, (ctx, cw, ch) => {
    // 亮色發光燈箱底
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, cw, ch);

    // 鮮明霓虹外框
    ctx.strokeStyle = borderHex;
    ctx.lineWidth = 14;
    ctx.strokeRect(9, 9, cw - 18, ch - 18);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (vertical) {
      // 直立燈箱：兩行垂直大字（例如左「包葉」、右「結冰水」）
      const cols = lines.length;
      lines.forEach((word, colIdx) => {
        const cx = ((colIdx + 0.5) / cols) * cw;
        const chars = [...word];
        const fontSize = chars.length >= 3 ? 84 : 88;
        ctx.font = `900 ${fontSize}px 'PingFang TC', 'Heiti TC', sans-serif`;
        const padY = 80;
        const usableH = ch - padY * 2;
        chars.forEach((ch, rIdx) => {
          const cy = chars.length === 1 ? h * 0.5 : padY + (rIdx / (chars.length - 1)) * usableH;
          ctx.lineWidth = 12;
          ctx.strokeStyle = strokeHex;
          ctx.strokeText(ch, cx, cy);
          ctx.fillStyle = textHex;
          ctx.fillText(ch, cx, cy);
        });
      });
    } else {
      // 屋頂橫向超大字招牌（例如「檳榔 菁仔」）
      const text = lines.join(' ');
      const fontSize = text.length <= 3 ? 132 : 108;
      ctx.font = `900 ${fontSize}px 'PingFang TC', 'Heiti TC', sans-serif`;
      ctx.lineWidth = 14;
      ctx.strokeStyle = strokeHex;
      ctx.strokeText(text, cw * 0.5, ch * 0.5, cw - 52);
      ctx.fillStyle = textHex;
      ctx.fillText(text, cw * 0.5, ch * 0.5, cw - 52);
    }
  });
}
