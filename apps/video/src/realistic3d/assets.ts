/**
 * Poly Haven CC0 本機素材非同步載入器 + 程式化 PBR 退回材質產生器。
 *
 * 設計重點：
 * 1. 使用 Remotion 的 `delayRender` / `continueRender` 確保所有貼圖、HDRI、GLTF 載入完成後才開始渲染影格；
 * 2. 當 `useLocalAssets === false`，或使用者未執行下載腳本（`manifest.json` 404）時，
 *    自動無縫退回程式產生的 PBR 紋理（草地、岩石、柏油與水面法線）與幾何模型，絕不報錯或中斷；
 * 3. 完整釋放 GPU 紋理與幾何記憶體。
 */
import { useEffect, useState } from 'react';
import { continueRender, delayRender, staticFile } from 'remotion';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { POLYHAVEN_PUBLIC_PREFIX } from './constants.js';

export interface PbrTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  isProcedural: boolean;
}

export interface LoadedMeshPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

export interface FoliageModelVariant {
  parts: LoadedMeshPart[];
  heightM: number;
}

export interface LoadedRealisticAssets {
  ready: boolean;
  usedLocalAssets: boolean;
  hdriTexture: THREE.DataTexture | null;
  grassTex: PbrTextureSet;
  rockTex: PbrTextureSet;
  asphaltTex: PbrTextureSet;
  waterNormals: THREE.DataTexture;
  treeModel: FoliageModelVariant | null;
  pineModel: FoliageModelVariant | null;
  shrubModel: FoliageModelVariant | null;
  grassModel: FoliageModelVariant | null;
}

interface PolyHavenManifestJson {
  assets: Array<{
    id: string;
    role: string;
    type: 'hdri' | 'texture' | 'model';
    entryFile: string;
    files: Array<{ relPath: string }>;
  }>;
}

/** 確定性 2D 雜訊，供程式化退回貼圖使用 */
function hash2(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function periodicNoise(u: number, v: number, freq: number, seed: number): number {
  const x = u * freq;
  const y = v * freq;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const x0 = ((ix % freq) + freq) % freq;
  const x1 = (x0 + 1) % freq;
  const y0 = ((iy % freq) + freq) % freq;
  const y1 = (y0 + 1) % freq;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

function periodicFbm(u: number, v: number, baseFreq: number, seed: number): number {
  let sum = 0;
  let amp = 0.52;
  let freq = baseFreq;
  for (let o = 0; o < 4; o++) {
    sum += amp * periodicNoise(u, v, freq, seed + o * 19.3);
    freq *= 2;
    amp *= 0.5;
  }
  return sum;
}

/** 建立可無縫平鋪的程式化水面法線貼圖（供 Three.js Water 使用，完整版與退回版共用） */
export function createProceduralWaterNormals(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // 多組無縫週期波浪疊加，呈現細膩海面微漣漪
      const w1 = Math.sin((u * 4 + v * 2) * Math.PI * 2) * 0.25;
      const w2 = Math.sin((u * 7 - v * 5) * Math.PI * 2 + 1.2) * 0.16;
      const w3 = Math.cos((u * 11 + v * 9) * Math.PI * 2 + 2.6) * 0.10;
      const n = periodicFbm(u, v, 8, 41) * 0.45 + periodicFbm(u, v, 16, 97) * 0.22;
      heights[y * size + x] = w1 + w2 + w3 + n;
    }
  }

  const strength = 2.6;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp]! - heights[y * size + xm]!) * strength;
      const dy = (heights[yp * size + x]! - heights[ym * size + x]!) * strength;
      const nz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, nz);
      const nx = -dx * invLen;
      const ny = -dy * invLen;
      const iz = nz * invLen;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((iz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** 建立程式化退回 PBR 貼圖組（albedo + normal + roughness），無下載素材時使用 */
export function createProceduralPbrSet(
  kind: 'grass' | 'rock' | 'asphalt',
  size = 256,
): PbrTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const normal = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  const seed = kind === 'grass' ? 11 : kind === 'rock' ? 37 : 73;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n1 = periodicFbm(u, v, 6, seed);
      const n2 = periodicFbm(u, v, 18, seed + 55);
      const grain = hash2(x, y, seed + 101);
      const h = n1 * 0.6 + n2 * 0.3 + grain * 0.1;
      heights[y * size + x] = h;

      let r = 120;
      let g = 120;
      let b = 120;
      let roughVal = 0.85;

      if (kind === 'grass') {
        r = 52 + n1 * 38 + n2 * 18;
        g = 86 + n1 * 48 + n2 * 22;
        b = 40 + n1 * 20 + grain * 10;
        roughVal = 0.78 + (1 - n2) * 0.18;
      } else if (kind === 'rock') {
        const strata = Math.sin(v * Math.PI * 10 + n1 * 4.5) * 0.5 + 0.5;
        const base = 74 + n1 * 46 + strata * 20;
        r = base * 1.03;
        g = base * 0.99;
        b = base * 0.94;
        roughVal = 0.75 + n2 * 0.22;
      } else {
        // 柏油路面：深灰微粒感，低凹處略微反光呈現傍晚濕潤微光
        const base = 46 + n1 * 18 + grain * 16;
        r = base * 1.0;
        g = base * 1.02;
        b = base * 1.06;
        roughVal = 0.62 + n2 * 0.26;
      }

      const idx = (y * size + x) * 4;
      albedo[idx] = Math.max(0, Math.min(255, Math.round(r)));
      albedo[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      albedo[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      albedo[idx + 3] = 255;

      const rv = Math.max(0, Math.min(255, Math.round(roughVal * 255)));
      rough[idx] = rv;
      rough[idx + 1] = rv;
      rough[idx + 2] = rv;
      rough[idx + 3] = 255;
    }
  }

  const bumpScale = kind === 'rock' ? 3.2 : kind === 'grass' ? 2.0 : 1.5;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp]! - heights[y * size + xm]!) * bumpScale;
      const dy = (heights[yp * size + x]! - heights[ym * size + x]!) * bumpScale;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const idx = (y * size + x) * 4;
      normal[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normal[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normal[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normal[idx + 3] = 255;
    }
  }

  const makeTex = (buf: Uint8Array, isSrgb: boolean) => {
    const t = new THREE.DataTexture(buf, size, size, THREE.RGBAFormat);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: makeTex(albedo, true),
    normalMap: makeTex(normal, false),
    roughnessMap: makeTex(rough, false),
    isProcedural: true,
  };
}

