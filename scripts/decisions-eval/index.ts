import { DecisionsClient } from '../../apps/server/src/ai/decisions.js';
import { formatEvalReport, loadEvalSamples, runDecisionsEval } from './eval.js';

async function main() {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  const samples = loadEvalSamples();

  if (!apiKey) {
    console.log('未設定 GEMINI_API_KEY，略過 Gemini Decision 1 線上實測呼叫（請提供環境變數 GEMINI_API_KEY 後再執行 npm run eval:decisions）。');
    const baselineOnly = await runDecisionsEval({ samples, decisions: null });
    console.log('');
    console.log(formatEvalReport(baselineOnly));
    return;
  }

  const decisions = new DecisionsClient({ apiKey });
  const report = await runDecisionsEval({ samples, decisions });
  console.log(formatEvalReport(report));
}

main().catch((err) => {
  console.error('eval:decisions 執行失敗:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
