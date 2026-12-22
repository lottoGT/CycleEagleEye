import { showMobileRanking } from './MobileRanking.js';
import { describe, expect, it } from 'vitest';
import {
  CCTV_STATE_STORAGE_KEY,
  WAR_ROOM_CHAT_COLLAPSED_STORAGE_KEY,
  WAR_ROOM_CHAT_DEFAULT_VIEWPORT_RATIO,
  WAR_ROOM_CHAT_HEIGHT_MAX_PX,
  WAR_ROOM_CHAT_HEIGHT_MIN_PX,
  WAR_ROOM_CHAT_HEIGHT_STORAGE_KEY,
  WAR_ROOM_CHAT_MAX_VIEWPORT_RATIO,
  clampPortraitRatio,
  clampWarRoomChatHeight,
  cyclePortraitSplit,
  defaultWarRoomChatHeight,
  isWarRoomViewport,
  loadLandscapeCctvState,
  loadPortraitRatio,
  loadPortraitSplitState,
  loadWarRoomChatCollapsed,
  loadWarRoomChatHeight,
  parseLandscapeCctvState,
  parsePortraitRatio,
  parsePortraitSplitState,
  PORTRAIT_RATIO_KEY_STEP,
  PORTRAIT_RATIO_MAX,
  PORTRAIT_RATIO_MIN,
  PORTRAIT_RATIO_STORAGE_KEY,
  PORTRAIT_SPLIT_STORAGE_KEY,
  portraitSplitToRatio,
  resolveBroadcastLayout,
  resolveSpectatorChatSendCred,
  saveLandscapeCctvState,
  savePortraitRatio,
  savePortraitSplitState,
  saveWarRoomChatCollapsed,
  saveWarRoomChatHeight,
  shouldShowHomeScreenHint,
  shouldSnapPortraitSplit,
  snapPortraitSplit,
  stepPortraitRatio,
} from './layout.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('resolveBroadcastLayout', () => {
  it('uses portrait only on phones held vertically', () => {
    expect(resolveBroadcastLayout({ width: 390, height: 844 })).toEqual({
      layout: 'portrait',
      compactLandscape: false,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 430, height: 932 })).toEqual({
      layout: 'portrait',
      compactLandscape: false,
      warRoom: false,
    });
  });

  it('uses compact landscape on phones held horizontally (including Safari URL bar ~330px)', () => {
    expect(resolveBroadcastLayout({ width: 844, height: 390 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 844, height: 330 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 667, height: 375 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
      warRoom: false,
    });
  });

  it('uses non-compact non-war-room landscape on tablets and narrower desktops', () => {
    expect(resolveBroadcastLayout({ width: 768, height: 1024 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 1024, height: 768 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 1199, height: 800 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: false,
    });
  });

  it('enables war-room mode on wide landscape desktops (1280x800, 1440x900, 1920x1080)', () => {
    expect(resolveBroadcastLayout({ width: 1200, height: 800 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: true,
    });
    expect(resolveBroadcastLayout({ width: 1280, height: 800 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: true,
    });
    expect(resolveBroadcastLayout({ width: 1440, height: 900 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: true,
    });
    expect(resolveBroadcastLayout({ width: 1920, height: 1080 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: true,
    });
  });

  it('does not enable war-room mode on wide portrait displays or ultra-short windows', () => {
    expect(resolveBroadcastLayout({ width: 1200, height: 1600 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 1200, height: 1200 })).toEqual({
      layout: 'landscape',
      compactLandscape: false,
      warRoom: false,
    });
    expect(resolveBroadcastLayout({ width: 1440, height: 480 })).toEqual({
      layout: 'landscape',
      compactLandscape: true,
      warRoom: false,
    });
    expect(isWarRoomViewport({ width: Number.NaN, height: 900 })).toBe(false);
  });
});

describe('war-room chat dock height & collapse persistence', () => {
  it('computes proportional default heights (>= 30% viewport height) and clamps within safe bounds', () => {
    expect(WAR_ROOM_CHAT_DEFAULT_VIEWPORT_RATIO).toBeGreaterThanOrEqual(0.3);
    expect(defaultWarRoomChatHeight(800)).toBe(248);
    expect(defaultWarRoomChatHeight(900)).toBe(279);
    expect(defaultWarRoomChatHeight(1080)).toBe(335);
    expect(defaultWarRoomChatHeight(800) / 800).toBeGreaterThanOrEqual(0.3);
    expect(defaultWarRoomChatHeight(900) / 900).toBeGreaterThanOrEqual(0.3);
    expect(defaultWarRoomChatHeight(1080) / 1080).toBeGreaterThanOrEqual(0.3);

    expect(clampWarRoomChatHeight(50, 900)).toBe(WAR_ROOM_CHAT_HEIGHT_MIN_PX);
    expect(clampWarRoomChatHeight(900, 1080)).toBe(WAR_ROOM_CHAT_HEIGHT_MAX_PX);
    expect(clampWarRoomChatHeight(520, 700)).toBe(Math.floor(700 * WAR_ROOM_CHAT_MAX_VIEWPORT_RATIO));
    expect(clampWarRoomChatHeight(300, 900)).toBe(300);
  });

  it('saves and loads war-room chat dock height and collapsed state', () => {
    const store = memoryStorage();
    expect(loadWarRoomChatHeight(900, store)).toBe(279);
    saveWarRoomChatHeight(320, store);
    expect(store.getItem(WAR_ROOM_CHAT_HEIGHT_STORAGE_KEY)).toBe('320');
    expect(loadWarRoomChatHeight(900, store)).toBe(320);

    expect(loadWarRoomChatCollapsed(store)).toBe(false);
    saveWarRoomChatCollapsed(true, store);
    expect(store.getItem(WAR_ROOM_CHAT_COLLAPSED_STORAGE_KEY)).toBe('1');
    expect(loadWarRoomChatCollapsed(store)).toBe(true);
  });

  it('resolves chat send credentials for host view and logged-in host on spectator link', () => {
    // Host replay/watch page always sends via host cookie
    expect(
      resolveSpectatorChatSendCred({
        isHostAccess: true,
        hostLoggedIn: true,
        sendAsHost: false,
        spectatorToken: null,
      }),
    ).toEqual({ kind: 'host' });

    // Logged-in host opening /watch/:token defaults to host cookie when sendAsHost=true
    expect(
      resolveSpectatorChatSendCred({
        isHostAccess: false,
        hostLoggedIn: true,
        sendAsHost: true,
        spectatorToken: 'spec-tok',
      }),
    ).toEqual({ kind: 'host' });

    // Logged-in host switching to spectator on /watch/:token sends via ?t=
    expect(
      resolveSpectatorChatSendCred({
        isHostAccess: false,
        hostLoggedIn: true,
        sendAsHost: false,
        spectatorToken: 'spec-tok',
      }),
    ).toEqual({ kind: 'spectator', token: 'spec-tok' });

    // Regular spectator (not logged in as host) always sends via ?t=
    expect(
      resolveSpectatorChatSendCred({
        isHostAccess: false,
        hostLoggedIn: false,
        sendAsHost: true,
        spectatorToken: 'spec-tok',
      }),
    ).toEqual({ kind: 'spectator', token: 'spec-tok' });
  });
});

describe('CCTV & portrait split persistence and state transitions', () => {
  it('parses and persists landscape CCTV state with fallback to mini', () => {
    expect(parseLandscapeCctvState(null)).toBe('mini');
    expect(parseLandscapeCctvState('invalid')).toBe('mini');
    expect(parseLandscapeCctvState('collapsed')).toBe('collapsed');
    expect(parseLandscapeCctvState('fullscreen')).toBe('fullscreen');

    const store = memoryStorage();
    expect(loadLandscapeCctvState(store)).toBe('mini');
    saveLandscapeCctvState('collapsed', store);
    expect(store.getItem(CCTV_STATE_STORAGE_KEY)).toBe('collapsed');
    expect(loadLandscapeCctvState(store)).toBe('collapsed');
  });

  it('parses, persists, cycles, and snaps portrait split positions', () => {
    expect(parsePortraitSplitState(undefined)).toBe('half');
    expect(parsePortraitSplitState('bogus')).toBe('half');

    const store = memoryStorage();
    savePortraitSplitState('cctv-full', store);
    expect(store.getItem(PORTRAIT_SPLIT_STORAGE_KEY)).toBe('cctv-full');
    expect(loadPortraitSplitState(store)).toBe('cctv-full');

    const first = cyclePortraitSplit('half');
    const second = cyclePortraitSplit(first);
    const third = cyclePortraitSplit(second);
    expect(new Set([first, second, third])).toEqual(new Set(['half', 'map-full', 'cctv-full']));
    expect(third).toBe('half');

    expect(snapPortraitSplit(0.18)).toBe('cctv-full');
    expect(snapPortraitSplit(0.5)).toBe('half');
    expect(snapPortraitSplit(0.85)).toBe('map-full');
  });

  it('shows home screen hint only in non-standalone compact landscape when not dismissed', () => {
    expect(shouldShowHomeScreenHint({ compactLandscape: true, standalone: false, dismissed: false })).toBe(true);
    expect(shouldShowHomeScreenHint({ compactLandscape: false, standalone: false, dismissed: false })).toBe(false);
    expect(shouldShowHomeScreenHint({ compactLandscape: true, standalone: true, dismissed: false })).toBe(false);
    expect(shouldShowHomeScreenHint({ compactLandscape: true, standalone: false, dismissed: true })).toBe(false);
  });
});

it('cycles mobile spectator stops and snaps at their midpoints', () => {
  expect(cyclePortraitSplit('quarter', true)).toBe('half');
  expect(cyclePortraitSplit('half', true)).toBe('map-full');
  expect(cyclePortraitSplit('map-full', true)).toBe('quarter');
  expect([0.1, 0.62, 0.625, 0.87, 0.875, 1].map(ratio => snapPortraitSplit(ratio, true)))
    .toEqual(['half', 'half', 'quarter', 'quarter', 'map-full', 'map-full']);
});

it('shows mobile standings only on the quarter and full map stops', () => {
  expect(showMobileRanking(true, 'quarter')).toBe(true);
  expect(showMobileRanking(true, 'map-full')).toBe(true);
  expect(showMobileRanking(true, 'half')).toBe(false);
  expect(showMobileRanking(false, 'map-full')).toBe(false);
});

describe('portrait free-resize ratio, pointer snap policy, and keyboard stepping', () => {
  it('clamps ratio within 15%–85% and falls back to 0.5 on non-finite values', () => {
    expect(clampPortraitRatio(0.02)).toBe(PORTRAIT_RATIO_MIN);
    expect(clampPortraitRatio(0.98)).toBe(PORTRAIT_RATIO_MAX);
    expect(clampPortraitRatio(0.623456)).toBe(0.6235);
    expect(clampPortraitRatio(Number.NaN)).toBe(0.5);
    expect(clampPortraitRatio(Number.POSITIVE_INFINITY)).toBe(0.5);
  });

  it('parses, saves, loads, and clears portrait ratio in localStorage', () => {
    expect(parsePortraitRatio(null)).toBeNull();
    expect(parsePortraitRatio('')).toBeNull();
    expect(parsePortraitRatio('abc')).toBeNull();
    expect(parsePortraitRatio('0.63')).toBe(0.63);
    expect(parsePortraitRatio('0.05')).toBe(PORTRAIT_RATIO_MIN);
    expect(parsePortraitRatio('0.95')).toBe(PORTRAIT_RATIO_MAX);

    const store = memoryStorage();
    expect(loadPortraitRatio(store)).toBeNull();

    savePortraitRatio(0.62, store);
    expect(store.getItem(PORTRAIT_RATIO_STORAGE_KEY)).toBe('0.62');
    expect(loadPortraitRatio(store)).toBe(0.62);

    // Clamps when saving out-of-range values
    savePortraitRatio(0.99, store);
    expect(loadPortraitRatio(store)).toBe(PORTRAIT_RATIO_MAX);

    // Clears stored ratio when switching back to a preset stop
    savePortraitRatio(null, store);
    expect(store.getItem(PORTRAIT_RATIO_STORAGE_KEY)).toBeNull();
    expect(loadPortraitRatio(store)).toBeNull();

    // Fallback clearing when storage lacks removeItem
    const minimalStore = {
      data: '0.4',
      getItem: () => minimalStore.data,
      setItem: (_k: string, v: string) => {
        minimalStore.data = v;
      },
    };
    savePortraitRatio(null, minimalStore);
    expect(loadPortraitRatio(minimalStore)).toBeNull();
  });

  it('disables snapping for pointer: fine (mouse/trackpad/pen) and keeps snapping for pointer: coarse (touch)', () => {
    // Desktop mouse / trackpad
    expect(shouldSnapPortraitSplit({ pointerType: 'mouse', finePointer: true, coarsePointer: false })).toBe(false);
    expect(shouldSnapPortraitSplit({ pointerType: 'pen', finePointer: true, coarsePointer: false })).toBe(false);
    expect(shouldSnapPortraitSplit({ finePointer: true, coarsePointer: false })).toBe(false);

    // Phone / coarse touch
    expect(shouldSnapPortraitSplit({ pointerType: 'touch', finePointer: false, coarsePointer: true })).toBe(true);
    expect(shouldSnapPortraitSplit({ finePointer: false, coarsePointer: true })).toBe(true);

    // Hybrid laptop with touchscreen + trackpad: finger snaps, mouse does not
    expect(shouldSnapPortraitSplit({ pointerType: 'touch', finePointer: true, coarsePointer: false })).toBe(true);
    expect(shouldSnapPortraitSplit({ pointerType: 'mouse', finePointer: true, coarsePointer: true })).toBe(false);
  });

  it('adjusts portrait ratio by 5% per keyboard ArrowUp / ArrowDown step and clamps bounds', () => {
    expect(PORTRAIT_RATIO_KEY_STEP).toBe(0.05);
    expect(portraitSplitToRatio('half')).toBe(0.5);
    expect(portraitSplitToRatio('quarter', false)).toBe(0.75);
    expect(portraitSplitToRatio('quarter', true)).toBe(0.7);
    expect(portraitSplitToRatio('map-full')).toBe(PORTRAIT_RATIO_MAX);
    expect(portraitSplitToRatio('cctv-full')).toBe(PORTRAIT_RATIO_MIN);

    // ArrowUp shrinks map (grows intel pane); ArrowDown grows map
    expect(stepPortraitRatio(null, 'half', 'up')).toBe(0.45);
    expect(stepPortraitRatio(null, 'half', 'down')).toBe(0.55);
    expect(stepPortraitRatio(0.62, 'half', 'up')).toBe(0.57);
    expect(stepPortraitRatio(0.62, 'half', 'down')).toBe(0.67);

    // Clamps cleanly at 15% and 85%
    expect(stepPortraitRatio(0.17, 'half', 'up')).toBe(PORTRAIT_RATIO_MIN);
    expect(stepPortraitRatio(0.83, 'half', 'down')).toBe(PORTRAIT_RATIO_MAX);
  });
});
