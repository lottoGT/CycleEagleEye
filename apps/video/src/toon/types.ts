/**
 * 手繪動畫風紀念片雛形（T-20261125-09）共用型別。
 * 局部 3D 座標系採 Three.js 右手 Y 軸朝上：+X = 東、+Y = 海拔高度（公尺）、-Z = 北。
 */

export type ToonWeather = 'sunny' | 'cloudy' | 'rain' | 'windy';

export interface ToonRoutePoint {
  /** 局部東向座標（公尺，相對於 origin） */
  x: number;
  /** 局部海拔高度（公尺，相對 originEleM，與地形網格對齊） */
  y: number;
  /** 局部南向座標（公尺，-z 為北） */
  z: number;
  /** 原始真實海拔（公尺） */
  eleM: number;
  /** 本段內的累計距離（公尺，起點為 0） */
  segmentDistM: number;
  /** 整條陽明山路線起算的累計距離（公尺） */
  totalDistM: number;
  /** 整條陽明山路線起算的累計爬升（公尺） */
  totalGainM: number;
}

export interface ToonTerrainGrid {
  /** 格點欄數（X 方向，東向） */
  cols: number;
  /** 格點列數（Z 方向，南向） */
  rows: number;
  /** 西邊界局部 X（公尺） */
  minX: number;
  /** 東邊界局部 X（公尺） */
  maxX: number;
  /** 北邊界局部 Z（公尺，較小值） */
  minZ: number;
  /** 南邊界局部 Z（公尺，較大值） */
  maxZ: number;
  /**
   * 長度 cols * rows，列優先（row * cols + col）：
   * row = 0 對應 minZ（北），col = 0 對應 minX（西）。
   * 數值為相對 originEleM 的高度（公尺）。
   */
  heights: number[];
}

export interface ToonFixture {
  meta: {
    name: string;
    generatedAt: string;
    brouterUrl: string;
    fullRouteDistM: number;
    fullRouteGainM: number;
    segmentStartDistM: number;
    segmentLengthM: number;
    segmentGainM: number;
    originLat: number;
    originLng: number;
    originEleM: number;
    terrainSource: string;
    terrainZoom: number;
    terrainTiles: string[];
    distantTerrainZoom?: number;
    distantTerrainTiles?: string[];
  };
  route: ToonRoutePoint[];
  terrain: ToonTerrainGrid;
  /** 遠景低解析大範圍山巒地形（約 ±18 km），供空氣透視層次使用 */
  distantTerrain?: ToonTerrainGrid;
}

export interface ToonPrototypeProps {
  weather: ToonWeather;
  /** 影片總格數（預設 360 = 12 秒；天氣短片可用 120 = 4 秒） */
  durationInFrames?: number;
}
