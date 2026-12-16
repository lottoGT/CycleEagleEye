/**
 * 紀念影片共用（3D 地圖版與手繪版）的地名大字排程：
 * - 候選：scene.places（行政區、地標）與 adapted.peaks（沿線 3 km 內的具名山峰）；
 * - 進入點：被跟拍對象騎到該里程的影片時刻（不把遠山往別的里程滑移）；
 * - 優先度高者先排，彼此至少相隔 RECAP_PLACE_TITLE_MIN_GAP_MS，每則完整顯示 RECAP_PLACE_TITLE_MS。
 */
import type { RecapScene } from '@cgel/shared';
import {
  PAINTED_PEAK_PLACE_PRIORITY,
  RECAP_PLACE_TITLE_MIN_GAP_MS,
  RECAP_PLACE_TITLE_MS,
} from '../painted/constants.js';
import type { AdaptedPaintedScene } from '../painted/sceneAdapter.js';
import type { ScheduledPlaceKind, ScheduledPlaceTitle } from '../painted/types.js';

/** 山峰離路線超過這個側向距離就不當作「沿線山名」 */
export const PLACE_TITLE_PEAK_MAX_SIDE_M = 3000;

interface Candidate {
  name: string;
  kind: ScheduledPlaceKind;
  distM: number;
  priority: number;
  eleM: number | null;
  startMs: number;
}

export interface SchedulePlaceTitlesInput {
  scene: Pick<RecapScene, 'places'>;
  adapted: Pick<AdaptedPaintedScene, 'peaks'>;
  rideStartMs: number;
  ascendStartMs: number;
  videoMsAtRouteDist: (distM: number) => number;
  fps: number;
}

export function scheduleUniformPlaceTitles(input: SchedulePlaceTitlesInput): ScheduledPlaceTitle[] {
  const { scene, adapted, rideStartMs, ascendStartMs, videoMsAtRouteDist, fps } = input;
  const earliest = rideStartMs + 500;
  const latest = ascendStartMs - RECAP_PLACE_TITLE_MS - 300;
  if (latest <= earliest) return [];

  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const candidates: Candidate[] = [];
  for (const p of scene.places) {
    const trigger = videoMsAtRouteDist(p.distM);
    if (trigger < rideStartMs - 500 || trigger > ascendStartMs) continue;
    candidates.push({
      name: p.name,
      kind: p.kind as ScheduledPlaceKind,
      distM: p.distM,
      priority: p.priority,
      eleM: null,
      startMs: clamp(trigger, earliest, latest),
    });
  }
  for (const pk of adapted.peaks) {
    if (Math.abs(pk.sideM) > PLACE_TITLE_PEAK_MAX_SIDE_M) continue;
    const trigger = videoMsAtRouteDist(pk.distM);
    if (trigger < rideStartMs - 500 || trigger > ascendStartMs) continue;
    candidates.push({
      name: pk.name,
      kind: 'peak',
      distM: pk.distM,
      priority: PAINTED_PEAK_PLACE_PRIORITY,
      eleM: pk.eleM,
      startMs: clamp(trigger, earliest, latest),
    });
  }
  const kindRank: Record<ScheduledPlaceKind, number> = { landmark: 3, peak: 2, township: 1 };
  candidates.sort((a, b) => b.priority - a.priority || kindRank[b.kind] - kindRank[a.kind] || a.distM - b.distM);

  const picked: ScheduledPlaceTitle[] = [];
  for (const c of candidates) {
    const startMs = Math.round(c.startMs);
    const endMs = startMs + RECAP_PLACE_TITLE_MS;
    const conflict = picked.some((e) => Math.max(startMs - e.endMs, e.startMs - endMs) < RECAP_PLACE_TITLE_MIN_GAP_MS);
    if (conflict) continue;
    picked.push({
      name: c.name,
      kind: c.kind,
      distM: c.distM,
      priority: c.priority,
      eleM: c.eleM,
      startMs,
      endMs,
      startFrame: Math.round((startMs / 1000) * fps),
      endFrame: Math.round((endMs / 1000) * fps),
    });
  }
  picked.sort((a, b) => a.startMs - b.startMs);
  return picked;
}
