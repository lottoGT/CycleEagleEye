import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, Sequence, staticFile } from 'remotion';
import { SETUP_FIELDS } from '@cgel/shared';
import { clamp, ice, ink, lime } from '../common/Desktop.js';
import { FACTS, FPS, GOOGLE_MAX_SEC, type NormRect, type SlotAsset, type SlotDef } from './plan.js';

const BG = 'linear-gradient(115deg,#103944,#0c2834)';
const PANEL = '#194452';
const red = '#f03721';

const field = (key: string) => SETUP_FIELDS.find((f) => f.key === key)!;

function Box({ rect, width, height }: { rect: NormRect; width: number; height: number }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: rect[0] * width - 7,
        top: rect[1] * height - 7,
        width: rect[2] * width + 14,
        height: rect[3] * height + 14,
        border: `7px solid ${red}`,
        borderRadius: 16,
        boxShadow: '0 0 0 3px #fff9',
        boxSizing: 'border-box',
      }}
    />
  );
}

const MockBadge = () => (
  <div style={{ position: 'absolute', right: 14, top: 14, fontSize: 34, fontWeight: 850, padding: '6px 20px', borderRadius: 12, background: '#ffd54a', color: ink, boxShadow: '0 3px 12px #0006' }}>
    示意畫面
  </div>
);

function Card({ on, children, style }: { on: boolean; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ padding: '26px 32px', borderRadius: 28, background: on ? lime : PANEL, color: on ? ink : 'white', border: on ? '4px solid #fff9' : '3px solid #356774', boxSizing: 'border-box', ...style }}>
      {children}
    </div>
  );
}

const rise = (t: number, i: number): React.CSSProperties => ({ transform: `translateY(${(1 - clamp((t - 0.14 * i) / 0.4)) * 28}px)` });

// ───────────────────────── S01 / S04 / S17 ─────────────────────────

export function IntroCard({ t, cue }: { t: number; cue: number }) {
  const goals = ['設好主辦人密碼', '知道每把金鑰多了什麼', '貼進程式、重新啟動'];
  return (
    <AbsoluteFill style={{ background: BG, padding: '52px 72px', flexDirection: 'row', gap: 56 }}>
      <div style={{ flex: 1.1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 34 }}>
        <svg width="240" height="130" viewBox="0 0 240 130" style={rise(t, 0)}>
          <circle cx="62" cy="65" r="48" fill="none" stroke={lime} strokeWidth="22" />
          <path d="M108 65H222M176 68v34M212 68v44" stroke={lime} strokeWidth="22" strokeLinecap="round" fill="none" />
        </svg>
        <div style={{ fontSize: 80, fontWeight: 850, lineHeight: 1.2 }}>V3 主辦人：<br />設定密碼與金鑰</div>
        <Card on={false}>
          <div style={{ fontSize: 40, lineHeight: 1.45 }}>
            <b style={{ color: lime }}>金鑰</b>＝讓 CycleEagleEye 去別的網站拿資料的<b style={{ color: lime }}>通行證</b>
          </div>
        </Card>
      </div>
      <div style={{ flex: 0.9, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 26 }}>
        <div style={{ fontSize: 46, fontWeight: 850, color: lime }}>看完你會</div>
        {goals.map((g, i) => (
          <Card key={g} on={cue === i} style={rise(t, i + 1)}>
            <div style={{ fontSize: 44, fontWeight: 800 }}>{i + 1}　{g}</div>
          </Card>
        ))}
      </div>
    </AbsoluteFill>
  );
}

