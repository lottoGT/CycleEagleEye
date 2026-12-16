/**
 * 3D 地圖版紀念影片（recap-map3d）常數。規則以 packages/shared/src/recapMap3d.ts 檔頭註解為準。
 * 影片尺寸、fps 與時間軸（剪靜止、平滑停頓）沿用手繪版 painted/constants.ts，不另寫一套。
 */
export { RECAP_VIDEO_FPS, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '../painted/constants.js';

/** Composition id（apps/server 的 compose-worker 用這個名稱選取） */
export const COMPOSITION_RECAP_MAP3D = 'recap-map3d';

/**
 * 輸出縮放（T-20261201-01）：版面與所有疊層仍用 1080×1920 座標系，渲染時用 Remotion 的 `scale`
 * （等於瀏覽器 deviceScaleFactor）輸出 720×1280。Remotion 文件說明 canvas／WebGL 不會自動跟著縮放
 * （備份點陣解析度固定），所以 ThreeCanvas 的 dpr 要用 `usePixelDensity()`（渲染時等於 scale），
 * WebGL 才真的以 720×1280 算圖，而不是先算 1080×1920 再縮小。
 */
export const MAP3D_RENDER_SCALE = 2 / 3;
/**
 * 720p 的 x264 crf（T-20261201-01 量測，11/27、每 5 秒片段推算每分鐘 MB）：
 * 騎乘段 crf 24／26／28／30＝15.0／11.3／8.9／7.0；終點拉遠段（最難壓）23.1／17.1／13.0／10.2。
 * 28 在最難壓的段落也 ≤ 15 MB/min，數據列、名牌、路名牌文字仍清楚；長途地圖更密所以不選 26。
 */
export const MAP3D_RENDER_CRF = 28;

/**
 * 終點段長度（T-30-04 C）：抵達後約 5.5 秒一路拉遠到整條軌跡入鏡，再停留 3 秒（鏡頭預設的 holdS）。
 * 手繪版仍用自己的 PAINTED_FINISH_MS（4.5 秒）。
 */
export const MAP3D_FINISH_MS = 8500;
/** 抵達終點橫幅留在畫面上的格數（從終點段第一格起算，含淡入淡出）：拉遠看全程時橫幅要退場，才不蓋住軌跡 */
export const MAP3D_FINISH_BANNER_FRAMES = 90;

/** 抵達後，世界地名與車手名牌在這麼多格內淡出（拉遠看全程時名牌會疊在一起） */
export const MAP3D_LABEL_FADE_FRAMES = 20;

/** 片尾（版權與 CycleEagleEye）長度 */
export const MAP3D_OUTRO_MS = 3500;

// ───────────────────────── 地圖分塊 ─────────────────────────

/** 地圖分塊邊長（公尺）：每塊有自己的地面貼圖、建物、樹，依鏡頭位置載入／釋放 */
export const MAP3D_TILE_SIZE_M = 512;
/** 地面貼圖解析度（px / 邊）：512 m ÷ 1024 px = 0.5 m/px */
export const MAP3D_TILE_TEXTURE_PX = 1024;
/** 地面網格每邊的格數（512 m ÷ 64 = 8 m 一格） */
export const MAP3D_TILE_MESH_SEGMENTS = 64;
/** 分類格（種樹與避讓用）每邊的格數（512 m ÷ 128 = 4 m 一格） */
export const MAP3D_CLASS_GRID = 128;
/**
 * 載入範圍上限（公尺）：鏡頭正下方起算，超出的靠霧與遠景地形帶過。
 * 這是短途的基準值（走廊 ≤ 1900 m 時不會更大）；長途鏡頭拉高、地面走廊變寬後用 map3dLoadRadiusMaxM 放大。
 */
export const MAP3D_LOAD_RADIUS_MAX_M = 1900;
/** 沒有 RecapMapLayer.corridorM 的舊快取：地面走廊視為 RECAP_MAP_CORRIDOR_M */
export const MAP3D_LEGACY_GROUND_CORRIDOR_M = 400;
/**
 * 依地面走廊放大載入範圍上限（T-20261201-02）：不超過走廊（走廊外沒有地圖資料，載入只是多畫空地形），
 * 但不低於短途基準 1900 m（短途走廊 < 1900 m 時畫面維持原樣，走廊外是純地形）。
 */
export function map3dLoadRadiusMaxM(groundCorridorM: number): number {
  return Math.max(MAP3D_LOAD_RADIUS_MAX_M, groundCorridorM);
}
/** 離鏡頭目標超過這個距離（公尺）的圖塊，地面貼圖解析度再降（長途才會有：載入範圍超過 1900 m 時） */
export const MAP3D_TILE_FAR_TEXTURE_FROM_M = 1900;

// ───────────────────────── 樹 ─────────────────────────

/** 樹的種植間距（公尺，固定種子抖動）與各地表的種植機率 */
export const MAP3D_TREE_SPACING_M = 9;
export const MAP3D_TREE_MAX_PER_TILE = 2600;
export const MAP3D_TREE_PROBABILITY = {
  forest: 0.92,
  park: 0.42,
  grass: 0.1,
  residential: 0.06,
} as const;

// 鏡頭規則與常數在 ../shared/droneCamera.ts（手繪版與 3D 地圖版共用）

// ───────────────────────── 發光軌跡 ─────────────────────────

/** 軌跡從車頭往後多長維持滿亮，之後漸暗到 MIN 比例 */
export const MAP3D_TRAIL_FULL_LEN_M = 300;
export const MAP3D_TRAIL_FADE_LEN_M = 2500;
export const MAP3D_TRAIL_MIN_INTENSITY = 0.42;
/** 路線與軌跡帶寬佔鏡頭距離的比例與上下限（公尺），讓高空鏡頭仍看得清楚 */
export const MAP3D_ROUTE_WIDTH_RATIO = 0.012;
export const MAP3D_ROUTE_WIDTH_MIN_M = 5;
export const MAP3D_ROUTE_WIDTH_MAX_M = 24;
/** 全程俯瞰時線寬的下限係數：鏡距 × MAP3D_ROUTE_WIDTH_RATIO × 這個值（一般鏡高時小於 MAX 夾限，不影響） */
export const MAP3D_ROUTE_OVERVIEW_WIDTH_FACTOR = 0.42;
/** 路線與軌跡離地抬高（公尺）：貼地，只避免與地面 z-fighting */
export const MAP3D_ROUTE_LIFT_M = 0.9;
/** 路線取樣間距（公尺） */
export const MAP3D_ROUTE_STEP_M = 6;
