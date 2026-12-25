/** 產生待補清單。用法：node --import tsx apps/video/scripts/v3-todo.ts <D> */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Shot } from '../src/tutorial/common/narration.js';
import { GOOGLE_MAX_SEC, SLOTS } from '../src/tutorial/v3/plan.js';

const dir = resolve(process.argv[2]!);
const shots: Shot[] = JSON.parse(readFileSync(join(dir, 'captions.json'), 'utf8'));
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

const rows = SLOTS.map((slot) => {
  const i = shots.findIndex((s) => s.id === slot.shot);
  const shot = shots[i]!;
  const start = shots.slice(0, i).reduce((n, s) => n + s.seconds, 0);
  const video = slot.slotId === 'v3-s07-with';
  const file = `${slot.slotId}.${video ? 'mp4' : 'png'}`;
  const size = `${slot.width * 2}×${slot.height * 2}${video ? `，取 ${GOOGLE_MAX_SEC} 秒` : ''}`;
  return `| \`${slot.slotId}\` | ${slot.shot} | ${clock(start)}，長 ${shot.seconds.toFixed(1)} 秒 | \`${file}\`，${size} | ${slot.need} | ${slot.provider} | ${slot.redact} |`;
});

writeFileSync(
  join(dir, '待補清單.md'),
  `# V3 待補清單

目前這 ${SLOTS.length} 格都是標了「示意畫面」的圖。把檔案放進 \`apps/video/public/local-assets/tutorial/v3/slots/\`，再跑 \`sh apps/video/scripts/v3-replace.sh <D> <鏡號>\` 就換上。指令與 \`<slotId>.json\` 格式見 \`apps/video/src/tutorial/v3/README.md\`。

尺寸是建議值（畫面格的兩倍像素）；比例不同會置中留邊，不會拉伸。

| slotId | 鏡 | 在成片的位置 | 檔案與尺寸 | 要什麼畫面 | 誰提供 | 要遮什麼 |
|---|---|---|---|---|---|---|
${rows.join('\n')}

- 申請網站截圖（使用者提供）一定要附 \`<slotId>.json\` 寫 \`masks\`；先自己塗掉再給也可以，那就寫 \`"masks": []\`。紅框位置是照示意圖排的，換真截圖要在 json 的 \`focus\` 重標，順序與示意圖相同。
- 比較鏡頭的「有申請」半邊由總管帶金鑰錄：\`scripts/tutorial-capture/v3.ts … compare --side with\`，腳本會自己放進上面的資料夾。
`,
);
console.log('寫出', join(dir, '待補清單.md'));
