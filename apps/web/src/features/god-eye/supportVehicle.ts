import type { SupportVehicle } from '@cgel/shared';

export type SupportMarker = SupportVehicle & { lat: number; lng: number; ts: number };

export function hasSupportPosition(v: SupportVehicle): v is SupportMarker {
  return v.sharing && v.lat !== null && v.lng !== null && v.ts !== null;
}

/** Cesium 和 Leaflet 共用正面車形。車名另外當純文字顯示。 */
export function supportCarImage(color: string): string {
  const paint = /^#[0-9a-f]{6}$/i.test(color) ? color : '#64748b';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="32" viewBox="0 0 36 32">
    <path fill="#0f172a" stroke="white" stroke-width="2" stroke-linejoin="round"
      d="M3 23V15L5 12L8 5Q9 2 13 2H23Q27 2 28 5L31 12L33 15V23H31V29H24V25H12V29H5V23Z"/>
    <path fill="${paint}" d="M5 22V16L7 13L10 6Q11 4 13 4H23Q25 4 26 6L29 13L31 16V22Z"/>
    <path fill="#0f172a" d="M9 13L12 6H24L27 13ZM14 18H22V21H14Z"/>
    <g fill="white" stroke="#0f172a"><circle cx="10" cy="18" r="2.5"/><circle cx="26" cy="18" r="2.5"/></g>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
