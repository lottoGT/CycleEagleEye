import { useEffect, useState } from 'react';
import { TELEMETRY_OPENS_BEFORE_START_MS, type RideEvent, type SimulatorStatus } from '@cgel/shared';
import { Button, confirmDialog, Field, Notice, Select, TextInput, toast } from '../../ui/index.js';
import { ApiRequestError, errorMessage, hostApi } from './api.js';
import { redirectIfUnauthorized } from './session.js';
import { toTaipeiInput } from './time.js';

const opensAtText = (event: Pick<RideEvent, 'startsAt'>) =>
  toTaipeiInput(event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS).replace('T', ' ');

const MESSAGES = {
  route_required: () => '活動沒有路線，模擬車手無法前進。請先編輯活動並選一條路線。',
  ride_not_live: (event: Pick<RideEvent, 'startsAt'>) =>
    `活動開始前 30 分鐘才開放上傳位置（${opensAtText(event)} 起），模擬器要在那之後才能啟動。測試時可把開始時間改早一點。`,
  ride_ended: () => '活動已結束，不再接受位置，模擬器無法啟動。',
} as const;

/** 依後端錯誤碼說明為什麼不能啟動 */
export function simulatorErrorText(err: unknown, event: Pick<RideEvent, 'startsAt'>): string {
  if (err instanceof ApiRequestError && err.code in MESSAGES) {
    return MESSAGES[err.code as keyof typeof MESSAGES](event);
  }
  return errorMessage(err);
}

/** 事先就知道不能啟動的原因（與後端 telemetryWindow 的判斷一致），省得按了才報錯 */
export function simulatorBlocker(event: Pick<RideEvent, 'routeId' | 'startsAt' | 'endsAt'>, now = Date.now()): string | null {
  if (!event.routeId) return MESSAGES.route_required();
  if (now >= event.endsAt) return MESSAGES.ride_ended();
  if (now < event.startsAt - TELEMETRY_OPENS_BEFORE_START_MS) return MESSAGES.ride_not_live(event);
  return null;
}

const SPEEDS = [1, 2, 5, 10, 20];

export function SimulatorPanel({ event }: { event: RideEvent }) {
  const [status, setStatus] = useState<SimulatorStatus | null>(null);
  const [count, setCount] = useState('8');
  const [timeScale, setTimeScale] = useState('1');
  const [busy, setBusy] = useState<'start' | 'stop' | 'purge' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    hostApi
      .simulator(event.id)
      .then((st) => {
        setStatus(st);
        // 執行中就顯示目前的設定，重新啟動時沿用
        if (st.running) {
          setCount(String(st.riderIds.length));
          if (SPEEDS.includes(st.timeScale)) setTimeScale(String(st.timeScale));
        }
      })
      .catch((err) => {
        if (!redirectIfUnauthorized(err)) setError(errorMessage(err));
      });
  }, [event.id]);

  const riders = Math.round(Number(count));
  const countValid = Number.isFinite(riders) && riders >= 1 && riders <= 30;
  const blocker = simulatorBlocker(event);

  const run = async (kind: 'start' | 'stop' | 'purge') => {
    if (kind === 'purge') {
      const ok = await confirmDialog({
        title: '清除模擬車手？',
        message: '會停止模擬並刪除所有模擬車手，真的車手不受影響。',
        confirmLabel: '清除',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(kind);
    setError(null);
    try {
      const next =
        kind === 'start'
          ? await hostApi.startSimulator(event.id, { riders, timeScale: Number(timeScale) })
          : await hostApi.stopSimulator(event.id, kind === 'purge');
      setStatus(next);
      toast(kind === 'start' ? `已啟動 ${next.riderIds.length} 位模擬車手` : kind === 'stop' ? '已停止模擬' : '已清除模擬車手', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) setError(simulatorErrorText(err, event));
    } finally {
      setBusy(null);
    }
  };

  return (
    <details className="ui-panel host-sim">
      <summary>
        <span>模擬器</span>
        <span className="host-muted">
          開發測試用{status?.running ? `・執行中（${status.riderIds.length} 人）` : ''}
        </span>
      </summary>
      <div className="host-sim-body">
        <p className="host-hint">
          產生假車手沿著活動路線前進，用來測試觀戰室與 Karoo。模擬車手會出現在車手清單。
        </p>
        {blocker ? <Notice>{blocker}</Notice> : null}
        {error ? (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        ) : null}
        <div className="host-field-row host-sim-fields">
          <Field label="人數（1–30）">
            <TextInput type="number" min={1} max={30} inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
          </Field>
          <Field label="速度倍率">
            <Select value={timeScale} onChange={(e) => setTimeScale(e.target.value)}>
              {SPEEDS.map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="host-inline-actions">
          <Button
            variant="primary"
            busy={busy === 'start'}
            disabled={!countValid || busy !== null || blocker !== null}
            onClick={() => void run('start')}
          >
            {status?.running ? '重新啟動' : '啟動'}
          </Button>
          <Button busy={busy === 'stop'} disabled={!status?.running || busy !== null} onClick={() => void run('stop')}>
            停止
          </Button>
          <Button variant="danger" busy={busy === 'purge'} disabled={busy !== null} onClick={() => void run('purge')}>
            清除模擬車手
          </Button>
        </div>
      </div>
    </details>
  );
}
