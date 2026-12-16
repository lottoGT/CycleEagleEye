/**
 * V1 劇本 v2（2026-12-05，Obsidian `README教學/分鏡/V1-這是什麼.md`）的旁白，依句拆開。
 * 只給 V1 雛形與 BreezyVoice 試配用；V1 成片開卡時再搬進 `scripts/v1.ts`。
 *
 * BreezyVoice 的注音修正：在字後面接 `[:注音+聲調數字]`（例：`彈[:ㄉㄢ4]`，見 BreezyVoice README）。
 * 英文名詞若中文唸法比較通順就換成中文字再標注音，否則保留英文。
 */
import { BRAND_PRONUNCIATION } from '../pronunciation.js';
import type { SubtitleLine } from '../types.js';

export interface NarrationShotV2 {
  id: string;
  lines: SubtitleLine[];
}

export const V1_V2_NARRATION: readonly NarrationShotV2[] = [
  {
    id: 'S01',
    lines: [
      { zh: '這支一分半的影片，會讓你知道：', en: "In 90 seconds, you'll see" },
      { zh: '沒出門的家人朋友，也能一起參加約騎！', en: 'how friends who stay home can join the ride too!' },
    ],
  },
  {
    id: 'S02',
    lines: [
      { zh: '車友出門騎車，', en: 'Riders head out,' },
      { zh: '在家、在上班的親友只能一直傳訊息問：', en: 'and family at home or work keep texting:' },
      { zh: '你們騎到哪裡了？', en: '"Where are you now?"' },
    ],
  },
  {
    id: 'S03',
    lines: [
      { zh: '現在，只要打開一個連結，', en: 'Now, just open one link' },
      { zh: '就能像看轉播一樣，看到大家騎到哪裡！', en: 'and watch the ride like a live broadcast!' },
    ],
  },
  {
    id: 'S04',
    lines: [
      { zh: '每個彩色光點是一位車友，', en: 'Each dot is a rider,' },
      { zh: '旁邊自動排名次、分集團，', en: 'with live rankings and groups,' },
      { zh: '還有坡度圖和沿路的即時攝影機。', en: 'an elevation chart, and roadside cameras.' },
    ],
  },
  {
    id: 'S05',
    lines: [{ zh: '親友可以在聊天室留言，幫車友加油打氣！', en: 'Friends can leave messages in the chat to cheer the riders on!' }],
  },
  {
    id: 'S05b',
    lines: [
      { zh: '車友的手機、Karoo 和 Garmin 都收得到。', en: 'Riders see it on phones, Karoo and Garmin.' },
      { zh: '車友回話時，他的話會變成彈幕飛過觀戰畫面！', en: 'When a rider replies, it flies across the screen as a bullet comment!' },
    ],
  },
  {
    id: 'S06',
    lines: [
      { zh: '主辦人在自己電腦打開程式開團，', en: 'The host runs the app on their computer,' },
      { zh: '車友用手機或車錶加入，', en: 'riders join by phone or bike computer,' },
      { zh: '親友點連結就能看。', en: 'and friends just tap a link.' },
    ],
  },
  {
    id: 'S07',
    lines: [
      { zh: '放心！活動時間一到就自動停止定位，', en: 'Relax—tracking stops when the ride ends,' },
      { zh: '也不會把你家位置公開。', en: 'and your home area stays hidden.' },
    ],
  },
  {
    id: 'S08',
    lines: [
      { zh: '想自己開團，接著看 V2；', en: 'Want to host? Watch V2 next.' },
      { zh: '要參加約騎，直接跳到 V5！', en: 'Joining a ride? Jump to V5!' },
    ],
  },
];

/**
 * 唸法測試句：劇本旁白沒有「Connect IQ」，另外合成一句確認唸法（S05b 畫面標籤的文字）。
 */
