/**
 * 觀戰室轉播版面（橫式／直式／電腦寬螢幕戰情室）的斷點、CCTV 視窗狀態與直式把手停駐點純邏輯。
 *
 * 規則：
 * - 手機直拿（寬度 < 768 且直向）：portrait
 * - 手機橫放（橫向且高度 <= 500）、平板與桌機（寬度 >= 768 或橫向）：一律 landscape
 *   其中橫向且高度 <= 500 標記 compactLandscape，套用緊湊高度（支援 iPhone Safari 扣網址列約 330px 高）
 * - 電腦寬螢幕橫式（寬度 >= 1200、寬 > 高、高度 > 500）：標記 warRoom，啟用三欄＋下方固定聊天室戰情版面
 */

export type BroadcastLayoutMode = 'landscape' | 'portrait';
export type LandscapeCctvState = 'collapsed' | 'mini' | 'fullscreen';
export type PortraitSplitState = 'map-full' | 'quarter' | 'half' | 'cctv-full';

export const TABLET_MIN_WIDTH_PX = 768;
export const COMPACT_LANDSCAPE_MAX_HEIGHT_PX = 500;
export const WAR_ROOM_MIN_WIDTH_PX = 1200;

export const CCTV_STATE_STORAGE_KEY = 'cgel.spectator.cctvState';
export const PORTRAIT_SPLIT_STORAGE_KEY = 'cgel.spectator.portraitSplit';
export const PORTRAIT_RATIO_STORAGE_KEY = 'cgel.spectator.portraitRatio';
export const HOME_SCREEN_HINT_STORAGE_KEY = 'cgel.spectator.a2hsDismissed';
export const WAR_ROOM_CHAT_HEIGHT_STORAGE_KEY = 'cgel.spectator.warRoomChatHeight';
export const WAR_ROOM_CHAT_COLLAPSED_STORAGE_KEY = 'cgel.spectator.warRoomChatCollapsed';

export const WAR_ROOM_CHAT_HEIGHT_MIN_PX = 148;
export const WAR_ROOM_CHAT_HEIGHT_MAX_PX = 540;
export const WAR_ROOM_CHAT_HEIGHT_DEFAULT_PX = 280;
export const WAR_ROOM_CHAT_HEIGHT_KEY_STEP_PX = 24;
export const WAR_ROOM_CHAT_DEFAULT_VIEWPORT_RATIO = 0.31;
export const WAR_ROOM_CHAT_MAX_VIEWPORT_RATIO = 0.58;

export const PORTRAIT_RATIO_MIN = 0.15;
export const PORTRAIT_RATIO_MAX = 0.85;
export const PORTRAIT_RATIO_KEY_STEP = 0.05;

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ResolvedBroadcastLayout {
  layout: BroadcastLayoutMode;
  compactLandscape: boolean;
  /** 寬 >= 1200 px 且為橫式（高度 > 500 px）時啟用電腦寬螢幕戰情室版面 */
  warRoom: boolean;
}

export function isWarRoomViewport({ width, height }: ViewportSize): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= WAR_ROOM_MIN_WIDTH_PX &&
    width > height &&
    height > COMPACT_LANDSCAPE_MAX_HEIGHT_PX
  );
}

export function resolveBroadcastLayout({ width, height }: ViewportSize): ResolvedBroadcastLayout {
  const isLandscapeOrientation = width >= height;
  const isPortraitPhone = width < TABLET_MIN_WIDTH_PX && !isLandscapeOrientation;
  const layout: BroadcastLayoutMode = isPortraitPhone ? 'portrait' : 'landscape';
  const compactLandscape = isLandscapeOrientation && height <= COMPACT_LANDSCAPE_MAX_HEIGHT_PX;
  const warRoom = isWarRoomViewport({ width, height });
  return { layout, compactLandscape, warRoom };
}

export function defaultWarRoomChatHeight(viewportHeightPx: number): number {
  if (!Number.isFinite(viewportHeightPx) || viewportHeightPx <= 0) {
    return WAR_ROOM_CHAT_HEIGHT_DEFAULT_PX;
  }
  const scaled = Math.round(viewportHeightPx * WAR_ROOM_CHAT_DEFAULT_VIEWPORT_RATIO);
  return Math.min(380, Math.max(240, scaled));
}

