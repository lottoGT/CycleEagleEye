/**
 * 山路風格 3D 元件（對齊 target-climb.png）：
 * - 下坡側連續金屬護欄（W 型橫梁＋立柱＋紅白反光片）
 * - 上坡側混凝土／石砌擋土牆（依地形高度調整牆高、交錯石塊與清水混擬土質感）＋牆頂垂掛藤蔓灌木
 * - 山坡成片圓潤綠樹叢、低矮圓團灌木、台灣芒草與零星小花
 * 全數使用合併幾何或 InstancedMesh，投射並接收真實陰影。
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { PAINTED_ROAD_ELEVATION_OFFSET_M, PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';
import type { MountainRoadPlan } from './mountainRoad.js';
import { mergeColoredParts, type ColoredPart } from './streetFurniture.js';

const UNIT_BOX = (() => {
  const g = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const pos = new Float32Array(g.getAttribute('position').array as ArrayLike<number>);
  const norm = new Float32Array(g.getAttribute('normal').array as ArrayLike<number>);
  g.dispose();
  return { pos, norm, count: pos.length / 3 };
})();
const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _vec = new THREE.Vector3();
const _normVec = new THREE.Vector3();

function pushBox(
  pos: number[],
  norm: number[],
  col: number[],
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  yaw: number,
  pitch: number,
  color: THREE.Color,
): void {
  _euler.set(pitch, yaw, 0, 'YXZ');
  _quat.setFromEuler(_euler);
  const { pos: bp, norm: bn, count } = UNIT_BOX;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    _vec.set(bp[o]! * sx, bp[o + 1]! * sy, bp[o + 2]! * sz).applyQuaternion(_quat);
    pos.push(_vec.x + cx, _vec.y + cy, _vec.z + cz);
    _normVec.set(bn[o]!, bn[o + 1]!, bn[o + 2]!).applyQuaternion(_quat);
    norm.push(_normVec.x, _normVec.y, _normVec.z);
    col.push(color.r, color.g, color.b);
  }
}

/** 批次建置下坡金屬護欄＋上坡混凝土／石砌擋土牆單一區段網格（[startIdx, endIdx)） */
function buildRoadsideStructuresGeometry(
  plan: MountainRoadPlan,
  startIdx = 0,
  endIdx = plan.samples.length - 1,
): THREE.BufferGeometry | null {
  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];

  const railMetal = new THREE.Color('#dfe4e8');
  const railPost = new THREE.Color('#8e969e');
  const reflRed = new THREE.Color('#e64538');
  const reflWhite = new THREE.Color('#fff7d6');
  const concreteA = new THREE.Color('#999e98');
  const concreteB = new THREE.Color('#8a908a');
  const concreteCap = new THREE.Color('#b5b9b2');
  const stoneColors = [
    new THREE.Color('#7f8580'),
    new THREE.Color('#9ca19b'),
    new THREE.Color('#6f7572'),
    new THREE.Color('#8d8d84'),
  ];

  const railOff = PAINTED_ROAD_HALF_WIDTH_M + 0.72;
  const wallOff = PAINTED_ROAD_HALF_WIDTH_M + 1.15;

  const limit = Math.min(endIdx, plan.samples.length - 1);
  for (let i = Math.max(0, startIdx); i < limit; i++) {
    const a = plan.samples[i]!;
    const b = plan.samples[i + 1]!;
    if (a.mountainWeight < 0.42 || b.mountainWeight < 0.42) continue;

    // 1. 下坡側金屬護欄（僅在同側連續時連接橫梁）
    if (a.downhillSide === b.downhillSide) {
      const side = a.downhillSide;
      const ax = a.x + a.rx * side * railOff;
      const ay = a.y + PAINTED_ROAD_ELEVATION_OFFSET_M;
      const az = a.z + a.rz * side * railOff;
      const bx = b.x + b.rx * side * railOff;
      const by = b.y + PAINTED_ROAD_ELEVATION_OFFSET_M;
      const bz = b.z + b.rz * side * railOff;
      const dx = bx - ax;
      const dy = by - ay;
      const dz = bz - az;
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen > 0.4 && segLen < 12) {
        const horiz = Math.max(1e-4, Math.hypot(dx, dz));
        const yaw = Math.atan2(dx, dz);
        const pitch = -Math.atan2(dy, horiz);
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        const mz = (az + bz) * 0.5;
        // 雙條金屬 W 型橫梁
        pushBox(pos, norm, col, mx, my + 0.74, mz, 0.12, 0.30, segLen + 0.14, yaw, pitch, railMetal);
        // 鋼柱
        pushBox(pos, norm, col, ax, ay + 0.42, az, 0.11, 0.92, 0.11, yaw, 0, railPost);
        // 每隔一格加上醒目紅／白反光片（朝向道路內側）
        if (i % 2 === 0) {
          const rx = mx - a.rx * side * 0.08;
          const rz = mz - a.rz * side * 0.08;
          pushBox(
            pos,
            norm,
            col,
            rx,
            my + 0.76,
            rz,
            0.05,
            0.13,
            0.22,
            yaw,
            pitch,
            i % 4 === 0 ? reflRed : reflWhite,
          );
        }
      }
    }

    // 2. 上坡側擋土牆（清水混凝土＋石砌交錯）
    if (a.uphillSide === b.uphillSide) {
      const side = a.uphillSide;
      const ax = a.x + a.rx * side * wallOff;
      const ay = a.y + PAINTED_ROAD_ELEVATION_OFFSET_M;
      const az = a.z + a.rz * side * wallOff;
      const bx = b.x + b.rx * side * wallOff;
      const by = b.y + PAINTED_ROAD_ELEVATION_OFFSET_M;
      const bz = b.z + b.rz * side * wallOff;
      const dx = bx - ax;
      const dy = by - ay;
      const dz = bz - az;
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen > 0.4 && segLen < 12) {
        const horiz = Math.max(1e-4, Math.hypot(dx, dz));
        const yaw = Math.atan2(dx, dz);
        const pitch = -Math.atan2(dy, horiz);
        const h = (a.uphillBankM + b.uphillBankM) * 0.5;
        const mx = (ax + bx) * 0.5 + a.rx * side * 0.42;
        const my = (ay + by) * 0.5;
        const mz = (az + bz) * 0.5 + a.rz * side * 0.42;

        if (a.stoneStyle) {
          // 石砌擋土牆：主體基底＋交錯凹凸石塊（呼應 target-climb.png 右下角石牆）
          pushBox(pos, norm, col, mx, my + h * 0.45, mz, 0.92, h + 0.4, segLen + 0.16, yaw, pitch, concreteB);
          const rows = 3;
          for (let r = 0; r < rows; r++) {
            const byRow = my + 0.45 + (r / rows) * (h - 0.6);
            const blockCol = stoneColors[(i + r) % stoneColors.length]!;
            const sxOff = -a.rx * side * 0.45;
            const szOff = -a.rz * side * 0.45;
            pushBox(
              pos,
              norm,
              col,
              mx + sxOff,
              byRow,
              mz + szOff,
              0.16,
              (h / rows) * 0.72,
              segLen * 0.46,
              yaw,
              pitch,
              blockCol,
            );
          }
        } else {
          // 清水混凝土擋土牆＋伸縮縫立柱＋頂部收邊
          pushBox(
            pos,
            norm,
            col,
            mx,
            my + h * 0.45,
            mz,
            0.95,
            h + 0.4,
            segLen + 0.16,
            yaw,
            pitch,
            i % 2 === 0 ? concreteA : concreteB,
          );
          // 頂部石帽邊
          pushBox(pos, norm, col, mx - a.rx * side * 0.12, my + h + 0.06, mz - a.rz * side * 0.12, 1.12, 0.22, segLen + 0.18, yaw, pitch, concreteCap);
          // 伸縮縫凹肋
          if (i % 3 === 0) {
            pushBox(pos, norm, col, ax + a.rx * side * 0.02, ay + h * 0.48, az + a.rz * side * 0.02, 0.22, h, 0.18, yaw, 0, concreteB);
          }
        }
      }
    }
  }

  if (pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

/** 圓潤成片灌木球（精簡低面數平滑球團，兼顧圓潤質感與高渲染效能） */
function createBushMoundGeo(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.SphereGeometry(1.35, 8, 6), color: '#58a343', position: [0, 0.62, 0], scale: [1.2, 0.68, 1.1] },
    { geo: new THREE.SphereGeometry(0.95, 8, 6), color: '#6cb84b', position: [0.85, 0.48, 0.42], scale: [1.1, 0.65, 1.0] },
    { geo: new THREE.SphereGeometry(0.90, 8, 6), color: '#458b3a', position: [-0.78, 0.46, -0.35], scale: [1.05, 0.66, 1.1] },
  ]);
}

