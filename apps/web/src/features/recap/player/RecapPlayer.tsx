/**
 * 回顧動畫播放器核心元件：整合時間軸、3D 場景、照片彈出卡、終點煙火、成績卡與播放控制。
 *
 * - 一般網頁模式：自動播放，提供播放／暫停、拖動進度條、重播與返回按鈕。
 * - 固定步長渲染模式（?render=1）：隱藏所有控制項、固定直式比例（1080×1920 或依視窗等比縮放）、
 *   不隨真實時間前進，提供 seekAndWait(ms) 給 window.__recapRender 逐格定位。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { RECAP_VIDEO_HEIGHT, RECAP_VIDEO_WIDTH } from '@cgel/shared';
import { Link } from '../../../router.js';
import { Button } from '../../../ui/index.js';
import type { MapConfig } from '../../god-eye/mapConfig.js';
import {
  RecapVideoCard,
  RecapVideoTrigger,
  countRiderOwnPhotos,
  selectTriggerVideoJob,
  useRecapVideos,
  type RecapVideoCredential,
} from '../video/index.js';
import type { RecapPageData } from './api.js';
import { FireworksOverlay } from './FireworksOverlay.js';
import { PhotoCard, type ScreenAnchor } from './PhotoCard.js';
import { RecapViewer, type RecapViewerHandle } from './RecapViewer.js';
import { StatsCard } from './StatsCard.js';
import { formatDurationHms } from './statsFormat.js';
import { buildRecapTimeline, type RecapPhase } from './timeline.js';
import './recap.css';

const PHASE_LABEL: Record<RecapPhase, string> = {
  ride: '全隊追逐',
  photo: '沿途照片',
  finish: '終點慶祝',
  stats: '成績總結',
};

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** 等待目前顯示的照片 <img> 完成下載與解碼（避免逐格截圖時圖片還沒畫出來） */
/** 回傳 true 表示圖片已載入並可顯示 */
async function waitForPhotoImage(photoId: string, timeoutMs = 6000): Promise<boolean> {
  await nextFrame();
  const selector = `img[data-recap-photo-id="${CSS.escape(photoId)}"]`;
  const img = document.querySelector<HTMLImageElement>(selector);
  if (!img) return false;
  if (!img.complete) {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        img.removeEventListener('load', finish);
        img.removeEventListener('error', finish);
        resolve();
      };
      img.addEventListener('load', finish);
      img.addEventListener('error', finish);
      window.setTimeout(finish, timeoutMs);
    });
  }
  if (typeof img.decode === 'function') {
    await Promise.race([
      img.decode().catch(() => {}),
      new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
    ]);
  }
  return img.complete && img.naturalWidth > 0;
}

/** complete：這一格的地形、影像圖磚與照片都載完了；false 時錄影器必須重試或放棄，不可錄下這一格 */
export interface RecapSeekResult {
  complete: boolean;
}

export interface RecapRenderController {
  durationMs: number;
  seek: (ms: number) => Promise<RecapSeekResult>;
}

export interface RecapPlayerVideoPanel {
  cred: RecapVideoCredential;
  riderId: string | null;
  targetLabel: string;
}

export interface RecapPlayerProps {
  data: RecapPageData;
  config: MapConfig;
  renderMode: boolean;
  imageryParam?: string | null;
  backHref?: string | null;
  videoPanel?: RecapPlayerVideoPanel | null;
  onRenderReady?: (controller: RecapRenderController) => void;
}

