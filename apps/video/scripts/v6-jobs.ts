import { readFileSync } from 'node:fs';
import { groupCuesIntoSentences } from '../src/tutorial/v31/narration.js';
import { captionText, english, lengths } from '../src/tutorial/v6/plan.js';

const rows = readFileSync(process.argv[2]!, 'utf8')
  .split('\n')
  .filter((l) => l.startsWith('| **S'));
if (rows.length !== lengths.length) throw Error('Expected V6 v3 storyboard');
const jobs = rows.flatMap((row) => {
  const cells = row.replaceAll('**', '').split('|');
  const zh = captionText(cells[4]!.trim());
  return groupCuesIntoSentences(cells[1]!.trim(), zh.split(/(?<=[。！？，：；])/)).map((job) => ({
    ...job,
    text: job.text
      .replace(/[⚙🚐] */gu, '')
      .replace('QR code', 'Q R Code')
      .replace('V7', 'V 七')
      .replace(/[「」]/g, '')
      .replace(/[：；]/g, '，'),
  }));
});
if (jobs.length !== english.length || jobs.some((j, i) => j.cues.length !== english[i]!.length))
  throw Error('Translation mismatch');
console.log(JSON.stringify(jobs, null, 2));