export function StepsCard({ t, cue }: { t: number; cue: number }) {
  const steps = [
    ['①', '去申請', '按卡片上的\n「去申請」'],
    ['②', '複製金鑰', '在申請網站\n複製那串字'],
    ['③', '貼回來、儲存', '貼進欄位\n按「儲存」'],
    ['④', '立即重新啟動', '重啟後用\n主辦人密碼登入'],
  ] as const;
  const active = [[], [0, 1], [2], [3]][Math.min(cue, 3)]!;
  return (
    <AbsoluteFill style={{ background: BG, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
      {steps.map(([n, title, tip], i) => (
        <React.Fragment key={n}>
          <Card on={(active as number[]).includes(i)} style={{ width: 400, height: 440, textAlign: 'center', ...rise(t, i) }}>
            <div style={{ fontSize: 90, fontWeight: 900 }}>{n}</div>
            <div style={{ fontSize: 46, fontWeight: 850, marginTop: 16, whiteSpace: 'nowrap' }}>{title}</div>
            <div style={{ fontSize: 34, marginTop: 28, lineHeight: 1.5, whiteSpace: 'pre-line' }}>{tip}</div>
          </Card>
          {i < 3 && <div style={{ fontSize: 54, color: lime }}>➜</div>}
        </React.Fragment>
      ))}
    </AbsoluteFill>
  );
}

const SUMMARY = [
  ['Cesium ion', 'CESIUM_ION_TOKEN'],
  ['Google 地圖', 'GOOGLE_MAPS_API_KEY'],
  ['中央氣象署', 'CWA_API_KEY'],
  ['TDX', 'TDX_CLIENT_ID'],
  ['Strava', 'STRAVA_CLIENT_ID'],
] as const;

export function SummaryTable({ compact }: { compact?: boolean }) {
  const row: React.CSSProperties = { display: 'grid', gridTemplateColumns: '360px 1fr 1fr', alignItems: 'center', columnGap: 24, padding: '0 30px', height: compact ? 92 : 108 };
  return (
    <div style={{ width: 1800, borderRadius: 24, overflow: 'hidden', border: '3px solid #356774', background: '#133542', color: 'white' }}>
      <div style={{ ...row, height: 76, background: PANEL, fontSize: 38, fontWeight: 850 }}>
        <div>金鑰（全部選填）</div>
        <div style={{ color: ice }}>沒填</div>
        <div style={{ color: lime }}>填了</div>
      </div>
      {SUMMARY.map(([name, key], i) => (
        <div key={key} style={{ ...row, borderTop: i ? '2px solid #2a5560' : 'none', fontSize: 34 }}>
          <div style={{ fontWeight: 850, fontSize: 40 }}>{name}</div>
          <div style={{ color: ice }}>{field(key).withoutIt}</div>
          <div style={{ fontWeight: 700 }}>{field(key).withIt}</div>
        </div>
      ))}
    </div>
  );
}

export function SummaryCard({ next, t }: { next: boolean; t: number }) {
  return (
    <AbsoluteFill style={{ background: BG, alignItems: 'center', justifyContent: 'center' }}>
      {next ? (
        <Card on style={{ width: 1300, textAlign: 'center', padding: '70px 60px' }}>
          <div style={{ fontSize: 44, fontWeight: 800 }}>下一支</div>
          <div style={{ fontSize: 80, fontWeight: 900, marginTop: 24 }}>V4：主辦人開團與畫路線</div>
          <div style={{ fontSize: 40, marginTop: 30 }}>畫路線 → 建立活動 → 把連結傳出去</div>
        </Card>
      ) : (
        <div style={rise(t, 0)}>
          <SummaryTable />
        </div>
      )}
    </AbsoluteFill>
  );
}

/** README 用的對照表靜態圖（v3-compare.png） */
export function CompareTableStill() {
  return (
    <AbsoluteFill style={{ background: BG, alignItems: 'center', justifyContent: 'center', gap: 44, fontFamily: '"PingFang TC", Arial, sans-serif' }}>
      <div style={{ fontSize: 66, fontWeight: 900, color: 'white' }}>CycleEagleEye：選填金鑰，申請了多什麼</div>
      <SummaryTable />
      <div style={{ fontSize: 34, color: ice }}>除了主辦人密碼，全部都可以之後再填。Strava 下載路線需要 Strava 訂閱。</div>
    </AbsoluteFill>
  );
}

// ───────────────────────── 素材格 ─────────────────────────

/** 依素材比例置入素材格；紅框與打碼相對於素材本身 */
function SlotMedia({ asset, width, height, focus, masked }: { asset: SlotAsset; width: number; height: number; focus: readonly NormRect[]; masked: boolean }) {
  const scale = Math.min(width / asset.width, height / asset.height);
  const w = asset.width * scale,
    h = asset.height * scale;
  return (
    <div style={{ position: 'absolute', left: (width - w) / 2, top: (height - h) / 2, width: w, height: h }}>
      {asset.video ? (
        <OffthreadVideo muted src={staticFile(asset.file)} style={{ width: '100%', height: '100%' }} />
      ) : (
        <Img src={staticFile(asset.file)} style={{ width: '100%', height: '100%' }} />
      )}
      {masked &&
        asset.masks.map((m, i) => (
          <div key={i} style={{ position: 'absolute', left: m[0] * w, top: m[1] * h, width: m[2] * w, height: m[3] * h, background: '#2b3940', borderRadius: 6 }} />
        ))}
      {focus.map((rect, i) => (
        <Box key={i} rect={rect} width={w} height={h} />
      ))}
    </div>
  );
}

// ───────────────────────── 有／沒有比較 ─────────────────────────

function Mock({ slotId }: { slotId: string }) {
  if (slotId === 'v3-s05-with')
    return (
      <svg width="900" height="560" viewBox="0 0 900 560">
        <rect width="900" height="560" fill="#9fc7e0" />
        <path d="M0 330L150 170L260 290L390 90L540 280L660 150L900 340V560H0Z" fill="#3f7048" />
        <path d="M0 420L170 300L330 430L520 260L720 420L900 330V560H0Z" fill="#59904f" />
        <path d="M40 540C220 480 260 390 360 410S480 330 520 265S640 340 700 405S820 410 880 350" fill="none" stroke="#ffcf3f" strokeWidth="14" strokeLinecap="round" />
        <circle cx="520" cy="265" r="20" fill="#38bdf8" stroke="white" strokeWidth="6" />
        <text x="30" y="52" fontSize="36" fontWeight="800" fill={ink}>山和坡立體起來（示意）</text>
      </svg>
    );
  if (slotId === 'v3-s07-with') {
    const blocks = [[120, 300, 90], [230, 250, 170], [330, 340, 120], [450, 230, 230], [560, 330, 80], [650, 270, 150], [740, 370, 110], [180, 420, 70], [420, 440, 130], [600, 470, 60]] as const;
    return (
      <svg width="900" height="560" viewBox="0 0 900 560">
        <rect width="900" height="560" fill="#a9d0e8" />
        <path d="M0 260L450 120L900 260L450 560Z" fill="#8a9a8c" />
        {blocks.map(([x, y, h], i) => (
          <g key={i}>
            <path d={`M${x} ${y}l46 22v${-h}l-46 -22Z`} fill="#b9aa97" />
            <path d={`M${x + 46} ${y + 22}l46 -22v${-h}l-46 22Z`} fill="#8d7f70" />
            <path d={`M${x} ${y - h}l46 -22l46 22l-46 22Z`} fill="#ded3c4" />
          </g>
        ))}
        <text x="30" y="52" fontSize="36" fontWeight="800" fill={ink}>3D 實景建築（示意）</text>
      </svg>
    );
  }
  const row = (y: number, label: string, value: string) => (
    <g key={label}>
      <rect x="60" y={y} width="780" height="90" rx="18" fill="white" stroke="#e3d9c8" strokeWidth="3" />
      <text x="96" y={y + 58} fontSize="36" fill="#5f5346">{label}</text>
      <text x="800" y={y + 58} fontSize="40" fontWeight="800" fill={ink} textAnchor="end">{value}</text>
    </g>
  );
  if (slotId === 'v3-s09-with')
    return (
      <svg width="900" height="560" viewBox="0 0 900 560">
        <rect width="900" height="560" fill="#faf6ef" />
        <text x="60" y="90" fontSize="44" fontWeight="850" fill={ink}>路線旁的氣象站（即時）</text>
        {row(140, '氣溫', '—— °C')}
        {row(250, '風速', '—— m/s')}
        {row(360, '雨量', '—— mm')}
        <text x="60" y="520" fontSize="34" fill="#5f5346">中央氣象署測站</text>
      </svg>
    );
  if (slotId === 'v3-s11-with')
    return (
      <svg width="900" height="560" viewBox="0 0 900 560">
        <rect width="900" height="560" fill="#eef0ea" />
        {[140, 300, 450].map((y) => <path key={y} d={`M0 ${y}H900`} stroke="white" strokeWidth="34" />)}
        {[180, 470, 720].map((x) => <path key={x} d={`M${x} 0V560`} stroke="white" strokeWidth="34" />)}
        <path d="M0 450H180V300H470" fill="none" stroke="#22c55e" strokeWidth="14" />
        <path d="M470 300H720V140" fill="none" stroke="#f59e0b" strokeWidth="14" />
        <path d="M720 140H900" fill="none" stroke="#ef4444" strokeWidth="14" />
        {[[180, 450], [180, 300], [470, 300], [720, 300], [720, 140]].map(([x, y]) => (
          <g key={`${x}-${y}`}>
            <circle cx={x} cy={y} r="32" fill={ink} />
            <path d={`M${x! - 16} ${y! - 10}h22v20h-22ZM${x! + 6} ${y}l14 -10v20Z`} fill="white" />
          </g>
        ))}
        <text x="30" y="56" fontSize="36" fontWeight="800" fill={ink}>市區路口攝影機＋車流（示意）</text>
      </svg>
    );
  return (
    <svg width="900" height="560" viewBox="0 0 900 560">
      <rect width="900" height="560" fill="#faf6ef" />
      <text x="50" y="120" fontSize="56" fontWeight="850" fill={ink}>路線</text>
      <rect x="50" y="190" width="220" height="90" rx="28" fill="white" stroke="#e3d9c8" strokeWidth="3" />
      <text x="160" y="248" fontSize="36" textAnchor="middle" fill={ink}>匯入檔案</text>
      <rect x="290" y="190" width="330" height="90" rx="28" fill="white" stroke={red} strokeWidth="8" />
      <text x="455" y="248" fontSize="36" fontWeight="800" textAnchor="middle" fill={ink}>從 Strava 匯入</text>
      <rect x="640" y="190" width="210" height="90" rx="28" fill="#c2410c" />
      <text x="745" y="248" fontSize="36" textAnchor="middle" fill="white">新增路線</text>
    </svg>
  );
}

export interface CompareProps {
  def: SlotDef;
  asset: SlotAsset | undefined;
  fieldKey: string;
  left: string;
  leftFocus: readonly NormRect[];
  /** 正在講「有申請」 */
  withOn: boolean;
  /** 「有申請」那段開始的秒數（Google 實景從這裡播） */
  withFrom: number;
  t: number;
  chip?: string;
}

export function Compare({ def, asset, fieldKey, left, leftFocus, withOn, withFrom, t, chip }: CompareProps) {
  const { width, height } = def;
  const f = field(fieldKey);
  const google = def.slotId === 'v3-s07-with';
  const column = (on: boolean, tag: string, text: string, children: React.ReactNode) => (
    <div style={{ width, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Card on={on} style={{ height: 104, padding: '0 26px', display: 'flex', alignItems: 'center', gap: 22 }}>
        <span style={{ fontSize: 44, fontWeight: 900, whiteSpace: 'nowrap' }}>{tag}</span>
        <span style={{ fontSize: 34, whiteSpace: 'nowrap' }}>{text}</span>
      </Card>
      <div style={{ position: 'relative', width, height, borderRadius: 18, overflow: 'hidden', background: '#faf6ef', outline: on ? `6px solid ${lime}` : '3px solid #356774' }}>{children}</div>
    </div>
  );
  const placeholder = (
    <>
      <Mock slotId={def.slotId} />
      <MockBadge />
    </>
  );
  let right: React.ReactNode = placeholder;
  if (asset) {
    const media = <SlotMedia asset={asset} width={width} height={height} masked focus={withOn ? asset.focus : []} />;
    if (google) {
      // Google 實景最多 5 秒，之後回到示意圖
      right = (
        <>
          {placeholder}
          <Sequence from={Math.round(withFrom * FPS)} durationInFrames={GOOGLE_MAX_SEC * FPS} layout="none">
            <AbsoluteFill style={{ background: ink }}>
              {media}
              <div style={{ position: 'absolute', left: 12, top: 12, fontSize: 32, padding: '4px 14px', borderRadius: 10, background: '#000c', color: 'white' }}>Google Maps Platform 畫面，僅供教學示範</div>
            </AbsoluteFill>
          </Sequence>
        </>
      );
    } else right = media;
  }
  return (
    <AbsoluteFill style={{ background: BG, flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-start', gap: 40, paddingTop: 20 }}>
      {column(
        !withOn,
        '沒申請',
        f.withoutIt,
        <SlotMedia asset={{ file: left, video: false, width, height, focus: leftFocus, masks: [] }} width={width} height={height} masked={false} focus={withOn ? [] : leftFocus} />,
      )}
      {column(withOn, '有申請', f.withIt, right)}
      {chip && (
        <div style={{ position: 'absolute', left: 980, width: 900, bottom: 56, textAlign: 'center', opacity: clamp(t * 3) }}>
          <span style={{ fontSize: 40, fontWeight: 850, background: lime, color: ink, padding: '10px 30px', borderRadius: 999, boxShadow: '0 4px 18px #0008' }}>{chip}</span>
        </div>
      )}
    </AbsoluteFill>
  );
}

// ───────────────────────── 申請網站 ─────────────────────────

interface MockField {
  rect: NormRect;
  text: string;
  button?: boolean;
}

const APPLY: Record<string, { url: string; title: string; fields: MockField[]; notes: string[]; cues: [note: number, boxes: number][]; chip: string }> = {
  'v3-s06-cesium-apply': {
    url: 'ion.cesium.com',
    title: 'Access Tokens',
    fields: [
      { rect: [0.1, 0.46, 0.55, 0.11], text: 'Default Token　••••••••••••' },
      { rect: [0.68, 0.46, 0.2, 0.11], text: 'Copy', button: true },
    ],
    notes: ['① 免費註冊', '② 打開 Access Tokens', '③ 按 Copy 複製金鑰'],
    cues: [[0, 0], [2, 1]],
    chip: 'Community 方案免費\n不用綁信用卡',
  },
  'v3-s08-google-apply': {
    url: 'console.cloud.google.com',
    title: 'Google Maps Platform',
    fields: [
      { rect: [0.06, 0.28, 0.42, 0.13], text: '啟用 Map Tiles API', button: true },
      { rect: [0.06, 0.48, 0.42, 0.13], text: '建立 API 金鑰', button: true },
      { rect: [0.5, 0.48, 0.45, 0.13], text: '••••••••••••' },
      { rect: [0.06, 0.68, 0.7, 0.2], text: `網站限制：${FACTS.publicHost}/*　localhost` },
    ],
    notes: ['① 綁定帳單帳戶', '② 啟用 Map Tiles API', '③ 建立金鑰', '④ 網站限制填自己的網址'],
    cues: [[0, 0], [2, 2], [3, 3]],
    chip: '需要綁帳單\n每月有免費額度',
  },
  'v3-s10-cwa-apply': {
    url: 'opendata.cwa.gov.tw',
    title: '會員專區　取得授權碼',
    fields: [
      { rect: [0.1, 0.46, 0.42, 0.12], text: '授權碼　••••••••' },
      { rect: [0.55, 0.46, 0.24, 0.12], text: '取得授權碼', button: true },
    ],
    notes: ['① 註冊會員', '② 登入會員專區', '③ 取得授權碼'],
    cues: [[0, 0], [2, 1]],
    chip: '免費註冊',
  },
  'v3-s12-tdx-apply': {
    url: 'tdx.transportdata.tw',
    title: '會員中心　API 金鑰',
    fields: [
      { rect: [0.08, 0.34, 0.62, 0.13], text: 'Client Id　　　••••••••' },
      { rect: [0.08, 0.56, 0.62, 0.13], text: 'Client Secret　••••••••' },
    ],
    notes: ['① 免費註冊', '② 會員中心找 API 金鑰', '③ 兩串字都要複製'],
    cues: [[0, 0], [1, 2], [2, 2]],
    chip: '設定頁的 TDX 卡片\n有兩格要貼',
  },
  'v3-s14-strava-apply': {
    url: 'strava.com/settings/api',
    title: 'My API Application',
    fields: [
      { rect: [0.08, 0.28, 0.62, 0.13], text: 'Client ID　　　••••••' },
      { rect: [0.08, 0.46, 0.62, 0.13], text: 'Client Secret　••••••••' },
      { rect: [0.08, 0.64, 0.84, 0.13], text: `Authorization Callback Domain　${FACTS.publicHost}` },
    ],
    notes: ['① 建立應用程式', '② 填回呼網域（不含 https://）', '③ 複製 ID 和密鑰'],
    cues: [[0, 0], [1, 1], [2, 3]],
    chip: '網域以 Strava 匯入頁\n顯示的為準',
  },
};

/** cue：目前第幾句字幕；紅框與步驟高亮跟著旁白走 */
export function Apply({ def, asset, cue }: { def: SlotDef; asset: SlotAsset | undefined; cue: number }) {
  const spec = APPLY[def.slotId]!;
  const [note, shown] = spec.cues[Math.min(cue, spec.cues.length - 1)]!;
  const { width, height } = def;
  const focus = (asset?.focus ?? def.focus).slice(0, shown);
  return (
    <AbsoluteFill style={{ background: BG, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 48 }}>
      <div style={{ position: 'relative', width, height, borderRadius: 20, overflow: 'hidden', background: 'white', color: ink, boxShadow: '0 14px 36px #0008' }}>
        {asset ? (
          <SlotMedia asset={asset} width={width} height={height} masked focus={focus} />
        ) : (
          <>
            <div style={{ position: 'absolute', left: width * 0.08, top: 14, width: width * 0.66, height: 60, borderRadius: 30, background: '#eef1f3', fontSize: 32, lineHeight: '60px', paddingLeft: 30, boxSizing: 'border-box' }}>{spec.url}</div>
            <div style={{ position: 'absolute', left: width * 0.08, top: 92, fontSize: 44, fontWeight: 850 }}>{spec.title}</div>
            {spec.fields.map((f) => (
              <div
                key={f.text}
                style={{ position: 'absolute', left: f.rect[0] * width, top: f.rect[1] * height, width: f.rect[2] * width, height: f.rect[3] * height, borderRadius: 14, boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: f.button ? 'center' : 'flex-start', paddingLeft: f.button ? 0 : 24, fontSize: 32, fontWeight: f.button ? 800 : 500, background: f.button ? '#2f6f86' : '#f3f5f6', color: f.button ? 'white' : ink, border: '2px solid #cfd8dc', whiteSpace: 'nowrap' }}
              >
                {f.text}
              </div>
            ))}
            {focus.map((rect, i) => (
              <Box key={i} rect={rect} width={width} height={height} />
            ))}
            <MockBadge />
          </>
        )}
      </div>
      <div style={{ width: 540, display: 'flex', flexDirection: 'column', gap: 18 }}>
        {spec.notes.map((text, i) => (
          <Card key={text} on={i === note} style={{ padding: '18px 26px' }}>
            <div style={{ fontSize: 34, fontWeight: 800, whiteSpace: 'nowrap' }}>{text}</div>
          </Card>
        ))}
        <div style={{ marginTop: 12, padding: '20px 26px', borderRadius: 22, border: `4px dashed ${lime}`, color: lime, fontSize: 36, fontWeight: 850, whiteSpace: 'pre-line', lineHeight: 1.45 }}>{spec.chip}</div>
      </div>
    </AbsoluteFill>
  );
}
