import * as THREE from 'three';
import { buildBuildingsMesh } from '../map3d/geometry.js';
import type { Bbox, WorldBuilding } from '../map3d/world.js';
import {
  buildingOcclusionFactor,
  type BuildingBounds3D,
  type Vec3,
} from './buildingOcclusion.js';
import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';
import type { indexStreetFrontage } from './streetFrontage.js';
import { recolorBuildingsPainted } from './paintedMap.js';
import { createRng } from '../toon/prng.js';

/** 遮擋係數超過此門檻時直接丟棄片元（此時頂點亦已壓低到地面下），確保被跟拍車手完全無遮擋 */
const OCCLUSION_DISCARD_THRESHOLD = 0.92;

/** 僅使用通用類別詞的示意招牌，絕不出現真實品牌或店名 */
export const GENERIC_SHOP_SIGN_WORDS = [
  '早餐',
  '單車',
  '水果',
  '咖啡',
  '茶飲',
  '烘焙',
  '麵館',
  '花店',
] as const;

const SIGN_BG_COLORS = [
  '#236b6e',
  '#2d6a4f',
  '#b85437',
  '#2d537a',
  '#4c6a4a',
  '#9e6234',
  '#355c7d',
  '#3c7a6b',
] as const;

const AWNING_PALETTE = [
  new THREE.Color('#246e70'),
  new THREE.Color('#2d6b4e'),
  new THREE.Color('#bf5a3c'),
  new THREE.Color('#2e5278'),
  new THREE.Color('#4d7452'),
  new THREE.Color('#c48836'),
] as const;

let cachedSignAtlas: THREE.CanvasTexture | null = null;

