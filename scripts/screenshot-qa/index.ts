import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { collectImageFiles } from './image.js';
import {
  DEFAULT_THRESHOLD,
  PRIVACY_NOTICE,
  formatQaTable,
  parseQaArgs,
  runScreenshotQa,
} from './qa.js';

async function main() {
  const parsed = parseQaArgs(process.argv.slice(2));

  if (parsed.json) {
    console.error(PRIVACY_NOTICE);
  } else {
    console.log(PRIVACY_NOTICE);
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    const msg = '未設定 GEMINI_API_KEY，略過截圖自動驗收（請提供環境變數 GEMINI_API_KEY 後再執行）。';
    if (parsed.json) {
      console.log(
        JSON.stringify(
          {
            skipped: true,
            reason: msg,
            preset: parsed.preset,
            threshold: parsed.threshold ?? DEFAULT_THRESHOLD,
            total: 0,
            passedCount: 0,
            failedCount: 0,
            anyFailed: false,
            shots: [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(msg);
    }
    return;
  }

  const files = collectImageFiles(parsed.inputs);
  if (files.length === 0) {
    const msg = '指定的路徑中找不到 PNG 或 JPG 截圖。';
    if (parsed.json) {
      console.log(
        JSON.stringify(
          {
            skipped: true,
            reason: msg,
            preset: parsed.preset,
            threshold: parsed.threshold,
            total: 0,
            passedCount: 0,
            failedCount: 0,
            anyFailed: false,
            shots: [],
          },
          null,
          2,
        ),
      );
    } else {
      console.log(msg);
    }
    return;
  }

  const decisions = new DecisionsClient({
    apiKey,
    timeoutMs: 45_000,
  });

  const report = await runScreenshotQa({
    files,
    preset: parsed.preset,
    threshold: parsed.threshold,
    resolution: parsed.resolution,
    delayMs: files.length > 5 ? 1500 : 0,
    retryOnErrorDelayMs: 5000,
    decisions,
  });

  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('');
    console.log(formatQaTable(report));
  }

  if (report.anyFailed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('qa:shots 執行失敗:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
