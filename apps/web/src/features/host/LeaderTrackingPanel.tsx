import { useEffect, useState, type FormEvent } from 'react';
import type { HostRider, RideEvent } from '@cgel/shared';
import { Button, Field, Panel, Select, TextInput, toast } from '../../ui/index.js';
import { errorMessage, hostApi } from './api.js';
import { redirectIfUnauthorized } from './session.js';

const DEFAULT_RADIUS_INPUT = '5';

/** 主辦人活動頁的「領騎人與追蹤範圍」控制面板；活動進行中也能即時更換領騎人或調整半徑 */
export function LeaderTrackingPanel({
  event,
  riders,
  onEventChange,
}: {
  event: RideEvent;
  riders: HostRider[];
  onEventChange: (next: RideEvent) => void;
}) {
  const [leaderRiderId, setLeaderRiderId] = useState<string>(event.leaderRiderId ?? '');
  const [mode, setMode] = useState<'all' | 'radius'>(event.leaderTrackingRadiusKm != null ? 'radius' : 'all');
  const [radiusInput, setRadiusInput] = useState<string>(
    event.leaderTrackingRadiusKm != null ? String(event.leaderTrackingRadiusKm) : DEFAULT_RADIUS_INPUT,
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLeaderRiderId(event.leaderRiderId ?? '');
    setMode(event.leaderTrackingRadiusKm != null ? 'radius' : 'all');
    setRadiusInput(event.leaderTrackingRadiusKm != null ? String(event.leaderTrackingRadiusKm) : DEFAULT_RADIUS_INPUT);
    setError(null);
  }, [event.id, event.leaderRiderId, event.leaderTrackingRadiusKm]);

  const parsedRadius = mode === 'radius' ? Number(radiusInput.trim()) : null;
  const radiusInvalid =
    mode === 'radius' && (!radiusInput.trim() || !Number.isFinite(parsedRadius) || parsedRadius! < 1 || parsedRadius! > 200);

  const nextLeaderId = leaderRiderId || null;
  const nextRadiusKm = mode === 'radius' ? parsedRadius : null;
  const dirty =
    nextLeaderId !== (event.leaderRiderId ?? null) ||
    nextRadiusKm !== (event.leaderTrackingRadiusKm ?? null);

  const selectedMissing = Boolean(leaderRiderId && !riders.some((r) => r.id === leaderRiderId));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (radiusInvalid) {
      setError('請輸入 1 到 200 之間的公里數');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const updated = await hostApi.updateEvent(event.id, {
        leaderRiderId: nextLeaderId,
        leaderTrackingRadiusKm: nextRadiusKm,
      });
      onEventChange(updated);
      toast('已更新領騎人與追蹤設定', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) {
        const msg = errorMessage(err);
        setError(msg);
        toast(`儲存失敗：${msg}`, 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel title="領騎人與追蹤範圍">
      <form className="host-fields" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="領騎人">
          <Select
            value={leaderRiderId}
            onChange={(e) => {
              setLeaderRiderId(e.target.value);
              setError(null);
            }}
          >
            <option value="">不指定</option>
            {riders.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.finishedAt != null ? '（已完成）' : ''}
              </option>
            ))}
            {selectedMissing ? <option value={leaderRiderId}>（車手已不在名單）</option> : null}
          </Select>
          <span className="host-hint">
            {riders.length === 0
              ? '車手加入後可從這裡指定領騎人；活動進行中也能隨時更換。'
              : '活動進行中也能隨時更換領騎人（例如集團整體改路線時）。'}
          </span>
        </Field>

        <Field label="偏離領騎人多遠暫停追蹤">
          <Select
            value={mode}
            onChange={(e) => {
              const nextMode = e.target.value as 'all' | 'radius';
              setMode(nextMode);
              if (nextMode === 'radius' && !radiusInput.trim()) setRadiusInput(DEFAULT_RADIUS_INPUT);
              setError(null);
            }}
          >
            <option value="all">全程追蹤（預設）</option>
            <option value="radius">偏離領騎人超過指定距離就暫停追蹤</option>
          </Select>
          {mode === 'radius' ? (
            <div className="host-radius-row">
              <TextInput
                type="number"
                min={1}
                max={200}
                step="any"
                inputMode="decimal"
                value={radiusInput}
                placeholder="例如：5"
                aria-label="偏離領騎人暫停距離（公里）"
                aria-invalid={Boolean(error)}
                onChange={(e) => {
                  setRadiusInput(e.target.value);
                  setError(null);
                }}
              />
              <span className="host-muted">公里</span>
            </div>
          ) : null}
          {error ? <span className="host-field-error">{error}</span> : null}
          <span className="host-hint">雙塔、三塔這類距離拉很開的活動請保持全程追蹤。</span>
          {mode === 'radius' && !leaderRiderId ? (
            <span className="host-hint">尚未指定領騎人，偏離暫停規則目前不會生效。</span>
          ) : null}
        </Field>

        <div className="host-form-actions">
          <Button type="submit" size="sm" variant={dirty ? 'primary' : 'default'} busy={saving} disabled={!dirty}>
            儲存設定
          </Button>
        </div>
      </form>
    </Panel>
  );
}