export function clampWarRoomChatHeight(heightPx: number, viewportHeightPx?: number): number {
  const maxByViewport =
    viewportHeightPx !== undefined && Number.isFinite(viewportHeightPx) && viewportHeightPx > 0
      ? Math.max(WAR_ROOM_CHAT_HEIGHT_MIN_PX, Math.floor(viewportHeightPx * WAR_ROOM_CHAT_MAX_VIEWPORT_RATIO))
      : WAR_ROOM_CHAT_HEIGHT_MAX_PX;
  const maxAllowed = Math.min(WAR_ROOM_CHAT_HEIGHT_MAX_PX, maxByViewport);
  if (!Number.isFinite(heightPx) || heightPx <= 0) {
    return Math.min(maxAllowed, defaultWarRoomChatHeight(viewportHeightPx ?? 900));
  }
  return Math.round(Math.min(maxAllowed, Math.max(WAR_ROOM_CHAT_HEIGHT_MIN_PX, heightPx)));
}

export function loadWarRoomChatHeight(
  viewportHeightPx: number,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): number {
  try {
    const raw = storage?.getItem(WAR_ROOM_CHAT_HEIGHT_STORAGE_KEY);
    if (!raw) return clampWarRoomChatHeight(defaultWarRoomChatHeight(viewportHeightPx), viewportHeightPx);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return clampWarRoomChatHeight(defaultWarRoomChatHeight(viewportHeightPx), viewportHeightPx);
    }
    return clampWarRoomChatHeight(parsed, viewportHeightPx);
  } catch {
    return clampWarRoomChatHeight(defaultWarRoomChatHeight(viewportHeightPx), viewportHeightPx);
  }
}

export function saveWarRoomChatHeight(
  heightPx: number,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(WAR_ROOM_CHAT_HEIGHT_STORAGE_KEY, String(clampWarRoomChatHeight(heightPx)));
  } catch {
    /* 無痕或儲存空間滿時忽略 */
  }
}

export function loadWarRoomChatCollapsed(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(WAR_ROOM_CHAT_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveWarRoomChatCollapsed(
  collapsed: boolean,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(WAR_ROOM_CHAT_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    /* 無痕或儲存空間滿時忽略 */
  }
}

/** 決定觀戰室送出聊天訊息時使用的憑證：主辦人觀戰頁一律用 host cookie；觀眾頁已登入主辦人且選主辦人時走 host cookie，否則走 ?t= */
export function resolveSpectatorChatSendCred(input: {
  isHostAccess: boolean;
  hostLoggedIn: boolean;
  sendAsHost: boolean;
  spectatorToken: string | null;
}): { kind: 'host' } | { kind: 'spectator'; token: string } {
  if (input.isHostAccess) return { kind: 'host' };
  if (input.hostLoggedIn && input.sendAsHost) return { kind: 'host' };
  return { kind: 'spectator', token: input.spectatorToken ?? '' };
}

const VALID_CCTV_STATES: ReadonlySet<string> = new Set<LandscapeCctvState>(['collapsed', 'mini', 'fullscreen']);
const VALID_PORTRAIT_SPLITS: ReadonlySet<string> = new Set<PortraitSplitState>(['map-full', 'half', 'cctv-full']);

export function parseLandscapeCctvState(raw: string | null | undefined): LandscapeCctvState {
  return raw && VALID_CCTV_STATES.has(raw) ? (raw as LandscapeCctvState) : 'mini';
}

export function parsePortraitSplitState(raw: string | null | undefined): PortraitSplitState {
  return raw && VALID_PORTRAIT_SPLITS.has(raw) ? (raw as PortraitSplitState) : 'half';
}

export function loadLandscapeCctvState(storage: Pick<Storage, 'getItem'> | null = defaultStorage()): LandscapeCctvState {
  try {
    return parseLandscapeCctvState(storage?.getItem(CCTV_STATE_STORAGE_KEY));
  } catch {
    return 'mini';
  }
}

export function saveLandscapeCctvState(
  state: LandscapeCctvState,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(CCTV_STATE_STORAGE_KEY, state);
  } catch {
    /* 無痕或儲存空間滿時忽略 */
  }
}

export function loadPortraitSplitState(storage: Pick<Storage, 'getItem'> | null = defaultStorage()): PortraitSplitState {
  try {
    return parsePortraitSplitState(storage?.getItem(PORTRAIT_SPLIT_STORAGE_KEY));
  } catch {
    return 'half';
  }
}

export function savePortraitSplitState(
  state: PortraitSplitState,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(PORTRAIT_SPLIT_STORAGE_KEY, state);
  } catch {
    /* 無痕或儲存空間滿時忽略 */
  }
}