/** 產生 2×4 通用招牌貼圖集（在無 DOM 測試環境下回傳 null） */
function getShopSignAtlas(): THREE.CanvasTexture | null {
  if (cachedSignAtlas) return cachedSignAtlas;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cols = 2;
  const rows = 4;
  const cw = canvas.width / cols;
  const ch = canvas.height / rows;

  GENERIC_SHOP_SIGN_WORDS.forEach((word, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = col * cw;
    const y = row * ch;

    ctx.fillStyle = SIGN_BG_COLORS[idx % SIGN_BG_COLORS.length]!;
    ctx.fillRect(x, y, cw, ch);

    ctx.strokeStyle = '#f5eedc';
    ctx.lineWidth = 6;
    ctx.strokeRect(x + 10, y + 10, cw - 20, ch - 20);

    ctx.fillStyle = '#fffdf5';
    ctx.font = '700 54px "PingFang TC", "Hiragino Sans GB", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(word, x + cw / 2, y + ch / 2 + 2);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cachedSignAtlas = tex;
  return tex;
}

/**
 * 低多邊形街景建築立面材質：
 * - MeshLambertMaterial 支援真實投射陰影與暖陽／藍灰背光分面
 * - 帶窗框、內格線、頂部陰影深度與玻璃色差的清楚窗戶
 * - 臨街一樓騎樓柱列與櫥窗
 * - 遠處高樓偏藍、平滑淡進天空霧色
 */
export function createFacadeMaterial(overview = new THREE.Uniform(0)) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRoofWash = overview;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 facade; attribute vec2 aOccBase; varying vec4 vFacade; varying float vOcc; varying float vWorldY;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vFacade = facade;
        vOcc = aOccBase.x;
        transformed.y = mix(transformed.y, aOccBase.y - 0.5, smoothstep(0.0, 1.0, vOcc));
        vWorldY = (modelMatrix * vec4(transformed, 1.0)).y;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <opaque_fragment>',
        `
        // 僅遠處高樓漸變偏藍淡入空氣透視（近中景建築維持溫暖米色，不再灰藍）
        float distCam = length(vViewPosition);
        float tallFactor = clamp((vWorldY - 14.0) / 38.0, 0.0, 1.0);
        float blueWash = smoothstep(185.0, 620.0, distCam) * (0.28 + 0.44 * tallFactor) * (1.0 - 0.9 * uRoofWash);
        outgoingLight = mix(outgoingLight, vec3(0.56, 0.76, 0.92), blueWash);
        vec3 roofWash = mix(vec3(0.76, 0.72, 0.66), vec3(0.68, 0.73, 0.77), step(0.55, style));
        outgoingLight = mix(outgoingLight, roofWash, uRoofWash * 0.78);
        #include <opaque_fragment>`,
      )
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec4 vFacade; varying float vOcc; varying float vWorldY; uniform float uRoofWash;\nfloat winHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}',
      )
      .replace(
        '#include <color_fragment>',
        `if (vOcc > ${OCCLUSION_DISCARD_THRESHOLD.toFixed(2)}) discard;
        #include <color_fragment>
        float style = fract(vFacade.w) * 2.0;
        vec2 cellSize = vec2(mix(2.6, 3.8, style), 3.3);
        vec2 cell = vFacade.xy / cellSize;
        vec2 cellId = floor(cell);
        vec2 f = fract(cell);
        vec2 aa = max(fwidth(cell), vec2(0.012));
        float detail = 1.0 - smoothstep(0.20, 0.65, max(aa.x, aa.y));

        if (vFacade.z > 0.5) {
          float rnd = winHash(cellId + vec2(style * 13.7, 4.1));
          // 外框（窗框比牆稍亮）與內凹玻璃區
          vec2 frameMask = 1.0 - smoothstep(vec2(0.35, 0.32) - aa, vec2(0.35, 0.32) + aa, abs(f - 0.5));
          vec2 paneMask  = 1.0 - smoothstep(vec2(0.29, 0.25) - aa, vec2(0.29, 0.25) + aa, abs(f - 0.5));
          float frame = frameMask.x * frameMask.y * detail;
          float glass = paneMask.x * paneMask.y * detail;

          // 臨街一樓騎樓：清楚柱列＋深色退縮騎樓陰影＋微暖店面光
          if (vFacade.w >= 1.0 && vFacade.y > 0.0 && vFacade.y < 3.4) {
            float pillar = 1.0 - smoothstep(0.11, 0.11 + aa.x, min(f.x, 1.0 - f.x));
            float bayOpen = (1.0 - pillar) * smoothstep(0.08, 0.22, vFacade.y) * (1.0 - smoothstep(2.75, 2.95, vFacade.y)) * detail;
            vec3 arcadeShadow = mix(vec3(0.24, 0.30, 0.36), vec3(0.58, 0.54, 0.44), smoothstep(0.25, 0.78, f.y) * 0.45);
            diffuseColor.rgb = mix(diffuseColor.rgb, arcadeShadow, bayOpen * 0.88);
            // 柱體保持乾淨淺米色
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.94, 0.91, 0.85), pillar * smoothstep(0.0, 3.0, vFacade.y) * detail * 0.55);
            // 一樓門楣線條
            float fascia = smoothstep(2.92, 3.02, vFacade.y) * (1.0 - smoothstep(3.26, 3.36, vFacade.y));
            vec3 trim = mix(vec3(0.18, 0.42, 0.44), vec3(0.75, 0.70, 0.62), step(0.5, style));
            diffuseColor.rgb = mix(diffuseColor.rgb, trim, fascia * detail * 0.85);
          } else {
            // 窗框外緣提亮，增加立體感
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.93, 0.89), frame * (1.0 - glass) * 0.65);

            // 玻璃色差（冷藍天反光到深青灰室內，每扇窗略有差異）
            vec3 glassDark = vec3(0.22, 0.35, 0.46);
            vec3 glassSky  = vec3(0.46, 0.68, 0.82);
            vec3 glassWarm = vec3(0.56, 0.64, 0.68);
            vec3 gCol = mix(glassDark, glassSky, clamp(f.y * 0.7 + rnd * 0.45, 0.0, 1.0));
            gCol = mix(gCol, glassWarm, step(0.82, rnd) * 0.45);

            // 窗戶頂部深色凹槽陰影（模擬窗台與窗框深度）
            float topRecess = smoothstep(0.64, 0.75, f.y);
            gCol *= 1.0 - 0.42 * topRecess;

            // 中間十字窗格（mullion）
            float vBar = 1.0 - smoothstep(0.022, 0.022 + aa.x, abs(f.x - 0.5));
            float hBar = 1.0 - smoothstep(0.024, 0.024 + aa.y, abs(f.y - 0.52));
            float mullion = clamp(vBar + hBar * step(0.35, style), 0.0, 1.0);
            gCol = mix(gCol, vec3(0.86, 0.84, 0.80), mullion * 0.82);

            diffuseColor.rgb = mix(diffuseColor.rgb, gCol, glass * 0.94);

            // 窗台陰影與樓層腰帶
            float sill = 1.0 - smoothstep(0.024, 0.024 + aa.y, abs(f.y - 0.21));
            diffuseColor.rgb *= 1.0 - 0.24 * sill * frameMask.x * detail;
            float floorBand = smoothstep(0.90, 0.94, f.y) * (1.0 - smoothstep(0.97, 1.0, f.y));
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.84, floorBand * detail);
          }
        } else {
          // 屋頂淡格縫與清潔石材質感
          float seam = abs(fract(mix(vFacade.x, vFacade.y, step(0.5, style)) / 2.2) - 0.5);
          diffuseColor.rgb *= 1.0 - 0.06 * (1.0 - smoothstep(0.03, 0.03 + aa.x, seam)) * detail;
        }`,
      );
  };
  return material;
}

