/** 車手選的定位回報方式，存在這支手機的 localStorage，以 eventId 為鍵。保留 web 供舊車手切換。 */
import type { KeyValueStore } from './storage.js';

export type RiderDevice = 'web' | 'karoo' | 'garmin' | 'traccar';

export type ActiveDevice = Exclude<RiderDevice, 'web'>;

export const DEVICE_LABELS: Record<ActiveDevice, { title: string; hint: string }> = {
  karoo: { title: 'Karoo 車錶', hint: '用配對碼連線，手機網頁不定位' },
  garmin: { title: 'Garmin 車錶', hint: 'Edge 540／840／1040／1050 等新款，要帶手機' },
  traccar: { title: 'Traccar Client App', hint: '關掉螢幕也會持續回報，不用一直開著網頁' },
};

const KEY = (eventId: string) => `cgel.rider.device.${eventId}`;

function defaultStore(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadDevice(eventId: string, store: KeyValueStore | null = defaultStore()): RiderDevice {
  try {
    const v = store?.getItem(KEY(eventId));
    return v === 'karoo' || v === 'garmin' || v === 'web' ? v : 'traccar';
  } catch {
    return 'traccar';
  }
}

export function saveDevice(eventId: string, device: RiderDevice, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(KEY(eventId), device);
  } catch {
    /* 儲存空間不能用時就只在這次頁面生效 */
  }
}
