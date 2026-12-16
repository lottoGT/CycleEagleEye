import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseAttachmentFilename } from './api.js';
import { ROUTE_FILE_IMPORT_HINT, RouteFileDownload } from './RouteFileDownload.js';

describe('parseAttachmentFilename', () => {
  it('prefers RFC 5987 UTF-8 filename over ASCII fallback', () => {
    const header = `attachment; filename="_____.fit"; filename*=UTF-8''${encodeURIComponent('週日陽明山.fit')}`;
    expect(parseAttachmentFilename(header)).toBe('週日陽明山.fit');
  });

  it('falls back to quoted ASCII filename and returns null when absent', () => {
    expect(parseAttachmentFilename('attachment; filename="route.gpx"')).toBe('route.gpx');
    expect(parseAttachmentFilename(null)).toBeNull();
    expect(parseAttachmentFilename('inline')).toBeNull();
  });
});

describe('RouteFileDownload', () => {
  it('renders GPX and FIT buttons with Garmin Connect import hint when device is garmin', () => {
    const html = renderToStaticMarkup(
      <RouteFileDownload eventId="ev-1" eventTitle="週日陽明山" riderToken="tok" device="garmin" />,
    );
    expect(html).toContain('下載路線（含補給點）');
    expect(html).toContain('下載 GPX');
    expect(html).toContain('下載 FIT');
    expect(html).toContain(ROUTE_FILE_IMPORT_HINT.garmin);
    expect(html).toContain('Garmin Connect 網頁 → 訓練與規劃 → 路線 → 匯入');
  });

  it('renders GPX and FIT buttons with Hammerhead import hint when device is karoo', () => {
    const html = renderToStaticMarkup(
      <RouteFileDownload eventId="ev-1" eventTitle="週日陽明山" riderToken="tok" device="karoo" />,
    );
    expect(html).toContain('下載路線（含補給點）');
    expect(html).toContain('下載 GPX');
    expect(html).toContain('下載 FIT');
    expect(html).toContain(ROUTE_FILE_IMPORT_HINT.karoo);
    expect(html).toContain('Hammerhead Dashboard → Routes');
  });
});
