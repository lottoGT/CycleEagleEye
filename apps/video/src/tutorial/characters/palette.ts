/**
 * V1 四個角色與場景的配色（劇本 v2「改了什麼」第 1 點）。
 * 全部程式建模（three.js 基本幾何），沒有外部模型，見 `ASSET_CREDITS.md`。
 */
export const SKIN = '#f6cfaa';
export const BLUSH = '#f49a8f';
export const EYE = '#2b2422';
export const MOUTH = '#a6483f';

export const CHARACTER_COLORS = {
  /** 小光（車手）：橘色車衣、白安全帽、黑車褲 */
  xiaoguang: { jersey: '#f28a2e', jerseyTrim: '#ffffff', helmet: '#fbfbf8', helmetVent: '#3f4a5a', shorts: '#2c2f38', shoes: '#ffffff' },
  /** 阿嬤（在家親友）：淺綠上衣、灰髮包頭 */
  grandma: { top: '#a7d9a3', pants: '#7a6a8c', hair: '#c9c6c3', glasses: '#6b4b3a', shoes: '#8a5a3c' },
  /** 阿傑（上班親友）：藍襯衫、識別證 */
  ajie: { shirt: '#4f86d9', collar: '#e9f0fb', pants: '#3c4150', hair: '#2e2723', badge: '#ffffff', lanyard: '#e2493f', shoes: '#3a2f2a' },
  /** 小騾（主辦人）：黃色帽 T */
  xiaoluo: { hoodie: '#f7c843', hoodieShade: '#e8b52f', pants: '#5b6f8f', hair: '#5a3a2a', shoes: '#f4f1ea' },
} as const;

export const BIKE_COLORS = { frame: '#2f9fb5', tire: '#2a2a2e', rim: '#d7dbe0', saddle: '#2a2a2e', bar: '#2a2a2e', chainring: '#9aa3ad' };

export const PROP_COLORS = {
  sofa: '#d9735b',
  sofaCushion: '#e88e74',
  wood: '#c99a6b',
  woodDark: '#a8794d',
  desk: '#e6d3b5',
  chair: '#4a5160',
  monitor: '#2b2f36',
  laptop: '#c7ccd3',
  laptopDark: '#9aa1ab',
  phone: '#26282e',
  paper: '#fffdf6',
  mug: '#f2efe8',
  screenOff: '#1a2433',
};

/** 暖色背景（劇本：柔和陰影、暖色系背景） */
export const WARM_BG = { top: '#fde7c8', bottom: '#f6c99f', floor: '#f3d9b8', wall: '#f8e6cd' };
