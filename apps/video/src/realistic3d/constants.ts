/**
 * 寫實黃昏風紀念片 10 秒雛形常數（composition id: `realistic3d-prototype`）。
 */
import { RECAP_VIDEO_FPS, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '@cgel/shared';

export { RECAP_VIDEO_FPS, RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH };

export const COMPOSITION_REALISTIC3D_PROTOTYPE = 'realistic3d-prototype';

/** 10 秒雛形：30 fps × 10 s = 300 格 */
export const REALISTIC_DURATION_SEC = 10;
export const REALISTIC_TOTAL_FRAMES = RECAP_VIDEO_FPS * REALISTIC_DURATION_SEC;

/** 寫實道路幾何參數（公尺） */
export const REALISTIC_ROAD_HALF_WIDTH_M = 4.3;
export const REALISTIC_ROAD_VERGE_WIDTH_M = 0.9;
export const REALISTIC_ROAD_ELEVATION_OFFSET_M = 0.44;
export const REALISTIC_ROUTE_TANGENT_WINDOW_M = 12;

/**
 * 雛形展示用海平面高度（局部座標 Y，相對陽明山基準海拔 547 m）：
 * 陽明山遠景地形於西／西南／北側大幅降至 -150 ~ -550 m，將海面置於 Y = -72 m
 * 可讓山腰公路俯瞰遼闊海岸灣區，同時保留遠方層層山稜與岬角地形。
 */
export const REALISTIC_SEA_LEVEL_Y = -72;

/**
 * 遠方白色燈塔所在的海岸岬角位置（位於路線西偏南 WSW 方向的真實地形凸脊處）：
 * 距離主視角約 1.75 km，正對鏡頭海灣視野，無前景山脊遮擋。
 */
export const REALISTIC_LIGHTHOUSE_POS: readonly [number, number, number] = [-1680, -34, 620];

/**
 * 10 秒雛形車隊行進的陽明山山腰路段起訖里程（公尺）：
 * 此段沿山坡向東偏北爬升，左側為翠綠陡坡與樹林、右側與西偏南視野直通海岸與落日。
 */
export const REALISTIC_PELOTON_START_DIST_M = 840;
export const REALISTIC_PELOTON_END_DIST_M = 1320;

/** 本機 Poly Haven CC0 素材相對於 public/ 的根路徑 */
export const POLYHAVEN_PUBLIC_PREFIX = 'local-assets/polyhaven';
