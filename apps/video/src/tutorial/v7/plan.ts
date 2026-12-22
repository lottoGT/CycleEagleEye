import {
  groupCuesIntoSentences,
  toV31SpokenText,
  type SentenceJob,
} from '../v31/narration.js';
import type { Cue, Subtitles } from '../v31/plan.js';

export type { Cue, Subtitles };

/** Storyboard v3 baseline lengths (total 132s). */
export const baseLengths = [10, 16, 14, 14, 18, 12, 20, 14, 14] as const;

/**
 * Actual V7 shot lengths in 0.5-second increments (narration spec v2: never speed up voice;
 * measured via `v7-audio.ts --preset soft-ref-natural --measure`, total 145.5s).
 */
export const lengths = [11.5, 16, 16, 14, 18.5, 15.5, 20, 18, 16];

export interface V7ShotMeta {
  id: string;
  seconds: number;
  baseSeconds: number;
  start: number;
}

export const shots: V7ShotMeta[] = lengths.map((seconds, i) => ({
  id: 'S' + String(i + 1).padStart(2, '0'),
  seconds,
  baseSeconds: baseLengths[i]!,
  start: lengths.slice(0, i).reduce((a, b) => a + b, 0),
}));

export const total = lengths.reduce((a, b) => a + b, 0);

/**
 * Subtitle cue splits for each shot. Joining each shot's cues reproduces the exact
 * Chinese narration from `V7-完騎紀念影片.md` (v3) while keeping each on-screen line compact.
 */
export const rawCueGroups: readonly (readonly string[])[] = [
  [
    '騎完車最棒的紀念，',
    '就是把整趟約騎變成短片！',
    'CycleEagleEye 內建「3D 地圖版」',
    '和「手繪版」兩種直式紀念影片！',
  ],
  [
    '3D 地圖版會帶你沿著山路和軌跡飛過一遍，',
    '公版跟領騎人、個人版跟自己；',
    '手繪版是可愛的動畫風格，',
    '還能把手邊拍的照片穿插進去！',
  ],
  [
    'Mac 安裝包已經內建影片套件，',
    '裝好就能做！',
    '在設定頁還能按「選擇資料夾」',
    '把影片存到外接硬碟，',
    '常騎長途也可以順手下載離線地圖資料包。',
  ],
  [
    '開騎之後到活動結束，',
    '車友和主辦人都能上傳沿途拍的照片，',
    '系統會自動標上拍照地點，',
    '等等就能放進紀念影片裡！',
  ],
  [
    '活動結束後，主辦人在活動頁或回顧頁點一下，',
    '就能產生「手繪版公版」和「3D 地圖版公版」，',
    '也能幫個別車手做個人版。',
    '錄製時可以先離開頁面，',
    '跑完再回來下載！',
  ],
  [
    '如果沒下載離線地圖、剛好遇到公用地圖站忙碌，',
    '畫面會顯示「等待地圖資料」，',
    '系統會自己在背景重試，',
    '資料齊了就自動接續出片，不用一直重按！',
  ],
  [
    '公版跑完後，車友和親友都能到回顧頁直接下載！',
    '有上傳照片的車友，還能按「產生我的照片版」，',
    '把自己的照片穿插進去，',
    '不用重算 3D 超快就好，',
    '一鍵就能存進相簿發限動！',
  ],
  [
    '產好的影片會依活動日期和名稱自動分類放好，',
    '而且不含 Google 3D 圖磚可以安心分享。',
    '提醒一下，影片引擎 Remotion ',
    '個人和三人以下公司免費，',
    '大公司請看官方授權喔！',
  ],
  [
    '以上就是 CycleEagleEye 全部七支教學影片！',
    '專案完全免費開源，',
    '歡迎到 GitHub 下載開團或一起改造，',
    '祝大家每次約騎都平安開心！',
  ],
];

