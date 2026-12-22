import { readFileSync } from 'node:fs';
import { groupCuesIntoSentences } from '../src/tutorial/v31/narration.js';

// Subtitle display breaks stay identical so on-screen lines remain easy to read,
// while TTS synthesis runs on complete sentences (narration spec v2).
const breaks = [
  [1, 2, 4],
  [1, 2, 4, 5],
  [2, 3, 4],
  [2, 3],
  [1, 2, 3],
  [2, 3],
  [1, 2],
  [1, 2, 3],
  [1, 2, 4, 6, 7],
  [1, 3, 4],
  [2, 3],
  [1, 2, 3],
  [1, 2, 3],
  [1, 2, 3, 7],
  [1, 2, 3, 4],
  [1],
];

const rows = readFileSync(process.argv[2]!, 'utf8')
  .split('\n')
  .filter((l) => l.startsWith('| **S'));
if (rows.length !== 16) throw Error('Expected v3.1 storyboard (16 shots)');

const jobs = rows.flatMap((row, i) => {
  const cells = row.replaceAll('**', '').split('|');
  const shotId = cells[1]!.trim();
  const phrases = cells[4]!.trim().split(/(?<=[，！：；、？。])/).filter(Boolean);
  let start = 0;
  const rawCues = [...breaks[i]!, phrases.length].map((end) => {
    const zh = phrases.slice(start, end).join('');
    start = end;
    if (!zh) throw Error(shotId);
    return zh;
  });
  return groupCuesIntoSentences(shotId, rawCues);
});

console.log(JSON.stringify(jobs, null, 2));