/** 台灣山坡芒草叢（扇形展開綠葉＋銀米色芒花穗） */
function createMiscanthusGeo(): THREE.BufferGeometry {
  const parts: ColoredPart[] = [];
  const leafCols = ['#5d7a3f', '#6f8e48', '#4d6b35'];
  const plumeCols = ['#ded4bc', '#cfc3a6', '#e8dfc9'];
  for (let i = 0; i < 7; i++) {
    const ang = (i / 7) * Math.PI * 2 + 0.2;
    const lean = 0.34 + (i % 3) * 0.12;
    const h = 1.35 + (i % 2) * 0.38;
    const dx = Math.sin(ang) * 0.38;
    const dz = Math.cos(ang) * 0.38;
    parts.push(
      {
        geo: new THREE.ConeGeometry(0.11, h, 4),
        color: leafCols[i % leafCols.length]!,
        position: [dx * 0.6, h * 0.45, dz * 0.6],
        rotation: [Math.cos(ang) * lean, ang, -Math.sin(ang) * lean],
        flat: true,
      },
      {
        geo: new THREE.ConeGeometry(0.13, 0.55, 5),
        color: plumeCols[i % plumeCols.length]!,
        position: [dx * 1.25, h * 0.92, dz * 1.25],
        rotation: [Math.cos(ang) * (lean + 0.15), ang, -Math.sin(ang) * (lean + 0.15)],
        flat: true,
      },
    );
  }
  return mergeColoredParts(parts);
}

