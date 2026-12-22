export const baseLengths = [11, 14, 13, 10, 10, 9, 9, 12, 12, 10, 11, 9, 10, 12, 14, 5];
// V1 v3.2 lengths expanded to fit uncompressed narration spec v2 (1.00x warm soft-ref, no speedup).
export const lengths = [15.5, 18, 15, 13.5, 13.5, 13.5, 12, 15.5, 17.5, 13.5, 13.5, 12.5, 12, 16.5, 15.5, 5];
export const shots = lengths.map((seconds, i) => ({
  id: 'S' + String(i + 1).padStart(2, '0'),
  seconds,
  baseSeconds: baseLengths[i]!,
  start: lengths.slice(0, i).reduce((a, b) => a + b, 0),
}));
export const total = lengths.reduce((a, b) => a + b, 0);
export const english = [
  [
    'Meet CycleEagleEye!',
    'Hosts run it on a Mac at home,',
    'turn on a public link and share it in the group chat.',
    'Everyone can join the ride with minimal setup.',
  ],
  [
    'Two groups share their location.',
    'Riders can use Traccar on a phone',
    'or the app for a Karoo or Garmin bike computer.',
    'Support drivers use Traccar on their phones too.',
    'Friends just tap the watch link.',
  ],
  [
    'Riders can set their privacy options when they join.',
    'Draw a hidden circle around your home.',
    'The first and last 300 m are hidden by default',
    'to keep your home private.',
  ],
  [
    'Open the watch room for a live broadcast.',
    'Each moving dot on the map',
    'is a rider. The camera follows the group.',
  ],
  [
    'Want a closer look?',
    'Pinch to zoom in or tap the plus sign.',
    'As the dots spread out,',
    'you can read live speed and power above each rider.',
  ],
  [
    'Tap the zoom button on the elevation profile',
    'to switch from the full route to a 10 km stretch.',
    'Now you can see the climb in detail.',
  ],
  [
    'Want to watch a friend climb?',
    'Tap their dot on the elevation profile.',
    'The camera flies over and follows them.',
  ],
  [
    'Turn on CCTV in Layers at the top right.',
    'When a rider passes a roadside camera,',
    'tap its icon on the map',
    'to see the live street view.',
  ],
  [
    'Switch to Chat below',
    'to cheer everyone on!',
    'Orange for hosts, blue for support vans,',
    'green for riders and gray for friends.',
    'The colors tell you who’s speaking.',
    'Rider replies fly across the map!',
  ],
  [
    'Tap Alerts',
    'to check for construction, closures or bike bans.',
    'Tap “Show on map”',
    'to fly straight to that spot.',
  ],
  [
    'Tap Traffic and turn on the map layer.',
    'The route changes color with live traffic data.',
    'Simulated cars show where traffic slows down.',
  ],
  [
    'Collapse the panel and tap Show All',
    'to see the support van.',
    'Each van has a name badge',
    'so it’s easy to find your crew.',
  ],
  [
    'What can riders see?',
    'On a Karoo 3,',
    'the native map shows',
    'teammates and support vans at the same time.',
  ],
  [
    'Karoo also has a custom dashboard.',
    'It fits in the top quarter of the map page.',
    'See a color-coded 90-second power graph,',
    'speed, wind, heart rate and grade',
    'while keeping the map in view.',
  ],
  [
    'One more surprise after the ride!',
    'Make a video of your group’s ride.',
    'Choose an illustrated style',
    'or a 3D map with real terrain.',
    'Share the vertical video with friends.',
  ],
  ['Free and open source.', 'Watch the next video to start your own ride!'],
];

export type Cue = { text: string; startMs: number; endMs: number; timestampMs: null; confidence: null };
export type Subtitles = Record<string, { zh: Cue[]; en: Cue[] }>;
export function timeCues(words: string[], durations: number[], seconds: number) {
  if (words.length !== durations.length || !durations.length || durations.some((n) => !(n > 0)))
    throw Error('Invalid narration');
  const duration = durations.reduce((a, b) => a + b, 0);
  const pace = Math.max(1, duration / (seconds - 0.38));
  const gap = (seconds - duration / pace) / (words.length + 1);
  let at = 0;
  const cues = words.map((text, i) => {
    const startMs = Math.round(at * 1000);
    at += durations[i]! / pace + gap;
    return {
      text,
      startMs,
      endMs: Math.round((i === words.length - 1 ? seconds : at) * 1000),
      timestampMs: null,
      confidence: null,
    };
  });
  return { cues, pace, gap };
}

// Limit long TTS hesitations, retaining 120ms on either side of a silent run.
// Only cut within the quiet region, never on a voiced sample.
export function shortenPauses(samples: Int16Array, sampleRate: number) {
  const margin = Math.round(sampleRate * 0.12);
  const result = new Int16Array(samples.length);
  let start = 0,
    written = 0;
  for (let i = 0; i <= samples.length; i++) {
    if (i < samples.length && Math.abs(samples[i]!) < 150) continue;
    if (i - start > margin * 2) {
      result.set(samples.subarray(start, start + margin), written);
      written += margin;
      start = i - margin;
    }
    const end = Math.min(i + 1, samples.length);
    result.set(samples.subarray(start, end), written);
    written += end - start;
    start = end;
  }
  return result.slice(0, written);
}
