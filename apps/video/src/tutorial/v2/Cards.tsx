import React from 'react';
import { AbsoluteFill, interpolate } from 'remotion';
import { clamp, ice, ink, lime, Pointer } from '../common/Desktop.js';
import { V2_BUILD_INFO } from './constants.js';
import { SlotFrame } from './SlotFrame.js';
import type { V2SlotMap } from './slots.js';

const BG = 'linear-gradient(115deg,#103944,#0c2834)';

function TopographicBg({ height = 730 }: { height?: number }) {
  return (
    <svg style={{ position: 'absolute', inset: 0 }} width="1920" height={height}>
      {Array.from({ length: 18 }, (_, i) => (
        <path
          key={i}
          d={`M860 ${-300 + i * 24} C1330 ${-50 + i * 24} 1590 ${height - 120 + i * 18} 2050 ${height - 390 + i * 25}`}
          stroke="#2a5560"
          fill="none"
          strokeWidth={2}
        />
      ))}
    </svg>
  );
}

/** 角落標示「示意動畫」（用於 S04 / S05 / S07 定稿示意動畫） */
function AnimBadge({ label = '示意動畫' }: { label?: string }) {
  return (
    <div
      style={{
        position: 'absolute',
        top: 18,
        right: 26,
        background: '#173e4c',
        color: lime,
        border: `3px solid ${lime}`,
        fontSize: 32,
        fontWeight: 800,
        padding: '6px 22px',
        borderRadius: 999,
        zIndex: 20,
        boxShadow: '0 6px 18px #0006',
      }}
    >
      {label}
    </div>
  );
}

/** CycleEagleEye 簡潔車輪＋鷹眼 SVG 標誌 */
function BrandWheelIcon({ size = 64, color = lime }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      <circle cx="32" cy="32" r="26" stroke={color} strokeWidth="5" />
      <circle cx="32" cy="32" r="7" fill={color} />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
        <line
          key={deg}
          x1="32"
          y1="32"
          x2={32 + Math.cos((deg * Math.PI) / 180) * 24}
          y2={32 + Math.sin((deg * Math.PI) / 180) * 24}
          stroke={color}
          strokeWidth="3"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

/** 仿 macOS 視窗標題列（紅黃綠交通燈） */
function MacTitleBar({ title, dark = false }: { title: string; dark?: boolean }) {
  return (
    <div
      style={{
        height: 46,
        background: dark ? '#262b33' : '#e6e8ec',
        borderBottom: `1px solid ${dark ? '#38414e' : '#cfd4dc'}`,
        display: 'flex',
        alignItems: 'center',
        padding: '0 18px',
        position: 'relative',
      }}
    >
      <div style={{ display: 'flex', gap: 10 }}>
        <span style={{ width: 15, height: 15, borderRadius: '50%', background: '#ff5f57', display: 'inline-block' }} />
        <span style={{ width: 15, height: 15, borderRadius: '50%', background: '#febc2e', display: 'inline-block' }} />
        <span style={{ width: 15, height: 15, borderRadius: '50%', background: '#28c840', display: 'inline-block' }} />
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          textAlign: 'center',
          fontSize: 22,
          fontWeight: 700,
          color: dark ? '#e2e8f0' : '#334155',
          pointerEvents: 'none',
        }}
      >
        {title}
      </div>
    </div>
  );
}