/** 路旁小花叢（粉、黃、白零星小花＋綠葉墊） */
function createWildflowerGeo(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.SphereGeometry(0.82, 10, 8), color: '#549c40', position: [0, 0.28, 0], scale: [1.2, 0.48, 1.1] },
    { geo: new THREE.SphereGeometry(0.20, 8, 6), color: '#f3a4ba', position: [0.35, 0.54, 0.22] },
    { geo: new THREE.SphereGeometry(0.18, 8, 6), color: '#fae074', position: [-0.32, 0.52, 0.18] },
    { geo: new THREE.SphereGeometry(0.17, 8, 6), color: '#fbfaf2', position: [0.05, 0.58, -0.26] },
    { geo: new THREE.SphereGeometry(0.16, 8, 6), color: '#d7a4f0', position: [-0.12, 0.55, 0.38] },
  ]);
}

/** 擋土牆頂垂掛藤蔓與灌木團 */
function createWallVineGeo(): THREE.BufferGeometry {
  return mergeColoredParts([
    // 牆頂灌木團
    { geo: new THREE.SphereGeometry(1.15, 8, 6), color: '#4f9640', position: [0, 0.38, 0], scale: [1.25, 0.72, 0.95] },
    { geo: new THREE.SphereGeometry(0.82, 8, 6), color: '#63ad47', position: [0.75, 0.25, 0.15], scale: [1.1, 0.68, 0.9] },
    // 向下垂掛的藤蔓葉串（+Z 朝路面側垂落）
    { geo: new THREE.SphereGeometry(0.45, 7, 5), color: '#3f7f38', position: [-0.42, -0.38, 0.42], scale: [0.75, 1.45, 0.55] },
    { geo: new THREE.SphereGeometry(0.42, 7, 5), color: '#4c8e3e', position: [0.32, -0.58, 0.44], scale: [0.72, 1.65, 0.52] },
    { geo: new THREE.SphereGeometry(0.36, 7, 5), color: '#3b7735', position: [-0.05, -0.82, 0.42], scale: [0.68, 1.4, 0.48] },
  ]);
}

/** 山坡成片圓團大樹（大塊圓潤葉冠＋深棕粗幹） */
function createHillTreeGeo(): THREE.BufferGeometry {
  return mergeColoredParts([
    { geo: new THREE.CylinderGeometry(0.28, 0.45, 3.8, 6), color: '#5c3d2d', position: [0, 1.9, 0] },
    { geo: new THREE.SphereGeometry(2.65, 9, 7), color: '#4a8f40', position: [0, 4.9, 0], scale: [1.08, 0.92, 1.05] },
    { geo: new THREE.SphereGeometry(2.15, 8, 6), color: '#62a948', position: [1.55, 4.5, 0.65] },
    { geo: new THREE.SphereGeometry(2.20, 8, 6), color: '#3e7f3a', position: [-1.50, 4.3, -0.55] },
    { geo: new THREE.SphereGeometry(1.85, 8, 6), color: '#74bc4e', position: [0.25, 6.45, 0.25] },
  ]);
}