export function clampPortraitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  const clamped = Math.min(PORTRAIT_RATIO_MAX, Math.max(PORTRAIT_RATIO_MIN, ratio));
  return Math.round(clamped * 10000) / 10000;
}

export function parsePortraitRatio(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clampPortraitRatio(parsed);
}

export function loadPortraitRatio(storage: Pick<Storage, 'getItem'> | null = defaultStorage()): number | null {
  try {
    return parsePortraitRatio(storage?.getItem(PORTRAIT_RATIO_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function savePortraitRatio(
  ratio: number | null,
  storage: (Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'removeItem'>>) | null = defaultStorage(),
): void {
  try {
    if (ratio === null) {
      if (storage?.removeItem) storage.removeItem(PORTRAIT_RATIO_STORAGE_KEY);
      else storage?.setItem(PORTRAIT_RATIO_STORAGE_KEY, '');
      return;
    }
    storage?.setItem(PORTRAIT_RATIO_STORAGE_KEY, String(clampPortraitRatio(ratio)));
  } catch {
    /* 無痕或儲存空間滿時忽略 */
  }
}

/**
 * 判斷上下分割拖拉放開時是否要吸附到固定段位：
 * - 觸控（pointerType === 'touch'）或僅具粗指標（pointer: coarse 且非 fine）維持吸附，避免手機誤觸
 * - 滑鼠／觸控板／觸控筆（pointer: fine）自由停在放開位置，不吸附
 */
export function shouldSnapPortraitSplit(input: {
  pointerType?: string | null;
  coarsePointer?: boolean;
  finePointer?: boolean;
}): boolean {
  if (input.pointerType === 'touch') return true;
  if (input.coarsePointer === true && input.finePointer !== true) return true;
  if (input.finePointer === true) return false;
  if (input.pointerType === 'mouse' || input.pointerType === 'pen') return false;
  return Boolean(input.coarsePointer);
}

/** 段位對應的起始地圖比例（供鍵盤方向鍵微調起點用） */
export function portraitSplitToRatio(split: PortraitSplitState, compactQuarter = false): number {
  if (split === 'map-full') return PORTRAIT_RATIO_MAX;
  if (split === 'quarter') return compactQuarter ? 0.7 : 0.75;
  if (split === 'cctv-full') return PORTRAIT_RATIO_MIN;
  return 0.5;
}

/** 鍵盤方向鍵調整上下分割比例：ArrowUp 縮小地圖（提高情報欄）、ArrowDown 放大地圖 */
export function stepPortraitRatio(
  currentRatio: number | null,
  split: PortraitSplitState,
  direction: 'up' | 'down',
  step = PORTRAIT_RATIO_KEY_STEP,
  compactQuarter = false,
): number {
  const base = currentRatio !== null ? clampPortraitRatio(currentRatio) : portraitSplitToRatio(split, compactQuarter);
  const delta = direction === 'up' ? -step : step;
  return clampPortraitRatio(base + delta);
}

/** 點擊把手：各半 → 全地圖 → 手機觀戰 1/4 情報（預覽為 CCTV 全畫面）→ 各半 */
export function cyclePortraitSplit(current: PortraitSplitState, mobileSpectator = false): PortraitSplitState {
  if (current === 'half') return 'map-full';
  if (current === 'map-full') return mobileSpectator ? 'quarter' : 'cctv-full';
  return 'half';
}

/**
 * 拖拉直式把手放開時，依地圖區佔可用高度的比例（0..1）吸附到最近的三段位置：
 * 手機觀戰取 1/2、3/4、全地圖之間的中點；其餘版面沿用以下門檻。
 * - <= 0.32：cctv-full（CCTV 全畫面，地圖縮成上方一條）
 * - >= 0.72：map-full（地圖全畫面，CCTV 縮成一條）
 * - 其餘：half（各半）
 */
export function snapPortraitSplit(mapRatio: number, mobileSpectator = false): PortraitSplitState {
  if (mobileSpectator) {
    if (mapRatio >= 0.875) return 'map-full';
    return mapRatio >= 0.625 ? 'quarter' : 'half';
  }
  if (mapRatio <= 0.32) return 'cctv-full';
  if (mapRatio >= 0.72) return 'map-full';
  return 'half';
}

/** 橫放（手機緊湊橫向）且非主畫面 standalone 開啟、且尚未關閉過時顯示一次提示 */
export function shouldShowHomeScreenHint(input: {
  compactLandscape: boolean;
  standalone: boolean;
  dismissed: boolean;
}): boolean {
  return input.compactLandscape && !input.standalone && !input.dismissed;
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
