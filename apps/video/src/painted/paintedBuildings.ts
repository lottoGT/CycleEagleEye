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

/** 遮擋係數超過此門檻時直接丟棄片元（此時頂點亦已壓低到地面下），確保被跟拍車手完全無遮擋 */
const OCCLUSION_DISCARD_THRESHOLD = 0.92;

/** Distances in metres on each facade. Derivatives soften the windows as the camera pulls away. */
export function createFacadeMaterial() {
  const material = new THREE.MeshToonMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 facade; attribute vec2 aOccBase; varying vec4 vFacade; varying float vOcc;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vFacade = facade;
        vOcc = aOccBase.x;
        transformed.y = mix(transformed.y, aOccBase.y - 0.5, smoothstep(0.0, 1.0, vOcc));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vFacade; varying float vOcc;')
      .replace(
        '#include <color_fragment>',
        `if (vOcc > ${OCCLUSION_DISCARD_THRESHOLD.toFixed(2)}) discard;
        #include <color_fragment>
        vec2 cell = vFacade.xy / vec2(3.5, 3.2);
        vec2 aa = max(fwidth(cell), vec2(0.015));
        vec2 pane = 1.0 - smoothstep(vec2(0.27, 0.25) - aa, vec2(0.27, 0.25) + aa, abs(fract(cell) - 0.5));
        float detail = 1.0 - smoothstep(0.18, 0.60, max(aa.x, aa.y));
        if (vFacade.z > 0.5) {
          float glass = pane.x * pane.y * detail;
          if (vFacade.w > 0.5 && vFacade.y > 0.0 && vFacade.y < 3.2) {
            // Broad, shaded bays and a warm lintel only on the side facing a mapped street.
            float bay = smoothstep(0.09, 0.09 + aa.x, min(fract(cell.x), 1.0 - fract(cell.x)));
            glass = bay * smoothstep(0.18, 0.35, vFacade.y) * (1.0 - smoothstep(2.45, 2.65, vFacade.y)) * detail;
            float lintel = smoothstep(2.58, 2.68, vFacade.y) * (1.0 - smoothstep(2.96, 3.06, vFacade.y));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.67, 0.34, 0.17), lintel * detail);
          }
          vec3 tint = mix(vec3(0.14, 0.28, 0.30), vec3(0.27, 0.43, 0.43), fract(cell.y));
          diffuseColor.rgb = mix(diffuseColor.rgb, tint, glass * 0.86);
          float sill = 1.0 - smoothstep(0.025, 0.025 + aa.y, abs(fract(cell.y) - 0.23));
          diffuseColor.rgb *= 1.0 - 0.18 * sill * pane.x * detail;
        } else {
          float seam = abs(fract(vFacade.x / 1.25) - 0.5);
          diffuseColor.rgb *= 1.0 - 0.12 * (1.0 - smoothstep(0.04, 0.04 + aa.x, seam)) * detail;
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

export function buildPaintedBlock(
  buildings: readonly WorldBuilding[],
  heightAt: (x: number, z: number) => number,
  sharedMaterial: THREE.MeshToonMaterial,
  cutout: (bounds: Bbox) => Path2D | null,
  street: ReturnType<typeof indexStreetFrontage>,
) {
  const frontWalls: number[] = [];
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
  }
  for (const first of frontWalls) {
    for (let i = first; i < first + 6; i++) facade[i * 4 + 3] = 1;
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
  if (apron.length) {
    const paving = new THREE.BufferGeometry();
    paving.setAttribute('position', new THREE.Float32BufferAttribute(apron, 3));
    const stone = new THREE.MeshBasicMaterial({ color: '#d7c4a2', side: THREE.DoubleSide });
    const strip = new THREE.Mesh(paving, stone);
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
