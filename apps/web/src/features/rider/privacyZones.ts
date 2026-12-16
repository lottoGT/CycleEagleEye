import {
  PRIVACY_ENDPOINT_DEFAULT_M,
  PRIVACY_ZONES_MAX,
  type LatLng,
  type PrivacyZone,
  type RideEvent,
} from '@cgel/shared';

export const PRIVACY_RADIUS_MIN_M = 100;
export const PRIVACY_RADIUS_MAX_M = 1000;
export const PRIVACY_RADIUS_DEFAULT_M = 300;
export const PRIVACY_RADIUS_PRESETS_M = [100, 300, 500, 1000] as const;
export const PRIVACY_LABEL_MAX_CHARS = 20;

export function effectiveEndpointM(event: Pick<RideEvent, 'privacyEndpointM'>): number {
  return event.privacyEndpointM ?? PRIVACY_ENDPOINT_DEFAULT_M;
}

export interface EndpointPrivacyCopy {
  endpointM: number;
  disabled: boolean;
  disabledNotice: string | null;
  startLabel: string;
  startHint: string;
  endLabel: string;
  endHint: string;
}

/**
 * 車手端「起點／終點隱藏」兩個開關的文案：距離依活動的 privacyEndpointM 顯示。
 */
export function endpointPrivacyCopy(event: Pick<RideEvent, 'privacyEndpointM'>): EndpointPrivacyCopy {
  const endpointM = effectiveEndpointM(event);
  if (endpointM <= 0) {
    return {
      endpointM: 0,
      disabled: true,
      disabledNotice: '主辦人已關閉起終點隱藏',
      startLabel: '隱藏我的起點',
      startHint: '其他人看不到你從家裡出發的那一段。',
      endLabel: '隱藏我的終點',
      endHint: '活動結束或完成約騎後，回顧與重播會拿掉最後這一段。',
    };
  }
  return {
    endpointM,
    disabled: false,
    disabledNotice: null,
    startLabel: `隱藏我的起點（前 ${endpointM} 公尺）`,
    startHint: `出發後騎滿 ${endpointM} 公尺前，其他人看不到你從家裡出發的那一段。`,
    endLabel: `隱藏我的終點（最後 ${endpointM} 公尺）`,
    endHint: `活動結束或完成約騎後，重播、回顧與影片會拿掉最後 ${endpointM} 公尺。`,
  };
}

/**
 * 騎乘頁自訂隱私區說明文字。
 */
export function privacyExplanation(event: Pick<RideEvent, 'privacyEndpointM'>): string {
  const endpointM = effectiveEndpointM(event);
  if (endpointM <= 0) {
    return '區內的位置不會給其他人看，也不會出現在影片和回顧。';
  }
  return '區內的位置不會給其他人看，也不會出現在影片和回顧；即使關閉上方的起終點隱藏也會持續生效。';
}

export function clampPrivacyRadius(value: number): number {
  if (!Number.isFinite(value)) return PRIVACY_RADIUS_DEFAULT_M;
  return Math.max(PRIVACY_RADIUS_MIN_M, Math.min(PRIVACY_RADIUS_MAX_M, Math.round(value)));
}

export interface PrivacyZoneDraft {
  location: LatLng | null;
  radiusM: number;
  label: string;
}

export function validatePrivacyZoneDraft(
  draft: PrivacyZoneDraft,
): { ok: true; zone: PrivacyZone } | { ok: false; message: string } {
  if (!draft.location) return { ok: false, message: '請先在地圖上點選位置，或使用目前位置' };
  const { lat, lng } = draft.location;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { ok: false, message: '座標格式無效' };
  }
  const radiusM = Math.round(draft.radiusM);
  if (!Number.isInteger(radiusM) || radiusM < PRIVACY_RADIUS_MIN_M || radiusM > PRIVACY_RADIUS_MAX_M) {
    return { ok: false, message: `半徑必須介於 ${PRIVACY_RADIUS_MIN_M} 到 ${PRIVACY_RADIUS_MAX_M} 公尺` };
  }
  const trimmed = draft.label.trim();
  if (trimmed.length > PRIVACY_LABEL_MAX_CHARS) {
    return { ok: false, message: `標籤最多 ${PRIVACY_LABEL_MAX_CHARS} 個字` };
  }
  return {
    ok: true,
    zone: {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      radiusM,
      ...(trimmed ? { label: trimmed } : {}),
    },
  };
}

/** 依編輯索引回傳更新後的隱私區陣列；超過上限回 null */
export function upsertPrivacyZone(
  zones: readonly PrivacyZone[],
  zone: PrivacyZone,
  editIndex: number | null,
): PrivacyZone[] | null {
  if (editIndex === null) {
    if (zones.length >= PRIVACY_ZONES_MAX) return null;
    return [...zones, zone];
  }
  if (editIndex < 0 || editIndex >= zones.length) return null;
  return zones.map((z, i) => (i === editIndex ? zone : z));
}

export function removePrivacyZone(zones: readonly PrivacyZone[], index: number): PrivacyZone[] {
  return zones.filter((_, i) => i !== index);
}

export function zoneDisplayName(zone: PrivacyZone, index: number): string {
  const trimmed = zone.label?.trim();
  return trimmed || `隱私區 ${index + 1}`;
}

export type CenterMethod = 'map' | 'address' | 'coordinates';
export const HOME_RADII = [300, 500, 800, 1000] as const;

/** Google 地圖複製的十進位座標或度分秒；不把座標送往地名搜尋。 */
export function parsePrivacyCoordinates(raw: string): LatLng | null {
  const text = raw.trim().replace(/[−–]/g, '-').replace(/[，、]/g, ',');
  const decimal = /^\(?\s*([+-]?\d+(?:\.\d+)?)°?\s*(?:,|\s)\s*([+-]?\d+(?:\.\d+)?)°?\s*\)?$/.exec(text);
  let lat: number;
  let lng: number;
  if (decimal) {
    lat = Number(decimal[1]);
    lng = Number(decimal[2]);
  } else {
    const dms = /^(\d+)°\s*(\d+)[′']\s*(\d+(?:\.\d+)?)[″"]\s*([NS])\s*,?\s*(\d+)°\s*(\d+)[′']\s*(\d+(?:\.\d+)?)[″"]\s*([EW])$/i.exec(text);
    if (!dms || [2, 3, 6, 7].some((i) => Number(dms[i]) >= 60)) return null;
    lat = (Number(dms[1]) + Number(dms[2]) / 60 + Number(dms[3]) / 3600) * (/s/i.test(dms[4]!) ? -1 : 1);
    lng = (Number(dms[5]) + Number(dms[6]) / 60 + Number(dms[7]) / 3600) * (/w/i.test(dms[8]!) ? -1 : 1);
  }
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** GET 未完成或失敗時不允許前進。跳過需先勾選，然後在警告對話框確認。 */
export function joinPrivacyAction(zones: readonly PrivacyZone[] | null, skip: boolean) {
  if (zones === null) return 'blocked';
  if (zones.length) return 'continue';
  return skip ? 'confirm' : 'blocked';
}

export function sameZone(a: PrivacyZone | undefined, b: PrivacyZone | undefined) {
  return a && b && a.lat === b.lat && a.lng === b.lng && a.radiusM === b.radiusM && a.label === b.label;
}
