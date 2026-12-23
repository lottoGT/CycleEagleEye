import { expect, it } from 'vitest';
import { groupCuesIntoSentences, SENTENCE_GAP_SEC, VOICE_PRESETS } from '../v31/narration.js';
import { v6Narration, english, lengths, splitV5Phrases, toV5SpokenText } from './plan.js';

it('keeps ten shots (152s base) and twenty-one complete sentence takes', () => {
  expect(lengths).toHaveLength(10);
  expect(lengths.reduce((a, b) => a + b)).toBe(152);
  expect(english).toHaveLength(21);
});

it('uses V1 soft-reference natural voice without speedup or pitch shift', () => {
  const preset = VOICE_PRESETS['soft-ref-natural']!;
  expect(SENTENCE_GAP_SEC).toBe(0.42);
  expect(preset.speed).toBe(1);
  expect(preset.semitones).toBe(0);
  expect(preset.buildFilterChain().join(',')).not.toMatch(/atempo|asetrate/);
});

it('keeps unbroken sentences for TTS while splitting long lines for readable subtitles', () => {
  const s03 = '第一章，車錶！Karoo 和 Garmin 都有專屬儀表板，看得到依功率區間上色的九十秒功率走勢圖和車隊聊天，手機收口袋就好！';
  const jobs = groupCuesIntoSentences('S03', splitV5Phrases(s03));
  expect(jobs).toHaveLength(2);
  expect(jobs[0]!.cues.map((c) => c.zh)).toEqual(['第一章，車錶！']);
  expect(jobs[1]!.zh).toBe('Karoo 和 Garmin 都有專屬儀表板，看得到依功率區間上色的九十秒功率走勢圖和車隊聊天，手機收口袋就好！');
  expect(jobs[1]!.cues).toHaveLength(4);
});

it('applies Taiwan cyclist pronunciation overrides without breaking subtitles', () => {
  const spoken = toV5SpokenText('支援 540、840、1040、1050，530、830，Wi-Fi，聊天不彈窗，看 V7！');
  expect(spoken).toContain('五四零');
  expect(spoken).toContain('一零五零');
  expect(spoken).toContain('Wi Fi');
  expect(spoken).toContain('彈[:ㄊㄢ2]窗');
  expect(spoken).toContain('V 七');
  expect(spoken).not.toMatch(/[「」：；]/);
});

it('adapts all 10 storyboard rows for v6 with exact English cue alignment', () => {
  const rows = [
    '看完這支，你會加入約騎並設定好定位。有車錶優先用車錶，沒有車錶一律用免費的 Traccar Client！',
    '先點主辦人的邀請連結，填名字、設取回密碼、選要不要公開心率和功率，勾同意後設一下住家隱私區，在家先開定位也不會曝光住址！',
    '第一章，車錶！Karoo 和 Garmin 都有專屬儀表板，看得到依功率區間上色的九十秒功率走勢圖和車隊聊天，手機收口袋就好！',
    'Karoo：第一次在加入頁按「分享到 Hammerhead 安裝」，連 Wi-Fi 就裝好。每次活動輸入六位數配對碼，路線也能一鍵傳去導航！',
    'Karoo 可以把約騎儀表板放在地圖頁上方四分之一，底下原生地圖同時看得到隊友和補給車！聊天不彈窗、大字顯示，也能一頁儀表板和聊天各半！',
    '原安裝說明。每次活動在 Garmin Connect App 貼上配對碼就好！',
    '原整頁說明！不想看也可以另開一頁放著，翻回原本頁面一樣照常回報。記得帶手機開藍牙喔！',
    '第二章，沒有車錶的朋友一律用免費的 Traccar Client，關螢幕省電又穩！打開引導頁只要三步：下載 App、按「一鍵設定」點確定、打開「持續追蹤」允許定位！',
    '在 App 測一下看到綠色打勾就成功了！回到騎乘頁，隨時能看地圖上的車友和補給車、看攝影機和聊天，騎車中只有一鍵快速按鈕比較安全喔！',
    '開騎前三十分鐘才收位置，時間到自動停；用 Traccar 騎完記得關掉持續追蹤省電！騎完別忘了去看 V7 下載紀念影片喔！',
  ];
  const jobs = rows.flatMap((zh, i) => {
    const id = 'S' + String(i + 1).padStart(2, '0');
    return groupCuesIntoSentences(id, splitV5Phrases(v6Narration(id, zh)));
  });
  expect(toV5SpokenText(jobs[9]!.text)).toMatch(/^嘎民，已經在 Connect I Q 商店上架，支援 五四零/);
  expect(jobs[10]!.zh).toContain('配對碼');
  expect(jobs[11]!.zh).toContain('三秒平均功率，九十秒功率圖會依區間自動縮放');
  expect(jobs[11]!.cues.at(-1)!.zh).toContain('風向、心率和踏頻');
  expect(jobs[12]!.zh).toContain('照常回報');
  expect(jobs[13]!.zh).toContain('藍牙');
  expect(jobs).toHaveLength(english.length);
  jobs.forEach((j, i) => {
    expect(j.cues).toHaveLength(english[i]!.length);
  });
});
