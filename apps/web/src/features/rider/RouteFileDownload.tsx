/**
 * 下載活動路線檔（GPX／FIT，含沿線補給點）元件，供加入成功頁在選擇 Garmin 或 Karoo 時顯示。
 * 匯入說明依 Garmin Connect 與 Hammerhead 官方支援文件撰寫。
 */
import { useState } from 'react';
import { Button, toast } from '../../ui/index.js';
import { errorMessage, riderApi } from './api.js';
import { sanitizeGpxFilename } from './karooShare.js';

export const ROUTE_FILE_IMPORT_HINT: Record<'garmin' | 'karoo', string> = {
  garmin:
    '用電腦到 Garmin Connect 網頁 → 訓練與規劃 → 路線 → 匯入（建議選 FIT 檔，含補給點圖示與提示），或在手機下載後分享至 Garmin Connect App。',
  karoo:
    '到 Hammerhead Dashboard → Routes 匯入檔案（或先匯入 RideWithGPS 再同步至 Hammerhead 以顯示沿線補給點）。',
};

function fallbackFilename(eventTitle: string, format: 'gpx' | 'fit'): string {
  const base = sanitizeGpxFilename(eventTitle).replace(/\.gpx$/i, '');
  return `${base}.${format}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function RouteFileDownload({
  eventId,
  eventTitle,
  riderToken,
  device,
}: {
  eventId: string;
  eventTitle: string;
  riderToken: string;
  device: 'garmin' | 'karoo';
}) {
  const [busyFormat, setBusyFormat] = useState<'gpx' | 'fit' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDownload = async (format: 'gpx' | 'fit') => {
    setBusyFormat(format);
    setNote(null);
    setError(null);
    try {
      const res = await riderApi.downloadRouteFile(eventId, format, riderToken);
      const filename = res.filename || fallbackFilename(eventTitle, format);
      triggerDownload(res.blob, filename);
      const msg = res.hasPois
        ? `已下載 ${filename}`
        : `已下載 ${filename}（目前尚無沿線補給點快取，只含路線）`;
      setNote(msg);
      toast(`已下載 ${filename}`, 'ok');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyFormat(null);
    }
  };

  return (
    <div className="rd-karoo-step">
      <h3>下載路線（含補給點）</h3>
      <div className="rd-route-file-btns">
        <Button
          type="button"
          className="rd-big"
          busy={busyFormat === 'gpx'}
          disabled={busyFormat !== null && busyFormat !== 'gpx'}
          onClick={() => void handleDownload('gpx')}
        >
          下載 GPX
        </Button>
        <Button
          type="button"
          variant={device === 'garmin' ? 'primary' : 'default'}
          className="rd-big"
          busy={busyFormat === 'fit'}
          disabled={busyFormat !== null && busyFormat !== 'fit'}
          onClick={() => void handleDownload('fit')}
        >
          下載 FIT
        </Button>
      </div>
      {note ? (
        <p className="rd-karoo-note" role="status">
          {note}
        </p>
      ) : null}
      {error ? <p className="rd-error-text">{error}</p> : null}
      <p className="rd-hint">{ROUTE_FILE_IMPORT_HINT[device]}</p>
    </div>
  );
}