function configureLoadedTexture(tex: THREE.Texture, isSrgb: boolean): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function loadTextureAsync(loader: THREE.TextureLoader, url: string, isSrgb: boolean): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => resolve(configureLoadedTexture(tex, isSrgb)),
      undefined,
      (err) => reject(err),
    );
  });
}

function loadHdriAsync(url: string): Promise<THREE.DataTexture> {
  return new Promise((resolve, reject) => {
    const loader = new HDRLoader();
    loader.load(
      url,
      (tex) => {
        tex.mapping = THREE.EquirectangularReflectionMapping;
        resolve(tex);
      },
      undefined,
      (err) => reject(err),
    );
  });
}

/**
 * 從 GLTF 場景擷取一個結構完整且三角面數適中的植物變體（保留原材質貼圖與相對矩陣），
 * 方便直接轉成 `THREE.InstancedMesh` 高速渲染。
 */
function extractBestFoliageVariant(
  root: THREE.Object3D,
  targetIndex: number,
): FoliageModelVariant | null {
  root.updateMatrixWorld(true);

  // Poly Haven 植物 GLTF 常把多個變體放在頂層子節點，依名稱或子群組分組
  const groups: THREE.Object3D[] = [];
  if (root.children.length > 1) {
    for (const ch of root.children) {
      let hasMesh = false;
      ch.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) hasMesh = true;
      });
      if (hasMesh) groups.push(ch);
    }
  }
  const chosenRoot = groups.length > 0 ? groups[targetIndex % groups.length]! : root;

  const box = new THREE.Box3().setFromObject(chosenRoot);
  if (box.isEmpty()) return null;

  const center = new THREE.Vector3();
  box.getCenter(center);
  const minY = box.min.y;
  const heightM = Math.max(0.15, box.max.y - box.min.y);

  // 將變體底部中心歸零到 (0, 0, 0)，方便 instancing 貼地擺放
  const recenterMat = new THREE.Matrix4().makeTranslation(-center.x, -minY, -center.z);
  const parts: LoadedMeshPart[] = [];

  chosenRoot.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geom = mesh.geometry.clone();
    const bakedMat = new THREE.Matrix4().multiplyMatrices(recenterMat, mesh.matrixWorld);
    geom.applyMatrix4(bakedMat);

    const rawMat = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
    const mat = rawMat.clone();
    if (mat instanceof THREE.MeshStandardMaterial) {
      mat.side = THREE.DoubleSide;
      if (mat.alphaMap || mat.transparent) {
        mat.alphaTest = Math.max(mat.alphaTest, 0.35);
        mat.transparent = false;
      }
      // 壓低葉面過度反光並微調深綠山林色調，避免黃昏環境光讓灌木發白
      mat.color.multiply(new THREE.Color(0.56, 0.68, 0.50));
      mat.envMapIntensity = 0.28;
      mat.roughness = Math.max(mat.roughness, 0.84);
      mat.metalness = 0.0;
    }
    parts.push({ geometry: geom, material: mat });
  });

  if (parts.length === 0) return null;
  return { parts, heightM };
}