export const PRONUNCIATION_TEST_LINES: readonly { id: string; zh: string }[] = [
  { id: 'test-connectiq', zh: 'Garmin 車錶從 Connect IQ 商店下載追蹤程式，Karoo 從邀請連結下載專屬 App。' },
];

/** 比較音檔用的三句（BreezyVoice 與 macOS 美佳各唸一次）：一般句、品牌名、破音字 */
export const COMPARE_LINES: readonly { shot: string; line: number }[] = [
  { shot: 'S01', line: 1 },
  { shot: 'S05b', line: 0 },
  { shot: 'S05b', line: 1 },
];

export interface BreezyRule {
  /** 原文（英文整字比對，前後不能接英數字） */
  match: string;
  /** 送進 BreezyVoice 的寫法（可含 `[:注音]`） */
  say: string;
  note: string;
}

/** BreezyVoice 讀音修正表（只用在 BreezyVoice；macOS 美佳仍用 `pronunciation.ts`） */
export const BREEZY_RULES: readonly BreezyRule[] = [
  BRAND_PRONUNCIATION,
  { match: '彈幕', say: '彈[:ㄉㄢ4]幕', note: '「彈」是破音字，彈幕唸 ㄉㄢˋ，不是彈琴的 ㄊㄢˊ' },
  { match: 'Karoo', say: '卡[:ㄎㄚ3]魯[:ㄌㄨ3]', note: '台灣車友唸「卡魯」；「卡」另有 ㄑㄧㄚˇ，標注音固定' },
  { match: 'Garmin', say: '嘎[:ㄍㄚ1]民[:ㄇㄧㄣ2]', note: '台灣車友唸「嘎民」' },
  { match: 'Connect IQ', say: 'Connect I Q', note: '保留英文，IQ 拆成字母逐個唸' },
  { match: 'App', say: 'APP', note: '大寫讓模型逐字母唸 A P P' },
  { match: 'V2', say: 'V 二', note: '影片編號；這台 BreezyVoice 沒裝 WeTextProcessing，數字不會自動轉中文，直接寫國字' },
  { match: 'V5', say: 'V 五', note: '同上' },
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把字幕文字轉成 BreezyVoice 唸稿；長的詞先換 */
export function toBreezyText(text: string, rules: readonly BreezyRule[] = BREEZY_RULES): string {
  const sorted = [...rules].sort((a, b) => b.match.length - a.match.length);
  let out = text;
  for (const rule of sorted) {
    const ascii = /^[A-Za-z0-9 ]+$/.test(rule.match);
    const re = ascii
      ? new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(rule.match)}(?![A-Za-z0-9])`, 'g')
      : new RegExp(escapeRegExp(rule.match), 'g');
    out = out.replace(re, rule.say);
  }
  return out;
}

export interface BreezyJobLine {
  /** 檔名用的代號，例如 `S05b-1` */
  id: string;
  shot: string;
  /** 句子在鏡頭內的序號（0 起） */
  index: number;
  zh: string;
  /** 送進 BreezyVoice 的唸稿 */
  text: string;
}

/** 全片旁白＋唸法測試句的合成工作清單 */
export function breezyJobLines(): BreezyJobLine[] {
  const out: BreezyJobLine[] = [];
  for (const shot of V1_V2_NARRATION) {
    shot.lines.forEach((line, index) => {
      out.push({ id: `${shot.id}-${index + 1}`, shot: shot.id, index, zh: line.zh, text: toBreezyText(line.zh) });
    });
  }
  for (const t of PRONUNCIATION_TEST_LINES) {
    out.push({ id: t.id, shot: 'test', index: 0, zh: t.zh, text: toBreezyText(t.zh) });
  }
  return out;
}

export function findNarrationLine(shot: string, line: number): SubtitleLine {
  const s = V1_V2_NARRATION.find((x) => x.id === shot);
  const l = s?.lines[line];
  if (!l) throw new Error(`劇本沒有 ${shot} 第 ${line + 1} 句`);
  return l;
}
