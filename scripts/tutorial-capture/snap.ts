/**
 * 截一張網頁畫面（檢查錄影構圖用）：
 *   node --import tsx scripts/tutorial-capture/snap.ts <url> <輸出.png> [--wait=8] [--phone] [--eval=<JS>]
 * --phone：390×844 @2x 手機尺寸；否則 1920×1080。--eval 在截圖前執行（例如點某個按鈕）。
 */
import { launchChrome, navigate, openPage, sleep } from './cdp.js';

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

async function main(): Promise<void> {
  const [url, out] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!url || !out) throw new Error('用法：snap.ts <url> <輸出.png> [--wait=8] [--phone] [--eval=<JS>]');
  const phone = process.argv.includes('--phone');
  const port = Number(arg('cdp-port') ?? 9333);
  const chrome = await launchChrome({ port, width: phone ? 390 : 1920, height: phone ? 844 : 1080 });
  try {
    const page = await openPage(port, phone ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1920, height: 1080 });
    await navigate(page, url);
    await sleep(Number(arg('wait') ?? 8) * 1000);
    const js = arg('eval');
    if (js) {
      console.log(await page.evaluate(js));
      await sleep(Number(arg('after') ?? 2) * 1000);
    }
    await page.screenshot(out);
    console.log(`[snap] ${out}`);
    page.close();
  } finally {
    await chrome.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
