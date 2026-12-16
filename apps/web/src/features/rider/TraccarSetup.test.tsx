import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TraccarSetup } from './TraccarSetup.js';

it.each([false, true])('車手與補給車共用三步驟，手動設定預設收合 (support=%s)', support => {
  const info = { trackerId: 'sample', serverUrl: 'https://example.invalid', setupUrl: 'org.traccar.client://config?id=sample' };
  const html = renderToStaticMarkup(<TraccarSetup info={info} support={support} onBack={() => {}} />);
  const [main, help] = html.split('<details');
  expect(main).toContain('← 返回');
  expect(main).toContain(`href="${info.setupUrl}"`);
  expect(main).toContain('一鍵設定 Traccar');
  expect(main).toContain('iPhone');
  expect(main).toContain('Android');
  expect(main?.match(/<li>/g)).toHaveLength(3);
  expect(main).not.toContain('裝置識別碼');
  expect(html).not.toMatch(/<details[^>]* open/);
  expect(help).toContain('設定不成功？看詳細說明');
  expect(help).toContain('複製伺服器網址');
  expect(help).toContain('複製裝置識別碼');
  expect(html).toContain(support ? '✓ 設定好了，回到補給車頁' : '✓ 設定好了，回到騎乘頁');
});
