import { readFileSync } from 'node:fs';
import { toSpokenText } from '../src/tutorial/pronunciation.js';

const rows = readFileSync(process.argv[2]!, 'utf8')
  .split('\n')
  .filter((l) => l.startsWith('| **S'));
if (rows.length !== 11) throw Error('Expected V4 v3 storyboard');
const jobs = rows.flatMap((row) => {
  const cells = row.replaceAll('**', '').split('|');
  return cells[4]!
    .trim()
    .split(/(?<=[。！？])/)
    .map((zh, j) => ({
      id: cells[1]!.trim() + '-' + j,
      zh,
      text: toSpokenText(
        zh
          .replace('3D', '三 D')
          .replace('TCX', 'T C X')
          .replace('FIT', 'F I T')
          .replace('QR code', 'Q R Code')
          .replace('V5', 'V 五')
          .replace('V6', 'V 六')
          .replace('V7', 'V 七')
          .replace(/[「」]/g, '')
          .replace(/[：；]/g, '，'),
      ),
    }));
});
console.log(JSON.stringify(jobs, null, 2));
