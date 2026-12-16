import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DEFAULT_MAX_RIDERS,
  MAX_RIDERS_LIMIT,
  PRIVACY_ENDPOINT_DEFAULT_M,
  RECAP_PHOTOS_PER_RIDER_LIMIT,
  RECAP_PHOTOS_PER_RIDER_MAX,
  REGION_BOUNDS,
  type EventRegion,
  type HostRider,
  type RouteSummary,
} from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { Button, Field, Notice, Panel, Select, Spinner, TextInput, toast } from '../../ui/index.js';
import type { RoadAlertsScope } from '../map-data/api.js';
import { HostRoadAlertsSection } from './HostRoadAlertsSection.js';
import { useRoadAlerts } from '../map-data/useRoadAlerts.js';
import '../map-data/mapData.css';
import { routesApi } from '../route-planner/api.js';
import { errorMessage, hostApi } from './api.js';
import {
  PRIVACY_ENDPOINT_MAX_M,
  defaultFormValues,
  formValuesFromEvent,
  shiftStart,
  validateEventForm,
  type EventFormValues,
  type FormErrors,
} from './eventForm.js';
import { routeSummaryText } from './format.js';
import { HostShell } from './HostShell.js';
import { RulesEditor } from './RulesEditor.js';
import { redirectIfUnauthorized } from './session.js';
import { fromTaipeiInput } from './time.js';

type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready' };