interface BuildingRange {
  start: number;
  count: number;
  bounds: BuildingBounds3D;
}

interface FrontEdge {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  nx: number;
  nz: number;
  baseY: number;
  width: number;
  seed: number;
}

function pushColoredBox(
  pos: number[],
  norm: number[],
  col: number[],
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  rotY: number,
  color: THREE.Color,
): void {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (rotY !== 0) g.rotateY(rotY);
  g.translate(cx, cy, cz);
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    pos.push(p.getX(i), p.getY(i), p.getZ(i));
    norm.push(n.getX(i), n.getY(i), n.getZ(i));
    col.push(color.r, color.g, color.b);
  }
  g.dispose();
}

function pushColoredCylinder(
  pos: number[],
  norm: number[],
  col: number[],
  cx: number,
  cy: number,
  cz: number,
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  color: THREE.Color,
): void {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, segs).toNonIndexed();
  g.computeVertexNormals();
  g.translate(cx, cy, cz);
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    pos.push(p.getX(i), p.getY(i), p.getZ(i));
    norm.push(n.getX(i), n.getY(i), n.getZ(i));
    col.push(color.r, color.g, color.b);
  }
  g.dispose();
}

function pushSignQuad(
  pos: number[],
  norm: number[],
  uv: number[],
  cx: number,
  cy: number,
  cz: number,
  halfW: number,
  halfH: number,
  tx: number,
  tz: number,
  nx: number,
  nz: number,
  signIndex: number,
): void {
  const col = signIndex % 2;
  const row = Math.floor(signIndex / 2) % 4;
  const u0 = col * 0.5 + 0.01;
  const u1 = (col + 1) * 0.5 - 0.01;
  // CanvasTexture flipY = true (default): top row is v = 0.75..1.0
  const v1 = 1 - row * 0.25 - 0.01;
  const v0 = 1 - (row + 1) * 0.25 + 0.01;

  // 面對招牌正面（法線指向 (nx, 0, nz)）時，畫面右方永遠為 (nz, 0, -nx)，避免文字水平鏡像
  const rightX = nz;
  const rightZ = -nx;
  const lx = cx - rightX * halfW;
  const lz = cz - rightZ * halfW;
  const rx = cx + rightX * halfW;
  const rz = cz + rightZ * halfW;
  const y0 = cy - halfH;
  const y1 = cy + halfH;

  // Front face facing (nx, 0, nz)
  const verts = [
    [lx, y0, lz, u0, v0],
    [rx, y0, rz, u1, v0],
    [rx, y1, rz, u1, v1],
    [lx, y0, lz, u0, v0],
    [rx, y1, rz, u1, v1],
    [lx, y1, lz, u0, v1],
  ];
  for (const [vx, vy, vz, vu, vv] of verts) {
    pos.push(vx!, vy!, vz!);
    norm.push(nx, 0, nz);
    uv.push(vu!, vv!);
  }
}