/** S01: 章節卡 */
export function IntroCard({ t, highlightFriends }: { t: number; highlightFriends: boolean }) {
  const cards = [
    ['💻 主辦人', '一個安裝包拖進「應用程式」', '開啟 Mac 程式就能當伺服器並打開對外網址'],
    ['🚴 車友・補給車・親友', '都不用裝這套程式！', '手機與瀏覽器打開連結即可連線與觀戰'],
  ] as const;
  const goals = [
    '確認 Apple 晶片 Mac 規格',
    '下載 .dmg 拖進「應用程式」',
    '首次被擋按「強制打開」',
    '設密碼＋四步開好對外網址',
  ];
  return (
    <AbsoluteFill style={{ padding: '38px 72px', background: BG }}>
      <TopographicBg />
      <div style={{ display: 'flex', alignItems: 'center', gap: 22, position: 'relative' }}>
        <BrandWheelIcon size={72} />
        <div style={{ fontSize: 72, fontWeight: 850, letterSpacing: -1 }}>V2 主辦人：安裝與啟動</div>
      </div>
      <div style={{ display: 'flex', gap: 36, marginTop: 28, position: 'relative' }}>
        <div style={{ flex: 1.45, display: 'flex', flexDirection: 'column', gap: 24 }}>
          {cards.map(([title, badge, desc], i) => {
            const on = Number(highlightFriends) === i;
            return (
              <div
                key={title}
                style={{
                  padding: '28px 36px',
                  borderRadius: 28,
                  background: on ? lime : '#194452',
                  color: on ? ink : 'white',
                  border: on ? '4px solid #fff9' : '3px solid #356774',
                  transform: `translateY(${(1 - clamp((t - 0.12 * i) / 0.38)) * 24}px)`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                  <div style={{ fontSize: 44, fontWeight: 850 }}>{title}</div>
                  <div
                    style={{
                      fontSize: 32,
                      fontWeight: 800,
                      padding: '6px 18px',
                      borderRadius: 999,
                      background: on ? '#081d2722' : '#0b2632',
                      color: on ? ink : lime,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {badge}
                  </div>
                </div>
                <div style={{ fontSize: 34, marginTop: 14, color: on ? '#10313d' : ice }}>{desc}</div>
              </div>
            );
          })}
        </div>
        <div
          style={{
            flex: 0.98,
            padding: '28px 34px',
            borderRadius: 28,
            background: '#133542ee',
            border: '3px solid #356774',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 20,
          }}
        >
          <div style={{ fontSize: 38, fontWeight: 850, color: lime }}>看完你會做到</div>
          {goals.map((g, i) => (
            <div key={g} style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 33, lineHeight: 1.32 }}>
              <span
                style={{
                  minWidth: 42,
                  height: 42,
                  borderRadius: '50%',
                  background: lime,
                  color: ink,
                  fontWeight: 900,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 28,
                }}
              >
                {i + 1}
              </span>
              <span>{g}</span>
            </div>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S02: 需要的電腦規格卡 */
export function RequirementsCard({ cueIndex }: { cueIndex: number }) {
  const specs = [
    ['🍎 Apple 晶片 Mac', 'M1、M2、M3、M4 以上機型'],
    ['🖥️ macOS 13 以上', 'Ventura 或更新版本皆可\n紀念影片需 macOS 15 以上'],
    [
      `🧠 記憶體 ${V2_BUILD_INFO.minRamGb} GB 以上`,
      `可跑 200 人追蹤\n做紀念影片建議 ${V2_BUILD_INFO.recapRamGb} GB`,
    ],
    [
      `💾 硬碟剩 ${V2_BUILD_INFO.freeDiskGb} GB 以上`,
      `程式約 ${V2_BUILD_INFO.appSizeMb} MB＋台灣路網約 ${V2_BUILD_INFO.roadNetworkDiskMb} MB`,
    ],
  ] as const;

  // cue 0 -> bubble 0, cue 1 -> bubble 1 & 2, cue 2 -> bubble 2, cue 3 -> bubble 3, cue 4-5 -> green bar
  const activeSet = new Set<number>();
  if (cueIndex === 0) activeSet.add(0);
  if (cueIndex === 1) {
    activeSet.add(1);
    activeSet.add(2);
  }
  if (cueIndex === 2) activeSet.add(2);
  if (cueIndex === 3) activeSet.add(3);
  const highlightBar = cueIndex >= 4;

  return (
    <AbsoluteFill style={{ padding: '32px 68px', background: BG, justifyContent: 'space-between' }}>
      <TopographicBg />
      <div style={{ display: 'flex', gap: 44, alignItems: 'center', position: 'relative' }}>
        {/* Left: MacBook SVG illustration */}
        <div
          style={{
            width: 470,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 18,
          }}
        >
          <svg width="430" height="310" viewBox="0 0 430 310" fill="none">
            <rect x="44" y="18" width="342" height="222" rx="18" fill="#132c38" stroke="#6290a0" strokeWidth="6" />
            <rect x="62" y="36" width="306" height="186" rx="8" fill="#0b1f29" />
            {/* Screen stylized CycleEagleEye dashboard */}
            <circle cx="152" cy="128" r="46" stroke={lime} strokeWidth="6" />
            <circle cx="152" cy="128" r="10" fill={lime} />
            <line x1="152" y1="86" x2="152" y2="170" stroke={lime} strokeWidth="3.5" />
            <line x1="110" y1="128" x2="194" y2="128" stroke={lime} strokeWidth="3.5" />
            <rect x="220" y="88" width="122" height="22" rx="8" fill={lime} />
            <rect x="220" y="124" width="98" height="16" rx="6" fill="#528292" />
            <rect x="220" y="152" width="114" height="16" rx="6" fill="#356774" />
            {/* Laptop base */}
            <path d="M12 246 H418 L402 276 C398 282 390 286 382 286 H48 C40 286 32 282 28 276 L12 246 Z" fill="#9eb8c2" />
            <rect x="172" y="252" width="86" height="9" rx="4.5" fill="#647f8a" />
          </svg>
          <div
            style={{
              background: '#133542',
              border: '3px solid #356774',
              borderRadius: 18,
              padding: '12px 24px',
              fontSize: 32,
              color: ice,
              fontWeight: 700,
              textAlign: 'center',
            }}
          >
            安裝包 .dmg 約 {V2_BUILD_INFO.dmgSizeMb} MB
          </div>
        </div>

        {/* Right: 4 requirement bubbles in 2x2 grid */}
        <div
          style={{
            flex: 1,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 24,
          }}
        >
          {specs.map(([title, desc], i) => {
            const on = activeSet.has(i);
            return (
              <div
                key={title}
                style={{
                  padding: '26px 30px',
                  borderRadius: 24,
                  background: on ? lime : '#194452',
                  color: on ? ink : 'white',
                  border: on ? '4px solid #fff9' : '3px solid #356774',
                  minHeight: 205,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                }}
              >
                <div style={{ fontSize: 40, fontWeight: 850 }}>{title}</div>
                <div style={{ fontSize: 32, marginTop: 12, lineHeight: 1.38, color: on ? '#10313d' : ice, whiteSpace: 'pre-line' }}>{desc}</div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom green reassurance bar */}
      <div
        style={{
          position: 'relative',
          padding: '20px 36px',
          borderRadius: 22,
          background: highlightBar ? lime : '#17483b',
          color: highlightBar ? ink : '#d9ffe2',
          border: `4px solid ${highlightBar ? '#ffffff' : '#34d399'}`,
          fontSize: 36,
          fontWeight: 850,
          textAlign: 'center',
          boxShadow: highlightBar ? '0 10px 30px #c2fa5544' : 'none',
        }}
      >
        ✓ 已內建路線引擎與紀念影片套件，不用自己裝 Node、Java、Chrome 或 ffmpeg
      </div>
    </AbsoluteFill>
  );
}

/** S03: GitHub Releases 下載（透過 SlotFrame，待補真實截圖） */
export function ReleasesShot({
  slots,
  cueIndex,
  cueAge,
}: {
  slots: V2SlotMap;
  cueIndex: number;
  cueAge: number;
}) {
  const placeholder = (
    <div style={{ width: '100%', height: '100%', background: '#0d1117', color: '#e6edf3', display: 'flex', flexDirection: 'column' }}>
      <MacTitleBar title={`${V2_BUILD_INFO.repoPath}/releases`} dark />
      <div style={{ padding: '26px 56px', flex: 1, display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
          <span style={{ fontSize: 34, color: '#8b949e', fontWeight: 700 }}>{V2_BUILD_INFO.repoPath}</span>
          <span style={{ fontSize: 30, color: '#58a6ff', background: '#1f6feb22', border: '2px solid #388bfd', padding: '3px 16px', borderRadius: 999 }}>
            Releases
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginTop: 4 }}>
          <div style={{ fontSize: 48, fontWeight: 850 }}>CycleEagleEye v{V2_BUILD_INFO.version}</div>
          <span style={{ fontSize: 30, fontWeight: 800, color: '#3fb950', border: '2px solid #3fb950', padding: '4px 18px', borderRadius: 999 }}>
            Latest
          </span>
        </div>
        <div style={{ fontSize: 32, color: '#9ca3af' }}>
          Apple Silicon（M1 以後）Mac 安裝包，已內建路線引擎與紀念影片套件。
        </div>
        {/* Assets box matching slot focus coordinates */}
        <div
          style={{
            marginTop: 22,
            border: '2px solid #30363d',
            borderRadius: 16,
            background: '#161b22',
            overflow: 'hidden',
          }}
        >
          <div style={{ padding: '12px 26px', borderBottom: '2px solid #30363d', fontSize: 30, fontWeight: 800, color: '#c9d1d9' }}>
            Assets（2）
          </div>
          <div
            style={{
              height: 82,
              padding: '0 26px',
              borderBottom: '1px solid #30363d',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 34,
            }}
          >
            <span style={{ color: '#58a6ff', fontWeight: 750 }}>📦 {V2_BUILD_INFO.dmgFileName}</span>
            <span style={{ color: '#8b949e', fontSize: 30 }}>{V2_BUILD_INFO.dmgSizeMb} MB</span>
          </div>
          <div
            style={{
              height: 76,
              padding: '0 26px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 32,
            }}
          >
            <span style={{ color: '#58a6ff', fontWeight: 700 }}>📄 {V2_BUILD_INFO.checksumFileName}</span>
            <span style={{ color: '#8b949e', fontSize: 30 }}>128 Bytes</span>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <AbsoluteFill
      style={{
        background: BG,
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '18px 80px 14px',
      }}
    >
      <SlotFrame slotId="s03-github-releases" slots={slots} cueIndex={cueIndex} cueAge={cueAge} placeholder={placeholder} />
      <div
        style={{
          width: 1760,
          padding: '10px 28px',
          borderRadius: 16,
          background: cueIndex >= 2 ? lime : '#133542',
          color: cueIndex >= 2 ? ink : ice,
          border: `3px solid ${cueIndex >= 2 ? '#fff' : '#356774'}`,
          fontSize: 33,
          fontWeight: 800,
          textAlign: 'center',
        }}
      >
        想確認檔案沒被改過？可比對同頁的 {V2_BUILD_INFO.checksumFileName}（shasum -a 256 -c）
      </div>
    </AbsoluteFill>
  );
}

/** S04: 打開 dmg 拖到「應用程式」並退出（繁中 macOS 示意動畫，定稿） */
export function FinderDragAnim({
  cueIndex,
  cueAge,
  cueProgress,
}: {
  cueIndex: number;
  cueAge: number;
  cueProgress: number;
}) {
  // cue 0: open dmg window, cue 1: drag app icon into Applications folder, cue 2: click eject icon
  const dragP = cueIndex === 0 ? 0 : cueIndex === 1 ? clamp((cueProgress - 0.1) / 0.72) : 1;
  const smooth = dragP * dragP * (3 - 2 * dragP);
  const iconX = interpolate(smooth, [0, 1], [310, 860]);
  const iconY = interpolate(smooth, [0, 0.5, 1], [235, 195, 235]);
  const dropped = dragP > 0.92;
  const ejectClicked = cueIndex >= 2 && cueAge > 0.35;

  return (
    <AbsoluteFill style={{ background: BG, alignItems: 'center', justifyContent: 'center', padding: '22px 72px' }}>
      <TopographicBg />
      <AnimBadge />
      <div
        style={{
          width: 1680,
          height: 650,
          borderRadius: 24,
          overflow: 'hidden',
          background: '#f5f6f8',
          color: '#1e293b',
          border: '3px solid #94a3b8',
          boxShadow: '0 22px 60px #0009',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
      >
        <MacTitleBar title="CycleEagleEye 安裝包（Finder）" />
        <div style={{ flex: 1, display: 'flex' }}>
          {/* Finder sidebar */}
          <div
            style={{
              width: 340,
              background: '#e9ecf1',
              borderRight: '2px solid #cbd5e1',
              padding: '22px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div style={{ fontSize: 24, fontWeight: 800, color: '#64748b', paddingLeft: 10 }}>喜好項目</div>
            {['桌面', '文件', '下載項目', '應用程式'].map((item) => (
              <div
                key={item}
                style={{
                  fontSize: 30,
                  fontWeight: item === '應用程式' ? 800 : 600,
                  padding: '8px 14px',
                  borderRadius: 12,
                  background: item === '應用程式' && dropped ? '#dbeafe' : 'transparent',
                  color: '#1e293b',
                }}
              >
                {item === '應用程式' ? '🅰️ ' : '📁 '}
                {item}
              </div>
            ))}
            <div style={{ fontSize: 24, fontWeight: 800, color: '#64748b', paddingLeft: 10, marginTop: 14 }}>位置</div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 14px',
                borderRadius: 14,
                background: cueIndex === 2 ? '#dbeafe' : '#ffffffaa',
                border: cueIndex === 2 ? '5px solid #ef3b24' : '2px solid #cbd5e1',
                opacity: ejectClicked ? 0.45 : 1,
              }}
            >
              <span style={{ fontSize: 28, fontWeight: 800 }}>💿 CycleEagleEye</span>
              <span
                style={{
                  fontSize: 30,
                  fontWeight: 900,
                  padding: '2px 10px',
                  borderRadius: 8,
                  background: cueIndex === 2 ? '#ef3b24' : '#cbd5e1',
                  color: cueIndex === 2 ? 'white' : '#334155',
                }}
              >
                ⏏
              </span>
            </div>
            {ejectClicked && (
              <div style={{ fontSize: 28, fontWeight: 800, color: '#15803d', paddingLeft: 10 }}>✓ 已退出安裝包</div>
            )}
          </div>

          {/* Finder dmg main area */}
          <div style={{ flex: 1, position: 'relative', background: 'linear-gradient(180deg,#f8fafc,#eef2f7)' }}>
            {/* Step badge at top */}
            <div
              style={{
                position: 'absolute',
                top: 24,
                left: 44,
                right: 44,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div style={{ fontSize: 34, fontWeight: 850, color: '#0f172a' }}>
                {cueIndex === 0
                  ? '① 點兩下打開 dmg 安裝包'
                  : cueIndex === 1
                    ? '② 把 CycleEagleEye 拖進「應用程式」'
                    : '③ 從側邊欄按 ⏏ 退出安裝包'}
              </div>
            </div>

            {/* Arrow between source and Applications */}
            <svg width="1340" height="580" style={{ position: 'absolute', inset: 0 }}>
              <path
                d="M 480 285 L 740 285"
                stroke={cueIndex === 1 ? '#2563eb' : '#94a3b8'}
                strokeWidth="12"
                strokeDasharray="22 14"
                strokeLinecap="round"
              />
              <polygon points="735,258 785,285 735,312" fill={cueIndex === 1 ? '#2563eb' : '#94a3b8'} />
            </svg>

            {/* Ghost slot where app starts */}
            <div
              style={{
                position: 'absolute',
                left: 255,
                top: 185,
                width: 200,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                opacity: 0.35,
              }}
            >
              <div
                style={{
                  width: 148,
                  height: 148,
                  borderRadius: 34,
                  background: '#0b2532',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <BrandWheelIcon size={102} />
              </div>
              <div style={{ fontSize: 30, fontWeight: 800, marginTop: 14, color: '#334155' }}>CycleEagleEye</div>
            </div>

            {/* Applications folder target */}
            <div
              style={{
                position: 'absolute',
                left: 805,
                top: 175,
                width: 240,
                padding: '16px 12px',
                borderRadius: 28,
                background: dropped ? '#dcfce7' : cueIndex === 1 ? '#dbeafe' : 'transparent',
                border: cueIndex === 1 ? '6px solid #ef3b24' : '4px solid transparent',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
              }}
            >
              <div
                style={{
                  width: 156,
                  height: 148,
                  borderRadius: 26,
                  background: 'linear-gradient(180deg,#60a5fa,#2563eb)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 74,
                  color: 'white',
                  boxShadow: '0 10px 24px #2563eb44',
                }}
              >
                🅰️
              </div>
              <div style={{ fontSize: 34, fontWeight: 850, marginTop: 14, color: '#0f172a' }}>應用程式</div>
              {dropped && (
                <div style={{ fontSize: 30, fontWeight: 850, color: '#15803d', marginTop: 6 }}>✓ 已複製完成</div>
              )}
            </div>

            {/* Moving CycleEagleEye.app icon */}
            <div
              style={{
                position: 'absolute',
                left: iconX - 74,
                top: iconY - 50,
                width: 148,
                height: 148,
                borderRadius: 34,
                background: '#0b2532',
                border: `4px solid ${lime}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: cueIndex === 1 ? '0 22px 44px #0005' : '0 10px 20px #0003',
                transform: `scale(${cueIndex === 1 && !dropped ? 1.07 : dropped ? 0.72 : 1})`,
                opacity: dropped ? 0 : 1,
              }}
            >
              <BrandWheelIcon size={102} />
              {cueIndex === 1 && dragP > 0.25 && !dropped && (
                <div
                  style={{
                    position: 'absolute',
                    top: -14,
                    right: -14,
                    width: 46,
                    height: 46,
                    borderRadius: '50%',
                    background: '#22c55e',
                    color: 'white',
                    fontSize: 34,
                    fontWeight: 900,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '3px solid white',
                  }}
                >
                  +
                </div>
              )}
            </div>

            {/* Animated pointer */}
            {cueIndex === 1 && !dropped && <Pointer x={iconX + 26} y={iconY + 34} age={0.5} />}
          </div>
        </div>
        {cueIndex === 2 && <Pointer x={282} y={456} age={cueAge} />}
      </div>
    </AbsoluteFill>
  );
}

/** S05: 第一次打開被 Mac 擋下「強制打開」（繁中 macOS 示意動畫，定稿） */
export function GatekeeperAnim({ cueIndex, cueAge }: { cueIndex: number; cueAge: number }) {
  // cue 0-1: Blocked dialog + "不是病毒！"安心卡
  // cue 2: Explain unsigned open-source + red box on 「完成」, red X on 「移到垃圾桶」
  // cue 3: System Settings -> 隱私權與安全性 -> 安全性
  // cue 4: Click 「強制打開」 + login password dialog
  // cue 5: 「只要這一次！」badge highlighted
  const showSettings = cueIndex >= 3;
  const showOpenAnyway = cueIndex >= 4;
  const showDoneBadge = cueIndex >= 5;

  return (
    <AbsoluteFill style={{ background: BG, padding: '20px 64px', gap: 18 }}>
      <TopographicBg />
      <AnimBadge />

      {/* Top reassurance banner */}
      <div
        style={{
          position: 'relative',
          alignSelf: 'flex-start',
          width: 1580,
          padding: '14px 30px',
          borderRadius: 20,
          background: cueIndex <= 2 ? lime : '#17483b',
          color: cueIndex <= 2 ? ink : '#d9ffe2',
          border: `3px solid ${cueIndex <= 2 ? '#fff' : '#34d399'}`,
          fontSize: 35,
          fontWeight: 850,
        }}
      >
        🛡️ 不是病毒！免費開源沒買付費 Apple 簽章才會被 macOS 擋下（不要關閉系統安全設定）
      </div>

      {/* Two columns: Left = Gatekeeper Alert, Right = System Settings */}
      <div style={{ flex: 1, display: 'flex', gap: 36, position: 'relative', alignItems: 'stretch' }}>
        {/* Left: macOS Gatekeeper dialog */}
        <div
          style={{
            width: 660,
            borderRadius: 26,
            background: '#f4f5f7',
            color: '#1e293b',
            border: '3px solid #cbd5e1',
            padding: '28px 34px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: '0 20px 50px #0008',
            opacity: showSettings ? 0.72 : 1,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 96,
                height: 96,
                borderRadius: 24,
                background: '#0b2532',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
              }}
            >
              <BrandWheelIcon size={68} />
              <span
                style={{
                  position: 'absolute',
                  right: -12,
                  bottom: -8,
                  fontSize: 42,
                }}
              >
                ⚠️
              </span>
            </div>
            <div style={{ fontSize: 38, fontWeight: 900, textAlign: 'center' }}>無法打開「CycleEagleEye」</div>
            <div style={{ fontSize: 30, color: '#475569', textAlign: 'center', lineHeight: 1.4 }}>
              Apple 無法驗證「CycleEagleEye」是否不含惡意軟體。
            </div>
          </div>

          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* 移到垃圾桶 (red X) */}
            <div
              style={{
                position: 'relative',
                padding: '14px 20px',
                borderRadius: 14,
                background: '#e2e8f0',
                color: '#64748b',
                fontSize: 32,
                fontWeight: 750,
                textAlign: 'center',
                textDecoration: 'line-through',
              }}
            >
              移到垃圾桶
              <span
                style={{
                  position: 'absolute',
                  right: 18,
                  top: 8,
                  color: '#ef3b24',
                  fontSize: 36,
                  fontWeight: 900,
                }}
              >
                ✕ 別按這個
              </span>
            </div>
            {/* 完成 (red focus box) */}
            <div
              style={{
                padding: '15px 20px',
                borderRadius: 14,
                background: '#2563eb',
                color: 'white',
                fontSize: 34,
                fontWeight: 850,
                textAlign: 'center',
                border: cueIndex >= 2 && cueIndex <= 3 ? '6px solid #ef3b24' : '4px solid transparent',
                boxShadow: cueIndex >= 2 && cueIndex <= 3 ? '0 0 0 3px #fff' : 'none',
              }}
            >
              完成
            </div>
          </div>
        </div>

        {/* Right: macOS System Settings -> 隱私權與安全性 */}
        <div
          style={{
            flex: 1,
            borderRadius: 26,
            overflow: 'hidden',
            background: '#f8fafc',
            color: '#1e293b',
            border: showSettings ? `4px solid ${lime}` : '3px solid #475569',
            boxShadow: '0 20px 50px #0008',
            display: 'flex',
            flexDirection: 'column',
            opacity: showSettings ? 1 : 0.42,
            position: 'relative',
          }}
        >
          <MacTitleBar title=" 系統設定　›　隱私權與安全性" />
          <div style={{ flex: 1, display: 'flex' }}>
            {/* Settings Sidebar */}
            <div
              style={{
                width: 348,
                background: '#eef1f6',
                borderRight: '2px solid #cbd5e1',
                padding: '20px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              {['一般', '外觀', '網路', '隱私權與安全性'].map((item) => {
                const selected = item === '隱私權與安全性';
                return (
                  <div
                    key={item}
                    style={{
                      padding: '12px 16px',
                      borderRadius: 12,
                      fontSize: 28,
                      whiteSpace: 'nowrap',
                      fontWeight: selected ? 850 : 600,
                      background: selected ? '#2563eb' : 'transparent',
                      color: selected ? 'white' : '#334155',
                    }}
                  >
                    {selected ? '✋ ' : '⚙️ '}
                    {item}
                  </div>
                );
              })}
            </div>

            {/* Settings Content: 安全性 */}
            <div style={{ flex: 1, padding: '20px 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ fontSize: 34, fontWeight: 900, color: '#0f172a' }}>安全性（往下捲到底）</div>
              <div
                style={{
                  padding: '18px 24px',
                  borderRadius: 18,
                  background: 'white',
                  border: '2px solid #cbd5e1',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <div style={{ fontSize: 29, lineHeight: 1.38, color: '#334155' }}>
                  已阻擋「CycleEagleEye」的使用，因為其並非來自已識別的開發者。
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 18 }}>
                  <div
                    style={{
                      padding: '10px 26px',
                      borderRadius: 14,
                      background: showOpenAnyway ? '#2563eb' : '#e2e8f0',
                      color: showOpenAnyway ? 'white' : '#0f172a',
                      fontSize: 32,
                      fontWeight: 900,
                      border: showOpenAnyway ? '6px solid #ef3b24' : '2px solid #94a3b8',
                      boxShadow: showOpenAnyway ? '0 0 0 3px #fff' : 'none',
                    }}
                  >
                    強制打開
                  </div>
                </div>
              </div>

              {/* Password prompt overlay when cue >= 4 */}
              {showOpenAnyway && (
                <div
                  style={{
                    padding: '14px 22px',
                    borderRadius: 16,
                    background: '#0f172a',
                    color: 'white',
                    border: `3px solid ${lime}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 28,
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span>🔐 輸入登入密碼或 Touch ID 確認</span>
                  <span style={{ color: lime }}>完成！</span>
                </div>
              )}
            </div>
          </div>

          {showOpenAnyway && <Pointer x={985} y={272} age={cueAge} />}

          {/* Corner badge: 只要第一次 */}
          <div
            style={{
              position: 'absolute',
              right: 22,
              bottom: 14,
              padding: '8px 24px',
              borderRadius: 999,
              background: showDoneBadge ? lime : '#1e3a8a',
              color: showDoneBadge ? ink : 'white',
              fontSize: 30,
              fontWeight: 900,
              border: '3px solid white',
              boxShadow: '0 8px 22px #0006',
              transform: `scale(${showDoneBadge ? 1.05 : 1})`,
            }}
          >
            ★ 只要第一次，之後直接點兩下開啟
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S06: 第一次打開：設密碼＋自動下載台灣路網 → 2D 路線編輯器（透過 SlotFrame，待補新安裝包實拍） */
export function FirstRunShot({
  slots,
  cueIndex,
  cueAge,
  t,
}: {
  slots: V2SlotMap;
  cueIndex: number;
  cueAge: number;
  t: number;
}) {
  const showEditor = cueIndex >= 2;
  const pct = Math.min(92, Math.round(28 + t * 8));
  const doneMb = Math.round((V2_BUILD_INFO.roadNetworkDownloadMb * pct) / 100);

  const firstRunPlaceholder = (
    <div style={{ width: '100%', height: '100%', background: '#f8f5ef', color: '#1e293b', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <MacTitleBar title="CycleEagleEye — 歡迎 · 設定主辦人密碼" />
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingBottom: 56 }}>
        <div
          style={{
            width: 810,
            background: 'white',
            borderRadius: 22,
            border: '2px solid #e2ddd3',
            padding: '26px 40px',
            boxShadow: '0 10px 28px #0001',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ fontSize: 28, fontWeight: 800, color: '#b45309' }}>步驟 1：設定主辦人密碼</div>
          <div style={{ fontSize: 40, fontWeight: 900, color: '#0f172a' }}>歡迎使用 CycleEagleEye！</div>
          <div style={{ fontSize: 28, color: '#475569' }}>
            先設定一個主辦人密碼，之後登入後台、建立活動都要用它。
          </div>
          <div style={{ display: 'flex', gap: 20, marginTop: 4 }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 24, fontWeight: 700, marginBottom: 6 }}>主辦人密碼</div>
              <div style={{ padding: '12px 16px', borderRadius: 12, border: '2px solid #cbd5e1', fontSize: 28, color: '#334155', background: '#f8fafc' }}>
                ••••••••••••
              </div>
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 24, fontWeight: 700, marginBottom: 6 }}>再輸入一次</div>
              <div style={{ padding: '12px 16px', borderRadius: 12, border: '2px solid #cbd5e1', fontSize: 28, color: '#334155', background: '#f8fafc' }}>
                ••••••••••••
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginTop: 6 }}>
            <span style={{ fontSize: 24, color: '#64748b' }}>至少 8 個字，地圖與氣象金鑰可之後再填</span>
            <span style={{ padding: '10px 24px', borderRadius: 12, background: '#c2410c', color: 'white', fontSize: 28, fontWeight: 850, whiteSpace: 'nowrap' }}>
              儲存密碼，下一步
            </span>
          </div>
        </div>
      </div>

      {/* Bottom blue road network download bar (matches apps/desktop/src/brouterDownload.ts + statusPage.ts) */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: 68,
          background: '#1e3a8a',
          color: '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          padding: '0 32px',
          gap: 18,
          fontSize: 30,
          fontWeight: 750,
        }}
      >
        <span>⬇️</span>
        <span>
          第一次開啟：正在下載台灣路網 {pct}%（{doneMb} / {V2_BUILD_INFO.roadNetworkDownloadMb} MB）。下載完才能規劃路線，其他功能可以先用。
        </span>
      </div>
    </div>
  );

  const routeEditorPlaceholder = (
    <div style={{ width: '100%', height: '100%', background: '#f8f5ef', color: '#1e293b', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <MacTitleBar title="CycleEagleEye — 路線編輯器" />
      {/* App nav */}
      <div style={{ height: 54, background: 'white', borderBottom: '2px solid #e5e0d6', display: 'flex', alignItems: 'center', padding: '0 32px', gap: 28, fontSize: 28, fontWeight: 800 }}>
        <span style={{ color: '#0f172a' }}>CycleEagleEye</span>
        <span style={{ color: '#64748b', fontWeight: 600 }}>活動</span>
        <span style={{ color: '#c2410c', background: '#ffedd5', padding: '4px 16px', borderRadius: 10 }}>路線</span>
        <span style={{ color: '#64748b', fontWeight: 600 }}>設定</span>
      </div>
      <div style={{ flex: 1, display: 'flex', padding: 24, gap: 24 }}>
        {/* 2D Map canvas mock */}
        <div
          style={{
            flex: 1.6,
            borderRadius: 18,
            background: '#dce8d5',
            border: '2px solid #cbd5e1',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <svg width="100%" height="100%" viewBox="0 0 1100 500">
            <path d="M 0 380 Q 320 330 620 410 T 1100 350" stroke="#93c5fd" strokeWidth="36" fill="none" opacity="0.65" />
            <path d="M 110 390 C 260 320 420 220 560 250 S 810 140 970 120" stroke="#ea580c" strokeWidth="10" fill="none" strokeLinecap="round" />
            <circle cx="110" cy="390" r="18" fill="#16a34a" stroke="white" strokeWidth="5" />
            <circle cx="560" cy="250" r="14" fill="#2563eb" stroke="white" strokeWidth="4" />
            <circle cx="970" cy="120" r="18" fill="#dc2626" stroke="white" strokeWidth="5" />
          </svg>
          <div style={{ position: 'absolute', bottom: 14, right: 18, background: '#ffffffdd', padding: '4px 14px', borderRadius: 8, fontSize: 22, color: '#334155' }}>
            2D 路線編輯器示意
          </div>
        </div>
        {/* Right summary panel */}
        <div
          style={{
            flex: 0.72,
            borderRadius: 18,
            background: 'white',
            border: '2px solid #e2ddd3',
            padding: '24px 28px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 34, fontWeight: 900, color: '#0f172a' }}>路線規劃就緒</div>
            <div style={{ fontSize: 30, color: '#475569', marginTop: 14, lineHeight: 1.5 }}>
              距離：42.6 km
              <br />
              總爬升：580 m
              <br />
              沿公路車路線自動貼齊
            </div>
          </div>
          <div
            style={{
              padding: '16px 20px',
              borderRadius: 16,
              background: '#dcfce7',
              border: '3px solid #16a34a',
              color: '#166534',
              fontSize: 32,
              fontWeight: 900,
              textAlign: 'center',
            }}
          >
            ✓ 下載完成！馬上就能畫路線
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <AbsoluteFill style={{ background: BG, alignItems: 'center', justifyContent: 'center', padding: '24px 80px' }}>
      <SlotFrame
        slotId={showEditor ? 's06-route-editor' : 's06-first-run'}
        slots={slots}
        cueIndex={cueIndex}
        cueAge={cueAge}
        placeholder={showEditor ? routeEditorPlaceholder : firstRunPlaceholder}
      />
    </AbsoluteFill>
  );
}

/** S07: 對外網址四步引導（對齊現行 FunnelGuideCard.tsx，示意動畫即定稿） */
export function TailscaleGuideAnim({ cueIndex, cueAge }: { cueIndex: number; cueAge: number }) {
  // cue 0: 總覽 + 步驟 1 (去下載)
  // cue 1: 步驟 1 打勾 + 步驟 2 (打開 Tailscale 登入)
  // cue 2: 步驟 1-2 打勾 + 步驟 3 (開啟對外網址)
  // cue 3: 步驟 3 首次跳「打開啟用頁」＋右側 Tailscale 網站啟用卡
  // cue 4: 四步全完成，亮出對外主機網址 + 主辦人登入網址 + 底部大字安心條
  const doneUntil = cueIndex === 0 ? 0 : cueIndex === 1 ? 1 : cueIndex <= 3 ? 2 : 4;
  const steps = [
    {
      title: '安裝 Tailscale',
      doneText: '已安裝',
      body: (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
          <span style={{ fontSize: 28, color: '#475569' }}>從官網或 Mac App Store 安裝，裝好自動打勾</span>
          <span style={{ padding: '8px 22px', borderRadius: 12, background: '#c2410c', color: 'white', fontSize: 30, fontWeight: 850, border: cueIndex === 0 ? '5px solid #ef3b24' : 'none' }}>
            去下載 ↗
          </span>
        </div>
      ),
    },
    {
      title: '登入 Tailscale',
      doneText: '已登入',
      body: (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
          <span style={{ fontSize: 28, color: '#475569' }}>可用 Google／Apple／Microsoft 帳號登入一次</span>
          <span style={{ padding: '8px 22px', borderRadius: 12, background: '#c2410c', color: 'white', fontSize: 30, fontWeight: 850, border: cueIndex === 1 ? '5px solid #ef3b24' : 'none' }}>
            打開 Tailscale 登入
          </span>
        </div>
      ),
    },
    {
      title: '開啟對外網址',
      doneText: '已開啟',
      body:
        cueIndex === 3 ? (
          <div style={{ marginTop: 10, padding: '14px 18px', borderRadius: 14, background: '#fef9c3', border: '2px solid #eab308' }}>
            <div style={{ fontSize: 27, fontWeight: 800, color: '#713f12' }}>
              第一次使用要到 Tailscale 網站按一下「啟用」。啟用後回到這裡會自動接著開啟。
            </div>
            <div style={{ display: 'flex', gap: 14, marginTop: 10 }}>
              <span style={{ padding: '8px 22px', borderRadius: 12, background: '#c2410c', color: 'white', fontSize: 28, fontWeight: 850, border: '5px solid #ef3b24' }}>
                打開啟用頁 ↗
              </span>
              <span style={{ padding: '8px 20px', borderRadius: 12, background: 'white', border: '2px solid #cbd5e1', fontSize: 28, fontWeight: 700, color: '#334155' }}>
                再試一次
              </span>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
            <span style={{ fontSize: 28, color: '#475569' }}>按一下，這台電腦就會有對外網址</span>
            <span style={{ padding: '8px 22px', borderRadius: 12, background: '#c2410c', color: 'white', fontSize: 30, fontWeight: 850, border: cueIndex === 2 ? '5px solid #ef3b24' : 'none' }}>
              開啟對外網址
            </span>
          </div>
        ),
    },
    {
      title: '完成',
      doneText: '已開啟對外開放',
      body: (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span style={{ fontSize: 26, fontWeight: 800, color: '#334155', minWidth: 180 }}>對外主機網址</span>
            <code style={{ fontSize: 28, fontWeight: 800, background: '#f1f5f9', padding: '6px 16px', borderRadius: 10, color: '#0f172a', border: '2px solid #cbd5e1' }}>
              {V2_BUILD_INFO.demoPublicUrl}
            </code>
          </div>
          <div style={{ fontSize: 25, color: '#9a3412', fontWeight: 700 }}>
            ※ 不要直接分享主機網址，請分享各活動頁的「邀請連結」與「觀戰連結」
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span style={{ fontSize: 26, fontWeight: 800, color: '#334155', minWidth: 180 }}>主辦人登入網址</span>
            <code style={{ fontSize: 26, fontWeight: 700, background: '#f1f5f9', padding: '6px 14px', borderRadius: 10, color: '#0f172a' }}>
              {V2_BUILD_INFO.demoHostLoginUrl}
            </code>
            <span style={{ padding: '6px 16px', borderRadius: 10, background: '#c2410c', color: 'white', fontSize: 25, fontWeight: 800 }}>
              複製主辦人登入網址
            </span>
          </div>
        </div>
      ),
    },
  ];

  return (
    <AbsoluteFill style={{ background: BG, padding: '16px 68px 14px', gap: 16 }}>
      <TopographicBg />
      <AnimBadge />

      <div style={{ flex: 1, display: 'flex', gap: 28, position: 'relative' }}>
        {/* Main FunnelGuideCard mock */}
        <div
          style={{
            flex: 1.55,
            background: '#fdfaf5',
            color: '#1e293b',
            borderRadius: 24,
            border: doneUntil === 4 ? '4px solid #22c55e' : '3px solid #cbd5e1',
            padding: '20px 30px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            boxShadow: '0 18px 46px #0007',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 18 }}>
            <div style={{ fontSize: 38, fontWeight: 900 }}>對外網址</div>
            <div style={{ fontSize: 26, color: '#64748b', fontWeight: 600 }}>
              照順序做完四步，外面的車友和親友就能連進來。
            </div>
          </div>

          {steps.map((s, idx) => {
            const done = idx < doneUntil;
            const current = (doneUntil < 4 && idx === doneUntil) || (doneUntil === 4 && idx === 3);
            return (
              <div
                key={s.title}
                style={{
                  padding: current ? '14px 20px' : '10px 20px',
                  borderRadius: 16,
                  background: current ? 'white' : done ? '#f0fdf4' : '#f1f5f9',
                  border: current ? '3px solid #c2410c' : done ? '2px solid #86efac' : '2px solid #e2e8f0',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <span
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: '50%',
                      background: done ? '#16a34a' : current ? '#c2410c' : '#cbd5e1',
                      color: 'white',
                      fontSize: 24,
                      fontWeight: 900,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {done ? '✓' : idx + 1}
                  </span>
                  <span style={{ fontSize: 32, fontWeight: 850 }}>{s.title}</span>
                  {done && idx < 3 && (
                    <span style={{ fontSize: 26, fontWeight: 800, color: '#15803d', marginLeft: 8 }}>{s.doneText}</span>
                  )}
                </div>
                {current && s.body}
              </div>
            );
          })}
        </div>

        {/* Right contextual card (Tailscale approve site on cue 3, or step summary) */}
        <div
          style={{
            flex: 0.72,
            position: 'relative',
            borderRadius: 24,
            background: '#133542ee',
            border: cueIndex === 3 ? `4px solid ${lime}` : '3px solid #356774',
            padding: '54px 28px 24px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 18,
          }}
        >
          {cueIndex === 3 ? (
            <>
              <div style={{ fontSize: 34, fontWeight: 900, color: lime }}>Tailscale 網站啟用（只做一次）</div>
              <div style={{ background: 'white', color: '#0f172a', borderRadius: 18, padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ fontSize: 26, color: '#64748b' }}>login.tailscale.com</div>
                <div style={{ fontSize: 30, fontWeight: 900 }}>Enable Funnel for your tailnet?</div>
                <div style={{ alignSelf: 'flex-start', padding: '10px 26px', borderRadius: 12, background: '#2563eb', color: 'white', fontSize: 30, fontWeight: 850, border: '5px solid #ef3b24' }}>
                  Enable（啟用）
                </div>
              </div>
              <div style={{ fontSize: 28, color: ice }}>按完切回 CycleEagleEye，會自動完成開啟！</div>
              <Pointer x={215} y={368} age={cueAge} />
            </>
          ) : (
            <>
              <div style={{ fontSize: 38, fontWeight: 900, color: lime }}>四步全自動偵測</div>
              <div style={{ fontSize: 32, color: ice, lineHeight: 1.55 }}>
                • 不用進終端機打指令
                <br />
                • 每 4 秒自動偵測進度
                <br />
                • 活動連結自動套用對外網址
              </div>
            </>
          )}
        </div>
      </div>

      {/* Bottom big reassurance strip */}
      <div
        style={{
          position: 'relative',
          padding: '14px 32px',
          borderRadius: 20,
          background: cueIndex >= 4 ? lime : '#17483b',
          color: cueIndex >= 4 ? ink : '#d9ffe2',
          border: `4px solid ${cueIndex >= 4 ? '#fff' : '#34d399'}`,
          fontSize: 36,
          fontWeight: 900,
          textAlign: 'center',
        }}
      >
        ✓ 車友、補給車和親友的手機都不用裝 Tailscale，只有主辦人電腦需要！
      </div>
    </AbsoluteFill>
  );
}

/** S08: 程式開著，伺服器就開著（三格示意＋選單列「結束」＋頂端選單「重設主辦人密碼…」） */
export function ServerLifecycleCard({ cueIndex }: { cueIndex: number }) {
  // cue 0: col 0 (視窗開著＋綠燈＋防睡眠)
  // cue 1: col 1 (關視窗縮到選單列車輪圖示，綠燈還亮)
  // cue 2: col 2 (車輪圖示按「結束」才停)
  // cue 3: bottom card (忘記密碼？頂端選單「重設主辦人密碼…」)
  const cards = [
    {
      num: '①',
      title: '視窗開著＝伺服器開著',
      badge: '● 伺服器執行中（埠 3300）',
      badgeColor: '#16a34a',
      desc: '開著程式就自動防止 Mac 睡眠，活動中不中斷。',
    },
    {
      num: '②',
      title: '按視窗紅色 ✕ 不會停',
      badge: '● 縮到右上角車輪圖示繼續跑',
      badgeColor: '#16a34a',
      desc: '只關掉視窗不會關伺服器，一樣會防 Mac 睡眠。',
    },
    {
      num: '③',
      title: '從車輪圖示按「結束」',
      badge: '■ 這樣才算真正停止',
      badgeColor: '#dc2626',
      desc: '點選單列車輪圖示 → 選最下方「結束」即可關掉。',
    },
  ] as const;

  return (
    <AbsoluteFill style={{ background: BG, padding: '26px 64px 20px', gap: 22 }}>
      <TopographicBg />
      <div style={{ display: 'flex', gap: 28, flex: 1, position: 'relative' }}>
        {cards.map((c, i) => {
          const on = cueIndex === i;
          return (
            <div
              key={c.num}
              style={{
                flex: 1,
                borderRadius: 26,
                padding: '26px 28px',
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                border: on ? '4px solid #fff9' : '3px solid #356774',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontSize: 40, fontWeight: 900 }}>
                  {c.num} {c.title}
                </div>
                <div
                  style={{
                    marginTop: 16,
                    padding: '10px 18px',
                    borderRadius: 14,
                    background: on ? '#081d27' : '#0b2532',
                    color: c.badgeColor === '#16a34a' ? '#4ade80' : '#f87171',
                    fontSize: 30,
                    fontWeight: 850,
                  }}
                >
                  {c.badge}
                </div>
                <div style={{ fontSize: 32, lineHeight: 1.45, marginTop: 18, color: on ? '#10313d' : ice }}>
                  {c.desc}
                </div>
              </div>

              {/* Mini menu illustration matching apps/desktop/src/main.ts */}
              {i === 2 ? (
                <div
                  style={{
                    background: '#f8fafc',
                    color: '#0f172a',
                    borderRadius: 16,
                    padding: '12px 18px',
                    fontSize: 26,
                    fontWeight: 700,
                    border: '2px solid #cbd5e1',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ color: '#64748b' }}>伺服器執行中（埠 {V2_BUILD_INFO.defaultPort}）</div>
                  <div>打開儀表板</div>
                  <div>重設主辦人密碼…</div>
                  <div
                    style={{
                      marginTop: 4,
                      padding: '6px 12px',
                      borderRadius: 10,
                      background: '#fee2e2',
                      color: '#b91c1c',
                      fontWeight: 900,
                      border: on ? '4px solid #ef3b24' : '2px solid #fca5a5',
                    }}
                  >
                    結束
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: on ? '#081d2722' : '#0b253288',
                    borderRadius: 16,
                    padding: '14px 20px',
                  }}
                >
                  <span style={{ fontSize: 32, fontWeight: 800 }}>
                    {i === 0 ? '🔋 防睡眠啟動中' : '🔴 視窗已藏・選單列常駐'}
                  </span>
                  <BrandWheelIcon size={50} color={on ? ink : lime} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom password reset bar */}
      <div
        style={{
          position: 'relative',
          padding: '18px 34px',
          borderRadius: 20,
          background: cueIndex >= 3 ? lime : '#133542',
          color: cueIndex >= 3 ? ink : 'white',
          border: `4px solid ${cueIndex >= 3 ? '#fff' : '#356774'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 35,
          fontWeight: 850,
        }}
      >
        <span>🔑 忘記主辦人密碼？點頂端選單「CycleEagleEye → 重設主辦人密碼…」</span>
        <span style={{ fontSize: 32, color: cueIndex >= 3 ? '#10313d' : lime }}>選單列車輪圖示也找得到</span>
      </div>
    </AbsoluteFill>
  );
}

/** S09: 一張圖看懂架構（任意門）— 支援影片內 (1920×730) 與 README 獨立圖 (1920×1080) */
export function ArchitectureDiagram({
  cueIndex = 3,
  standalone = false,
}: {
  cueIndex?: number;
  standalone?: boolean;
}) {
  const hostOn = standalone || cueIndex === 0;
  const doorOn = standalone || cueIndex === 1;
  const usersOn = standalone || cueIndex >= 2;

  const roles = [
    ['🚴 車友', '車錶（Garmin／Karoo）或手機回報'],
    ['🚐 補給車', '司機用手機分享即時位置'],
    ['🏠 在家親友', '瀏覽器 3D 追車＋發聊天加油'],
    ['💼 上班親友', '點觀戰連結直接看戰況，免登入'],
  ] as const;

  return (
    <AbsoluteFill
      style={{
        background: BG,
        padding: standalone ? '56px 76px' : '26px 64px',
        justifyContent: 'space-between',
        color: 'white',
        fontFamily: '"PingFang TC", Arial, sans-serif',
      }}
    >
      <TopographicBg height={standalone ? 1080 : 730} />

      {standalone && (
        <div style={{ position: 'relative', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
            <BrandWheelIcon size={64} />
            <div style={{ fontSize: 64, fontWeight: 900 }}>CycleEagleEye 一張圖看懂架構</div>
          </div>
          <div style={{ fontSize: 34, color: lime, fontWeight: 800 }}>主辦人電腦＝伺服器・Tailscale＝任意門</div>
        </div>
      )}

      {/* Main 3-stage diagram */}
      <div
        style={{
          position: 'relative',
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 24,
          marginTop: standalone ? 28 : 0,
        }}
      >
        {/* Stage 1: Home Mac Server */}
        <div
          style={{
            width: 470,
            height: standalone ? 700 : 600,
            borderRadius: 30,
            background: hostOn && !standalone ? '#1c4f5e' : '#133542ee',
            border: hostOn ? `5px solid ${lime}` : '3px solid #356774',
            padding: '28px 28px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: hostOn ? '0 0 36px #c2fa5533' : 'none',
          }}
        >
          <div style={{ fontSize: 38, fontWeight: 900, color: lime, textAlign: 'center' }}>主辦人電腦＝伺服器</div>
          {/* House + Mac SVG */}
          <svg width="340" height="280" viewBox="0 0 340 280" fill="none">
            {/* Roof */}
            <path d="M24 128 L170 22 L316 128" stroke={lime} strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="52" y="122" width="236" height="142" rx="14" fill="#0d2632" stroke="#5b8b9b" strokeWidth="5" />
            {/* Mac inside house */}
            <rect x="98" y="146" width="144" height="86" rx="10" fill="#173e4c" stroke={lime} strokeWidth="4" />
            <circle cx="170" cy="189" r="22" stroke={lime} strokeWidth="4" />
            <circle cx="170" cy="189" r="5" fill={lime} />
            <rect x="82" y="236" width="176" height="12" rx="6" fill="#9eb8c2" />
          </svg>
          <div style={{ textAlign: 'left', fontSize: 32, lineHeight: 1.48, color: ice }}>
            <div>• 活動與路線存在自己電腦</div>
            <div>• 僅本機監聽 127.0.0.1</div>
            <div>• 設定與金鑰頁鎖本機開啟</div>
          </div>
        </div>

        {/* Connector arrow 1 */}
        <div style={{ fontSize: 56, color: lime, fontWeight: 900 }}>⇄</div>

        {/* Stage 2: Tailscale Magic Door */}
        <div
          style={{
            width: 525,
            height: standalone ? 700 : 600,
            borderRadius: 30,
            background: doorOn && !standalone ? '#3a1f47' : '#251c38ee',
            border: doorOn ? '5px solid #f472b6' : '3px solid #6b4c8c',
            padding: '28px 26px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: doorOn ? '0 0 38px #f472b644' : 'none',
          }}
        >
          <div style={{ fontSize: 38, fontWeight: 900, color: '#f9a8d4', textAlign: 'center' }}>Tailscale＝任意門</div>
          {/* Magic Door SVG */}
          <svg width="260" height="295" viewBox="0 0 260 295" fill="none">
            <rect x="44" y="16" width="172" height="264" rx="16" fill="#ec4899" stroke="#fbcfe8" strokeWidth="7" />
            <rect x="64" y="36" width="132" height="224" rx="10" fill="url(#portalGlow)" />
            <circle cx="178" cy="154" r="11" fill="#fde047" stroke="#713f12" strokeWidth="3" />
            <defs>
              <linearGradient id="portalGlow" x1="64" y1="36" x2="196" y2="260" gradientUnits="userSpaceOnUse">
                <stop stopColor="#c2fa55" />
                <stop offset="0.55" stopColor="#38bdf8" />
                <stop offset="1" stopColor="#1e3a8a" />
              </linearGradient>
            </defs>
          </svg>
          <div style={{ width: '100%', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 14,
                background: '#0b1c26',
                border: `3px solid ${lime}`,
                color: lime,
                fontSize: 22,
                fontWeight: 850,
                whiteSpace: 'nowrap',
              }}
            >
              🔒 {V2_BUILD_INFO.demoPublicUrl}
            </div>
            <div style={{ fontSize: 30, color: '#fbcfe8', fontWeight: 700 }}>HTTPS 加密只開放這個網頁</div>
          </div>
        </div>

        {/* Connector arrow 2 */}
        <div style={{ fontSize: 56, color: lime, fontWeight: 900 }}>⇄</div>

        {/* Stage 3: 4 user types walking in */}
        <div
          style={{
            flex: 1,
            height: standalone ? 700 : 600,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 16,
          }}
        >
          {roles.map(([title, desc]) => (
            <div
              key={title}
              style={{
                flex: 1,
                borderRadius: 22,
                padding: '16px 26px',
                background: usersOn && !standalone ? lime : '#194452',
                color: usersOn && !standalone ? ink : 'white',
                border: usersOn ? `4px solid ${standalone ? lime : '#fff9'}` : '3px solid #356774',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
              }}
            >
              <div style={{ fontSize: 36, fontWeight: 900 }}>{title}</div>
              <div style={{ fontSize: 30, marginTop: 4, color: usersOn && !standalone ? '#10313d' : ice }}>{desc}</div>
            </div>
          ))}
        </div>
      </div>

      {standalone && (
        <div
          style={{
            position: 'relative',
            marginTop: 28,
            padding: '16px 32px',
            borderRadius: 18,
            background: '#133542',
            border: `3px solid ${lime}`,
            fontSize: 28,
            fontWeight: 800,
            textAlign: 'center',
            color: lime,
          }}
        >
          <div style={{ lineHeight: 1.45 }}>
            只有主辦人電腦需要安裝程式與 Tailscale；車友、補給車、親友打開活動連結就能直接進入
            <br />
            <span style={{ color: ice }}>示範對外網址：{V2_BUILD_INFO.demoPublicUrl}</span>
          </div>
        </div>
      )}
    </AbsoluteFill>
  );
}

/** S10: 另外兩條路（請 AI 幫你裝 / 從原始碼 DIY） */
export function OtherPathsCard({ cueIndex }: { cueIndex: number }) {
  const aiOn = cueIndex <= 1;
  const diyOn = cueIndex >= 2;
  return (
    <AbsoluteFill style={{ background: BG, padding: '32px 68px', gap: 28 }}>
      <TopographicBg />
      <div style={{ fontSize: 56, fontWeight: 900, position: 'relative' }}>除了直接點 .dmg，還有另外兩條路</div>
      <div style={{ flex: 1, display: 'flex', gap: 38, position: 'relative' }}>
        {/* Left: AI install */}
        <div
          style={{
            flex: 1,
            borderRadius: 28,
            padding: '32px 36px',
            background: aiOn ? lime : '#194452',
            color: aiOn ? ink : 'white',
            border: aiOn ? '4px solid #fff9' : '3px solid #356774',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 44, fontWeight: 900 }}>② 請 AI 幫你裝</div>
            <div style={{ fontSize: 32, marginTop: 12, color: aiOn ? '#10313d' : ice }}>
              把 README 的一句話貼給 Claude Code、Codex 或 Cursor：
            </div>
            <div
              style={{
                marginTop: 20,
                padding: '20px 24px',
                borderRadius: 18,
                background: aiOn ? '#081d27' : '#0b2532',
                color: lime,
                fontSize: 30,
                fontWeight: 750,
                lineHeight: 1.45,
              }}
            >
              「請照 {V2_BUILD_INFO.repoPath} 的 DEPLOY_WITH_AI.md 幫我安裝 CycleEagleEye」
            </div>
          </div>
          <div
            style={{
              padding: '14px 22px',
              borderRadius: 16,
              background: '#166534',
              color: '#dcfce7',
              fontSize: 32,
              fontWeight: 850,
              textAlign: 'center',
              border: '3px solid #4ade80',
            }}
          >
            🛡️ 自動驗校驗碼・不關 Mac 安全設定・不用 sudo
          </div>
        </div>

        {/* Right: DIY source */}
        <div
          style={{
            flex: 1,
            borderRadius: 28,
            padding: '32px 36px',
            background: diyOn ? lime : '#194452',
            color: diyOn ? ink : 'white',
            border: diyOn ? '4px solid #fff9' : '3px solid #356774',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <div style={{ fontSize: 44, fontWeight: 900 }}>③ 從原始碼安裝・改造 DIY</div>
            <div style={{ fontSize: 32, marginTop: 12, color: diyOn ? '#10313d' : ice }}>
              想看程式或改造成跑步、登山、划船都可以：
            </div>
            <div
              style={{
                marginTop: 20,
                padding: '20px 24px',
                borderRadius: 18,
                background: diyOn ? '#081d27' : '#0b2532',
                color: '#e2e8f0',
                fontSize: 30,
                fontWeight: 750,
                lineHeight: 1.5,
                fontFamily: 'Menlo, monospace',
              }}
            >
              git clone https://{V2_BUILD_INFO.repoPath}.git
              <br />
              點兩下 安裝-Mac.command
            </div>
          </div>
          <div
            style={{
              padding: '14px 22px',
              borderRadius: 16,
              background: diyOn ? '#081d2722' : '#0b2532',
              color: diyOn ? ink : lime,
              fontSize: 32,
              fontWeight: 850,
              textAlign: 'center',
              border: `3px solid ${diyOn ? ink : '#356774'}`,
            }}
          >
            📜 MIT 開源授權，歡迎改造成自己要的樣子
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S11: 常見問題 FAQ（三題依序翻出高亮） */
export function FaqCard({ cueIndex }: { cueIndex: number }) {
  const activeIdx = cueIndex <= 1 ? 0 : cueIndex <= 3 ? 1 : 2;
  const faqs = [
    [
      'Q1 要花錢嗎？',
      '不用！免費開源',
      'MIT 開源、Tailscale 個人版免費；地圖／氣象／CCTV 金鑰全部選填。',
    ],
    [
      'Q2 電腦要一直開著嗎？',
      '活動期間開著就好',
      '程式會自動防睡眠；一般家用 50 Mbps 上傳即可撐住 200 人約騎團。',
    ],
    [
      'Q3 別人看得到我檔案嗎？',
      '完全看不到！',
      '只開放這個網頁服務，設定頁與金鑰鎖定僅限本機開啟（對外擋 403）。',
    ],
  ] as const;

  return (
    <AbsoluteFill style={{ background: BG, padding: '36px 68px' }}>
      <TopographicBg />
      <div style={{ fontSize: 58, fontWeight: 900, position: 'relative' }}>主辦人最常問的三個問題</div>
      <div style={{ display: 'flex', gap: 30, marginTop: 34, flex: 1, position: 'relative' }}>
        {faqs.map(([q, ans, detail], i) => {
          const on = activeIdx === i;
          const visible = i <= activeIdx;
          return (
            <div
              key={q}
              style={{
                flex: 1,
                borderRadius: 28,
                padding: '32px 32px',
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                border: on ? '4px solid #fff9' : '3px solid #356774',
                opacity: visible ? 1 : 0.35,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontSize: 38, fontWeight: 900, color: on ? '#10313d' : lime }}>{q}</div>
                <div style={{ fontSize: 46, fontWeight: 900, marginTop: 22 }}>{ans}</div>
              </div>
              <div style={{ fontSize: 33, lineHeight: 1.48, color: on ? '#10313d' : ice }}>{detail}</div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

/** S12: 片尾導引卡 */
export function OutroCard({ cueIndex }: { cueIndex: number }) {
  const nextOn = cueIndex >= 1;
  return (
    <AbsoluteFill style={{ background: BG, padding: '32px 72px', justifyContent: 'space-between' }}>
      <TopographicBg />

      {/* Top Windows/Linux status bar */}
      <div
        style={{
          position: 'relative',
          padding: '18px 32px',
          borderRadius: 20,
          background: !nextOn ? lime : '#133542',
          color: !nextOn ? ink : ice,
          border: `4px solid ${!nextOn ? '#fff' : '#356774'}`,
          fontSize: 35,
          fontWeight: 850,
          textAlign: 'center',
        }}
      >
        🪟 Windows、🐧 Linux 安裝包製作中（目前提供未實測原始碼腳本）
      </div>

      <div style={{ position: 'relative' }}>
        <div style={{ fontSize: 64, fontWeight: 900 }}>裝好電腦了，接下來看哪一支？</div>
        <div style={{ display: 'flex', gap: 38, marginTop: 28 }}>
          <div
            style={{
              flex: 1.15,
              borderRadius: 28,
              padding: '34px 40px',
              background: nextOn ? lime : '#194452',
              color: nextOn ? ink : 'white',
              border: nextOn ? '4px solid #fff9' : '3px solid #356774',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 50, fontWeight: 900, color: nextOn ? ink : lime }}>
              <span>V3（下一支推薦）</span>
              <span>🔑</span>
            </div>
            <div style={{ fontSize: 52, fontWeight: 900, marginTop: 22 }}>設定密碼與選填金鑰</div>
            <div style={{ fontSize: 35, marginTop: 14, color: nextOn ? '#10313d' : ice }}>
              設定主辦人密碼，挑選 3D 地形、氣象與沿線攝影機
            </div>
          </div>

          <div
            style={{
              flex: 0.9,
              borderRadius: 28,
              padding: '34px 40px',
              background: '#194452',
              color: 'white',
              border: '3px solid #356774',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 50, fontWeight: 900, color: lime }}>
              <span>V4</span>
              <span>🚩</span>
            </div>
            <div style={{ fontSize: 52, fontWeight: 900, marginTop: 22 }}>直接開團畫路線</div>
            <div style={{ fontSize: 35, marginTop: 14, color: ice }}>
              畫好公路車路線、建立活動、分享連結給車友
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}
