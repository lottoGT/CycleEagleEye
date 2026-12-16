import { useEffect, useMemo, useState } from 'react';
import { ROUTE_MARKERS_MAX, type DetectedClimb, type RouteMarker, type RoutePoint, type RouteRoadLabelsResponse } from '@cgel/shared';
import { Button } from '../../ui/index.js';
import {
  buildClimbCandidates,
  formatClimbCategory,
  type ClimbCandidate,
} from './climbUi.js';

export interface ClimbDetectPanelProps {
  points: readonly RoutePoint[];
  markers: readonly RouteMarker[];
  roadLabels?: RouteRoadLabelsResponse | null;
  busy: boolean;
  onHoverClimb: (climb: DetectedClimb | null) => void;
  onAddSelected: (selected: ClimbCandidate[]) => void;
  onManualPlace: () => void;
  onClose: () => void;
}

export function ClimbDetectPanel({
  points,
  markers,
  roadLabels,
  busy,
  onHoverClimb,
  onAddSelected,
  onManualPlace,
  onClose,
}: ClimbDetectPanelProps) {
  const hasRoute = points.length >= 2;
  const summary = useMemo(() => buildClimbCandidates(points, markers, roadLabels), [points, markers, roadLabels]);
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => summary.defaultSelectedKeys);

  // 路線或站點變動時，只保留仍存在於候選清單中的勾選，並重新套用預設勾選
  const candidateKeysSig = summary.candidates.map((c) => c.key).join('|');
  const markerCount = markers.length;
  useEffect(() => {
    setSelectedKeys(summary.defaultSelectedKeys);
  }, [candidateKeysSig, markerCount]);

  useEffect(() => () => onHoverClimb(null), [onHoverClimb]);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const remainingSlots = Math.max(0, ROUTE_MARKERS_MAX - markers.length);
  const atMarkerLimit = remainingSlots === 0;
  const selectionFull = selectedKeys.length >= remainingSlots;

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key);
      if (prev.length >= remainingSlots) return prev;
      return [...prev, key];
    });
  };

  const handleConfirm = () => {
    const picked = summary.candidates.filter((c) => selectedSet.has(c.key));
    if (picked.length === 0) return;
    onHoverClimb(null);
    onAddSelected(picked);
  };

  return (
    <div className="rp-climb-panel" role="region" aria-label="自動偵測爬坡">
      <div className="rp-climb-head">
        <div>
          <strong className="rp-climb-title">自動偵測爬坡</strong>
          {hasRoute && summary.candidates.length > 0 ? (
            <span className="rp-climb-sub">依坡度與長度分級排序（共 {summary.candidates.length} 段）</span>
          ) : null}
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="關閉自動偵測爬坡">
          收起
        </Button>
      </div>

      {summary.partialElevation ? (
        <p className="rp-climb-notice" role="status">
          部分路段無海拔資料（已跳過缺海拔路段）。
        </p>
      ) : null}

      {!hasRoute ? (
        <p className="rp-help">請先規劃至少兩個圖釘的路線，或直接在下方手動放置站點。</p>
      ) : summary.candidates.length === 0 ? (
        <p className="rp-help">此路線未偵測到符合門檻的爬坡（爬升 ≥ 50 m、平均坡度 ≥ 3%）。</p>
      ) : (
        <>
          {atMarkerLimit ? (
            <p className="rp-climb-limit" role="status">
              已達每條路線最多 {ROUTE_MARKERS_MAX} 個站點上限，無法再新增。
            </p>
          ) : selectionFull ? (
            <p className="rp-climb-limit" role="status">
              已達上限 {ROUTE_MARKERS_MAX} 個站點（可再新增 {remainingSlots} 個），取消勾選其他項目即可改選。
            </p>
          ) : null}

          <ul className="rp-climb-list">
            {summary.candidates.map((item) => {
              const checked = selectedSet.has(item.key);
              const disabled = busy || atMarkerLimit || (!checked && selectionFull);
              const disabledReason = atMarkerLimit
                ? `已達每條路線最多 ${ROUTE_MARKERS_MAX} 個站點上限`
                : !checked && selectionFull
                  ? `已選滿剩餘 ${remainingSlots} 個站點名額（上限 ${ROUTE_MARKERS_MAX} 個）`
                  : undefined;
              const { climb } = item;
              const eleText = climb.summit.eleM !== null ? `${Math.round(climb.summit.eleM)} m` : '—';

              return (
                <li
                  key={item.key}
                  className={`rp-climb-row${checked ? ' is-selected' : ''}`}
                  onMouseEnter={() => onHoverClimb(climb)}
                  onMouseLeave={() => onHoverClimb(null)}
                >
                  <label className={`rp-climb-label${disabled ? ' is-disabled' : ''}`} title={disabledReason}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleKey(item.key)}
                    />
                    <span className="rp-climb-body">
                      <span className="rp-climb-top">
                        <span className="rp-climb-cat" data-cat={climb.category}>
                          {formatClimbCategory(climb.category)}
                        </span>
                        {item.roadName ? <strong className="rp-climb-name">{item.roadName}</strong> : null}
                        {item.alreadyMarked ? <span className="rp-climb-marked">已設站點</span> : null}
                      </span>
                      <span className="rp-climb-metrics">
                        第 {climb.startKm.toFixed(1)}–{climb.summitKm.toFixed(1)} km · 爬升 {Math.round(climb.gainM)} m · 平均{' '}
                        {climb.averageGradePct.toFixed(1)}% · 頂點 {eleText}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <div className="rp-climb-actions">
        {hasRoute && summary.candidates.length > 0 ? (
          <Button
            size="sm"
            variant="primary"
            disabled={busy || selectedKeys.length === 0 || atMarkerLimit}
            onClick={handleConfirm}
          >
            加入選取的站點（{selectedKeys.length}）
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy || atMarkerLimit} onClick={onManualPlace}>
          在地圖上手動放置
        </Button>
      </div>
    </div>
  );
}
