import type { RecapMapLabel, RecapSceneFeature } from '@cgel/shared';
import { PAINTED_ROAD_HALF_WIDTH_M } from './constants.js';
import { insideFootprint } from './paintedMap.js';
import { isWorshipPlaceKind, type WorshipPlaceKind } from './streetPlaceLabels.js';
import * as THREE from 'three';
import { latLngToLocal, tileId, tileOf, type MapWorldIndex } from '../map3d/world.js';

export type StreetPlaceKind = 'convenience_store' | WorshipPlaceKind;
export interface StreetPlace {
  kind: StreetPlaceKind;
  name: string | null;
  x: number;
  z: number;
  y: number;
  modeled?: boolean;
}

/** Use the mapped point even for a shop without a building polygon. Polygon labels may
 * sit on a different edge of the same place of worship than its scene feature. */
export function indexStreetPlaces(
  world: MapWorldIndex,
  features: readonly RecapSceneFeature[],
  labels: readonly RecapMapLabel[],
  heightAt: (x: number, z: number) => number,
  excludedBuildings: ReadonlySet<number>,
  modeled?: ReadonlySet<RecapSceneFeature>,
  distToRouteSq?: (x: number, z: number) => number,
) {
  const byTile = new Map<string, StreetPlace[]>();
  const places: StreetPlace[] = [];
  const add = (kind: StreetPlaceKind, name: string | null, lat: number, lng: number, hasModel = false) => {
    const { x, z } = latLngToLocal(world.frame, lat, lng);
    // A label can sit on the road centre even if the building is set back.
    // Skip only the fallback mesh (5.4 × 4.6 m at 1.25×), never move the POI.
    if (!hasModel && isWorshipPlaceKind(kind) && distToRouteSq &&
        distToRouteSq(x, z) < (PAINTED_ROAD_HALF_WIDTH_M + 4.5) ** 2) return;
    const dup = places.some((p) => {
      if (kind === 'convenience_store') {
        return p.kind === 'convenience_store' && Math.hypot(p.x - x, p.z - z) < 1;
      }
      if (!isWorshipPlaceKind(p.kind)) return false;
      const threshold = name && p.name === name ? 60 : 12;
      return Math.hypot(p.x - x, p.z - z) < threshold;
    });
    if (dup) return;
    const place = { kind, name, x, z, y: heightAt(x, z), ...(hasModel ? { modeled: true } : {}) };
    places.push(place);
    const { ix, iz } = tileOf(x, z, world.tileSize);
    const key = tileId(ix, iz);
    const tile = byTile.get(key);
    if (tile) tile.push(place);
    else byTile.set(key, [place]);
  };
  for (const f of features) {
    if ((f.kind === 'convenience_store' || isWorshipPlaceKind(f.kind)) && Math.abs(f.sideM) <= 250) {
      add(f.kind, f.name, f.lat, f.lng, modeled?.has(f));
    }
  }
  for (const l of labels) {
    if (l.kind === 'temple' && l.offRouteM <= 250) add('temple', l.name, l.lat, l.lng);
  }
  if (places.length === 0) return byTile;
  for (const b of world.buildings) {
    if (excludedBuildings.has(b.id)) continue;
    const lo = tileOf(b.minX, b.minZ, world.tileSize);
    const hi = tileOf(b.maxX, b.maxZ, world.tileSize);
    for (let ix = lo.ix; ix <= hi.ix; ix++) {
      for (let iz = lo.iz; iz <= hi.iz; iz++) {
        for (const p of byTile.get(tileId(ix, iz)) ?? []) {
          if (p.x < b.minX || p.x > b.maxX || p.z < b.minZ || p.z > b.maxZ || !insideFootprint(p.x, p.z, b.ring)) continue;
          for (let i = 0; i < b.ring.length; i += 2) {
            p.y = Math.max(p.y, heightAt(b.ring[i]!, b.ring[i + 1]!) + b.heightM);
          }
        }
      }
    }
  }
  return byTile;
}

const PLACE_INK: Record<StreetPlaceKind, string> = {
  convenience_store: '#356666',
  temple: '#954c35',
  church: '#3f5f82',
  place_of_worship: '#5a786d',
};

/** Shared camera-facing pictograms. Religious places also use instanced 3D landmarks on tiles. */
export function createPlaceMaterial(kind: StreetPlaceKind) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const c = canvas.getContext('2d')!;
  const ink = PLACE_INK[kind];
  c.beginPath();
  c.roundRect(9, 6, 78, 71, 16);
  c.fillStyle = '#ffedc8';
  c.fill();
  c.lineWidth = 4;
  c.strokeStyle = ink;
  c.stroke();
  c.fillStyle = ink;
  c.beginPath();
  c.moveTo(36, 77); c.lineTo(48, 92); c.lineTo(60, 77); c.fill();
  if (kind === 'convenience_store') {
    c.fillRect(25, 39, 46, 25);
    c.fillStyle = '#ffedc8';
    c.fillRect(30, 45, 19, 13);
    c.fillRect(55, 44, 10, 20);
    for (let i = 0; i < 5; i++) {
      c.fillStyle = i % 2 ? '#f0cb90' : ink;
      c.beginPath(); c.moveTo(27 + i * 8.4, 24); c.lineTo(35.4 + i * 8.4, 24);
      c.lineTo(33 + i * 10, 39); c.lineTo(23 + i * 10, 39); c.fill();
    }
  } else if (kind === 'church') {
    c.fillRect(44, 18, 8, 42);
    c.fillRect(31, 29, 34, 8);
    c.fillRect(33, 58, 30, 5);
  } else if (kind === 'temple') {
    c.beginPath();
    c.moveTo(22, 37); c.quadraticCurveTo(48, 22, 74, 37);
    c.lineTo(68, 43); c.lineTo(28, 43); c.closePath(); c.fill();
    c.fillRect(32, 43, 6, 17);
    c.fillRect(58, 43, 6, 17);
    c.fillRect(27, 60, 42, 5);
  } else {
    // Neutral landmark candle/lantern for other or untagged places of worship.
    c.fillRect(42, 41, 12, 19);
    c.fillRect(31, 60, 34, 4);
    c.beginPath(); c.moveTo(50, 17); c.quadraticCurveTo(35, 34, 46, 38);
    c.quadraticCurveTo(58, 39, 50, 17); c.fill();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false });
}
