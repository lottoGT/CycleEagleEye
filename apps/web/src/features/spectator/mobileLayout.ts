import { resolveSpectatorMapLayer, type MapLayerChoice } from '../god-eye/mapLayer.js';
import type { MapConfig } from '../god-eye/mapConfig.js';
import { useSyncExternalStore } from 'react';
import type { IntelLayoutMode } from '../map-data/intelDashboard.js';
import type { BroadcastLayoutMode, PortraitSplitState } from './layout.js';

const media = '(max-width: 768px), (pointer: coarse)';
function subscribe(onChange: () => void) {
  const query = window.matchMedia(media);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function useSpectatorMobile() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(media).matches, () => false);
}

export function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Keep using the in-memory selection when storage is unavailable.
  }
}

export const MOBILE_SPLIT_KEY = 'cgel.spectator.mobileSplit';
export function loadMobileSplit(): PortraitSplitState {
  const saved = readPreference(MOBILE_SPLIT_KEY);
  return saved === 'half' || saved === 'quarter' || saved === 'map-full' ? saved : 'map-full';
}

export const MAP_HINT_KEY = 'cgel.spectator.mapHintDismissed';

export function spectatorMapLayer(_mobile: boolean, stored: MapLayerChoice | null, config: MapConfig) {
  return resolveSpectatorMapLayer(stored, config);
}

export function showMapHint(mobile: boolean, stored: MapLayerChoice | null, dismissed: boolean) {
  return mobile && !stored && !dismissed;
}

/** 只有手機直式切在 1/4 情報時套用緊湊版面，1/2、全開、橫式與桌機不變 */
export function isMobileQuarterCompact(
  layoutMode: IntelLayoutMode,
  stackedSplit: PortraitSplitState,
  layout: BroadcastLayoutMode,
): boolean {
  return layoutMode === 'stacked' && stackedSplit === 'quarter' && layout === 'portrait';
}
