/** 由 plan.ts 產生 BreezyVoice 的 jobs.json。用法：node --import tsx apps/video/scripts/v3-jobs.ts > <D>/jobs.json */
import { SHOTS } from '../src/tutorial/v3/plan.js';
import { speak, splitAtStrava } from '../src/tutorial/v3/speech.js';

const jobs = SHOTS.flatMap((shot) =>
  shot.sentences.flatMap((sentence, i) => {
    const pieces = splitAtStrava(speak(sentence.cues.map(([zh]) => zh).join('')));
    return pieces.flatMap((piece, p) => ('text' in piece ? [{ id: `${shot.id}-s${i}-p${p}`, text: piece.text }] : []));
  }),
);
console.log(JSON.stringify(jobs, null, 2));
