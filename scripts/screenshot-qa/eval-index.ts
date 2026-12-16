import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { formatShotEvalReport, loadShotLabels, runShotsEval } from './eval.js';
import { DEFAULT_THRESHOLD, PRIVACY_NOTICE } from './qa.js';

async function main() {
  console.log(PRIVACY_NOTICE);

  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    console.log('未設定 GEMINI_API_KEY，略過 Gemini Decision 1 截圖校正實測（請提供環境變數 GEMINI_API_KEY 後再執行 npm run eval:shots）。');
    return;
  }

  const entries = loadShotLabels();
  const decisions = new DecisionsClient({
    apiKey,
    timeoutMs: 45_000,
  });

  const report = await runShotsEval({
    entries,
    decisions,
    threshold: DEFAULT_THRESHOLD,
    delayMs: 2800,
    retryOnErrorDelayMs: 8000,
  });

  console.log('');
  console.log(formatShotEvalReport(report));
}

main().catch((err) => {
  console.error('eval:shots 執行失敗:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
