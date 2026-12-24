/**
 * 素材庫的共同介面。建築、地標、小動物都照這個格式登記。
 *
 * - 建築與地標登記在 `buildings/index.ts`，小動物登記在 `animals/index.ts`。
 * - 預設全部用程式產生（procedural），可以 commit。
 * - 本機另外下載的模型（例如 threejsassets 的免費 GLB）只放
 *   `apps/video/public/local-models/`，不進 git；有本機版時優先使用（C 方案）。
 * - 所有動畫只由 frame 決定，不可以用 Math.random 或真實時間。
 */
import type { ComponentType } from 'react';

export type AssetKind = 'building' | 'landmark' | 'animal';

/** 適合出現的地區。之後由 server 的地區分類決定。 */
export type AssetZone = 'mountain' | 'urban' | 'plain';

export interface AssetLicense {
  /** procedural：本專案程式產生；cc0：CC0 素材；local-only：只存本機、不進 git */
  source: 'procedural' | 'cc0' | 'local-only';
  /** 素材來源網址；程式產生的填 null */
  url: string | null;
  /** 例如「MIT（本專案程式產生）」或「CC0 1.0」 */
  license: string;
  /** 建模時參考的資料網址：只參考比例與外形，不複製貼圖、商標或特定作品 */
  references: string[];
}

export interface AssetRenderProps {
  frame: number;
  fps: number;
  /** 場景另外按座標配置室外機。 */
  externalUnits?: boolean;
  night?: boolean;
  perched?: boolean;
  /** 沿街透天用，取代屋突或斜瓦頂。 */
  roof?: { x: number; y: number; z: number; width: number; depth: number } | null;
  /** 固定種子，用來產生同一種素材的變化（顏色、細節） */
  seed: number;
  /**
   * 小動物用：車友第一次進入 `reactDistanceM` 的 frame，沒有就是 null。
   * 動作只由 `frame - reactFrame` 決定，例如貓逃跑、狗吠叫後追一小段。
   * 擺放時把素材的本地 +Z 對齊車友前進方向。
   */
  reactFrame?: number | null;
}

export interface AssetDefinition {
  /** kebab-case，全素材庫唯一，例如 'convenience-store'、'stray-dog' */
  id: string;
  kind: AssetKind;
  nameZh: string;
  zones: AssetZone[];
  /** 放進影片時的尺寸（已縮小比例），公尺；原點在底面中心，+Y 向上 */
  footprintM: { width: number; depth: number };
  heightM: number;
  /** 小動物對車友起反應的距離（公尺）；建築不用 */
  reactDistanceM?: number;
  license: AssetLicense;
  Component: ComponentType<AssetRenderProps>;
}
