import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWav, encodeWav, concatWithGaps, durationSec } from '../src/tutorial/wav.js';
import { alignSentence, timeShot } from '../src/tutorial/common/narration.js';
import { lengths, english } from '../src/tutorial/v4/plan.js';

const dir = process.argv[2]!;
const jobs: { id: string; zh: string }[] = JSON.parse(readFileSync(join(dir, 'jobs.json'), 'utf8'));
if (jobs.length !== english.length) throw Error('Missing lines');
const count = Number(process.argv[3] ?? lengths.length);
const result = lengths.slice(0, count).map((n, i) => {
  const id = 'S' + String(i + 1).padStart(2, '0');
  const lines = jobs.flatMap((j, k) =>
    j.id.startsWith(id + '-')
      ? [alignSentence(parseWav(readFileSync(join(dir, 'voice', j.id + '.wav'))), j.zh, english[k]!)]
      : [],
  );
  const timed = timeShot(id, n, lines);
  console.log(
    id,
    timed.shot.seconds,
    timed.shot.cues.map((c) => c.startMs),
  );
  return timed;
});
writeFileSync(
  join(dir, 'captions.json'),
  JSON.stringify(
    result.map((r) => r.shot),
    null,
    2,
  ),
);
if (count < lengths.length) process.exit(0);
const { audio } = concatWithGaps(
  result.map((r) => r.audio),
  0,
);
const wav = join(dir, 'narration.wav');
writeFileSync(wav, encodeWav(audio));
const filter = [
  '[0:a]highpass=f=70,acompressor=threshold=-20dB:ratio=2:attack=12:release=150,loudnorm=I=-16:TP=-2,aresample=48000,pan=stereo|c0=c0|c1=c0[v]',
  '[1:a]aresample=48000,volume=0.105,afade=t=in:d=1,afade=t=out:st=' + (durationSec(audio) - 3) + ':d=3[m]',
  '[v][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.93:level=0:latency=1',
];
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-i',
  wav,
  '-stream_loop',
  '-1',
  '-i',
  'apps/video/public/local-assets/tutorial/music/kevin-macleod-limit-70.ogg',
  '-filter_complex',
  filter.join(';'),
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  join(dir, 'mix.m4a'),
]);