export const english: readonly (readonly string[])[] = [
  [
    'The best souvenir after a ride:',
    'turn the whole group ride into a short video!',
    'CycleEagleEye builds vertical 3D Map',
    'and Illustrated recap videos right in the app!',
  ],
  [
    '3D Map flies along the mountain roads and track,',
    'following the leader or yourself.',
    'Illustrated style tells the ride in animation',
    'and weaves in your own ride photos!',
  ],
  [
    'The Mac installer bundles the video pack,',
    'ready right out of the box!',
    'In Settings, click Choose Folder',
    'to save videos onto an external drive,',
    'and download offline Taiwan map data for long rides.',
  ],
  [
    'From ride start until the event ends,',
    'riders and hosts can upload ride photos.',
    'They’re pinned on the route automatically',
    'so they appear right in the recap video!',
  ],
  [
    'After the ride, hosts click from the event or recap page',
    'to render Illustrated and 3D Map group editions,',
    'or even individual cuts for any rider.',
    'You can leave the page while it renders,',
    'then come back to download when it’s done!',
  ],
  [
    'Without offline maps, if public map servers are busy,',
    'it shows “Waiting for map data”',
    'and retries automatically in the background',
    'until data is ready—no need to keep clicking!',
  ],
  [
    'Once ready, riders and friends can download the group video!',
    'Riders with photos can tap “Make My Photo Edition”',
    'to weave their own snapshots in—',
    'fast with no 3D re-render—',
    'and save straight to their camera roll to share!',
  ],
  [
    'Videos are sorted automatically by date and ride name,',
    'free of Google 3D tiles so you can share worry-free.',
    'Note: the video engine Remotion',
    'is free for individuals and teams up to 3;',
    'larger companies see remotion.dev/license.',
  ],
  [
    'That’s all seven CycleEagleEye tutorials!',
    'It’s completely free and open source—',
    'host your next ride or fork it on GitHub.',
    'Wishing everyone safe and happy group rides!',
  ],
];

/**
 * V7 pronunciation adjustments on top of narration spec v2 (`toV31SpokenText`).
 * Forces Taiwanese Mandarin `ㄔㄨㄥˊ` for 重試 / 重按 / 重算 and natural English spacing.
 */
export function toV7SpokenText(zh: string): string {
  return toV31SpokenText(
    zh
      .replaceAll('重試', '重[:ㄔㄨㄥ2]試')
      .replaceAll('重按', '重[:ㄔㄨㄥ2]按')
      .replaceAll('重算', '重[:ㄔㄨㄥ2]算')
      .replaceAll('GitHub', 'Git Hub'),
  );
}

/**
 * Build whole-sentence BreezyVoice jobs for V7 from the storyboard markdown (verifying
 * exact narration parity) or directly from `rawCueGroups`.
 */
export function buildV7SentenceJobs(storyboardMarkdown?: string): SentenceJob[] {
  if (storyboardMarkdown !== undefined) {
    const rows = storyboardMarkdown
      .split('\n')
      .filter((l) => l.startsWith('| **S'));
    if (rows.length !== rawCueGroups.length) {
      throw new Error(`Expected ${rawCueGroups.length} shots in V7 storyboard, got ${rows.length}`);
    }
    rows.forEach((row, i) => {
      const cells = row.replaceAll('**', '').split('|');
      const shotId = cells[1]!.trim();
      const expectedNarration = cells[4]!.trim();
      const joined = rawCueGroups[i]!.join('').replace(/\s+/g, ' ').trim();
      if (joined !== expectedNarration) {
        throw new Error(
          `V7 narration mismatch in ${shotId}:\n  plan: ${joined}\n  book: ${expectedNarration}`,
        );
      }
    });
  }

  return rawCueGroups.flatMap((cues, i) => {
    const shotId = 'S' + String(i + 1).padStart(2, '0');
    const grouped = groupCuesIntoSentences(shotId, [...cues]);
    return grouped.map((job) => ({
      ...job,
      text: toV7SpokenText(job.zh).replace(/；$/, '。'),
      cues: job.cues.map((c) => ({
        ...c,
        spoken: toV7SpokenText(c.rawZh),
      })),
    }));
  });
}