/**
 * 為 OSM 建物批次建立 3D 建築細節（女兒牆、屋頂水塔／樓梯間、臨街騎樓柱子、遮雨棚與通用招牌）。
 * 全數合併為 1–2 個 draw call，並開啟陰影投射。
 */
function buildArchitecturalDetails(
  buildings: readonly WorldBuilding[],
  heightAt: (x: number, z: number) => number,
  frontEdges: readonly FrontEdge[],
): { detailGeo: THREE.BufferGeometry | null; signGeo: THREE.BufferGeometry | null } {
  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  const signPos: number[] = [];
  const signNorm: number[] = [];
  const signUv: number[] = [];

  const parapetCol = new THREE.Color('#e4dfd4');
  const parapetCapCol = new THREE.Color('#c9c3b8');
  const stairwellCol = new THREE.Color('#dfd9ce');
  const stairwellDoorCol = new THREE.Color('#4d5866');
  const tankSilver = new THREE.Color('#cfd6de');
  const tankStand = new THREE.Color('#6a7480');
  const pillarCol = new THREE.Color('#eee9df');
  const trimWhite = new THREE.Color('#f7f4ec');

  for (const b of buildings) {
    const baseY = heightAt(b.cx, b.cz);
    const roofY = baseY + b.heightM;
    const rng = createRng((b.id * 2654435761) >>> 0);
    const r = b.ring;
    const nPts = r.length / 2;

    // 1. 女兒牆（沿屋頂外框加 0.78m 矮牆與簷口）
    const parapetH = b.heightM > 14 ? 1.05 : 0.75;
    for (let i = 0; i < nPts; i++) {
      const x0 = r[i * 2]!;
      const z0 = r[i * 2 + 1]!;
      const j = (i + 1) % nPts;
      const x1 = r[j * 2]!;
      const z1 = r[j * 2 + 1]!;
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 1.2) continue;
      const yaw = Math.atan2(x1 - x0, z1 - z0);
      pushColoredBox(
        pos, norm, col,
        (x0 + x1) / 2, roofY + parapetH * 0.5, (z0 + z1) / 2,
        0.34, parapetH, len, yaw,
        i % 2 === 0 ? parapetCol : parapetCapCol,
      );
    }

    // 2. 屋頂水塔與梯間（僅在足夠大的建物屋頂生成，避免飄在多邊形外）
    const spanX = b.maxX - b.minX;
    const spanZ = b.maxZ - b.minZ;
    if (spanX >= 7 && spanZ >= 7 && b.heightM >= 6) {
      const boxW = Math.min(3.2, spanX * 0.34);
      const boxD = Math.min(3.8, spanZ * 0.34);
      const boxH = 2.4 + rng() * 0.7;
      const ox = (rng() - 0.5) * Math.min(2.2, spanX * 0.22);
      const oz = (rng() - 0.5) * Math.min(2.2, spanZ * 0.22);
      // 梯間本體 + 小屋頂蓋 + 門
      pushColoredBox(pos, norm, col, b.cx + ox, roofY + boxH * 0.5, b.cz + oz, boxW, boxH, boxD, 0, stairwellCol);
      pushColoredBox(pos, norm, col, b.cx + ox, roofY + boxH + 0.14, b.cz + oz, boxW + 0.3, 0.28, boxD + 0.3, 0, parapetCapCol);
      pushColoredBox(pos, norm, col, b.cx + ox, roofY + 1.0, b.cz + oz + boxD * 0.5 + 0.04, 0.9, 1.85, 0.08, 0, stairwellDoorCol);

      // 台灣標誌性不鏽鋼屋頂水塔（圓桶＋底座腳架）
      if (rng() < 0.72) {
        const tx = b.cx - ox * 0.7 + (rng() < 0.5 ? 1.4 : -1.4);
        const tz = b.cz - oz * 0.7;
        pushColoredCylinder(pos, norm, col, tx, roofY + 0.45, tz, 0.55, 0.62, 0.9, 6, tankStand);
        pushColoredCylinder(pos, norm, col, tx, roofY + 1.55, tz, 0.68, 0.68, 1.45, 8, tankSilver);
        pushColoredCylinder(pos, norm, col, tx, roofY + 2.42, tz, 0.2, 0.68, 0.32, 8, tankSilver);
      }
    }
  }

  // 3. 臨街一樓：騎樓柱子、遮雨棚與通用招牌（嚴格限制在街道退縮空間內，絕不伸進車道）
  for (let idx = 0; idx < frontEdges.length; idx++) {
    const e = frontEdges[idx]!;
    const len = Math.hypot(e.x1 - e.x0, e.z1 - e.z0);
    if (len < 3.5 || e.width < 0.45) continue;
    const tx = (e.x1 - e.x0) / len;
    const tz = (e.z1 - e.z0) / len;
    const yaw = Math.atan2(tx, tz);
    const depth = Math.min(1.05, e.width * 0.72);
    const awningCol = AWNING_PALETTE[Math.floor(e.seed * AWNING_PALETTE.length) % AWNING_PALETTE.length]!;

    // 遮雨棚橫條（稍微朝街道凸出，位於一樓 3.15 m 高）
    const midX = (e.x0 + e.x1) * 0.5 + e.nx * (depth * 0.52);
    const midZ = (e.z0 + e.z1) * 0.5 + e.nz * (depth * 0.52);
    pushColoredBox(pos, norm, col, midX, e.baseY + 3.15, midZ, depth, 0.42, Math.max(1.8, len - 0.5), yaw, awningCol);
    // 遮雨棚前緣白飾條
    pushColoredBox(
      pos, norm, col,
      (e.x0 + e.x1) * 0.5 + e.nx * (depth + 0.04),
      e.baseY + 2.98,
      (e.z0 + e.z1) * 0.5 + e.nz * (depth + 0.04),
      0.08, 0.14, Math.max(1.8, len - 0.5), yaw, trimWhite,
    );

    // 騎樓柱子（每 ~4.0 m 一根）
    const pillarCount = Math.max(2, Math.min(6, Math.floor(len / 4.0) + 1));
    for (let k = 0; k < pillarCount; k++) {
      const u = pillarCount === 1 ? 0.5 : 0.08 + (0.84 * k) / (pillarCount - 1);
      const px = e.x0 + (e.x1 - e.x0) * u + e.nx * (depth * 0.75);
      const pz = e.z0 + (e.z1 - e.z0) * u + e.nz * (depth * 0.75);
      pushColoredBox(pos, norm, col, px, e.baseY + 1.5, pz, 0.34, 3.0, 0.34, yaw, pillarCol);
    }

    // 通用招牌（每個面寬 >= 4.0 m 的臨街面放置橫招牌，寬面再加側出直式招牌，讓街景更熱鬧）
    if (len >= 4.0) {
      const signW = Math.min(4.0, len * 0.56);
      const signH = 1.16;
      const sx = (e.x0 + e.x1) * 0.5 + e.nx * (depth * 0.85 + 0.08);
      const sz = (e.z0 + e.z1) * 0.5 + e.nz * (depth * 0.85 + 0.08);
      const sy = e.baseY + 3.85;
      pushColoredBox(pos, norm, col, sx - e.nx * 0.08, sy, sz - e.nz * 0.08, 0.14, signH + 0.08, signW + 0.08, yaw, trimWhite);
      pushSignQuad(
        signPos, signNorm, signUv,
        sx + e.nx * 0.02, sy, sz + e.nz * 0.02,
        signW * 0.5, signH * 0.5,
        tx, tz, e.nx, e.nz,
        Math.floor(e.seed * 997 + idx) % GENERIC_SHOP_SIGN_WORDS.length,
      );
    }
    // 台灣街景常見直式突出小招牌（寬度限制在退縮內，絕不凸出車道）
    if (len >= 6.0 && e.width >= 0.8) {
      const vSignW = 0.72;
      const vSignH = 2.1;
      const proj = Math.min(0.65, e.width * 0.45);
      const vx = e.x0 + (e.x1 - e.x0) * 0.2 + e.nx * (depth + proj * 0.5);
      const vz = e.z0 + (e.z1 - e.z0) * 0.2 + e.nz * (depth + proj * 0.5);
      const vy = e.baseY + 5.1;
      pushColoredBox(pos, norm, col, vx, vy, vz, proj, vSignH, 0.16, yaw, awningCol);
      pushColoredBox(pos, norm, col, vx, vy + vSignH * 0.48, vz, proj + 0.06, 0.1, 0.2, yaw, trimWhite);
      pushColoredBox(pos, norm, col, vx, vy - vSignH * 0.48, vz, proj + 0.06, 0.1, 0.2, yaw, trimWhite);
      // 直式招牌朝行車方向兩側貼上通用字牌
      const signIdx = Math.floor(e.seed * 521 + idx * 3) % GENERIC_SHOP_SIGN_WORDS.length;
      pushSignQuad(signPos, signNorm, signUv, vx + tx * 0.09, vy, vz + tz * 0.09, vSignW * 0.45, vSignH * 0.36, e.nx, e.nz, tx, tz, signIdx);
      pushSignQuad(signPos, signNorm, signUv, vx - tx * 0.09, vy, vz - tz * 0.09, vSignW * 0.45, vSignH * 0.36, -e.nx, -e.nz, -tx, -tz, signIdx);
    }
  }

  let detailGeo: THREE.BufferGeometry | null = null;
  if (pos.length > 0) {
    detailGeo = new THREE.BufferGeometry();
    detailGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    detailGeo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    detailGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    detailGeo.computeBoundingSphere();
  }

  let signGeo: THREE.BufferGeometry | null = null;
  if (signPos.length > 0) {
    signGeo = new THREE.BufferGeometry();
    signGeo.setAttribute('position', new THREE.Float32BufferAttribute(signPos, 3));
    signGeo.setAttribute('normal', new THREE.Float32BufferAttribute(signNorm, 3));
    signGeo.setAttribute('uv', new THREE.Float32BufferAttribute(signUv, 2));
    signGeo.computeBoundingSphere();
  }

  return { detailGeo, signGeo };
}