export function RecapPlayer({
  data,
  config,
  renderMode,
  imageryParam,
  backHref,
  videoPanel = null,
  onRenderReady,
}: RecapPlayerProps) {
  const timeline = useMemo(() => buildRecapTimeline(data), [data]);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [viewerReady, setViewerReady] = useState(false);
  const [photoAnchor, setPhotoAnchor] = useState<ScreenAnchor | null>(null);
  const [videoOpen, setVideoOpen] = useState(false);
  const activeVideoPanel = renderMode ? null : videoPanel;
  const videos = useRecapVideos(data.event.id, activeVideoPanel ? activeVideoPanel.cred : null);
  const activeVideoJob = useMemo(
    () => (activeVideoPanel ? selectTriggerVideoJob(videos.jobs, activeVideoPanel.riderId) : null),
    [activeVideoPanel, videos.jobs],
  );
  const riderPhotoCount = useMemo(
    () => (activeVideoPanel?.riderId ? countRiderOwnPhotos(data.photos, activeVideoPanel.riderId) : 0),
    [activeVideoPanel?.riderId, data.photos],
  );
  const [reducedMotion, setReducedMotion] = useState(
    () => typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false),
  );
  const stageRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<RecapViewerHandle>(null);
  const playheadRef = useRef(playheadMs);
  playheadRef.current = playheadMs;
  const onRenderReadyRef = useRef(onRenderReady);
  onRenderReadyRef.current = onRenderReady;

  const [viewport, setViewport] = useState(() => ({
    width: renderMode ? RECAP_VIDEO_WIDTH : typeof window !== 'undefined' ? window.innerWidth : 390,
    height: renderMode ? RECAP_VIDEO_HEIGHT : typeof window !== 'undefined' ? window.innerHeight : 844,
  }));

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport({ width: rect.width, height: rect.height });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 一般模式：3D 檢視器就緒後自動開始播放
  useEffect(() => {
    if (!viewerReady || renderMode) return;
    setPlaying(true);
  }, [viewerReady, renderMode]);

  // 一般播放時鐘（僅在非 renderMode 且 playing 為 true 時推進）
  useEffect(() => {
    if (!playing || renderMode) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(100, Math.max(0, now - last));
      last = now;
      const next = Math.min(timeline.durationMs, playheadRef.current + dt);
      playheadRef.current = next;
      setPlayheadMs(next);
      if (next >= timeline.durationMs) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, renderMode, timeline.durationMs]);

  const seekAndWait = useCallback(
    async (rawMs: number): Promise<RecapSeekResult> => {
      const clamped = Number.isFinite(rawMs)
        ? Math.min(timeline.durationMs, Math.max(0, rawMs))
        : 0;
      const nextState = timeline.stateAt(clamped);
      playheadRef.current = clamped;
      flushSync(() => {
        setPlaying(false);
        setPlayheadMs(clamped);
      });
      let complete = (await viewerRef.current?.applyState(nextState, true)) === true;
      if (nextState.activePhoto) {
        const photoOk = await waitForPhotoImage(nextState.activePhoto.photo.id);
        complete = complete && photoOk;
      }
      // 讓 2D canvas 煙火與 DOM 卡片完成最新一格繪製
      await nextFrame();
      await nextFrame();
      return { complete };
    },
    [timeline],
  );

  // 渲染模式就緒通知
  const reportedReadyRef = useRef(false);
  useEffect(() => {
    if (!renderMode || !viewerReady || reportedReadyRef.current) return;
    reportedReadyRef.current = true;
    onRenderReadyRef.current?.({
      durationMs: timeline.durationMs,
      seek: seekAndWait,
    });
  }, [renderMode, viewerReady, timeline.durationMs, seekAndWait]);

  const state = useMemo(() => timeline.stateAt(playheadMs), [timeline, playheadMs]);
  const atEnd = playheadMs >= timeline.durationMs;

  const handleTogglePlay = () => {
    if (atEnd) {
      playheadRef.current = 0;
      setPlayheadMs(0);
      setPlaying(true);
    } else {
      setPlaying((p) => !p);
    }
  };

  const handleReplay = () => {
    playheadRef.current = 0;
    setPlayheadMs(0);
    setPlaying(true);
  };

  const handleScrub = (ms: number) => {
    playheadRef.current = ms;
    setPlayheadMs(ms);
  };

  const stageStyle = {
    '--rc-render-w': `${RECAP_VIDEO_WIDTH}px`,
    '--rc-render-h': `${RECAP_VIDEO_HEIGHT}px`,
    '--rc-attr-bottom': renderMode ? '24px' : '96px',
  } as CSSProperties;

  return (
    <div className="rc-root" data-render-mode={renderMode ? 'true' : 'false'}>
      <div
        ref={stageRef}
        className="rc-stage"
        data-render-mode={renderMode ? 'true' : 'false'}
        data-phase={state.phase}
        style={stageStyle}
      >
        <RecapViewer
          ref={viewerRef}
          config={config}
          data={data}
          state={state}
          renderMode={renderMode}
          imageryParam={imageryParam}
          onReady={() => setViewerReady(true)}
          onPhotoAnchorChange={setPhotoAnchor}
        />

        {!renderMode ? (
          <header className="rc-topbar">
            <div className="rc-title-pill">
              {backHref ? (
                <Link href={backHref} className="rc-back" aria-label="返回活動">
                  ‹
                </Link>
              ) : null}
              <div className="rc-title-text">
                <h1>{data.event.title}</h1>
                <div className="rc-title-sub">
                  <span>{data.focusRiderId ? '個人回顧' : '團體回顧'}</span>
                  <span>·</span>
                  <span>{data.riders.length} 位車手</span>
                </div>
              </div>
            </div>
            <span className="rc-phase-badge" data-phase={state.phase}>
              <span className="rc-phase-dot" aria-hidden />
              {PHASE_LABEL[state.phase]}
            </span>
          </header>
        ) : null}

        {state.activePhoto ? (
          <PhotoCard
            photo={state.activePhoto.photo}
            progress={state.activePhoto.progress}
            index={state.activePhoto.index}
            total={state.activePhoto.total}
            anchor={photoAnchor}
            viewport={viewport}
            reducedMotion={reducedMotion}
          />
        ) : null}

        {state.fireworksElapsedMs !== null ? (
          <FireworksOverlay
            elapsedMs={state.fireworksElapsedMs}
            viewport={viewport}
            reducedMotion={reducedMotion}
          />
        ) : null}

        {state.statsProgress !== null ? (
          <StatsCard data={data} progress={state.statsProgress} reducedMotion={reducedMotion} />
        ) : null}

        {!renderMode ? (
          <section className="rc-controls" aria-label="回顧播放控制">
            {activeVideoPanel && videoOpen ? (
              <RecapVideoCard
                cred={activeVideoPanel.cred}
                riderId={activeVideoPanel.riderId}
                riderPhotoCount={riderPhotoCount}
                targetLabel={activeVideoPanel.targetLabel}
                eventTitle={data.event.title}
                videos={videos}
                onClose={() => setVideoOpen(false)}
              />
            ) : null}
            <div className="rc-controls-row">
              <Button size="sm" variant="primary" onClick={handleTogglePlay}>
                {playing ? '暫停' : atEnd ? '重播' : '播放'}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleReplay}>
                從頭重播
              </Button>
              {(data.markers?.length ?? 0) > 0 ? (
                <Button
                  size="sm"
                  variant={state.phase === 'stats' ? 'primary' : 'default'}
                  onClick={() => {
                    const target = Math.min(timeline.durationMs, timeline.statsStartMs + 1200);
                    setPlaying(false);
                    playheadRef.current = target;
                    setPlayheadMs(target);
                  }}
                >
                  站點榜
                </Button>
              ) : null}
              {activeVideoPanel ? (
                <RecapVideoTrigger
                  job={activeVideoJob}
                  open={videoOpen}
                  spectator={activeVideoPanel.cred.kind === 'spectator'}
                  onToggle={() => setVideoOpen((o) => !o)}
                />
              ) : null}
              <span className="rc-time">
                {formatDurationHms(playheadMs)} / {formatDurationHms(timeline.durationMs)}
              </span>
            </div>
            <div className="rc-scrubber">
              <input
                type="range"
                min={0}
                max={Math.max(1, Math.round(timeline.durationMs))}
                step={100}
                value={Math.round(playheadMs)}
                aria-label="回顧進度"
                onChange={(e) => handleScrub(Number(e.currentTarget.value))}
              />
              {timeline.photoSchedule.length > 0 && timeline.durationMs > 0 ? (
                <div className="rc-scrubber-markers" aria-hidden>
                  {timeline.photoSchedule.map((item) => (
                    <span
                      key={item.photo.id}
                      className="rc-scrubber-dot"
                      style={{ left: `${(item.timelineStartMs / timeline.durationMs) * 100}%` }}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
