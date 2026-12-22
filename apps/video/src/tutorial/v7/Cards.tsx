import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, interpolate, staticFile } from 'remotion';
import { clamp, ice, ink, lime } from '../common/Desktop.js';

export const coral = '#ff5936';

export function rise(s: number, duration = 0.4): number {
  return interpolate(s, [0, duration], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
}

export function PhoneBezel({
  width,
  height,
  active = false,
  label,
  children,
}: {
  width: number;
  height: number;
  active?: boolean;
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
      {label ? (
        <div
          style={{
            fontSize: 34,
            fontWeight: 800,
            color: active ? ink : 'white',
            background: active ? lime : '#163c48',
            border: `2px solid ${active ? lime : '#3b6472'}`,
            borderRadius: 99,
            padding: '6px 26px',
            boxShadow: active ? '0 0 24px #c2fa5555' : 'none',
          }}
        >
          {label}
        </div>
      ) : null}
      <div
        style={{
          width,
          height,
          borderRadius: 42,
          background: '#061117',
          padding: 10,
          border: `4px solid ${active ? lime : '#6e8c96'}`,
          boxShadow: active
            ? '0 22px 48px #000a, 0 0 0 4px #c2fa5544'
            : '0 18px 42px #0008, 0 0 0 2px #14323e',
          position: 'relative',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            width: '100%',
            height: '100%',
            borderRadius: 30,
            overflow: 'hidden',
            position: 'relative',
            background: '#0d2530',
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** S01: Chapter card with side-by-side 3D Map & Illustrated vertical phones. */
export function IntroCard({ t, playbackRate }: { t: number; playbackRate: number }) {
  const u0 = rise(t - 0.1);
  const u1 = rise(t - 0.4);
  const highlightMap3d = t >= 4.2 && t < 6.8;
  const highlightCute = t >= 6.8;

  return (
    <AbsoluteFill style={{ background: 'linear-gradient(120deg,#0f3945 0%,#08222d 62%,#061822 100%)' }}>
      <svg width={1920} height={730} style={{ position: 'absolute', inset: 0, opacity: 0.24 }}>
        {Array.from({ length: 16 }, (_, i) => (
          <path
            key={i}
            d={`M-80 ${120 + i * 38} C480 ${-60 + i * 32}, 1100 ${520 + i * 26}, 2020 ${160 + i * 34}`}
            fill="none"
            stroke="#59aeb8"
            strokeWidth={2}
          />
        ))}
      </svg>

      {/* Left: Two vertical recap phones side-by-side */}
      <div
        style={{
          position: 'absolute',
          left: 68,
          top: 26,
          display: 'flex',
          gap: 36,
          alignItems: 'flex-start',
          opacity: u0,
          transform: `translateY(${(1 - u0) * 18}px)`,
        }}
      >
        <PhoneBezel width={332} height={588} active={highlightMap3d} label="🗺 3D 地圖版">
          <OffthreadVideo
            muted
            playbackRate={playbackRate}
            src={staticFile('map3d-clip.mp4')}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </PhoneBezel>
        <PhoneBezel width={332} height={588} active={highlightCute} label="🎨 手繪版">
          <OffthreadVideo
            muted
            playbackRate={playbackRate}
            src={staticFile('cute-clip.mp4')}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </PhoneBezel>
      </div>

      {/* Right: Chapter title & goals */}
      <div
        style={{
          position: 'absolute',
          left: 834,
          top: 72,
          right: 68,
          opacity: u1,
          transform: `translateY(${(1 - u1) * 18}px)`,
        }}
      >
        <div
          style={{
            display: 'inline-block',
            fontSize: 34,
            fontWeight: 800,
            color: ink,
            background: lime,
            padding: '8px 26px',
            borderRadius: 99,
          }}
        >
          V7　・　完騎紀念影片
        </div>
        <div
          style={{
            fontSize: 82,
            fontWeight: 900,
            lineHeight: 1.15,
            marginTop: 26,
            letterSpacing: -1.5,
          }}
        >
          兩種直式短片
          <br />
          留住整趟約騎
        </div>
        <div
          style={{
            marginTop: 34,
            background: '#133a47dd',
            border: '2px solid #356775',
            borderLeft: `10px solid ${lime}`,
            borderRadius: 22,
            padding: '24px 30px',
            fontSize: 38,
            lineHeight: 1.45,
            fontWeight: 650,
          }}
        >
          <span style={{ color: lime, fontWeight: 800 }}>看完你會：</span>
          產出、下載並分享你們的完騎短片
        </div>
        <div style={{ display: 'flex', gap: 22, marginTop: 28 }}>
          {['1080×1920 直式', 'Mac 開箱即用', '無 Google 圖磚'].map((tag) => (
            <div
              key={tag}
              style={{
                fontSize: 32,
                fontWeight: 700,
                color: ice,
                background: '#11303c',
                border: '2px solid #2d5563',
                borderRadius: 16,
                padding: '10px 22px',
              }}
            >
              {tag}
            </div>
          ))}
        </div>
      </div>

      <div
        style={{
          position: 'absolute',
          right: 68,
          bottom: 14,
          fontSize: 32,
          color: '#a8cbd2',
        }}
      >
        © OpenStreetMap contributors ・ AWS Terrain Tiles
      </div>
    </AbsoluteFill>
  );
}

/** S02: Side-by-side enlarged comparison of 3D Map vs Illustrated + Nano Banana 3 photo freeze-frame. */
export function StyleCompare({
  t,
  cuteStart,
  photoStart,
  playbackRate,
}: {
  t: number;
  cuteStart: number;
  photoStart: number;
  playbackRate: number;
}) {
  const map3dActive = t < cuteStart;
  const cuteActive = t >= cuteStart;
  const showPhoto = t >= photoStart - 0.15;
  const photoAge = t - (photoStart - 0.15);
  const photoAlpha = showPhoto ? rise(photoAge, 0.35) : 0;
  const secondPhoto = photoAge > 2.4;

  return (
    <AbsoluteFill style={{ background: 'linear-gradient(125deg,#0d323e,#071c26)' }}>
      {/* Left Half: 3D Map Edition */}
      <div
        style={{
          position: 'absolute',
          left: 52,
          top: 16,
          width: 890,
          height: 642,
          borderRadius: 30,
          background: map3dActive ? '#143c4a' : '#0d2934',
          border: `4px solid ${map3dActive ? lime : '#294c59'}`,
          padding: '20px 28px',
          display: 'flex',
          gap: 30,
          alignItems: 'center',
          boxSizing: 'border-box',
          opacity: map3dActive ? 1 : 0.72,
        }}
      >
        <PhoneBezel width={324} height={576} active={map3dActive}>
          <OffthreadVideo
            muted
            playbackRate={playbackRate}
            src={staticFile('map3d-clip.mp4')}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </PhoneBezel>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 20 }}>
          <div style={{ fontSize: 52, fontWeight: 900, color: map3dActive ? lime : 'white' }}>🗺 3D 地圖版</div>
          <div style={{ fontSize: 36, color: ice, lineHeight: 1.4, fontWeight: 600 }}>
            沿 3D 山路與地形軌跡飛越，完整重現爬坡與配速
          </div>
          <div
            style={{
              background: '#0b222c',
              borderRadius: 20,
              padding: '20px 24px',
              borderLeft: `8px solid ${lime}`,
              fontSize: 35,
              lineHeight: 1.5,
              fontWeight: 700,
            }}
          >
            <div>・公版跟領騎人</div>
            <div>・個人版跟自己</div>
            <div style={{ color: ice, fontWeight: 500, marginTop: 6 }}>1080×1920・約 1.5 分</div>
          </div>
        </div>
      </div>

      {/* Right Half: Illustrated Edition + Photo Polaroid Insert */}
      <div
        style={{
          position: 'absolute',
          right: 52,
          top: 16,
          width: 890,
          height: 642,
          borderRadius: 30,
          background: cuteActive ? '#143c4a' : '#0d2934',
          border: `4px solid ${cuteActive ? lime : '#294c59'}`,
          padding: '20px 28px',
          display: 'flex',
          gap: 30,
          alignItems: 'center',
          boxSizing: 'border-box',
          opacity: cuteActive ? 1 : 0.72,
        }}
      >
        <PhoneBezel width={324} height={576} active={cuteActive}>
          <OffthreadVideo
            muted
            playbackRate={playbackRate}
            src={staticFile('cute-clip.mp4')}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
          {showPhoto ? (
            <AbsoluteFill
              style={{
                background: `rgba(12, 26, 38, ${(photoAlpha * 0.48).toFixed(3)})`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 18,
              }}
            >
              <div
                style={{
                  width: '100%',
                  background: '#fffdf7',
                  borderRadius: 18,
                  padding: '12px 12px 18px',
                  boxShadow: '0 18px 42px #0009',
                  opacity: photoAlpha,
                  transform: `scale(${(0.9 + 0.1 * photoAlpha).toFixed(3)}) rotate(${secondPhoto ? '1.2deg' : '-1.4deg'})`,
                  color: '#1b303c',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 18,
                    fontWeight: 800,
                    marginBottom: 8,
                    color: '#2b5568',
                  }}
                >
                  <span>{secondPhoto ? '路線 3.45 km' : '路線 1.85 km'}</span>
                  <span>拍攝：小光</span>
                </div>
                <Img
                  src={staticFile(secondPhoto ? 'photo-bikes.jpg' : 'photo-coast.jpg')}
                  style={{ width: '100%', height: 190, objectFit: 'cover', borderRadius: 10 }}
                />
                <div style={{ fontSize: 21, fontWeight: 800, marginTop: 10, textAlign: 'center' }}>
                  {secondPhoto ? '觀景台補給休息' : '蘇花海岸爬坡晨光！'}
                </div>
              </div>
            </AbsoluteFill>
          ) : null}
        </PhoneBezel>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
          <div style={{ fontSize: 52, fontWeight: 900, color: cuteActive ? lime : 'white' }}>🎨 手繪版</div>
          <div style={{ fontSize: 36, color: ice, lineHeight: 1.4, fontWeight: 600 }}>
            可愛手繪動畫風團騎，帶出沿途地標與車友名牌
          </div>
          <div
            style={{
              background: '#0b222c',
              borderRadius: 20,
              padding: '20px 24px',
              borderLeft: `8px solid ${showPhoto ? '#ff8b3d' : lime}`,
              fontSize: 35,
              lineHeight: 1.5,
              fontWeight: 700,
            }}
          >
            <div>・穿插車友沿途照片</div>
            <div>・停格明信片回憶</div>
            <div style={{ color: ice, fontWeight: 500, marginTop: 6 }}>不重算 3D・秒速合成</div>
          </div>
        </div>
      </div>

      <div
        style={{
          position: 'absolute',
          left: 56,
          bottom: 18,
          fontSize: 32,
          color: '#a8cbd2',
        }}
      >
        © OpenStreetMap contributors ・ AWS Terrain Tiles（示範活動實產，不含 Google 3D 圖磚）
      </div>
    </AbsoluteFill>
  );
}

/** S06: Real `recap-waiting-map.png` screenshot with animated red highlight callouts. */
export function WaitingMapCard({ t, statusAt, retryAt }: { t: number; statusAt: number; retryAt: number }) {
  const showStatusBox = t >= statusAt - 0.15;
  const showHintBox = t >= retryAt - 0.15;

  return (
    <AbsoluteFill style={{ background: 'linear-gradient(125deg,#0f3542,#071d27)', padding: '36px 60px' }}>
      <div style={{ display: 'flex', gap: 46, height: '100%', alignItems: 'center' }}>
        {/* Left: Actual screenshot `recap-waiting-map.png` */}
        <div
          style={{
            position: 'relative',
            width: 1140,
            height: 552,
            borderRadius: 28,
            overflow: 'hidden',
            background: '#faf6ef',
            boxShadow: '0 22px 54px #0009',
            border: '4px solid #35606e',
          }}
        >
          <Img
            src={staticFile('recap-waiting-map.png')}
            style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#faf6ef' }}
          />
          {showStatusBox ? (
            <div
              style={{
                position: 'absolute',
                left: 36,
                top: 232,
                width: 1068,
                height: 126,
                borderRadius: 18,
                border: `7px solid ${coral}`,
                boxShadow: '0 0 0 4px #fffb',
                opacity: rise(t - (statusAt - 0.15), 0.25),
              }}
            />
          ) : null}
          {showHintBox ? (
            <div
              style={{
                position: 'absolute',
                left: 42,
                top: 370,
                width: 1054,
                height: 52,
                borderRadius: 14,
                border: `7px solid #ff9922`,
                boxShadow: '0 0 0 4px #fffb',
                opacity: rise(t - (retryAt - 0.15), 0.25),
              }}
            />
          ) : null}
        </div>

        {/* Right: Clear takeaway cards */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 28 }}>
          <div
            style={{
              background: '#133a48',
              borderRadius: 26,
              padding: '30px 32px',
              border: `3px solid ${showHintBox ? lime : '#35606e'}`,
            }}
          >
            <div style={{ fontSize: 44, fontWeight: 900, color: lime }}>🔄 背景自動重試</div>
            <div style={{ fontSize: 35, lineHeight: 1.48, marginTop: 14, color: 'white', fontWeight: 600 }}>
              公用 Overpass 忙碌時自動排程重試，資料齊了就接續出片，不用一直重按！
            </div>
          </div>
          <div
            style={{
              background: '#11303d',
              borderRadius: 26,
              padding: '28px 32px',
              border: '3px solid #2e5664',
            }}
          >
            <div style={{ fontSize: 40, fontWeight: 850, color: '#ffd06b' }}>💡 想省去等待？</div>
            <div style={{ fontSize: 34, lineHeight: 1.45, marginTop: 12, color: ice }}>
              到「設定」先下載離線台灣地圖（約 150 MB），長途路線也能秒讀圖資。
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S08: macOS Finder folder organization schematic + No Google Tiles / Remotion License cards. */
export function FinderAndLicense({ t, licenseAt }: { t: number; licenseAt: number }) {
  const showLicense = t >= licenseAt - 0.2;
  const files = [
    ['公版-手繪版.mp4', '18.4 MB', '手繪公版'],
    ['公版-3D地圖版.mp4', '11.2 MB', '3D 公版'],
    ['個人版-小光-3D地圖版.mp4', '11.8 MB', '個人版'],
    ['照片版-小光-手繪版.mp4', '20.6 MB', '照片版'],
  ] as const;

  return (
    <AbsoluteFill style={{ background: 'linear-gradient(125deg,#0f3542,#071c26)', padding: '32px 58px' }}>
      <div style={{ display: 'flex', gap: 44, height: '100%', alignItems: 'center' }}>
        {/* Left: macOS Finder window */}
        <div
          style={{
            width: 1030,
            height: 640,
            borderRadius: 24,
            overflow: 'hidden',
            background: '#f7f9fb',
            color: '#10242e',
            boxShadow: '0 24px 60px #000a',
            border: `4px solid ${!showLicense ? lime : '#406572'}`,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* Window titlebar */}
          <div
            style={{
              height: 68,
              background: '#e5ecf0',
              borderBottom: '2px solid #cbd7df',
              display: 'flex',
              alignItems: 'center',
              padding: '0 26px',
              gap: 14,
            }}
          >
            {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
              <div key={c} style={{ width: 20, height: 20, borderRadius: 99, background: c }} />
            ))}
            <div style={{ marginLeft: 18, fontSize: 32, fontWeight: 800, color: '#213a47' }}>
              📁 2026-12-17 週六晨騎示範團
            </div>
            <div
              style={{
                marginLeft: 'auto',
                fontSize: 28,
                fontWeight: 700,
                background: '#d5e5ee',
                color: '#204556',
                padding: '4px 16px',
                borderRadius: 10,
              }}
            >
              示意
            </div>
          </div>

          {/* Breadcrumb path bar */}
          <div
            style={{
              background: '#eef3f6',
              borderBottom: '2px solid #d7e2e8',
              padding: '12px 28px',
              fontSize: 32,
              color: '#3c5866',
              fontWeight: 650,
            }}
          >
            💾 CycleSSD　›　紀念影片　›　2026-12-17 週六晨騎示範團
          </div>

          {/* File rows */}
          <div style={{ padding: '20px 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {files.map(([name, size, tag], i) => {
              const u = rise(t - 0.15 - i * 0.22);
              return (
                <div
                  key={name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    padding: '16px 22px',
                    borderRadius: 16,
                    background: i % 2 === 0 ? '#ffffff' : '#eef5f8',
                    border: '2px solid #d8e5ec',
                    opacity: u,
                    transform: `translateX(${(1 - u) * 24}px)`,
                  }}
                >
                  <span style={{ fontSize: 36, marginRight: 16 }}>🎬</span>
                  <span style={{ fontSize: 34, fontWeight: 750, color: '#0d2633' }}>{name}</span>
                  <span
                    style={{
                      marginLeft: 'auto',
                      fontSize: 32,
                      fontWeight: 700,
                      color: '#255c47',
                      background: '#dcf3e8',
                      padding: '4px 16px',
                      borderRadius: 99,
                      marginRight: 16,
                    }}
                  >
                    {tag}
                  </span>
                  <span style={{ fontSize: 32, color: '#4f6b78', fontWeight: 600, minWidth: 132, textAlign: 'right' }}>
                    {size}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Two compliance / license cards */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 32 }}>
          <div
            style={{
              background: '#133a47',
              borderRadius: 28,
              padding: '32px 34px',
              border: `4px solid ${!showLicense ? lime : '#35606e'}`,
              boxShadow: !showLicense ? '0 0 28px #c2fa5533' : 'none',
            }}
          >
            <div style={{ fontSize: 44, fontWeight: 900, color: lime }}>✅ 不含 Google 3D 圖磚</div>
            <div style={{ fontSize: 36, lineHeight: 1.45, marginTop: 14, color: 'white', fontWeight: 600 }}>
              採用開放地圖與地形圖資，完騎短片可安心公開分享！
            </div>
          </div>

          <div
            style={{
              background: showLicense ? '#193f4c' : '#11303c',
              borderRadius: 28,
              padding: '32px 34px',
              border: `4px solid ${showLicense ? '#ffb84d' : '#2f5766'}`,
              boxShadow: showLicense ? '0 0 32px #ffb84d44' : 'none',
            }}
          >
            <div style={{ fontSize: 44, fontWeight: 900, color: '#ffc966' }}>📄 Remotion 授權提醒</div>
            <div style={{ fontSize: 35, lineHeight: 1.48, marginTop: 14, color: 'white', fontWeight: 600 }}>
              個人、3 人以內公司與非營利免費使用；
              <br />
              其他企業請見{' '}
              <span style={{ color: lime, fontWeight: 800 }}>remotion.dev/license</span>
            </div>
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** S09: 7-video tutorial series thumbnail wall + GitHub MIT badge + closing wish. */
export function SeriesOutro({ t, openSourceAt, wishAt }: { t: number; openSourceAt: number; wishAt: number }) {
  const videos = [
    { id: 'V1', title: '這是什麼', sub: '手機觀戰與亮點', thumb: 'thumb-v1.png' },
    { id: 'V2', title: '安裝與對外開放', sub: 'Mac 桌面包＋Funnel', thumb: null },
    { id: 'V3', title: '選用金鑰設定', sub: '地圖・氣象・TDX', thumb: null },
    { id: 'V4', title: '主辦人開團畫線', sub: '路線・開團・分享', thumb: 'thumb-v4.png' },
    { id: 'V5', title: '車錶與 Traccar', sub: 'Karoo・Garmin・手機', thumb: null },
    { id: 'V6', title: '補給車教學', sub: '定位與即時調度', thumb: null },
    { id: 'V7', title: '完騎紀念影片', sub: '3D 地圖版＆手繪版', thumb: 'photo-coast.jpg', active: true },
  ];
  const githubActive = t >= openSourceAt - 0.2;
  const wishActive = t >= wishAt - 0.2;

  return (
    <AbsoluteFill style={{ background: ink }}>
      <Img
        src={staticFile('s09-bg.jpg')}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.42 }}
      />
      <AbsoluteFill
        style={{
          background: 'linear-gradient(180deg, rgba(7,27,38,0.82) 0%, rgba(7,27,38,0.68) 65%, rgba(7,27,38,0.88) 100%)',
        }}
      />

      <AbsoluteFill style={{ padding: '26px 56px', boxSizing: 'border-box' }}>
        {/* 4x2 grid: 7 tutorials + 1 GitHub MIT card */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: 22,
          }}
        >
          {videos.map((v, idx) => {
            const u = rise(t - 0.08 * idx, 0.35);
            return (
              <div
                key={v.id}
                style={{
                  position: 'relative',
                  height: 254,
                  borderRadius: 22,
                  overflow: 'hidden',
                  background: v.active ? '#1a4a58' : '#10313e',
                  border: `4px solid ${v.active ? lime : '#356170'}`,
                  boxShadow: v.active ? '0 0 28px #c2fa5544' : '0 10px 26px #0006',
                  opacity: u,
                  transform: `translateY(${(1 - u) * 16}px)`,
                }}
              >
                {v.thumb ? (
                  <>
                    <Img
                      src={staticFile(v.thumb)}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        opacity: 0.42,
                      }}
                    />
                    <AbsoluteFill
                      style={{
                        background: 'linear-gradient(180deg, rgba(8,29,39,0.5) 0%, rgba(8,29,39,0.88) 100%)',
                      }}
                    />
                  </>
                ) : (
                  <AbsoluteFill
                    style={{
                      background: 'linear-gradient(135deg, #164454 0%, #0d2b37 100%)',
                    }}
                  />
                )}
                <div style={{ position: 'relative', padding: '20px 24px', height: '100%', boxSizing: 'border-box' }}>
                  <div
                    style={{
                      display: 'inline-block',
                      fontSize: 32,
                      fontWeight: 900,
                      color: v.active ? ink : lime,
                      background: v.active ? lime : '#0b222c',
                      padding: '4px 18px',
                      borderRadius: 12,
                    }}
                  >
                    {v.id}
                  </div>
                  <div style={{ fontSize: 40, fontWeight: 900, marginTop: 22, color: 'white' }}>{v.title}</div>
                  <div style={{ fontSize: 32, color: ice, marginTop: 10, fontWeight: 500 }}>{v.sub}</div>
                </div>
              </div>
            );
          })}

          {/* 8th slot: Open Source GitHub Card */}
          <div
            style={{
              height: 254,
              borderRadius: 22,
              background: githubActive ? lime : '#133a47',
              color: githubActive ? ink : 'white',
              border: `4px solid ${lime}`,
              padding: '20px 24px',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              boxShadow: githubActive ? '0 0 32px #c2fa5566' : 'none',
            }}
          >
            <div style={{ fontSize: 34, fontWeight: 900 }}>MIT 免費開源</div>
            <div
              style={{
                fontSize: 32,
                fontWeight: 800,
                marginTop: 14,
                wordBreak: 'break-all',
                lineHeight: 1.25,
              }}
            >
              github.com/lottoGT/
              <br />
              CycleEagleEye
            </div>
            <div style={{ fontSize: 32, marginTop: 12, fontWeight: 650, opacity: 0.9 }}>歡迎開團・fork 改造</div>
          </div>
        </div>

        {/* Bottom closing wish banner */}
        <div
          style={{
            marginTop: 24,
            height: 118,
            borderRadius: 24,
            background: wishActive ? 'rgba(194, 250, 85, 0.18)' : 'rgba(14, 46, 58, 0.86)',
            border: `3px solid ${wishActive ? lime : '#396877'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 24,
            fontSize: 52,
            fontWeight: 900,
            color: wishActive ? lime : 'white',
            letterSpacing: 1,
          }}
        >
          <span>🚴</span>
          <span>祝大家平安完騎、騎得開心！</span>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
