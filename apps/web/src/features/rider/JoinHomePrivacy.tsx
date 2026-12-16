import { useEffect, useState } from 'react';
import { PRIVACY_ZONES_MAX, type PrivacyZone, type RideEvent, type RiderPrivacyZones } from '@cgel/shared';
import { Button, confirmDialog, Spinner, toast } from '../../ui/index.js';
import { riderApi } from './api.js';
import { centerMethods } from './PrivacyCenterInput.js';
import { JoinEndpointPrivacyCard, PrivacyZonePickerModal } from './PrivacyZonesSection.js';
import { joinPrivacyAction, sameZone, upsertPrivacyZone, zoneDisplayName, type CenterMethod } from './privacyZones.js';

export function JoinHomePrivacy({ event, riderToken, onComplete }: {
  event: RideEvent;
  riderToken: string;
  onComplete: () => void;
}) {
  const [settings, setSettings] = useState<RiderPrivacyZones | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [skip, setSkip] = useState(false);
  const [picker, setPicker] = useState<{ method: CenterMethod; index: number | null } | null>(null);

  useEffect(() => {
    let active = true;
    setFailed(false);
    riderApi.privacyZones(event.id, riderToken)
      .then((s) => { if (active) setSettings(s); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [event.id, riderToken, attempt]);

  if (!settings) return (
    <main className="rd-page">
      {failed ? <>
        <p role="alert">無法讀取隱私區，請確認網路後重試。</p>
        <Button onClick={() => setAttempt(attempt + 1)}>重試</Button>
      </> : <Spinner label="讀取位置隱私設定" />}
    </main>
  );

  const { zones } = settings;
  const edit = picker?.index != null ? zones[picker.index] : undefined;
  const action = joinPrivacyAction(zones, skip);
  const save = async (change: { zone: PrivacyZone } | { field: 'hideStart' | 'hideEnd'; value: boolean }) => {
    setBusy(true);
    try {
      // PUT 是整組取代。先重讀，保留其他裝置剛新增的區域，不依舊索引盲寫。
      const latest = await riderApi.privacyZones(event.id, riderToken);
      const body: RiderPrivacyZones = { zones: latest.zones };
      if ('zone' in change) {
        if (!picker) return;
        const index = picker.index;
        const next = upsertPrivacyZone(latest.zones, change.zone, index);
        if (!next || (index !== null && !sameZone(latest.zones[index], edit))) {
          setSettings(latest);
          setPicker(null);
          toast('隱私區已變更或已達上限，請確認清單後再試。', 'error');
          return;
        }
        body.zones = next;
      } else {
        body[change.field] = change.value;
      }
      const saved = await riderApi.savePrivacyZones(event.id, riderToken, body);
      setSettings(saved);
      setPicker(null);
      setSkip(false);
    } catch {
      toast('未能儲存位置隱私，請確認網路後重試。', 'error');
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (busy || action === 'blocked') return;
    if (action === 'confirm' && !await confirmDialog({
      title: '確定不設定住家隱私區？',
      message: '若你在家先開啟定位，車友和觀眾可能看見住家附近的位置。起終點隱藏只保護部分路段。',
      confirmLabel: '確認跳過',
      danger: true,
    })) return;
    onComplete();
  };

  return (
    <main className="rd-page">
      <header className="rd-event">
        <p className="rd-kicker">加入活動・最後一步</p>
        <h1>住家／出發地隱私區</h1>
        <p className="rd-hint">即使在家先開啟 Traccar、Karoo 或 Garmin，圓內的位置也不會公開，重播和回顧會略過這段路。</p>
      </header>
      <section className="rd-section">
        <h2>{zones.length ? '已設定的隱私區' : '保護你的住家位置（預設開啟）'}</h2>
        {zones.map((zone, i) => (
          <div key={i} className="rd-privacy-item">
            <strong>{zoneDisplayName(zone, i)}</strong>
            <span className="rd-tag">半徑 {zone.radiusM} m</span>
            <Button disabled={busy} size="sm" onClick={() => setPicker({ method: 'map', index: i })}>修改</Button>
          </div>
        ))}
        {zones.length < PRIVACY_ZONES_MAX && !skip && <>
          <p className="rd-hint">{zones.length ? '新增隱私區' : '預設半徑 500 公尺，只有你看得到設定。'}</p>
          <div className="rd-center-methods">
            {(Object.keys(centerMethods) as CenterMethod[]).map((method) => (
              <button key={method} disabled={busy} onClick={() => setPicker({ method, index: null })}>{centerMethods[method]}</button>
            ))}
          </div>
        </>}
        {!zones.length && (
          <label className="rd-agree">
            <input type="checkbox" disabled={busy} checked={skip} onChange={(e) => setSkip(e.target.checked)} />
            我從集合地點出發，不需要隱私區
          </label>
        )}
      </section>
      <JoinEndpointPrivacyCard event={event} hideStart={settings.hideStart} hideEnd={settings.hideEnd}
        saving={busy} toggle={(field, value) => void save({ field, value })} />
      <Button variant="primary" className="rd-big" disabled={busy || action === 'blocked' || !!picker} onClick={finish}>
        {action === 'confirm' ? '跳過並完成加入' : '完成加入'}
      </Button>
      {picker && (
        <PrivacyZonePickerModal
          eventId={event.id} riderToken={riderToken} joinMethod={picker.method}
          title={edit ? '修改隱私區' : '住家／出發地隱私區'}
          route={null} region={event.region} fallbackCenter={null}
          existingZones={zones.filter((_, i) => i !== picker.index)}
          initialLocation={edit ?? null} initialRadiusM={edit?.radiusM ?? 500} initialLabel={edit ? edit.label ?? '' : '家'}
          busy={busy} onCancel={() => setPicker(null)} onConfirm={(zone) => void save({ zone })}
        />
      )}
    </main>
  );
}
