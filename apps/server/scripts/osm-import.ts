/**
 * 把 `osmium export -f geojsonseq --attributes=type,id` 的輸出（stdin）匯入本機 OSM 資料庫。
 * 由 scripts/osm-setup.sh 呼叫：
 *   osmium export … | npx tsx apps/server/scripts/osm-import.ts --out=data/osm/taiwan.sqlite.building --timestamp=<ISO> --source=<檔名>
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { importLines, OsmWriter } from '../src/mapdata/osmLocal/index.js';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const out = arg('out');
if (!out) {
  console.error('用法：--out=<資料庫路徑> [--timestamp=<ISO>] [--source=<檔名>] [--url=<來源網址>]');
  process.exit(2);
}
fs.rmSync(out, { force: true });
const writer = new OsmWriter(out);
const started = Date.now();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const { read, written } = await importLines(rl, (f) => writer.add(f), (r, w) => {
  console.error(`  匯入 ${r.toLocaleString()} 行 → ${w.toLocaleString()} 個物件（${Math.round((Date.now() - started) / 1000)} s）`);
});
const meta = writer.finish({
  dataTimestamp: arg('timestamp'),
  sourceFile: arg('source'),
  sourceUrl: arg('url'),
  importedAt: new Date().toISOString(),
});
const mb = (fs.statSync(out).size / 1024 / 1024).toFixed(0);
console.error(`完成：讀 ${read.toLocaleString()} 行、寫入 ${written.toLocaleString()} 個物件（點 ${meta.counts.n}、線／面 ${meta.counts.w}、relation ${meta.counts.r}），資料庫 ${mb} MB，耗時 ${Math.round((Date.now() - started) / 1000)} s`);
