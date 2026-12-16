/** V1 定剪。未改的字幕直接沿用已選定的 BreezyVoice 逐句稿。 */
import type { ShotSpec, TutorialScript } from '../types.js';
import { V1_V2_NARRATION } from '../v1proto/narration.js';

const shots: Omit<ShotSpec, 'lines'>[] = [
  { id: 'S01', label: '小光出發', visual: { kind: 'scene', scene: 'riding' } },
  { id: 'S02', label: '親友等消息', visual: { kind: 'scene', scene: 'family' } },
  { id: 'S03', label: '打開觀戰連結', visual: { kind: 'scene', scene: 'broadcast' }, minSeconds: 8 },
  { id: 'S04', label: '觀戰室實錄', visual: { kind: 'scene', scene: 'spectator' } },
  { id: 'S04b', label: '車流量與道路管制', visual: { kind: 'scene', scene: 'traffic-preview' }, minSeconds: 10 },
  { id: 'S05', label: '在聊天室加油', visual: { kind: 'scene', scene: 'chat' } },
  { id: 'S05b', label: '車友收到訊息', visual: { kind: 'scene', scene: 'devices' } },
  { id: 'S06', label: '主辦人、車友與親友', visual: { kind: 'scene', scene: 'ride-roles' } },
  {
    id: 'S07', label: '隱私設定',
    visual: {
      kind: 'privacy',
      heading: '隱私與安心保護',
      headingEn: 'Privacy built in',
      cards: [
        { icon: 'clock', title: '時間到自動停傳', titleEn: 'Tracking stops at ride end', detail: '活動結束就停止定位' },
        { icon: 'home', title: '起終點隱藏', titleEn: 'Start & finish hidden', detail: '預設遮蔽 300 公尺' },
        { icon: 'heart', title: '心率功率自選', titleEn: 'HR & power optional', detail: '不想公開可以關閉' },
      ],
    },
  },
  {
    id: 'S08', label: '接下來看哪支',
    visual: {
      kind: 'catalog',
      heading: '接下來要看哪一支？',
      headingEn: 'What to watch next',
      entries: [
        { code: 'V2', title: '安裝與啟動', titleEn: 'Install and launch', audience: 'host' },
        { code: 'V3', title: '設定密碼與金鑰', titleEn: 'Passwords and API keys', audience: 'host' },
        { code: 'V4', title: '開團與畫路線', titleEn: 'Create a ride and route', audience: 'host' },
        { code: 'V5', title: '參加約騎', titleEn: 'Connect your device', audience: 'rider' },
      ],
    },
  },
];

export const V1_SCRIPT: TutorialScript = {
  id: 'v1',
  title: 'CycleEagleEye｜這是什麼？',
  shots: shots.map((shot) => {
    if (shot.id === 'S04b') return { ...shot, lines: [
      { zh: '觀戰室會用交通部的即時路況，在路線上模擬車流。', en: "Live data from Taiwan's transport ministry simulates traffic along the route." },
      { zh: '主辦人畫好路線，就能看到公路局的管制路段和時段。', en: 'Hosts can see where and when the Highway Bureau restricts travel on their route.' },
    ] };
    const source = V1_V2_NARRATION.find((row) => row.id === shot.id);
    if (!source) throw new Error(`缺少逐句旁白 ${shot.id}`);
    const lines = [...source.lines];
    if (shot.id === 'S03') lines[0] = { zh: '打開 CycleEagleEye 的觀戰連結，', en: 'Open the CycleEagleEye spectator link' };
    return { ...shot, lines };
  }),
};
