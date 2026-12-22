import React from 'react';
import { AbsoluteFill, Img, staticFile } from 'remotion';
import { clamp, ice, ink, lime, Pointer } from '../common/Desktop.js';

export function Guide({ outro, step }: { outro: boolean; step: number }) {
  const rows = outro
    ? [
        ['V5', '傳給車友', '車錶與 Traccar 連線', '🚴'],
        ['V6', '傳給司機', '補給車教學', '🚐'],
        ['V7', '騎完之後', '完騎紀念影片', '🎬'],
      ]
    : [
        ['01', '準備路線', '畫線或匯入'],
        ['02', '建立活動', '設定時間和規則'],
        ['03', '傳出連結', '邀請車友與親友'],
      ];
  return (
    <AbsoluteFill style={{ padding: '42px 70px', background: 'linear-gradient(115deg,#103944,#0c2834)' }}>
      <svg width={1920} height={730} style={{ position: 'absolute', inset: 0 }}>
        {Array.from({ length: 19 }, (_, i) => (
          <path
            key={i}
            d={`M950 ${-250 + i * 24} C1400 ${-80 + i * 18},1200 ${450 + i * 18},2100 ${260 + i * 32}`}
            stroke="#37606a"
            fill="none"
            strokeWidth={2}
          />
        ))}
      </svg>
      <div style={{ position: 'relative', fontWeight: 850, fontSize: 95, letterSpacing: -2 }}>
        {outro ? '下一支，傳給誰？' : '主辦人開團與畫路線'}
      </div>
      <div style={{ position: 'relative', fontSize: 45, color: ice, marginTop: 14 }}>
        {outro ? '車友、補給車司機和主辦人的下一步' : '開好第一場約騎，把連結傳出去。'}
      </div>
      <div style={{ display: 'flex', gap: 48, marginTop: 58 }}>
        {rows.map(([num, title, detail, icon], i) => {
          const active = i === step;
          return (
            <div
              key={num}
              style={{
                position: 'relative',
                flex: 1,
                borderRadius: 30,
                padding: '34px 40px',
                height: 332,
                color: active ? ink : 'white',
                background: active ? lime : '#183f4c',
                border: '2px solid ' + (active ? lime : '#38606c'),
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 58,
                  fontWeight: 800,
                  color: active ? ink : lime,
                }}
              >
                {num}
                <span>{icon ?? (i < 2 ? '→' : '✓')}</span>
              </div>
              <div style={{ fontSize: 64, fontWeight: 850, marginTop: 35 }}>{title}</div>
              <div style={{ fontSize: 39, marginTop: 14 }}>{detail}</div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

export function Strava({ step, age }: { step: number; age: number }) {
  return (
    <AbsoluteFill style={{ background: '#faf6f0', color: '#302117', padding: '60px 105px' }}>
      <div style={{ display: 'flex', gap: 34, alignItems: 'center', fontSize: 74, fontWeight: 850 }}>
        從 Strava 匯入
        <span
          style={{
            fontSize: 38,
            background: '#ffe2c5',
            color: '#932a00',
            padding: '8px 24px',
            borderRadius: 60,
          }}
        >
          示意
        </span>
      </div>
      <div style={{ display: 'flex', marginTop: 58, gap: 56 }}>
        <div
          style={{
            background: 'white',
            border: '3px solid #ebdacb',
            borderRadius: 28,
            padding: '42px 52px',
            width: 925,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 42,
              fontWeight: 750,
            }}
          >
            ①　連結帳號
            <div
              style={{
                color: step ? '#236448' : 'white',
                background: step ? '#d6f1dd' : '#bc4004',
                borderRadius: 18,
                padding: '20px 34px',
              }}
            >
              {step ? '已連結・小光' : '連結 Strava'}
            </div>
          </div>
          <div style={{ fontSize: 42, fontWeight: 750, marginTop: 50 }}>②　選擇路線</div>
          <div
            style={{
              marginTop: 26,
              border: '3px solid #e6d4c4',
              borderRadius: 22,
              padding: 28,
              fontSize: 45,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            河畔晨騎
            <div
              style={{
                background: step ? '#bc4004' : '#76675c',
                color: 'white',
                padding: '17px 48px',
                borderRadius: 18,
              }}
            >
              匯入
            </div>
          </div>
        </div>
        <div style={{ flex: 1, paddingTop: 24, fontSize: 50, fontWeight: 750, lineHeight: 1.45 }}>
          <div style={{ color: '#ac3700' }}>需要 Strava 訂閱</div>
          <div style={{ fontSize: 39, fontWeight: 500, marginBottom: 54 }}>訂閱後才能下載路線。</div>
          <div>只讀取路線</div>
          <div style={{ fontSize: 39, fontWeight: 500 }}>不會改動你的 Strava 資料。</div>
        </div>
      </div>
      <Pointer x={862} y={step ? 552 : 288} age={age} />
    </AbsoluteFill>
  );
}

export function Compare({ t }: { t: number }) {
  return (
    <AbsoluteFill style={{ padding: '80px 64px', background: '#113442' }}>
      <div style={{ fontSize: 68, fontWeight: 800 }}>分享之前，先看 Tailscale</div>
      <div style={{ display: 'flex', gap: 44, marginTop: 64 }}>
        {['closed', 'status'].map((name, i) => (
          <div
            key={name}
            style={{
              flex: 1,
              position: 'relative',
              overflow: 'hidden',
              borderRadius: 26,
              height: 358,
              background: '#faf6ef',
              color: ink,
              border: '6px solid ' + (i ? lime : '#ff9a58'),
              opacity: i ? 0.7 + 0.3 * clamp(t - 2) : 1,
            }}
          >
            <Img
              src={staticFile(name + '.png')}
              style={{ position: 'absolute', width: 1280 * 5.05, left: -365 * 5.05, top: -141 * 5.05 }}
            />
            <div
              style={{
                position: 'absolute',
                top: 182,
                width: '100%',
                height: 180,
                background: i ? lime : '#ffd6b9',
                fontSize: 42,
                fontWeight: 750,
                textAlign: 'center',
                paddingTop: 49,
              }}
            >
              {i ? 'https://demo-mac.example.ts.net' : '只有這台電腦看得到'}
            </div>
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
}
