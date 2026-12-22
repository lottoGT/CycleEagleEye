import React from 'react';
import { AbsoluteFill } from 'remotion';
import { ink, ice, lime, clamp } from '../common/Desktop.js';

export function Guide({ t, outro = false, next = false }: { t: number; outro?: boolean; next?: boolean }) {
  const items = outro
    ? [
        ['停好車再操作手機', '看地圖、讀訊息、回覆聊天室，都等停車後再做。', '🚗'],
        ['V7　製作紀念影片', '騎完後，跟著下一支教學留下這趟回憶。', '🎬'],
      ]
    : [
        ['主辦人', '每台車發一條專屬連結，最多 10 台。', '💻'],
        ['補給車司機', '免註冊，分享位置、看沿線情報。', '🚐'],
      ];
  return (
    <AbsoluteFill style={{ padding: '68px 94px', background: 'linear-gradient(115deg,#103944,#0c2834)' }}>
      <svg style={{ position: 'absolute', inset: 0 }} width="1920" height="730">
        {Array.from({ length: 20 }, (_, i) => (
          <path
            key={i}
            d={`M850 ${-330 + i * 23} C1320 ${-65 + i * 24} 1580 ${610 + i * 18} 2040 ${335 + i * 25}`}
            stroke="#37606a"
            fill="none"
            strokeWidth={2}
          />
        ))}
      </svg>
      <div style={{ fontSize: 92, fontWeight: 850, position: 'relative' }}>
        {outro ? (next ? '下一支　/　V7' : '行車安全第一') : '補給車　/　出發設定與沿線情報'}
      </div>
      <div style={{ display: 'flex', gap: 48, marginTop: 75 }}>
        {items.map(([title, detail, icon], i) => {
          const on = outro ? Number(next) === i : Number(t > 5.5) === i;
          return (
            <div
              key={title}
              style={{
                flex: 1,
                padding: '36px 48px',
                borderRadius: 32,
                position: 'relative',
                height: 370,
                background: on ? lime : '#194452',
                color: on ? ink : 'white',
                transform: 'translateY(' + (1 - clamp((t - 0.16 * i) / 0.45)) * 36 + 'px)',
              }}
            >
              <div style={{ fontSize: 68 }}>{icon}</div>
              <div style={{ fontWeight: 800, fontSize: 65, marginTop: 12 }}>{title}</div>
              <div style={{ color: on ? ink : ice, fontSize: 43, lineHeight: 1.4, marginTop: 20 }}>
                {detail}
              </div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}
