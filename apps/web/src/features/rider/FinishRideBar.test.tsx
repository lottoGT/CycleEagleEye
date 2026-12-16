import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { FinishRideBar } from './FinishRideBar.js';

it.each([
  ['traccar', '請到 Traccar App 按停止'],
  ['karoo', '請在 Karoo 結束騎乘'],
  ['garmin', '請在 Garmin 結束騎乘'],
  ['web', '保留約騎紀錄'],
] as const)('shows the finish action and correct stopping instructions for %s', (device, hint) => {
  const html = renderToStaticMarkup(
    <FinishRideBar eventId="test" riderToken="test" device={device} onFinished={() => {}} />,
  );
  expect(html).toContain('完成約騎');
  expect(html).toContain(hint);
});
