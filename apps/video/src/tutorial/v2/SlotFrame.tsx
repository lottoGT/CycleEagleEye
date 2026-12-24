import React from 'react';
import { Img, OffthreadVideo, interpolate, staticFile } from 'remotion';
import { clamp, ink, lime } from '../common/Desktop.js';
import { getV2SlotSpec, type V2SlotId, type V2SlotMap } from './slots.js';

/**
 * 待補鏡頭的可替換素材格（SlotFrame）。
 *
 * - 當 `slots[slotId]` 存在真實檔案（png/jpg/webp/mp4）時，自動渲染該素材並移除「示意畫面」角標。
 * - 當尚未放入真實檔案時，渲染 `placeholder` 並在右上角醒目標註「示意畫面」。
 * - 不論使用真實素材或示意畫面，都會依 `slots.ts` 定義的紅框座標在對應 cue 時間點亮起紅框。
 */
export function SlotFrame({
  slotId,
  slots,
  cueIndex,
  cueAge,
  placeholder,
  badgeText = '示意畫面',
  bottomNote,
}: {
  slotId: V2SlotId;
  slots: V2SlotMap;
  cueIndex: number;
  cueAge: number;
  placeholder: React.ReactNode;
  badgeText?: string;
  bottomNote?: React.ReactNode;
}) {
  const spec = getV2SlotSpec(slotId);
  const media = slots[slotId];
  const activeFocus = spec.focuses.find((f) => cueIndex >= f.fromCue && cueIndex <= f.toCue);
  const focusAlpha = interpolate(clamp(cueAge / 0.25), [0, 1], [0.15, 1]);

  return (
    <div
      style={{
        position: 'relative',
        width: spec.width,
        height: spec.height,
        borderRadius: 24,
        overflow: 'hidden',
        border: media ? `4px solid ${lime}` : '4px solid #356774',
        boxShadow: '0 16px 42px #0008',
        background: '#0d222e',
      }}
    >
      {media ? (
        media.kind === 'video' ? (
          <OffthreadVideo
            src={staticFile(media.file)}
            muted
            style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#0b1820' }}
          />
        ) : (
          <Img
            src={staticFile(media.file)}
            style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#0b1820' }}
          />
        )
      ) : (
        placeholder
      )}

      {/* 依旁白 cue 座標疊加紅框 */}
      {activeFocus && (
        <div
          style={{
            position: 'absolute',
            left: activeFocus.rect[0],
            top: activeFocus.rect[1],
            width: activeFocus.rect[2],
            height: activeFocus.rect[3],
            border: '7px solid #ef3b24',
            borderRadius: 18,
            boxShadow: '0 0 0 3px #fffb, 0 6px 24px #ef3b2455',
            opacity: focusAlpha,
            pointerEvents: 'none',
          }}
        >
          {activeFocus.label && (
            <div
              style={{
                position: 'absolute',
                right: 12,
                top: activeFocus.rect[1] > 70 ? -52 : activeFocus.rect[3] + 10,
                background: '#ef3b24',
                color: 'white',
                fontSize: 32,
                fontWeight: 800,
                padding: '4px 18px',
                borderRadius: 12,
                whiteSpace: 'nowrap',
                boxShadow: '0 4px 14px #0006',
              }}
            >
              {activeFocus.label}
            </div>
          )}
        </div>
      )}

      {/* 未替換真實素材時於右上角顯示「示意畫面」角標 */}
      {!media && (
        <div
          style={{
            position: 'absolute',
            top: 16,
            right: 18,
            background: '#fbbf24',
            color: ink,
            fontSize: 32,
            fontWeight: 850,
            padding: '6px 20px',
            borderRadius: 999,
            boxShadow: '0 4px 16px #0006',
            border: '2px solid #fff8',
          }}
        >
          {badgeText}
        </div>
      )}

      {bottomNote}
    </div>
  );
}
