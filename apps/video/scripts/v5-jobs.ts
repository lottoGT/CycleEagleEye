import { readFileSync } from 'node:fs';
import { groupCuesIntoSentences } from '../src/tutorial/v31/narration.js';
import { v6Narration, english, lengths, splitV5Phrases, toV5SpokenText } from '../src/tutorial/v5/plan.js';

const rows = readFileSync(process.argv[2]!, 'utf8')
  .split('\n')
  .filter((l) => l.startsWith('| **S'));
if (rows.length !== lengths.length) throw Error(`Expected ${lengths.length} V5 v3 storyboard rows, got ${rows.length}`);

const jobs = rows.flatMap((row) => {
  const cells = row.replaceAll('**', '').split('|');
  const shotId = cells[1]!.trim();
  const zh = v6Narration(shotId, cells[4]!.trim());
  return groupCuesIntoSentences(shotId, splitV5Phrases(zh)).map((job) => ({
    ...job,
    text: toV5SpokenText(job.text),
  }));
});

if (jobs.length !== english.length || jobs.some((j, i) => j.cues.length !== english[i]!.length)) {
  throw Error(
    `Translation mismatch: jobs=${jobs.length} expected=${english.length}, cues=${JSON.stringify(
      jobs.map((j) => j.cues.length),
    )}`,
  );
}
console.log(JSON.stringify(jobs, null, 2));
