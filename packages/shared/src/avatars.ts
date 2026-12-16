/**
 * 內建車手頭像。體重決定推重比（W/kg）與沒有功率計時的功率估算。
 * 圖檔在 apps/web/public/avatars/<id>.svg。
 */
export interface AvatarPreset {
  id: string;
  name: string;
  role: string;
  heightCm: number;
  weightKg: number;
  defaultFtp: number;
  bikeWeightKg: number;
  /** 風阻面積 CdA (m²)，功率估算用 */
  cda: number;
  image: string;
}

export const AVATARS: readonly AvatarPreset[] = [
  { id: 'climber_48', name: '羽量山羊', role: 'Climber', heightCm: 160, weightKg: 48, defaultFtp: 185, bikeWeightKg: 7.2, cda: 0.29, image: '/avatars/climber_48.svg' },
  { id: 'swallow_55', name: '破曉飛燕', role: 'Light GC', heightCm: 165, weightKg: 55, defaultFtp: 210, bikeWeightKg: 7.4, cda: 0.3, image: '/avatars/swallow_55.svg' },
  { id: 'falcon_62', name: '全能獵鷹', role: 'All-Rounder', heightCm: 170, weightKg: 62, defaultFtp: 235, bikeWeightKg: 7.6, cda: 0.31, image: '/avatars/falcon_62.svg' },
  { id: 'wolf_68', name: '巡航戰狼', role: 'Rouleur', heightCm: 174, weightKg: 68, defaultFtp: 255, bikeWeightKg: 7.8, cda: 0.32, image: '/avatars/wolf_68.svg' },
  { id: 'locomotive_75', name: '破風火車頭', role: 'Aero Engine', heightCm: 178, weightKg: 75, defaultFtp: 280, bikeWeightKg: 8.0, cda: 0.33, image: '/avatars/locomotive_75.svg' },
  { id: 'trex_82', name: '衝刺暴龍', role: 'Sprinter', heightCm: 182, weightKg: 82, defaultFtp: 300, bikeWeightKg: 8.2, cda: 0.35, image: '/avatars/trex_82.svg' },
  { id: 'rhino_90', name: '重裝犀牛', role: 'Power Tank', heightCm: 185, weightKg: 90, defaultFtp: 270, bikeWeightKg: 8.5, cda: 0.37, image: '/avatars/rhino_90.svg' },
  { id: 'bear_100', name: '鋼鐵巨熊', role: 'Heavy Cruiser', heightCm: 188, weightKg: 100, defaultFtp: 250, bikeWeightKg: 9.0, cda: 0.39, image: '/avatars/bear_100.svg' },
];

export const LETTER_AVATAR_ID = 'letter';
export const DEFAULT_RIDER_WEIGHT_KG = 70;
export const DEFAULT_BIKE_KG = 8;

export function getAvatar(id: string): AvatarPreset | undefined {
  return AVATARS.find((a) => a.id === id);
}

/**
 * 正面面積用 Bassett 公式 A = 0.0293·H^0.725·M^0.425 + 0.0604（H 公尺、M 公斤），
 * CdA = 0.88·A，取到小數 3 位。沒有身高時用 0.32。
 */
export function estimateCdA(heightCm: number | null, weightKg: number): number {
  if (heightCm == null) return 0.32;
  const hM = heightCm / 100;
  const area = 0.0293 * hM ** 0.725 * weightKg ** 0.425 + 0.0604;
  return Math.round(0.88 * area * 1000) / 1000;
}

/** 名字第一個字（去掉前後空白）；英文字母轉大寫；空字串回 '?' */
export function riderInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const first = Array.from(trimmed)[0] ?? '?';
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

/**
 * 車手顏色依加入順序分配，同一活動內不重複（超過色盤長度才循環）。
 * 地圖光點與排名榜頭像框必須使用同一個顏色。
 */
export const RIDER_COLORS: readonly string[] = [
  '#38bdf8', '#f59e0b', '#22c55e', '#ef4444', '#a855f7', '#ec4899',
  '#14b8a6', '#f97316', '#eab308', '#6366f1', '#84cc16', '#06b6d4',
  '#f43f5e', '#8b5cf6', '#10b981', '#fb923c', '#0ea5e9', '#d946ef',
  '#facc15', '#4ade80',
];

export function riderColorForIndex(joinIndex: number): string {
  return RIDER_COLORS[joinIndex % RIDER_COLORS.length] as string;
}
