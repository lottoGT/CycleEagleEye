/**
 * 3D 地圖版的地名大字排程（實際實作已抽至 shared/placeTitles.ts，供 3D 地圖版與手繪版共用）。
 */
export {
  PLACE_TITLE_PEAK_MAX_SIDE_M as MAP3D_PEAK_TITLE_MAX_SIDE_M,
  scheduleUniformPlaceTitles as scheduleMap3dPlaceTitles,
  type SchedulePlaceTitlesInput,
} from '../shared/placeTitles.js';