interface StructureChunkMeta {
  id: number;
  startIdx: number;
  endIdx: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const STRUCTURE_CHUNK_SAMPLES = 250; // ~800 m per chunk
const STRUCTURE_CHUNK_RADIUS_M = 950;
const STRUCTURE_CHUNK_CACHE_MAX = 6;

export function PaintedMountainRoad({
  plan,
  cameraTarget,
  overviewMix = 0,
}: {
  plan: MountainRoadPlan;
  cameraTarget?: readonly [number, number, number];
  overviewMix?: number;
}) {
  // 依路線分段建立空間索引，僅在鏡頭 950 m 內按需建立護欄／擋土牆網格（長程 70+ km 路線 VRAM 與三角數下降約 40×）
  const chunkMetas = useMemo<StructureChunkMeta[]>(() => {
    if (!plan.hasMountain || plan.samples.length < 2) return [];
    const out: StructureChunkMeta[] = [];
    for (let start = 0; start < plan.samples.length - 1; start += STRUCTURE_CHUNK_SAMPLES) {
      const end = Math.min(plan.samples.length - 1, start + STRUCTURE_CHUNK_SAMPLES);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let hasActive = false;
      for (let i = start; i <= end; i++) {
        const s = plan.samples[i]!;
        if (s.mountainWeight >= 0.42) hasActive = true;
        if (s.x < minX) minX = s.x;
        if (s.x > maxX) maxX = s.x;
        if (s.z < minZ) minZ = s.z;
        if (s.z > maxZ) maxZ = s.z;
      }
      if (hasActive) {
        out.push({ id: out.length, startIdx: start, endIdx: end, minX, maxX, minZ, maxZ });
      }
    }
    return out;
  }, [plan]);

  const chunkCacheRef = useRef<Map<number, { geo: THREE.BufferGeometry | null; lastTick: number }>>(new Map());
  const tickRef = useRef(0);

  // plan 變更時釋放舊快取
  useEffect(() => {
    const cache = chunkCacheRef.current;
    return () => {
      for (const entry of cache.values()) entry.geo?.dispose();
      cache.clear();
    };
  }, [plan]);

  const activeChunks: Array<{ id: number; geo: THREE.BufferGeometry; castShadow: boolean }> = [];
  if (plan.hasMountain && overviewMix < 0.45) {
    tickRef.current += 1;
    const tick = tickRef.current;
    const cache = chunkCacheRef.current;
    const keep = new Set<number>();
    const tx = cameraTarget?.[0];
    const tz = cameraTarget?.[2];
    const rSq = STRUCTURE_CHUNK_RADIUS_M * STRUCTURE_CHUNK_RADIUS_M;
    const shadowRSq = 280 * 280;

    for (const meta of chunkMetas) {
      let dSq = 0;
      if (tx !== undefined && tz !== undefined) {
        const dx = Math.max(0, meta.minX - tx, tx - meta.maxX);
        const dz = Math.max(0, meta.minZ - tz, tz - meta.maxZ);
        dSq = dx * dx + dz * dz;
        if (dSq > rSq) continue;
      }
      keep.add(meta.id);
      let entry = cache.get(meta.id);
      if (!entry) {
        entry = { geo: buildRoadsideStructuresGeometry(plan, meta.startIdx, meta.endIdx), lastTick: tick };
        cache.set(meta.id, entry);
      } else {
        entry.lastTick = tick;
      }
      if (entry.geo) {
        activeChunks.push({ id: meta.id, geo: entry.geo, castShadow: dSq <= shadowRSq });
      }
    }
    if (cache.size > STRUCTURE_CHUNK_CACHE_MAX) {
      const evict = [...cache.entries()]
        .filter(([id]) => !keep.has(id))
        .sort((a, b) => a[1].lastTick - b[1].lastTick);
      for (const [id, entry] of evict) {
        if (cache.size <= STRUCTURE_CHUNK_CACHE_MAX) break;
        entry.geo?.dispose();
        cache.delete(id);
      }
    }
  }

  const decorByKind = useMemo(() => {
    const map = {
      bush_mound: [] as MountainRoadPlan['decor'],
      miscanthus: [] as MountainRoadPlan['decor'],
      wildflower: [] as MountainRoadPlan['decor'],
      hill_tree: [] as MountainRoadPlan['decor'],
      wall_vine: [] as MountainRoadPlan['decor'],
    };
    for (const d of plan.decor) map[d.kind].push(d);
    return map;
  }, [plan.decor]);

  const geos = useMemo(
    () =>
      plan.hasMountain
        ? {
            bush_mound: createBushMoundGeo(),
            miscanthus: createMiscanthusGeo(),
            wildflower: createWildflowerGeo(),
            hill_tree: createHillTreeGeo(),
            wall_vine: createWallVineGeo(),
          }
        : null,
    [plan.hasMountain],
  );

  const mats = useMemo(
    () => ({
      struct: new THREE.MeshLambertMaterial({ vertexColors: true }),
      instPlain: new THREE.MeshLambertMaterial({ vertexColors: true }),
      instTinted: new THREE.MeshLambertMaterial({ vertexColors: true }),
    }),
    [],
  );

  const bushRef = useRef<THREE.InstancedMesh>(null);
  const miscRef = useRef<THREE.InstancedMesh>(null);
  const flowerRef = useRef<THREE.InstancedMesh>(null);
  const treeRef = useRef<THREE.InstancedMesh>(null);
  const vineRef = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    if (!plan.hasMountain) return;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const populate = (
      mesh: THREE.InstancedMesh | null,
      items: MountainRoadPlan['decor'],
      tintLeaf = false,
    ) => {
      if (!mesh || items.length === 0) return;
      items.forEach((it, idx) => {
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.rotY, 0);
        dummy.scale.setScalar(it.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
        if (tintLeaf) {
          if (it.alpine) {
            // 高山玉山箭竹草坡（偏暖橄欖黃綠低矮草丘）
            const shade = 0.84 + it.tint * 0.24;
            color.setRGB(Math.min(1.15, shade * 1.18), Math.min(1.12, shade * 1.06), shade * 0.68);
          } else {
            // 微微深淺綠調變化，讓山坡樹叢更有層次
            const shade = 0.86 + it.tint * 0.26;
            color.setRGB(shade, Math.min(1.12, shade * 1.03), shade * 0.94);
          }
          mesh.setColorAt(idx, color);
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };

    populate(bushRef.current, decorByKind.bush_mound, true);
    populate(miscRef.current, decorByKind.miscanthus, false);
    populate(flowerRef.current, decorByKind.wildflower, false);
    populate(treeRef.current, decorByKind.hill_tree, true);
    populate(vineRef.current, decorByKind.wall_vine, true);
  }, [plan.hasMountain, decorByKind]);

  useEffect(
    () => () => {
      if (geos) {
        for (const g of Object.values(geos)) g.dispose();
      }
      mats.struct.dispose();
      mats.instPlain.dispose();
      mats.instTinted.dispose();
    },
    [geos, mats],
  );

  if (!plan.hasMountain || !geos) return null;
  const showDecor = overviewMix < 0.45;

  return (
    <group>
      {activeChunks.map((ch) => (
        <mesh
          key={ch.id}
          geometry={ch.geo}
          material={mats.struct}
          castShadow={ch.castShadow}
          receiveShadow
        />
      ))}
      {decorByKind.bush_mound.length > 0 && (
        <instancedMesh
          ref={bushRef}
          args={[geos.bush_mound, mats.instTinted, decorByKind.bush_mound.length]}
          visible={showDecor}
          receiveShadow
          frustumCulled={false}
        />
      )}
      {decorByKind.miscanthus.length > 0 && (
        <instancedMesh
          ref={miscRef}
          args={[geos.miscanthus, mats.instPlain, decorByKind.miscanthus.length]}
          visible={showDecor}
          receiveShadow
          frustumCulled={false}
        />
      )}
      {decorByKind.wildflower.length > 0 && (
        <instancedMesh
          ref={flowerRef}
          args={[geos.wildflower, mats.instPlain, decorByKind.wildflower.length]}
          visible={showDecor}
          receiveShadow
          frustumCulled={false}
        />
      )}
      {decorByKind.hill_tree.length > 0 && (
        <instancedMesh
          ref={treeRef}
          args={[geos.hill_tree, mats.instTinted, decorByKind.hill_tree.length]}
          visible={showDecor}
          castShadow
          receiveShadow
          frustumCulled={false}
        />
      )}
      {decorByKind.wall_vine.length > 0 && (
        <instancedMesh
          ref={vineRef}
          args={[geos.wall_vine, mats.instTinted, decorByKind.wall_vine.length]}
          visible={showDecor}
          castShadow
          receiveShadow
          frustumCulled={false}
        />
      )}
    </group>
  );
}
