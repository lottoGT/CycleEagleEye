/** 選擇怎麼回報位置：Traccar Client App、Karoo、Garmin。 */
import { useEffect, useState } from 'react';
import { API } from '@cgel/shared';
import { Notice } from '../../ui/index.js';
import { Link } from '../../router.js';
import { GarminGuide } from './GarminGuide.js';
import { KarooPairingSteps } from './KarooGuide.js';
import { DEVICE_LABELS, type ActiveDevice, type RiderDevice } from './riderDevice.js';

const BASE_ORDER: readonly ActiveDevice[] = ['traccar', 'karoo'];

export function parseGarminStoreUrl(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const url = (raw as { garminStoreUrl?: unknown }).garminStoreUrl;
  return typeof url === 'string' ? url.trim() : '';
}

export function deviceChoiceOrder(garminStoreUrl: string): ActiveDevice[] {
  return garminStoreUrl.trim() ? [...BASE_ORDER, 'garmin'] : [...BASE_ORDER];
}

export function useGarminStoreUrl(override?: string): string {
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (override !== undefined) return;
    const ctrl = new AbortController();
    fetch(API.config, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw) => {
        if (!ctrl.signal.aborted) setUrl(parseGarminStoreUrl(raw));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setUrl('');
      });
    return () => ctrl.abort();
  }, [override]);

  return override !== undefined ? override.trim() : url;
}

export function DeviceChoice({
  eventId,
  value,
  pairingCode,
  showKarooGuide = true,
  showGarminGuide = showKarooGuide,
  garminStoreUrl,
  onChange,
}: {
  eventId: string;
  value: RiderDevice;
  pairingCode: string;
  showKarooGuide?: boolean;
  showGarminGuide?: boolean;
  garminStoreUrl?: string;
  onChange: (device: ActiveDevice) => void;
}) {
  const storeUrl = useGarminStoreUrl(garminStoreUrl);
  const order = deviceChoiceOrder(storeUrl);

  return (
    <fieldset className="tg-device">
      <legend>怎麼回報位置？</legend>
      {order.map((d) => (
        <label key={d} className="tg-device-opt" data-picked={value === d}>
          <input type="radio" name={`device-${eventId}`} checked={value === d} onChange={() => onChange(d)} />
          <span>
            <strong>{DEVICE_LABELS[d].title}</strong>
            <span className="rd-hint">{DEVICE_LABELS[d].hint}</span>
          </span>
        </label>
      ))}
      {value === 'traccar' ? (
        <Link className="ui-btn ui-btn-primary tg-wide" href={`/ride/${encodeURIComponent(eventId)}/traccar`}>
          開啟 Traccar 設定教學
        </Link>
      ) : null}
      {value === 'karoo' && showKarooGuide ? (
        <KarooPairingSteps pairingCode={pairingCode} showInlineCode compact />
      ) : null}
      {value === 'garmin' && showGarminGuide && storeUrl ? (
        <GarminGuide pairingCode={pairingCode} garminStoreUrl={storeUrl} compact />
      ) : null}
    </fieldset>
  );
}

export function LegacyDeviceNotice({ device, eventId }: { device: RiderDevice; eventId: string }) {
  if (device !== 'web') return null;
  return (
    <Notice tone="error" title="手機網頁定位已停用，請改用 Traccar">
      <Link className="ui-btn ui-btn-primary tg-wide rd-mt" href={`/ride/${encodeURIComponent(eventId)}/traccar`}>
        改用 Traccar，前往設定
      </Link>
    </Notice>
  );
}
