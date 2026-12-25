import { toSpokenText } from '../pronunciation.js';
import { groupCuesIntoSentences, type SentenceJob } from '../v31/narration.js';

export interface V2ShotMeta {
  id: string;
  baseSeconds: number;
  label: string;
  hint: string;
  /** 字幕切分短語（使用 `|` 表示只切字幕不在 TTS 插入逗號） */
  phrases: readonly string[];
  /** 對應每一句的英文字幕（外層＝完整句子數，內層＝該句 cue 數） */
  english: readonly (readonly string[])[];
}

export const V2_SHOTS: readonly V2ShotMeta[] = [
  {
    id: 'S01',
    baseSeconds: 10,
    label: '安裝與啟動',
    hint: '主辦人 Mac 安裝包　｜　車友免安裝',
    phrases: [
      '看完這支，你會用一個安裝包|',
      '把 CycleEagleEye 裝進 Mac，',
      '打開對外網址準備開團。',
      '車友、補給車和親友都不用裝喔！',
    ],
    english: [
      [
        'By the end, you’ll use one installer',
        'to install CycleEagleEye on your Mac',
        'and turn on your public link to host rides.',
      ],
      ['Riders, support vans, and friends install nothing!'],
    ],
  },
  {
    id: 'S02',
    baseSeconds: 14,
    label: '需要的電腦',
    hint: 'Apple 晶片 Mac　/　內建引擎與影片套件',
    phrases: [
      '先看電腦：需要 Apple 晶片的 Mac、',
      'macOS 13 以上、8 GB 記憶體，',
      '要做紀念影片建議 16 GB，',
      '硬碟留 2 GB。',
      '已內建路線引擎和影片套件，',
      '不用自己裝 Node 或 Java！',
    ],
    english: [
      [
        'First, your Mac: Apple silicon (M1 or later),',
        'macOS 13 or later, and 8 GB RAM',
        '(16 GB recommended for recap videos),',
        'with 2 GB of free disk space.',
      ],
      ['The routing engine and video pack are built in—', 'no need to install Node or Java!'],
    ],
  },
  {
    id: 'S03',
    baseSeconds: 12,
    label: '到 GitHub 下載安裝包',
    hint: 'Releases　/　可比對 SHA256SUMS',
    phrases: [
      '到 GitHub 的 CycleEagleEye 頁面，',
      '進 Releases 下載 Mac 的 dmg 安裝包。',
      '想確認檔案沒被動過，',
      '也能比對同頁面的校驗碼。',
    ],
    english: [
      ['Go to CycleEagleEye on GitHub,', 'open Releases, and download the arm64 dmg.'],
      ['Want to verify the file wasn’t tampered with?', 'Check SHA256SUMS on the same page.'],
    ],
  },
  {
    id: 'S04',
    baseSeconds: 10,
    label: '打開 dmg 拖進應用程式',
    hint: '示意動畫　/　拖進「應用程式」後退出',
    phrases: [
      '點兩下打開 dmg，',
      '把 CycleEagleEye 拖進「應用程式」資料夾，',
      '再退出安裝包就好。',
    ],
    english: [['Double-click to open the dmg,', 'drag CycleEagleEye into Applications,', 'and eject the disk image.']],
  },
  {
    id: 'S05',
    baseSeconds: 18,
    label: '首次被擋「強制打開」',
    hint: '示意動畫　/　只要第一次',
    phrases: [
      '第一次打開會被 Mac 擋下，',
      '別緊張，它不是病毒！',
      '只是免費開源沒有買 Apple 付費簽章。',
      '按完成後，到系統設定的「隱私權與安全性」，',
      '按「強制打開」輸入密碼就好，',
      '只要這一次！',
    ],
    english: [
      ['macOS blocks it on first launch—', 'don’t worry, it’s not a virus!'],
      ['It’s just a free open-source app without a paid Apple signature.'],
      [
        'Click Done, open System Settings → Privacy & Security,',
        'click Open Anyway and enter your password.',
        'You only need to do this once!',
      ],
    ],
  },
  {
    id: 'S06',
    baseSeconds: 14,
    label: '第一次打開：設密碼＋下路網',
    hint: '自動下載台灣路網　/　完成就能畫路線',
    phrases: [
      '打開程式，第一次會請你設主辦人密碼；',
      '同時底部會自動下載台灣路網。',
      '下載完，',
      '馬上就能畫路線！',
    ],
    english: [
      ['On first launch, set your host password.'],
      ['At the bottom, the Taiwan road network downloads automatically.'],
      ['Once the download finishes,', 'you can draw routes right away!'],
    ],
  },
  {
    id: 'S07',
    baseSeconds: 18,
    label: '對外網址四步引導',
    hint: '示意動畫　/　只有主辦人電腦要裝 Tailscale',
    phrases: [
      '要讓外面的朋友連進來，照畫面四步驟就好：',
      '裝好 Tailscale、登入一次，',
      '按一下開啟對外網址；',
      '第一次到 Tailscale 網站按個啟用。',
      '放心，車友、補給車和親友的手機都不用裝！',
    ],
    english: [
      [
        'To let friends connect, follow the 4-step guide:',
        'install Tailscale and sign in once,',
        'then click Turn On Public Link.',
      ],
      ['First time? Click Enable once on Tailscale’s site.'],
      ['Riders, support vans, and friends don’t need Tailscale!'],
    ],
  },
  {
    id: 'S08',
    baseSeconds: 14,
    label: '程式開著，伺服器就開著',
    hint: '防 Mac 睡眠　/　選單列車輪圖示',
    phrases: [
      '程式開著，伺服器就開著，也會防止 Mac 睡著；',
      '只關視窗不會停，',
      '要從選單列車輪圖示按「結束」才算關掉。',
      '忘記密碼也能從頂端選單重設喔！',
    ],
    english: [
      ['While the app runs, the server stays up and keeps your Mac awake.'],
      ['Closing the window just minimizes it—', 'choose Quit from the menu bar wheel icon to stop.'],
      ['Forgot your password? Reset it from the top menu!'],
    ],
  },
  {
    id: 'S09',
    baseSeconds: 16,
    label: '一張圖看懂架構',
    hint: '主辦人電腦＝伺服器　｜　Tailscale＝任意門',
    phrases: [
      '一張圖看懂架構：你的電腦就是伺服器，',
      'Tailscale 像一扇任意門。',
      '車友、補給車和親友打開網址，',
      '就能直接走進來！',
    ],
    english: [
      ['How it works: your Mac is the server,', 'and Tailscale acts like a magic door.'],
      ['Riders, support vans, and friends open the link', 'and step right in!'],
    ],
  },
  {
    id: 'S10',
    baseSeconds: 16,
    label: '另外兩條路',
    hint: '請 AI 幫你裝　/　MIT 開源自己 DIY',
    phrases: [
      '另外還有兩條路：有用 AI 助理的人，',
      '把 README 那句話貼給它，就會幫你安全裝好。',
      '想自己動手改造的，',
      '也歡迎下載原始碼來 DIY！',
    ],
    english: [
      ['Two other ways: if you use an AI assistant,', 'paste the README prompt for a safe guided install.'],
      ['Prefer to customize it yourself?', 'Download the open-source code and DIY!'],
    ],
  },
  {
    id: 'S11',
    baseSeconds: 20,
    label: '常見問題 FAQ',
    hint: '免費開源　/　活動開著就好　/　只開網頁',
    phrases: [
      '最後三個常見問題：要花錢嗎？',
      '免費開源，Tailscale 個人版也免費。',
      '電腦要一直開著嗎？',
      '活動時開著就好。',
      '別人看得到我檔案嗎？',
      '看不到，只開放這個網頁程式！',
    ],
    english: [
      ['Three quick FAQs: Is it free?'],
      ['Yes—MIT open source, and Tailscale Personal is free.'],
      ['Do I keep my Mac on all the time?'],
      ['Only during the ride.'],
      ['Can others see my files?'],
      ['No—only this web app is exposed, and Settings is local-only!'],
    ],
  },
  {
    id: 'S12',
    baseSeconds: 12,
    label: '接下來看什麼',
    hint: 'Windows / Linux 製作中　｜　V3　V4',
    phrases: [
      'Windows 和 Linux 的安裝包正在製作中。',
      '裝好了就去看 V3，',
      '設定密碼和選填金鑰吧！',
    ],
    english: [
      ['Windows and Linux installers are in the works.'],
      ['All installed? Watch V3 next', 'to set your password and optional API keys!'],
    ],
  },
] as const;

