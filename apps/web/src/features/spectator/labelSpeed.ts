export type SpeedTier = 'normal' | 'fast' | 'sprint';

const FAST_KPH = 30;
const SPRINT_KPH = 35;
const HYSTERESIS_KPH = 2;

/** 用未四捨五入的時速判斷。升級要超過門檻，降級則要低於門檻減去遲滯值。 */
export function speedTier(kph: number | null, previous: SpeedTier = 'normal'): SpeedTier {
  if (kph === null || !Number.isFinite(kph)) return 'normal';
  if (kph > SPRINT_KPH || (previous === 'sprint' && kph >= SPRINT_KPH - HYSTERESIS_KPH)) return 'sprint';
  if (kph > FAST_KPH || (previous !== 'normal' && kph >= FAST_KPH - HYSTERESIS_KPH)) return 'fast';
  return 'normal';
}

export const speedClass: Record<SpeedTier, string> = {
  normal: 'sp-rider-label--normal',
  fast: 'sp-rider-label--fast',
  sprint: 'sp-rider-label--sprint',
};
