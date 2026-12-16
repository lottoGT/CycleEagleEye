import { useState, type FormEvent } from 'react';
import type { LatLng, PlaceResult } from '@cgel/shared';
import { Button, TextInput } from '../../ui/index.js';
import { errorMessage, riderApi } from './api.js';
import { parsePrivacyCoordinates, type CenterMethod } from './privacyZones.js';

export const centerMethods = { map: '地圖插針', address: '搜尋地址', coordinates: '輸入座標' } as const;

export function PrivacyCenterInput({ method, eventId, riderToken, onPick, onEdit }: {
  method: Exclude<CenterMethod, 'map'>;
  eventId: string;
  riderToken: string;
  onPick: (pos: LatLng) => void;
  onEdit: () => void;
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<PlaceResult[]>([]);
  const [error, setError] = useState('');
  const address = method === 'address';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !input.trim()) return;
    setError('');
    const pos = parsePrivacyCoordinates(input);
    if (pos) return onPick(pos);
    if (!address || /^[\d\s.,，°′'″"()NSWE+−-]+$/i.test(input)) {
      setError('請輸入有效的緯度、經度，例如 24.15, 120.67');
      return;
    }
    setBusy(true);
    try {
      const response = await riderApi.searchPlaces(eventId, riderToken, { q: input.trim() });
      setResults(response.results);
      if (!response.results.length) setError('查無結果，請換個地標或改用地圖插針。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="rd-center-input" autoComplete="off">
      <div className="rd-center-query">
        <TextInput
          aria-label={centerMethods[method]} value={input} maxLength={120} disabled={busy}
          autoComplete="off" spellCheck={false}
          placeholder={address ? '輸入台灣地址或附近地標' : '緯度, 經度'}
          onChange={(e) => {
            setInput(e.target.value);
            setResults([]);
            setError('');
            onEdit();
          }}
        />
        <Button type="submit" busy={busy} disabled={!input.trim()}>{address ? '搜尋' : '定位'}</Button>
      </div>
      <p className="rd-hint">{address
        ? '地址會透過伺服器送往 Nominatim。也可搜尋附近地標，再拖動圖針。'
        : '可貼上 Google 地圖座標，例如 24.15, 120.67。'}</p>
      {error && <p role="alert" className="rd-error-text">{error}</p>}
      {results.length > 0 && (
        <div className="rd-center-results" aria-label="地點搜尋結果">
          {results.map(({ name, address, lat, lng }, i) => (
            <button type="button" key={i} onClick={() => onPick({ lat, lng })}>
              <strong>{name}</strong>
              <span className="rd-hint">{address}</span>
            </button>
          ))}
        </div>
      )}
    </form>
  );
}
