/**
 * 道路兩側 Instanced 樹木、灌木與近處高草（realistic3d）：
 * - 優先使用 Poly Haven CC0 模型（`searsia_lucida` 海岸喬木、`pine_sapling_small` 針葉松、
 *   `shrub_02` 灌木、`grass_medium_02` 高草）透過 `THREE.InstancedMesh` 高速渲染；
 * - 當本機素材未下載或退回模式啟動時，自動使用程式產生的寫實層次針葉／闊葉樹、灌木與高草叢，
 *   保證畫面不破圖、不報錯；
 * - 嚴格避開道路中心與護欄走廊，並貼合地形高程（絕不浮空、絕不侵入柏油路或海面以下）。
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import { createRng } from '../toon/prng.js';
import { sampleRouteAtDistance, sampleTerrainHeight } from '../toon/routeMath.js';
import type { FoliageModelVariant, LoadedMeshPart } from './assets.js';
import { REALISTIC_ROUTE_TANGENT_WINDOW_M, REALISTIC_SEA_LEVEL_Y } from './constants.js';

interface Placement {
  x: number;
  y: number;
  z: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  scale: number;
}

/** 檢查候選點是否與整條道路保持安全距離，避免髮夾彎內側樹木穿入鄰近路段 */
function minDistSqToRoute(
  dense: ReadonlyArray<{ x: number; z: number }>,
  x: number,
  z: number,
): number {
  let best = Infinity;
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i]!;
    const dx = x - p.x;
    const dz = z - p.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < best) best = dSq;
  }
  return best;
}

