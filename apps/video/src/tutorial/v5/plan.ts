export const lengths = [10, 16, 13, 14, 18, 16, 20, 18, 14, 13];

// The shared storyboard still carries the original Garmin voiceover.
// Replace only the first sentence so subsequent takes can be reused verbatim.
export function v6Narration(shotId: string, zh: string): string {
  if (shotId === 'S06') {
    return zh.replace(/^[^。]*。/, 'Garmin：已經在 Connect IQ 商店上架，支援 540、840、1040、1050 等新款即時回報，530、830 也支援五分鐘批次上傳。');
  }
  if (shotId === 'S07') {
    return zh.replace(/^[^！]*！/, '因為 Garmin 一定要佔一格資料欄位才能回報位置，整頁儀表板用大字顯示三秒平均功率，九十秒功率圖會依區間自動縮放，右邊還能看風向、心率和踏頻！');
  }
  return zh;
}

/**
 * Subtitle cue splits per shot (applied before grouping into complete sentences).
 * We use '|' for visual subtitle splits that should NOT insert a spoken comma in TTS.
 */
export function splitV5Phrases(zh: string): string[] {
  return zh
    .replace('第一章，車錶！', '第一章、車錶！')
    .replace('設取回密碼、', '設取回密碼、|')
    .replace('九十秒功率走勢圖和車隊聊天', '九十秒功率走勢圖|和車隊聊天')
    .replace('Karoo：第一次在加入頁按', 'Karoo：第一次在加入頁|按')
    .replace('Karoo 可以把約騎儀表板放在', 'Karoo 可以把約騎儀表板|放在')
    .replace('在 Garmin Connect App 貼上', '在 Garmin Connect App |貼上')
    .replace('一定要佔一格資料欄位才能', '一定要佔一格資料欄位|才能')
    .replace('只要三步：', '只要三步：|')
    .replace('下載 App、', '下載 App、|')
    .replace('點確定、', '點確定、|')
    .replace('車友和補給車、', '車友和補給車、|')
    .split(/(?<=[。！？，；])|\|/)
    .map((s) => s.replace('第一章、車錶！', '第一章，車錶！').trim())
    .filter(Boolean);
}

/**
 * Spoken overrides for BreezyVoice (applied to complete-sentence TTS text only,
 * never to displayed subtitles).
 */
export function toV5SpokenText(text: string): string {
  return text
    .replaceAll('Wi-Fi', 'Wi Fi')
    .replaceAll('540', '五四零')
    .replaceAll('840', '八四零')
    .replaceAll('1040', '一零四零')
    .replaceAll('1050', '一零五零')
    .replaceAll('530', '五三零')
    .replaceAll('830', '八三零')
    .replaceAll('V7', 'V 七')
    .replaceAll('彈窗', '彈[:ㄊㄢ2]窗')
    .replace(/[「」]/g, '')
    .replace(/[：；]/g, '，');
}

/** English subtitles per sentence job (one row per complete sentence, one string per cue). */
export const english: readonly (readonly string[])[] = [
  // S01 (2 sentences)
  ['By the end of this video,', 'you’ll join a ride and set up tracking.'],
  ['Use a bike computer if you have one,', 'or free Traccar Client if you don’t!'],
  // S02 (1 sentence)
  [
    'Open the host’s invite link,',
    'enter your name and recovery password,',
    'choose whether to share heart rate and power,',
    'agree to the rules, then set a home privacy zone',
    'so your address stays hidden even from home!',
  ],
  // S03 (2 sentences)
  ['Chapter 1: Bike Computers!'],
  [
    'Both Karoo and Garmin have dedicated dashboards',
    'showing a color-coded 90-second power graph',
    'and live ride chat,',
    'so your phone can stay in your pocket!',
  ],
  // S04 (2 sentences)
  [
    'Karoo: the first time on the join page,',
    'tap “Share to Hammerhead to Install,”',
    'and it installs automatically over Wi-Fi.',
  ],
  ['For each ride, enter the 6-digit pairing code,', 'and send the route for navigation in one tap!'],
  // S05 (2 sentences)
  [
    'On Karoo, place the ride dashboard',
    'in the top quarter of the map page,',
    'seeing teammates and support vans below!',
  ],
  ['Chat shows in large type without pop-ups,', 'or split one page between dashboard and chat!'],
  // S06 (2 sentences)
  [
    'Garmin: now available in the Connect IQ Store.',
    'Live tracking on Edge 540, 840, 1040, 1050 and more.',
    'Edge 530 and 830 upload in 5-minute batches.',
  ],
  ['For each ride, just paste the pairing code', 'in the Garmin Connect App!'],
  // S07 (3 sentences)
  [
    'Garmin needs a data field slot',
    'to report your location.',
    'The full-page view shows 3-second average power in large type.',
    'The 90-second graph auto-scales to your power zones.',
    'See wind direction, heart rate and cadence on the right!',
  ],
  ['Prefer your own screen? Leave it on a spare page—', 'tracking keeps running in the background.'],
  ['Remember to bring your phone with Bluetooth on!'],
  // S08 (2 sentences)
  ['Chapter 2:', 'no bike computer? Use free Traccar Client—', 'reliable, battery-friendly tracking with screen off!'],
  [
    'Setup takes just three steps on the guide page:',
    'install the app,',
    'tap “One-Click Setup” and confirm,',
    'then turn on Continuous Tracking and allow location!',
  ],
  // S09 (2 sentences)
  ['Test in the app—a green check means you’re ready!'],
  [
    'Back on the ride page,',
    'check teammates and support vans on the map,',
    'view roadside cameras and join ride chat—',
    'with safe one-tap quick replies while moving!',
  ],
  // S10 (3 sentences)
  ['Tracking starts 30 minutes before the ride', 'and stops automatically when it ends.'],
  ['With Traccar, switch tracking off after the ride to save battery!'],
  ['After the ride, watch V7 to download your recap video!'],
];