function EventForm() {
  const { eventId } = useParams<{ eventId?: string }>();
  const editing = Boolean(eventId);
  const [load, setLoad] = useState<Load>(editing ? { kind: 'loading' } : { kind: 'ready' });
  const [values, setValues] = useState<EventFormValues>(() => defaultFormValues());
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [routes, setRoutes] = useState<RouteSummary[] | null>(null);
  const [routesError, setRoutesError] = useState<string | null>(null);
  const [riders, setRiders] = useState<HostRider[]>([]);

  const loadRoutes = useCallback(() => {
    routesApi
      .list()
      .then((list) => {
        setRoutes(list);
        setRoutesError(null);
      })
      .catch((err) => {
        if (!redirectIfUnauthorized(err)) setRoutesError(errorMessage(err));
      });
  }, []);

  useEffect(() => {
    document.title = `${editing ? '編輯活動' : '新增活動'} · CycleEagleEye`;
    loadRoutes();
    // 在另一個分頁新增路線後回來，清單要更新
    window.addEventListener('focus', loadRoutes);
    return () => window.removeEventListener('focus', loadRoutes);
  }, [editing, loadRoutes]);

  useEffect(() => {
    if (!eventId) return;
    Promise.all([hostApi.event(eventId), hostApi.riders(eventId).catch(() => [] as HostRider[])])
      .then(([e, r]) => {
        setValues(formValuesFromEvent(e));
        setRiders(r);
        setLoad({ kind: 'ready' });
      })
      .catch((err) => {
        if (!redirectIfUnauthorized(err)) setLoad({ kind: 'error', message: errorMessage(err) });
      });
  }, [eventId]);

  const set = <K extends keyof EventFormValues>(key: K, value: EventFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    if (key in errors) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const result = validateEventForm(values);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setSaving(true);
    try {
      const saved = eventId
        ? await hostApi.updateEvent(eventId, result.request)
        : await hostApi.createEvent(result.request);
      toast(editing ? '已儲存' : '已建立活動', 'ok');
      navigate(`/host/events/${saved.id}`, { replace: !editing });
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`儲存失敗：${errorMessage(err)}`, 'error');
      setSaving(false);
    }
  };

  const selectedRoute = routes?.find((r) => r.id === values.routeId) ?? null;
  const roadAlertsScope = useMemo<RoadAlertsScope | null>(
    () => (load.kind === 'ready' && selectedRoute ? { kind: 'route', routeId: selectedRoute.id } : null),
    [load.kind, selectedRoute?.id],
  );
  const roadAlerts = useRoadAlerts(roadAlertsScope);
  const eventWindow = useMemo(
    () => ({
      startsAt: fromTaipeiInput(values.startsAt),
      endsAt: fromTaipeiInput(values.endsAt),
    }),
    [values.startsAt, values.endsAt],
  );

  if (load.kind === 'loading') {
    return (
      <main className="host-page">
        <div className="ui-empty">
          <Spinner label="載入中" />
        </div>
      </main>
    );
  }
  if (load.kind === 'error') {
    return (
      <main className="host-page">
        <Notice tone="error" title="無法載入活動">
          <p>{load.message}</p>
        </Notice>
      </main>
    );
  }

  const backHref = eventId ? `/host/events/${eventId}` : '/host/events';

  return (
    <main className="host-page">
      <header className="host-page-header">
        <div>
          <Link href={backHref} className="host-back">
            ← {editing ? '活動詳情' : '活動'}
          </Link>
          <h1>{editing ? '編輯活動' : '新增活動'}</h1>
        </div>
      </header>

      <form className="host-form" onSubmit={(e) => void submit(e)} noValidate>
        <Panel title="基本資訊">
          <div className="host-fields">
            <Field label="標題">
              <TextInput
                value={values.title}
                maxLength={80}
                placeholder="例如：週六北宜晨騎"
                aria-invalid={Boolean(errors.title)}
                onChange={(e) => set('title', e.target.value)}
              />
              {errors.title ? <span className="host-field-error">{errors.title}</span> : null}
            </Field>
            <Field label="集合點 *">
              <TextInput
                value={values.meetingPoint}
                maxLength={120}
                placeholder="例如：新店捷運站 2 號出口"
                aria-invalid={Boolean(errors.meetingPoint)}
                aria-required="true"
                onChange={(e) => set('meetingPoint', e.target.value)}
              />
              {errors.meetingPoint ? <span className="host-field-error">{errors.meetingPoint}</span> : null}
            </Field>
            <Field label="國家">
              <Select value={values.region} onChange={(e) => set('region', e.target.value as EventRegion)}>
                {(Object.entries(REGION_BOUNDS) as [EventRegion, (typeof REGION_BOUNDS)[EventRegion]][]).map(
                  ([code, info]) => (
                    <option key={code} value={code}>
                      {info.label}
                    </option>
                  ),
                )}
              </Select>
              <span className="host-hint">觀戰室與路線預覽的 3D 鏡頭會限制在所選國家範圍內。</span>
            </Field>
            <div className="host-field-row">
              <Field label="開始（台灣時間）">
                <TextInput
                  type="datetime-local"
                  value={values.startsAt}
                  aria-invalid={Boolean(errors.startsAt)}
                  onChange={(e) => {
                    setValues((v) => shiftStart(v, e.target.value));
                    setErrors((er) => ({ ...er, startsAt: undefined, endsAt: undefined }));
                  }}
                />
                {errors.startsAt ? <span className="host-field-error">{errors.startsAt}</span> : null}
              </Field>
              <Field label="結束（台灣時間）">
                <TextInput
                  type="datetime-local"
                  value={values.endsAt}
                  aria-invalid={Boolean(errors.endsAt)}
                  onChange={(e) => set('endsAt', e.target.value)}
                />
                {errors.endsAt ? <span className="host-field-error">{errors.endsAt}</span> : null}
              </Field>
            </div>
            <p className="host-hint">開始前 30 分鐘開放車手上傳位置，到結束時間自動停止。</p>
            <Field label="說明">
              <textarea
                className="ui-input host-textarea"
                rows={4}
                value={values.description}
                placeholder="配速、補給點、注意事項…"
                onChange={(e) => set('description', e.target.value)}
              />
            </Field>
            <Field label="人數上限">
              <TextInput
                type="number"
                min={1}
                max={MAX_RIDERS_LIMIT}
                step={1}
                inputMode="numeric"
                value={values.maxRiders}
                aria-invalid={Boolean(errors.maxRiders)}
                onChange={(e) => set('maxRiders', e.target.value)}
              />
              {errors.maxRiders ? <span className="host-field-error">{errors.maxRiders}</span> : null}
              <span className="host-hint">
                設定這場活動最多可加入幾位車手（1–{MAX_RIDERS_LIMIT} 人，預設 {DEFAULT_MAX_RIDERS} 人）。
              </span>
            </Field>
            <Field label="每位車友最多照片張數">
              <TextInput
                type="number"
                min={0}
                max={RECAP_PHOTOS_PER_RIDER_LIMIT}
                step={1}
                inputMode="numeric"
                value={values.recapPhotosPerRider}
                aria-invalid={Boolean(errors.recapPhotosPerRider)}
                onChange={(e) => set('recapPhotosPerRider', e.target.value)}
              />
              {errors.recapPhotosPerRider ? (
                <span className="host-field-error">{errors.recapPhotosPerRider}</span>
              ) : null}
              <span className="host-hint">
                設定每位車友可上傳的回顧照片上限（0–{RECAP_PHOTOS_PER_RIDER_LIMIT} 張，預設{' '}
                {RECAP_PHOTOS_PER_RIDER_MAX} 張；設為 0 表示不開放車友上傳照片）。
              </span>
            </Field>
          </div>
        </Panel>

        <Panel title="路線">
          {routesError ? (
            <Notice tone="error">
              <p>無法載入路線：{routesError}</p>
            </Notice>
          ) : routes == null ? (
            <Spinner label="載入中" />
          ) : (
            <div className="host-fields">
              <Field label="活動路線">
                <Select value={values.routeId ?? ''} onChange={(e) => set('routeId', e.target.value || null)}>
                  <option value="">不指定路線</option>
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}（{routeSummaryText(r)}）
                    </option>
                  ))}
                  {values.routeId && !selectedRoute ? <option value={values.routeId}>（路線已刪除）</option> : null}
                </Select>
              </Field>
              {selectedRoute ? (
                <div className="host-route-summary">
                  <span>
                    <strong>{selectedRoute.name}</strong>
                    <span className="host-muted">{routeSummaryText(selectedRoute)}</span>
                  </span>
                  <span className="host-inline-actions">
                    <a
                      href={`/routes/${selectedRoute.id}/preview`}
                      target="_blank"
                      rel="noreferrer"
                      className="ui-btn ui-btn-sm"
                    >
                      3D 預覽
                    </a>
                    <Button size="sm" variant="ghost" onClick={() => set('routeId', null)}>
                      清除
                    </Button>
                  </span>
                </div>
              ) : values.routeId ? (
                <p className="host-field-error">這條路線已被刪除，請重新選擇。</p>
              ) : (
                <p className="host-hint">沒有路線時，觀戰室沒有路線可顯示，車手也無法排名。</p>
              )}
              {selectedRoute ? (
                <HostRoadAlertsSection
                  slot={roadAlerts}
                  eventWindow={eventWindow}
                  onReload={roadAlerts.reload}
                />
              ) : null}
              <p className="host-hint">
                {routes.length === 0 ? '還沒有路線。' : '沒有合適的路線？'}
                <a href="/routes/new" target="_blank" rel="noreferrer">
                  新增路線
                </a>
                （在新分頁開啟，存好後回到這裡就會出現）
              </p>
            </div>
          )}
        </Panel>

        <Panel title="領騎人與追蹤範圍">
          <div className="host-fields">
            {editing ? (
              <Field label="領騎人">
                <Select
                  value={values.leaderRiderId ?? ''}
                  onChange={(e) => set('leaderRiderId', e.target.value || null)}
                >
                  <option value="">不指定</option>
                  {riders.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                      {r.finishedAt != null ? '（已完成）' : ''}
                    </option>
                  ))}
                  {values.leaderRiderId && !riders.some((r) => r.id === values.leaderRiderId) ? (
                    <option value={values.leaderRiderId}>（車手已不在名單）</option>
                  ) : null}
                </Select>
                <span className="host-hint">活動進行中也可以在活動詳情頁隨時更換領騎人。</span>
              </Field>
            ) : (
              <p className="host-hint">活動建立並有車手加入後，可在活動詳情頁指定領騎人。</p>
            )}
            <Field label="偏離領騎人多遠暫停追蹤">
              <Select
                value={values.leaderTrackingMode}
                onChange={(e) => {
                  const nextMode = e.target.value as 'all' | 'radius';
                  set('leaderTrackingMode', nextMode);
                  setErrors((er) => ({ ...er, leaderTrackingRadiusKm: undefined }));
                }}
              >
                <option value="all">全程追蹤（預設）</option>
                <option value="radius">偏離領騎人超過指定距離就暫停追蹤</option>
              </Select>
              {values.leaderTrackingMode === 'radius' ? (
                <div className="host-radius-row">
                  <TextInput
                    type="number"
                    min={1}
                    max={200}
                    step="any"
                    inputMode="decimal"
                    value={values.leaderTrackingRadiusKm}
                    placeholder="例如：5"
                    aria-label="偏離領騎人暫停距離（公里）"
                    aria-invalid={Boolean(errors.leaderTrackingRadiusKm)}
                    onChange={(e) => set('leaderTrackingRadiusKm', e.target.value)}
                  />
                  <span className="host-muted">公里</span>
                </div>
              ) : null}
              {errors.leaderTrackingRadiusKm ? (
                <span className="host-field-error">{errors.leaderTrackingRadiusKm}</span>
              ) : null}
              <span className="host-hint">雙塔、三塔這類距離拉很開的活動請保持全程追蹤。</span>
            </Field>
          </div>
        </Panel>

        <Panel title="位置隱私">
          <div className="host-fields">
            <Field label="起終點隱藏距離">
              <div className="host-radius-row">
                <TextInput
                  type="number"
                  min={0}
                  max={PRIVACY_ENDPOINT_MAX_M}
                  step={50}
                  inputMode="numeric"
                  value={values.privacyEndpointM}
                  aria-invalid={Boolean(errors.privacyEndpointM)}
                  onChange={(e) => set('privacyEndpointM', e.target.value)}
                />
                <span className="host-muted">公尺</span>
              </div>
              {errors.privacyEndpointM ? (
                <span className="host-field-error">{errors.privacyEndpointM}</span>
              ) : null}
              <span className="host-hint">
                預設 {PRIVACY_ENDPOINT_DEFAULT_M} 公尺，設為 0 表示關閉。每位車手可自己選擇隱藏起點、終點或都不隱藏，預設都隱藏。
              </span>
            </Field>
          </div>
        </Panel>

        <Panel title="規則與免責條款">
          <p className="host-hint host-rules-hint">車手加入前必須勾選同意這些條款。</p>
          <RulesEditor rules={values.rules} onChange={(rules) => set('rules', rules)} />
        </Panel>

        <div className="host-form-actions">
          <Link href={backHref} className="ui-btn ui-btn-ghost">
            取消
          </Link>
          <Button type="submit" variant="primary" busy={saving}>
            {editing ? '儲存' : '建立活動'}
          </Button>
        </div>
      </form>
    </main>
  );
}

export default function EventFormPage() {
  return (
    <HostShell>
      <EventForm />
    </HostShell>
  );
}