function loadGltfVariantAsync(
  loader: GLTFLoader,
  url: string,
  targetIndex: number,
): Promise<FoliageModelVariant | null> {
  return new Promise((resolve) => {
    loader.load(
      url,
      (gltf) => resolve(extractBestFoliageVariant(gltf.scene, targetIndex)),
      undefined,
      () => resolve(null),
    );
  });
}

function disposePbrSet(set: PbrTextureSet): void {
  set.map.dispose();
  set.normalMap.dispose();
  set.roughnessMap.dispose();
}

function disposeFoliageVariant(v: FoliageModelVariant | null): void {
  if (!v) return;
  for (const p of v.parts) {
    p.geometry.dispose();
    p.material.dispose();
  }
}

/** 載入 Poly Haven 本機素材（失敗或停用時自動退回程式化版本） */
export function useRealisticAssets(useLocalAssets: boolean): LoadedRealisticAssets {
  const [state, setState] = useState<LoadedRealisticAssets>(() => ({
    ready: false,
    usedLocalAssets: false,
    hdriTexture: null,
    grassTex: createProceduralPbrSet('grass'),
    rockTex: createProceduralPbrSet('rock'),
    asphaltTex: createProceduralPbrSet('asphalt'),
    waterNormals: createProceduralWaterNormals(256),
    treeModel: null,
    pineModel: null,
    shrubModel: null,
    grassModel: null,
  }));

  useEffect(() => {
    let cancelled = false;
    const handle = delayRender('Loading realistic3d Poly Haven assets');

    const fallbackAssets = (): LoadedRealisticAssets => ({
      ready: true,
      usedLocalAssets: false,
      hdriTexture: null,
      grassTex: createProceduralPbrSet('grass'),
      rockTex: createProceduralPbrSet('rock'),
      asphaltTex: createProceduralPbrSet('asphalt'),
      waterNormals: createProceduralWaterNormals(256),
      treeModel: null,
      pineModel: null,
      shrubModel: null,
      grassModel: null,
    });

    async function run() {
      if (!useLocalAssets) {
        if (!cancelled) {
          setState((prev) => {
            disposePbrSet(prev.grassTex);
            disposePbrSet(prev.rockTex);
            disposePbrSet(prev.asphaltTex);
            prev.waterNormals.dispose();
            return fallbackAssets();
          });
        }
        continueRender(handle);
        return;
      }

      try {
        const manifestUrl = staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/manifest.json`);
        const res = await fetch(manifestUrl);
        if (!res.ok) {
          throw new Error(`Manifest not found (${res.status}), falling back to procedural assets`);
        }
        const manifest = (await res.json()) as PolyHavenManifestJson;
        const byRole = new Map(manifest.assets.map((a) => [a.role, a]));
        const texLoader = new THREE.TextureLoader();
        const gltfLoader = new GLTFLoader();

        const loadRolePbr = async (
          role: string,
          fallbackKind: 'grass' | 'rock' | 'asphalt',
        ): Promise<PbrTextureSet> => {
          const entry = byRole.get(role);
          if (!entry) return createProceduralPbrSet(fallbackKind);
          const findFile = (needle: string) =>
            entry.files.find((f) => f.relPath.toLowerCase().includes(needle))?.relPath;
          const diffRel = findFile('diffuse');
          const norRel = findFile('nor_gl');
          const roughRel = findFile('rough');
          if (!diffRel || !norRel || !roughRel) return createProceduralPbrSet(fallbackKind);
          try {
            const [map, normalMap, roughnessMap] = await Promise.all([
              loadTextureAsync(texLoader, staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${diffRel}`), true),
              loadTextureAsync(texLoader, staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${norRel}`), false),
              loadTextureAsync(texLoader, staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${roughRel}`), false),
            ]);
            return { map, normalMap, roughnessMap, isProcedural: false };
          } catch {
            return createProceduralPbrSet(fallbackKind);
          }
        };

        const hdriEntry = byRole.get('dusk-sky-hdri');
        const treeEntry = byRole.get('foliage-tree');
        const pineEntry = byRole.get('foliage-pine');
        const shrubEntry = byRole.get('foliage-shrub');
        const grassEntry = byRole.get('foliage-grass');

        const [hdriTexture, grassTex, rockTex, asphaltTex, treeModel, pineModel, shrubModel, grassModel] =
          await Promise.all([
            hdriEntry
              ? loadHdriAsync(staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${hdriEntry.entryFile}`)).catch(() => null)
              : Promise.resolve(null),
            loadRolePbr('terrain-grass', 'grass'),
            loadRolePbr('terrain-rock', 'rock'),
            loadRolePbr('road-asphalt', 'asphalt'),
            treeEntry
              ? loadGltfVariantAsync(
                  gltfLoader,
                  staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${treeEntry.entryFile}`),
                  3, // searsia_lucida 中大型海岸喬木變體（~56k tris）
                )
              : Promise.resolve(null),
            pineEntry
              ? loadGltfVariantAsync(
                  gltfLoader,
                  staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${pineEntry.entryFile}`),
                  0, // pine_sapling_small 針葉松變體
                )
              : Promise.resolve(null),
            shrubEntry
              ? loadGltfVariantAsync(
                  gltfLoader,
                  staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${shrubEntry.entryFile}`),
                  0, // shrub_02 灌木叢
                )
              : Promise.resolve(null),
            grassEntry
              ? loadGltfVariantAsync(
                  gltfLoader,
                  staticFile(`${POLYHAVEN_PUBLIC_PREFIX}/${grassEntry.entryFile}`),
                  4, // grass_medium_02 最高草叢變體
                )
              : Promise.resolve(null),
          ]);

        if (cancelled) {
          hdriTexture?.dispose();
          disposePbrSet(grassTex);
          disposePbrSet(rockTex);
          disposePbrSet(asphaltTex);
          disposeFoliageVariant(treeModel);
          disposeFoliageVariant(pineModel);
          disposeFoliageVariant(shrubModel);
          disposeFoliageVariant(grassModel);
          return;
        }

        const waterNormals = createProceduralWaterNormals(256);
        const usedAnyLocal =
          hdriTexture !== null ||
          !grassTex.isProcedural ||
          !rockTex.isProcedural ||
          !asphaltTex.isProcedural ||
          treeModel !== null ||
          shrubModel !== null;

        setState((prev) => {
          prev.hdriTexture?.dispose();
          disposePbrSet(prev.grassTex);
          disposePbrSet(prev.rockTex);
          disposePbrSet(prev.asphaltTex);
          prev.waterNormals.dispose();
          disposeFoliageVariant(prev.treeModel);
          disposeFoliageVariant(prev.pineModel);
          disposeFoliageVariant(prev.shrubModel);
          disposeFoliageVariant(prev.grassModel);
          return {
            ready: true,
            usedLocalAssets: usedAnyLocal,
            hdriTexture,
            grassTex,
            rockTex,
            asphaltTex,
            waterNormals,
            treeModel,
            pineModel,
            shrubModel,
            grassModel,
          };
        });
      } catch {
        if (!cancelled) {
          setState((prev) => {
            prev.hdriTexture?.dispose();
            disposePbrSet(prev.grassTex);
            disposePbrSet(prev.rockTex);
            disposePbrSet(prev.asphaltTex);
            prev.waterNormals.dispose();
            disposeFoliageVariant(prev.treeModel);
            disposeFoliageVariant(prev.pineModel);
            disposeFoliageVariant(prev.shrubModel);
            disposeFoliageVariant(prev.grassModel);
            return fallbackAssets();
          });
        }
      } finally {
        continueRender(handle);
      }
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [useLocalAssets]);

  return state;
}
