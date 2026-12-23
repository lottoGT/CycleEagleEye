import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeWav, parseWav, type PcmAudio } from '../src/tutorial/wav.js';
import { phrases, type Line } from '../src/tutorial/v4/timing.js';
import { toSpokenText, V4_BREEZY_RULES } from '../src/tutorial/pronunciation.js';

// Edit decision list for the approved v3 PCM takes and the local audition
// files. A new synthesis needs new cut points, even for identical text.
export function retake(dir: string, id: string, original: PcmAudio): Line | undefined {
  const cut = (from: number, to?: number) => ({
    ...original,
    samples: original.samples.slice(Math.round(from * original.sampleRate),
      to === undefined ? undefined : Math.round(to * original.sampleRate)),
  });
  const load = (folder: string, name: string, gain = 1) => {
    const clip = parseWav(readFileSync(join(dir, folder, name + '.wav')));
    clip.samples = clip.samples.map((s) => Math.max(-32768, Math.min(32767, Math.round(s * gain))));
    return clip;
  };
  const part = (name: string, gain?: number) => load('parts', name, gain);
  const brand = (name: string) => load('brand', name);
  const tested = (word: string, gain = 1) => load('試聽',
    word + '_' + toSpokenText(word, V4_BREEZY_RULES) + (word === 'Strava' ? '_後段' : '_等距'), gain);
  const together = (...clips: [PcmAudio, number?][]) =>
    phrases(clips.map(([audio, gap]) => ['', '', audio, gap ?? 45])).audio;
  let line: Line;
  switch (id) {
    case 'S01-1':
      line = phrases([
        ['只要三步', 'Just three steps', cut(0, 2.22)],
        ['準備路線', 'Set a route,', cut(2.22, 3.66), 300],
        ['建立活動', 'create the event,', cut(3.66, 4.60), 300],
        ['把連結傳出去！', 'and share the links!', cut(4.60)],
      ]);
      break;
    case 'S03-1': {
      const upload = together([part('upload'), 160], [tested('GPX'), 300], [tested('TCX'), 170],
        [part('or', 0.36), 90], [tested('FIT')], [part('file')]);
      line = phrases([
        ['點「路線」', 'Click Routes.', load('intro', 'click')],
        ['可以自己在地圖上畫', 'Draw on the map,', cut(0.98, 3.10)],
        ['也可以上傳 GPX、TCX 或 FIT 檔', 'upload a GPX, TCX or FIT file,', upload, 500],
        ['也能從 Strava 匯入。', 'or import from Strava.', together([brand('from')], [tested('Strava', 0.68)], [brand('in')])],
      ]);
      break;
    }
    case 'S04-0':
      line = phrases([
        ['按「新增路線」', 'Click New Route.', cut(0, 1.81)],
        ['點起點，和經過的地方', 'Mark the start and stops on the map.',
          together([cut(1.81, 2.50), 400], [cut(2.50, 3.91)])],
        ['程式會自動沿公路車能騎的路畫好線', 'The route follows bike-friendly roads.', cut(3.91, 8.02)],
        ['順便算距離和總爬升。', 'Check the distance and elevation gain.', part('climb'), 600],
        ['按儲存就行！', 'Then click Save!', part('save')],
      ]);
      break;
    case 'S05-0': {
      const strava = tested('Strava', 0.68);
      // The take adds a vowel at 2.76 s after 在. Cut in the preceding rest.
      const routes = brand('routes');
      routes.samples = routes.samples.slice(0, Math.round(2.40 * routes.sampleRate));
      line = phrases([
        ['路線本來就在 Strava 的話', 'Already have routes on Strava?',
          together([routes], [strava], [brand('if')])],
        ['有訂閱 Strava 就能連結帳號一鍵匯入', 'Subscribers can connect and import in one click.',
          together([brand('sub')], [strava, 180], [brand('connect')]), 600],
        ['只會讀取', 'Access is read-only.', cut(8.21, 9.41)],
        ['不會動到你的資料。', 'Your data stays unchanged.', cut(9.41)],
      ]);
      break;
    }
    default: return;
  }
  writeFileSync(join(dir, '試聽', id + '_成片.wav'), encodeWav(line.audio));
  return line;
}