export const lengths = V2_SHOTS.map((s) => s.baseSeconds);
export const english: readonly (readonly string[])[] = V2_SHOTS.flatMap((s) => s.english);

/**
 * 將 V2 字幕文字轉成 BreezyVoice 專用唸稿（不影響畫面字幕顯示）。
 * 依 pronunciation.ts 預設規則與 V4/V5 實測經驗修正英文字母、數字與品牌讀音。
 */
export function toV2SpokenText(text: string): string {
  const pre = text
    .replaceAll('|', '')
    .replaceAll('macOS 13', 'Mac O S 十三')
    .replaceAll('macOS 12', 'Mac O S 十二')
    .replaceAll('macOS', 'Mac O S')
    .replaceAll('16 GB', '十六 G-B')
    .replaceAll('8 GB', '八 G-B')
    .replaceAll('2 GB', '兩 G-B')
    .replaceAll('GB', 'G-B')
    .replaceAll('dmg', 'D M G')
    .replaceAll('GitHub', 'Git Hub')
    .replaceAll('README', 'Read me')
    .replaceAll('DIY', 'D-I-Y')
    .replaceAll('AI', 'A I')
    .replaceAll('V3', 'V 三')
    .replaceAll('V4', 'V 四')
    .replace(/[「」『』]/g, '')
    .replace(/[：；]/g, '，')
    .replace(/，$/, '。');
  return toSpokenText(pre);
}

/** 依 V2_SHOTS 產生送給 BreezyVoice 的完整句子清單 */
export function buildV2SentenceJobs(): SentenceJob[] {
  const jobs: SentenceJob[] = [];
  for (const shot of V2_SHOTS) {
    const cleanPhrases = shot.phrases.map((p) => p.replace(/\|$/, ''));
    const shotJobs = groupCuesIntoSentences(shot.id, cleanPhrases).map((job) => ({
      ...job,
      text: toV2SpokenText(job.zh),
      cues: job.cues.map((c) => ({
        ...c,
        spoken: toV2SpokenText(c.rawZh),
      })),
    }));
    if (shotJobs.length !== shot.english.length) {
      throw new Error(
        `${shot.id}: sentence count mismatch (jobs=${shotJobs.length}, english=${shot.english.length})`,
      );
    }
    shotJobs.forEach((job, idx) => {
      if (job.cues.length !== shot.english[idx]!.length) {
        throw new Error(
          `${job.id}: cue count mismatch (cues=${job.cues.length}, english=${shot.english[idx]!.length})`,
        );
      }
    });
    jobs.push(...shotJobs);
  }
  return jobs;
}
