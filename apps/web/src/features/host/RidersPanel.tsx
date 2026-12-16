import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostRider, RiderState, RoomSnapshot } from '@cgel/shared';
import { RiderBadge } from '../../components/RiderBadge.js';
import { Button, confirmDialog, Notice, Panel, Spinner, toast } from '../../ui/index.js';
import { ApiRequestError, errorMessage, hostApi } from './api.js';
import { formatKm } from './format.js';
import { redirectIfUnauthorized } from './session.js';

const POLL_MS = 3000;

export function splitRiderCounts(riders: readonly Pick<HostRider, 'simulated'>[]): {
  realCount: number;
  simulatedCount: number;
} {
  let realCount = 0;
  let simulatedCount = 0;
  for (const r of riders) {
    if (r.simulated) simulatedCount++;
    else realCount++;
  }
  return { realCount, simulatedCount };
}

export function formatRiderCapSummary(riders: readonly Pick<HostRider, 'simulated'>[], maxRiders: number): string {
  const { realCount, simulatedCount } = splitRiderCounts(riders);
  const simSuffix = simulatedCount > 0 ? `（另有模擬 ${simulatedCount} 位）` : '';
  return `已加入 ${realCount} / 上限 ${maxRiders}${simSuffix}`;
}

/** 已加入的車手（含配對碼）與即時狀態；每 3 秒輪詢，分頁在背景時暫停 */
export function RidersPanel({
  eventId,
  leaderRiderId = null,
  maxRiders,
  onRidersChange,
}: {
  eventId: string;
  leaderRiderId?: string | null;
  maxRiders?: number;
  onRidersChange?: (riders: HostRider[]) => void;
}) {
  const [riders, setRiders] = useState<HostRider[] | null>(null);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const onRidersChangeRef = useRef(onRidersChange);
  onRidersChangeRef.current = onRidersChange;

  const refresh = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([hostApi.riders(eventId), hostApi.snapshot(eventId)]);
      if (!aliveRef.current) return;
      setRiders(r);
      onRidersChangeRef.current?.(r);
      setSnapshot(s);
      setError(null);
    } catch (err) {
      if (!aliveRef.current || redirectIfUnauthorized(err)) return;
      setError(errorMessage(err));
    }
  }, [eventId]);

  useEffect(() => {
    aliveRef.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (document.visibilityState === 'visible') {
        await refresh();
      }
      if (aliveRef.current) timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        void poll();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      aliveRef.current = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const handleRemove = async (r: HostRider) => {
    const ok = await confirmDialog({
      title: '移除車手',
      message: `移除『${r.name}』？他的手機或車錶會停止回報，要再參加得重新加入。`,
      confirmLabel: '移除',
      danger: true,
    });
    if (!ok) return;
    setRemovingId(r.id);
    try {
      await hostApi.removeRider(eventId, r.id);
      toast(`已移除「${r.name}」`, 'ok');
      await refresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'rider_not_found') {
        await refresh();
      } else if (!redirectIfUnauthorized(err)) {
        toast(`移除失敗：${errorMessage(err)}`, 'error');
      }
    } finally {
      if (aliveRef.current) setRemovingId(null);
    }
  };

  const states = new Map<string, RiderState>((snapshot?.states ?? []).map((s) => [s.riderId, s]));
  const finishedIds = new Set((riders ?? []).filter((r) => r.finishedAt != null).map((r) => r.id));
  const online =
    snapshot?.states.filter((s) => s.online && !s.trackingPaused && !finishedIds.has(s.riderId)).length ?? 0;
  const groupLabel = new Map((snapshot?.groups ?? []).map((g) => [g.id, g.label]));
  const isFree = snapshot?.rankingMode === 'free';
  const { realCount, simulatedCount } = riders ? splitRiderCounts(riders) : { realCount: 0, simulatedCount: 0 };

  return (
    <Panel
      title={
        riders ? (
          <>
            車手 {realCount} 人
            <span className="host-muted host-title-extra">
              {simulatedCount > 0 ? `（另有模擬 ${simulatedCount} 位）` : ''}
              {maxRiders != null ? `・上限 ${maxRiders} 人` : ''}・在線 {online}
            </span>
            {isFree ? <span className="host-tag host-mode-tag">自由騎</span> : null}
          </>
        ) : (
          '車手'
        )
      }
    >
      {error ? (
        <Notice tone="error">
          <p>無法更新車手狀態：{error}</p>
        </Notice>
      ) : null}
      {riders == null ? (
        error ? null : <Spinner label="載入中" />
      ) : riders.length === 0 ? (
        <p className="host-muted">還沒有人加入。把車手邀請連結傳給車友，他們加入後會出現在這裡。</p>
      ) : (
        <ul className="host-riders">
          {riders.map((r) => {
            const st = states.get(r.id);
            const isLeader = Boolean(leaderRiderId && r.id === leaderRiderId);
            const isFinished = r.finishedAt != null;
            const isPaused = Boolean(st?.trackingPaused && !isFinished);
            return (
              <li
                key={r.id}
                className="host-rider"
                data-online={st?.online && !isPaused ? 'true' : 'false'}
                data-paused={isPaused ? 'true' : undefined}
              >
                <RiderBadge name={r.name} color={r.color} size={44} className="host-avatar" />
                <div className="host-rider-main">
                  <div className="host-rider-name">
                    <span className="host-swatch" style={{ background: r.color }} aria-hidden />
                    <strong>{r.name}</strong>
                    {isLeader ? <span className="host-tag host-tag-leader">領騎</span> : null}
                    {isFinished ? <span className="host-tag host-tag-done">已完成</span> : null}
                    {isPaused ? <span className="host-tag host-tag-paused">暫停追蹤</span> : null}
                    {r.simulated && !r.name.includes('模擬') ? <span className="host-tag">模擬</span> : null}
                    {!r.simulated && r.hasRecoveryPassword === false ? (
                      <span className="host-tag host-tag-warn">未設取回密碼</span>
                    ) : null}
                  </div>
                  <div className="host-rider-meta">
                    {r.heightCm != null ? <span>{r.heightCm} cm</span> : null}
                    <span>{r.weightKg} kg</span>
                    <span>FTP {r.ftpW} W</span>
                    <span>
                      {r.shareHeartRate && r.sharePower
                        ? '公開心率與功率'
                        : r.shareHeartRate
                          ? '只公開心率'
                          : r.sharePower
                            ? '只公開功率'
                            : '不公開數據'}
                    </span>
                    <span>
                      配對碼 <code className="host-code">{r.pairingCode}</code>
                    </span>
                  </div>
                </div>
                <div className="host-rider-live" style={{ alignItems: 'center', rowGap: 6 }}>
                  {st ? (
                    <>
                      {isFinished ? (
                        <span className="host-done">已完成</span>
                      ) : isPaused ? (
                        <span className="host-paused">暫停追蹤</span>
                      ) : (
                        <span className={st.online ? 'host-online' : 'host-offline'}>{st.online ? '在線' : '離線'}</span>
                      )}
                      <span>{st.rank != null ? `第 ${st.rank} 名` : '—'}</span>
                      <span>
                        {isFree
                          ? st.riddenM != null
                            ? `已騎 ${(st.riddenM / 1000).toFixed(1)} km`
                            : '—'
                          : st.routeDistM != null
                            ? formatKm(st.routeDistM)
                            : '不在路線上'}
                      </span>
                      {st.speedKph != null ? <span>{st.speedKph.toFixed(1)} km/h</span> : null}
                      {st.groupId && groupLabel.get(st.groupId) ? (
                        <span className="host-muted">{groupLabel.get(st.groupId)}</span>
                      ) : null}
                    </>
                  ) : (
                    <span className="host-muted">尚未回報位置</span>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    busy={removingId === r.id}
                    disabled={removingId !== null && removingId !== r.id}
                    aria-label={`移除 ${r.name}`}
                    onClick={() => void handleRemove(r)}
                  >
                    移除
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