export function buildPaintedBlock(
  buildings: readonly WorldBuilding[],
  heightAt: (x: number, z: number) => number,
  sharedMaterial: THREE.MeshLambertMaterial,
  cutout: (bounds: Bbox) => Path2D | null,
  street: ReturnType<typeof indexStreetFrontage>,
) {
  const frontWalls: number[] = [];
  const frontEdges: FrontEdge[] = [];
  const apron: number[] = [];
  const ranges: BuildingRange[] = [];
  const vertex = (x: number, z: number) => apron.push(x, heightAt(x, z) + 0.36, z);
  const data = buildBuildingsMesh(
    buildings,
    heightAt,
    1,
    (first, x0, z0, x1, z1, nx, nz) => {
      const width = street((x0 + x1) / 2, (z0 + z1) / 2, nx, nz);
      if (width === null) return;
      frontWalls.push(first);
      const midX = (x0 + x1) / 2;
      const midZ = (z0 + z1) / 2;
      const seed = Math.abs(Math.sin(midX * 0.137 + midZ * 0.293));
      frontEdges.push({ x0, z0, x1, z1, nx, nz, baseY: heightAt(midX, midZ), width, seed });
      if (width < 0.35) return;
      const dx = width * nx, dz = width * nz;
      vertex(x0, z0); vertex(x1, z1); vertex(x1 + dx, z1 + dz);
      vertex(x0, z0); vertex(x1 + dx, z1 + dz); vertex(x0 + dx, z0 + dz);
    },
    (building, start, count, baseY, topY) => {
      ranges.push({ start, count, bounds: { building, baseY, topY } });
    },
  );
  recolorBuildingsPainted(data.colors, data.wall, data.seeds);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  const facade = new Float32Array(data.vertexCount * 4);
  for (let i = 0; i < data.vertexCount; i++) {
    const wall = data.wall[i]!;
    facade[i * 4] = wall ? data.uCoord[i]! : data.positions[i * 3]!;
    facade[i * 4 + 1] = wall ? data.hCoord[i]! - 1 : data.positions[i * 3 + 2]!;
    facade[i * 4 + 2] = wall;
    facade[i * 4 + 3] = data.seeds[i]! * 0.49;
  }
  for (const first of frontWalls) {
    for (let i = first; i < first + 6; i++) facade[i * 4 + 3]! += 1;
  }
  geo.setAttribute('facade', new THREE.BufferAttribute(facade, 4));

  const occBase = new Float32Array(data.vertexCount * 2);
  for (const r of ranges) {
    for (let i = r.start; i < r.start + r.count; i++) {
      occBase[i * 2] = 0;
      occBase[i * 2 + 1] = r.bounds.baseY;
    }
  }
  const occBaseAttr = new THREE.BufferAttribute(occBase, 2);
  geo.setAttribute('aOccBase', occBaseAttr);
  const prevOcc = new Float32Array(ranges.length);

  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox!;
  const path = cutout({ minX: min.x, minZ: min.z, maxX: max.x, maxZ: max.z });
  const disposables: { dispose(): void }[] = [geo];
  let material = sharedMaterial;
  if (path) {
    // The texture covers actual footprint extents, including buildings crossing tile boundaries.
    const width = Math.max(1, max.x - min.x);
    const depth = Math.max(1, max.z - min.z);
    const scale = Math.min(2, 1024 / Math.max(width, depth));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(depth * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(canvas.width / width, canvas.height / depth);
    ctx.translate(-min.x, -min.z);
    ctx.lineWidth = PAINTED_ROAD_HALF_WIDTH_M * 2;
    ctx.lineCap = 'round';
    ctx.stroke(path);
    const alpha = new THREE.CanvasTexture(canvas);
    alpha.flipY = false;
    material = sharedMaterial.clone();
    material.onBeforeCompile = sharedMaterial.onBeforeCompile;
    material.customProgramCacheKey = sharedMaterial.customProgramCacheKey;
    material.alphaMap = alpha;
    material.alphaTest = 0.5;
    const uv = new Float32Array(data.vertexCount * 2);
    for (let i = 0; i < data.vertexCount; i++) {
      uv[i * 2] = (data.positions[i * 3]! - min.x) / width;
      uv[i * 2 + 1] = (data.positions[i * 3 + 2]! - min.z) / depth;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    disposables.push(material, alpha);
  }
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  // 附加 3D 建築細節（女兒牆、水塔、梯間、騎樓柱子、遮雨棚、通用招牌）
  const { detailGeo, signGeo } = buildArchitecturalDetails(buildings, heightAt, frontEdges);
  if (detailGeo) {
    const detailMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const detailMesh = new THREE.Mesh(detailGeo, detailMat);
    detailMesh.castShadow = true;
    detailMesh.receiveShadow = true;
    mesh.add(detailMesh);
    disposables.push(detailGeo, detailMat);
  }
  if (signGeo) {
    const atlas = getShopSignAtlas();
    if (atlas) {
      const signMat = new THREE.MeshLambertMaterial({ map: atlas, side: THREE.DoubleSide });
      const signMesh = new THREE.Mesh(signGeo, signMat);
      signMesh.castShadow = true;
      mesh.add(signMesh);
      disposables.push(signGeo, signMat);
    } else {
      signGeo.dispose();
    }
  }

  if (apron.length) {
    const paving = new THREE.BufferGeometry();
    paving.setAttribute('position', new THREE.Float32BufferAttribute(apron, 3));
    paving.computeVertexNormals();
    const stone = new THREE.MeshLambertMaterial({ color: '#e2dcd2', side: THREE.DoubleSide });
    const strip = new THREE.Mesh(paving, stone);
    strip.receiveShadow = true;
    strip.renderOrder = 2;
    mesh.add(strip);
    disposables.push(paving, stone);
  }

  /** 逐格更新鏡頭到被跟拍車手視線上的建物遮擋係數，不重建幾何 */
  const updateOcclusion = (camPos: Vec3, subjectPos: Vec3 | null) => {
    let dirty = false;
    for (let idx = 0; idx < ranges.length; idx++) {
      const r = ranges[idx]!;
      const next = subjectPos ? buildingOcclusionFactor(camPos, subjectPos, r.bounds) : 0;
      if (Math.abs(next - prevOcc[idx]!) > 1e-4) {
        prevOcc[idx] = next;
        for (let i = r.start; i < r.start + r.count; i++) {
          occBase[i * 2] = next;
        }
        dirty = true;
      }
    }
    if (dirty) occBaseAttr.needsUpdate = true;
  };

  return { mesh, disposables, updateOcclusion };
}
