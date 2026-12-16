/**
 * 教學影片素材：都在 `public/local-assets/tutorial/`（gitignore）。
 * 渲染前（calculateMetadata）逐一檢查素材在不在，缺的就畫佔位框，渲染不會失敗。
 */
import { staticFile } from 'remotion';
import { SPECTATOR_FRAME_COUNT, SPECTATOR_FRAMES_DIR } from './v1proto/constants.js';
import { MUSIC_TRACK } from './music.js';
import type { NarrationManifest, TutorialAssetState, TutorialSceneId, TutorialScript } from './types.js';

export const TUTORIAL_ASSET_PREFIX = 'local-assets/tutorial';

export function tutorialAssetUrl(rel: string): string {
  return staticFile(`${TUTORIAL_ASSET_PREFIX}/${rel}`);
}

const monitor = `${SPECTATOR_FRAMES_DIR}/f080.jpg`;
export const SCENE_ASSETS: Partial<Record<TutorialSceneId, string[]>> = {
  broadcast: Array.from({ length: SPECTATOR_FRAME_COUNT }, (_, i) =>
    `${SPECTATOR_FRAMES_DIR}/f${String(i + 1).padStart(3, '0')}.jpg`),
  family: [monitor],
  'ride-roles': [monitor],
  spectator: ['broadcast.mp4', 'rank.png', 'camera.png', 'elevation.png'].map((file) => `v1/screen/${file}`),
  'traffic-preview': ['v1/screen/traffic-live.mp4', 'v1/screen/road-alerts.png'],
  chat: [monitor, 'v1/screen/chat.mp4'],
};

/** 劇本引用到的所有素材（不含旁白音檔，旁白看 narration.json） */
export function referencedAssets(script: TutorialScript): string[] {
  const out = new Set<string>();
  for (const shot of script.shots) {
    const v = shot.visual;
    if (v.kind === 'screen') out.add(v.src);
    if (v.kind === 'scene') for (const file of SCENE_ASSETS[v.scene] ?? []) out.add(file);
    if (v.kind === 'clip') {
      out.add(v.clip.src);
      for (const o of v.clip.overlays ?? []) if (o.src) out.add(o.src);
      if (v.fallback?.kind === 'screen') out.add(v.fallback.src);
    }
  }
  out.add(MUSIC_TRACK.file);
  return [...out];
}

async function exists(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
}

/** 在瀏覽器裡（calculateMetadata）讀旁白清單並檢查素材 */
export async function loadTutorialAssetState(script: TutorialScript): Promise<TutorialAssetState> {
  let narration: NarrationManifest | null = null;
  try {
    const res = await fetch(tutorialAssetUrl(`${script.id}/narration.json`));
    if (res.ok) narration = (await res.json()) as NarrationManifest;
  } catch {
    narration = null;
  }
  const candidates = referencedAssets(script);
  if (narration) {
    for (const shot of Object.values(narration.shots)) candidates.push(shot.file);
  }
  const checks = await Promise.all(candidates.map(async (rel) => ((await exists(tutorialAssetUrl(rel))) ? rel : null)));
  const available = checks.filter((r): r is string => r !== null);
  const clipDurations: Record<string, number> = {};
  for (const rel of available.filter((r) => r.startsWith('clips/'))) {
    const sec = await probeVideoDuration(tutorialAssetUrl(rel));
    if (sec !== null) clipDurations[rel] = sec;
  }
  return { narration, available, clipDurations };
}

/** 用瀏覽器的 <video> 讀片段長度（不另外加套件） */
function probeVideoDuration(url: string): Promise<number | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const done = (v: number | null) => {
      video.removeAttribute('src');
      video.load();
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 10_000);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      done(Number.isFinite(video.duration) ? video.duration : null);
    };
    video.onerror = () => {
      clearTimeout(timer);
      done(null);
    };
    video.src = url;
  });
}

export const EMPTY_ASSET_STATE: TutorialAssetState = { narration: null, available: [], clipDurations: {} };
