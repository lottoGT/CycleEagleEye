import { toSpokenText, V4_BREEZY_RULES } from '../pronunciation.js';

/** 送進 BreezyVoice 的唸稿（字幕照原文）。Strava 不在這裡改：另外拼接 V4 確認過的發音。 */
export function speak(zh: string): string {
  return toSpokenText(
    zh
      .replaceAll('3D', '三 D')
      .replace(/(?<![A-Za-z])ID(?![A-Za-z])/g, 'I D')
      .replace('V4', 'V 四')
      // 「T D X」合成後字母會糊在一起，用連字號分開唸
      .replaceAll('TDX', 'T-D-X'),

    V4_BREEZY_RULES,
  )
    .replace(/[「」]/g, '')
    .replace(/[：；]/g, '，');
}

/** 一句裡遇到 Strava 就切開；回傳要合成的文字段與插入點。空段（只剩標點）略過。 */
export function splitAtStrava(spoken: string): ({ text: string } | { strava: true })[] {
  const out: ({ text: string } | { strava: true })[] = [];
  spoken.split('Strava').forEach((piece, i) => {
    if (i > 0) out.push({ strava: true });
    const text = piece.replace(/^[\s，、。]+/, '').trim();
    if (text) out.push({ text });
  });
  return out;
}