/** 程式化退回樹／灌木／高草幾何建立（未下載 Poly Haven 模型時使用） */
function buildProceduralFoliageVariants(): {
  tree: FoliageModelVariant;
  pine: FoliageModelVariant;
  shrub: FoliageModelVariant;
  grass: FoliageModelVariant;
} {
  // 1. 闊葉海岸樹（樹幹 + 兩層不規則樹冠）
  const trunkGeom = new THREE.CylinderGeometry(0.08, 0.14, 1.05, 7);
  trunkGeom.translate(0, 0.52, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#3b2c22', roughness: 0.92 });

  const crownGeom1 = new THREE.DodecahedronGeometry(0.68, 1);
  crownGeom1.scale(1.15, 0.85, 1.1);
  crownGeom1.translate(0, 1.38, 0);
  const crownMat1 = new THREE.MeshStandardMaterial({ color: '#274229', roughness: 0.88 });

  const crownGeom2 = new THREE.DodecahedronGeometry(0.46, 1);
  crownGeom2.translate(0.24, 1.72, -0.14);
  const crownMat2 = new THREE.MeshStandardMaterial({ color: '#325232', roughness: 0.86 });

  const tree: FoliageModelVariant = {
    heightM: 2.1,
    parts: [
      { geometry: trunkGeom, material: trunkMat },
      { geometry: crownGeom1, material: crownMat1 },
      { geometry: crownGeom2, material: crownMat2 },
    ],
  };

  // 2. 海岸針葉松（三層椎狀針葉冠 + 樹幹）
  const pineTrunk = new THREE.CylinderGeometry(0.06, 0.11, 0.9, 6);
  pineTrunk.translate(0, 0.45, 0);
  const pineTrunkMat = new THREE.MeshStandardMaterial({ color: '#38271d', roughness: 0.94 });

  const c1 = new THREE.ConeGeometry(0.62, 1.0, 8);
  c1.translate(0, 1.0, 0);
  const c2 = new THREE.ConeGeometry(0.48, 0.88, 8);
  c2.translate(0, 1.52, 0);
  const c3 = new THREE.ConeGeometry(0.32, 0.72, 8);
  c3.translate(0, 1.98, 0);
  const pineLeafMat = new THREE.MeshStandardMaterial({ color: '#1d3627', roughness: 0.88 });

  const pine: FoliageModelVariant = {
    heightM: 2.34,
    parts: [
      { geometry: pineTrunk, material: pineTrunkMat },
      { geometry: c1, material: pineLeafMat },
      { geometry: c2, material: pineLeafMat.clone() },
      { geometry: c3, material: pineLeafMat.clone() },
    ],
  };

  // 3. 路側灌木（扁圓多面體叢）
  const sh1 = new THREE.DodecahedronGeometry(0.55, 1);
  sh1.scale(1.25, 0.72, 1.15);
  sh1.translate(0, 0.35, 0);
  const shMat = new THREE.MeshStandardMaterial({ color: '#2b4a2b', roughness: 0.9 });
  const shrub: FoliageModelVariant = {
    heightM: 0.75,
    parts: [{ geometry: sh1, material: shMat }],
  };

  // 4. 路邊高草叢（交叉多片細長尖葉）
  const bladeGeoms: THREE.BufferGeometry[] = [];
  const positions: number[] = [];
  const normals: number[] = [];
  const bladeCount = 7;
  for (let b = 0; b < bladeCount; b++) {
    const ang = (b / bladeCount) * Math.PI * 2;
    const lean = 0.12 + (b % 3) * 0.05;
    const h = 0.36 + (b % 4) * 0.08;
    const w = 0.045;
    const cx = Math.cos(ang) * 0.08;
    const cz = Math.sin(ang) * 0.08;
    const tx = -Math.sin(ang) * w;
    const tz = Math.cos(ang) * w;
    const tipX = cx + Math.cos(ang) * lean;
    const tipZ = cz + Math.sin(ang) * lean;

    positions.push(cx - tx, 0, cz - tz, cx + tx, 0, cz + tz, tipX, h, tipZ);
    normals.push(0, 0.85, 0.5, 0, 0.85, 0.5, 0, 0.85, 0.5);
  }
  const grassGeom = new THREE.BufferGeometry();
  grassGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  grassGeom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  grassGeom.computeVertexNormals();
  bladeGeoms.push(grassGeom);

  const grassMat = new THREE.MeshStandardMaterial({
    color: '#4a6835',
    roughness: 0.86,
    side: THREE.DoubleSide,
  });
  const grass: FoliageModelVariant = {
    heightM: 0.56,
    parts: [{ geometry: grassGeom, material: grassMat }],
  };

  return { tree, pine, shrub, grass };
}

function InstancedVariantGroup({
  parts,
  placements,
  baseScale,
}: {
  parts: readonly LoadedMeshPart[];
  placements: readonly Placement[];
  baseScale: number;
}) {
  const meshes = useMemo(() => {
    if (placements.length === 0) return [];
    const dummy = new THREE.Object3D();
    return parts.map((part) => {
      const im = new THREE.InstancedMesh(part.geometry, part.material, placements.length);
      for (let i = 0; i < placements.length; i++) {
        const p = placements[i]!;
        const s = p.scale * baseScale;
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(p.tiltX, p.rotY, p.tiltZ);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      }
      im.instanceMatrix.needsUpdate = true;
      im.frustumCulled = false;
      return im;
    });
  }, [parts, placements, baseScale]);

  useEffect(() => {
    return () => {
      meshes.forEach((m) => m.dispose());
    };
  }, [meshes]);

  return (
    <group>
      {meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </group>
  );
}

interface RealisticFoliageProps {
  adapted: AdaptedPaintedScene;
  treeModel: FoliageModelVariant | null;
  pineModel: FoliageModelVariant | null;
  shrubModel: FoliageModelVariant | null;
  grassModel: FoliageModelVariant | null;
}

export function RealisticFoliage({
  adapted,
  treeModel,
  pineModel,
  shrubModel,
  grassModel,
}: RealisticFoliageProps) {
  const procedural = useMemo(() => buildProceduralFoliageVariants(), []);

  useEffect(() => {
    return () => {
      for (const v of [procedural.tree, procedural.pine, procedural.shrub, procedural.grass]) {
        for (const p of v.parts) {
          p.geometry.dispose();
          p.material.dispose();
        }
      }
    };
  }, [procedural]);

  const effectiveTree = treeModel ?? procedural.tree;
  const effectivePine = pineModel ?? procedural.pine;
  const effectiveShrub = shrubModel ?? procedural.shrub;
  const effectiveGrass = grassModel ?? procedural.grass;

  const { treePlaces, pinePlaces, shrubPlaces, grassPlaces } = useMemo(() => {
    const rng = createRng(2026112688);
    const totalLen = adapted.totalRouteDistM;
    const denseRoute: Array<{ x: number; z: number }> = [];
    for (let d = 0; d <= totalLen; d += 5) {
      const s = sampleRouteAtDistance(adapted.route, d, REALISTIC_ROUTE_TANGENT_WINDOW_M);
      denseRoute.push({ x: s.x, z: s.z });
    }

    const tList: Placement[] = [];
    const pList: Placement[] = [];
    const sList: Placement[] = [];
    const gList: Placement[] = [];

    // 聚焦於 10 秒鏡頭所見的山腰走廊（dist 520..1650 m），兼顧畫面豐沛與高效率渲染
    const dStart = Math.max(40, Math.min(520, totalLen * 0.2));
    const dEnd = Math.min(totalLen - 40, 1680);

    // 1. 道路兩側海岸喬木與針葉松（上坡與遠坡較茂密，下坡海側適度留窗看海與燈塔）
    for (let d = dStart; d <= dEnd; d += 8) {
      const s = sampleRouteAtDistance(adapted.route, d, REALISTIC_ROUTE_TANGENT_WINDOW_M);
      const candidates: ReadonlyArray<{ side: -1 | 1; minLat: number; maxLat: number; prob: number }> = [
        { side: -1, minLat: 9.0, maxLat: 40, prob: 0.92 },
        { side: -1, minLat: 35, maxLat: 98, prob: 0.85 },
        { side: 1, minLat: 11.5, maxLat: 44, prob: 0.46 },
      ];
      for (const cand of candidates) {
        if (rng() > cand.prob) continue;
        const lat = (cand.minLat + rng() * (cand.maxLat - cand.minLat)) * cand.side;
        const x = s.x + s.rx * lat + (rng() - 0.5) * 6;
        const z = s.z + s.rz * lat + (rng() - 0.5) * 6;
        if (minDistSqToRoute(denseRoute, x, z) < 8.2 * 8.2) continue;

        const y = sampleTerrainHeight(adapted.nearTerrain, x, z);
        if (y < REALISTIC_SEA_LEVEL_Y + 8) continue;

        const isPine = rng() < 0.36;
        const targetHeight = isPine ? 6.5 + rng() * 5.0 : 5.2 + rng() * 4.2;
        const placement: Placement = {
          x,
          y: y - 0.25,
          z,
          rotY: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.08,
          tiltZ: (rng() - 0.5) * 0.08,
          scale: targetHeight,
        };
        if (isPine) {
          if (pList.length < 75) pList.push(placement);
        } else {
          if (tList.length < 165) tList.push(placement);
        }
      }
    }

    // 2. 路肩與坡面灌木叢
    for (let d = dStart; d <= dEnd; d += 7) {
      const s = sampleRouteAtDistance(adapted.route, d, REALISTIC_ROUTE_TANGENT_WINDOW_M);
      for (const side of [-1, 1] as const) {
        if (rng() > (side === -1 ? 0.78 : 0.62)) continue;
        const lat = (6.8 + rng() * 16.5) * side;
        const x = s.x + s.rx * lat + (rng() - 0.5) * 3.2;
        const z = s.z + s.rz * lat + (rng() - 0.5) * 3.2;
        if (minDistSqToRoute(denseRoute, x, z) < 6.4 * 6.4) continue;

        const y = sampleTerrainHeight(adapted.nearTerrain, x, z);
        if (y < REALISTIC_SEA_LEVEL_Y + 5) continue;
        if (sList.length >= 165) continue;

        sList.push({
          x,
          y: y - 0.12,
          z,
          rotY: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.12,
          tiltZ: (rng() - 0.5) * 0.12,
          scale: 1.55 + rng() * 1.35,
        });
      }
    }

    // 3. 近處路旁高草叢（緊貼護欄外側草坡，增加畫面近景豐富度）
    for (let d = dStart + 120; d <= dEnd - 80; d += 3.8) {
      const s = sampleRouteAtDistance(adapted.route, d, REALISTIC_ROUTE_TANGENT_WINDOW_M);
      for (const side of [-1, 1] as const) {
        if (rng() > 0.72) continue;
        const lat = (5.5 + rng() * 6.5) * side;
        const x = s.x + s.rx * lat + (rng() - 0.5) * 1.8;
        const z = s.z + s.rz * lat + (rng() - 0.5) * 1.8;
        if (minDistSqToRoute(denseRoute, x, z) < 5.3 * 5.3) continue;

        const y = sampleTerrainHeight(adapted.nearTerrain, x, z);
        if (y < REALISTIC_SEA_LEVEL_Y + 4) continue;
        if (gList.length >= 260) continue;

        gList.push({
          x,
          y: y - 0.06,
          z,
          rotY: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.16,
          tiltZ: (rng() - 0.5) * 0.16,
          scale: 0.78 + rng() * 0.68,
        });
      }
    }

    return { treePlaces: tList, pinePlaces: pList, shrubPlaces: sList, grassPlaces: gList };
  }, [adapted]);

  return (
    <group>
      <InstancedVariantGroup
        parts={effectiveTree.parts}
        placements={treePlaces}
        baseScale={1 / Math.max(0.25, effectiveTree.heightM)}
      />
      <InstancedVariantGroup
        parts={effectivePine.parts}
        placements={pinePlaces}
        baseScale={1 / Math.max(0.25, effectivePine.heightM)}
      />
      <InstancedVariantGroup
        parts={effectiveShrub.parts}
        placements={shrubPlaces}
        baseScale={1 / Math.max(0.25, effectiveShrub.heightM)}
      />
      <InstancedVariantGroup
        parts={effectiveGrass.parts}
        placements={grassPlaces}
        baseScale={1 / Math.max(0.2, effectiveGrass.heightM)}
      />
    </group>
  );
}
