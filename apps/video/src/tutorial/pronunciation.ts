/**
 * 旁白讀音修正表：字幕照原文顯示，送進 TTS 前才換成比較好唸的寫法。
 * macOS 的台灣華語聲音碰到英文品牌名、縮寫常常唸錯或拼字母拼得很怪，這裡集中修正。
 * 試聽後覺得哪個字唸得不好，就在這裡加一列。
 */

export interface PronunciationRule {
  /** 原文（區分大小寫，整個英文單字比對） */
  match: string;
  /** 唸法 */
  say: string;
  note?: string;
}

export const BRAND_PRONUNCIATION = { match: 'CycleEagleEye', say: 'Cycle Eagle Eye', note: '以三個英文單字發音' };

export const PRONUNCIATION_RULES: readonly PronunciationRule[] = [
  BRAND_PRONUNCIATION,
  { match: 'Karoo', say: '卡魯', note: 'Hammerhead Karoo 車錶' },
  { match: 'Garmin', say: '嘎民', note: '台灣車友的唸法' },
  { match: 'Connect IQ', say: 'Connect I Q' },
  { match: 'CCTV', say: 'C C T V', note: '逐字母唸' },
  { match: 'Strava', say: '斯垂瓦' },
  { match: 'GPX', say: 'G P X', note: '逐字母唸' },
  { match: 'API', say: 'A P I', note: '逐字母唸' },
  { match: 'App', say: 'APP' },
  { match: 'Mac', say: '麥克' },
  { match: 'Tailscale', say: 'Tail scale' },
  { match: 'Cesium', say: '塞西姆' },
  { match: 'TDX', say: 'T D X', note: '逐字母唸' },
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 依讀音修正表把字幕文字換成 TTS 唸稿；長的詞先換，避免被短的詞吃掉 */
export function toSpokenText(text: string, rules: readonly PronunciationRule[] = PRONUNCIATION_RULES): string {
  const sorted = [...rules].sort((a, b) => b.match.length - a.match.length);
  let out = text;
  for (const rule of sorted) {
    // 前後不能接英數字，避免 Mac 換掉 MacBook、App 換掉 Apple
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(rule.match)}(?![A-Za-z0-9])`, 'g');
    out = out.replace(re, rule.say);
  }
  return out;
}

// Opt-in: these takes were checked with BreezyVoice. Preserve the macOS
// voice table and previously recorded lessons.
export const V4_BREEZY_RULES: readonly PronunciationRule[] = [
  ...PRONUNCIATION_RULES.filter((rule) => !['GPX', 'Strava'].includes(rule.match)),
  { match: 'GPX', say: 'G P X' },
  { match: 'TCX', say: 'T C X' },
  { match: 'FIT', say: 'F-I-T' },
  { match: 'Strava', say: 'Strava', note: '英文原字單獨合成，重用確認過的音節' },
];
