/**
 * 車手加入頁 /join/:token。
 * 觀戰 token 導到 /watch/:token；同一支手機已加入過就直接進騎乘頁（想換人要先在騎乘頁退出）。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_RIDER_WEIGHT_KG,
  LETTER_AVATAR_ID,
  type EventByTokenResponse,
  type JoinEventResponse,
  type RideEvent,
  type Route,
} from '@cgel/shared';
import { Link, navigate, useParams } from '../../router.js';
import { Button, Field, Notice, Spinner, TextInput, toast } from '../../ui/index.js';
import { formatEventTime } from '../host/time.js';
import { formatKm, formatM } from '../route-planner/format.js';
import { isLinkExpiredError, LINK_EXPIRED_BODY, LINK_EXPIRED_TITLE } from '../spectator/linkExpired.js';
import { ApiRequestError, errorMessage, riderApi } from './api.js';
import { DeviceChoice, useGarminStoreUrl } from './DeviceChoice.js';
import { GarminGuide } from './GarminGuide.js';
import { isShareAbortError, KarooPairingSteps } from './KarooGuide.js';
import { buildRouteShareData, canShareFiles } from './karooShare.js';
import { JoinHomePrivacy } from './JoinHomePrivacy.js';
import { loadDevice, saveDevice, type ActiveDevice } from './riderDevice.js';
import { RouteFileDownload } from './RouteFileDownload.js';
import { loadJoinRider, loadRider, saveRider, type StoredRider } from './storage.js';
import { validateRecoveryPassword } from './view.js';
import './traccar.css';
import './rider.css';

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; message: string; notFound: boolean; expired: boolean }
  | { kind: 'ready'; data: EventByTokenResponse };

type JoinMode = 'join' | 'recover';

export default function JoinPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [joined, setJoined] = useState<{ data: StoredRider; saved: boolean } | null>(null);
  const [mode, setMode] = useState<JoinMode>('join');
  const [recoverPrefillName, setRecoverPrefillName] = useState('');

  useEffect(() => {
    let alive = true;
    riderApi
      .eventByToken(token)
      .then((data) => {
        if (!alive) return;
        if (data.role === 'spectator') {
          navigate(`/watch/${encodeURIComponent(token)}`, { replace: true });
          return;
        }
        const previous = loadJoinRider(data.event.id);
        if (previous?.privacyStep === 'pending' && data.event.status !== 'ended') {
          setJoined({ data: { ...previous, event: data.event, inviteToken: token }, saved: true });
        } else if (data.event.status !== 'ended' && previous) {
          navigate(`/ride/${encodeURIComponent(data.event.id)}`, { replace: true });
          return;
        }
        setLoad({ kind: 'ready', data });
      })
      .catch((err) => {
        if (!alive) return;
        const notFound = err instanceof ApiRequestError && err.status === 404;
        const expired = isLinkExpiredError(err);
        setLoad({ kind: 'error', message: errorMessage(err), notFound, expired });
      });
    return () => {
      alive = false;
    };
  }, [token]);

  useEffect(() => {
    if (load.kind === 'ready') document.title = `加入 ${load.data.event.title}`;
  }, [load]);

  if (load.kind === 'loading') {
    return (
      <main className="rd-center">
        <Spinner label="載入中" />
      </main>
    );
  }
  if (load.kind === 'error') {
    return (
      <main className="rd-page">
        <Notice
          tone="error"
          title={load.expired ? LINK_EXPIRED_TITLE : load.notFound ? '邀請連結無效' : '無法讀取活動'}
        >
          <p>
            {load.expired
              ? LINK_EXPIRED_BODY
              : load.notFound
                ? '這個連結可能打錯了，或主辦人已重新產生連結。請向主辦人要新的車手邀請連結。'
                : load.message}
          </p>
        </Notice>
      </main>
    );
  }

  const { event, route } = load.data;
  if (joined) {
    if (joined.data.privacyStep === 'pending') {
      return (
        <JoinHomePrivacy event={event} riderToken={joined.data.riderToken} onComplete={() => {
          const data: StoredRider = { ...joined.data, privacyStep: 'done' };
          setJoined({ data, saved: saveRider(data) });
          window.scrollTo(0, 0);
        }} />
      );
    }
    return <Joined res={joined.data} saved={joined.saved} event={event} hasRoute={Boolean(route)} />;
  }

  const stored = loadRider(event.id);
  const startPrivacy = (res: JoinEventResponse) => {
    const data: StoredRider = {
      version: 1, eventId: event.id, inviteToken: token, ...res, event,
      savedAt: Date.now(), hasRecoveryPassword: true,
      privacyStep: event.status === 'ended' ? 'done' : 'pending',
    };
    const saved = saveRider(data);
    if (event.status === 'ended') {
      if (saved) navigate(`/ride/${encodeURIComponent(event.id)}`, { replace: true });
      return saved;
    }
    setJoined({ data, saved });
    window.scrollTo(0, 0);
    return true;
  };

  return (
    <main className="rd-page">
      <EventHeader data={load.data} />
      {event.status === 'ended' ? (
        <>
          <Notice title="活動已結束">
            <p>這個活動已經結束，不能再加入。如果你之前已經加入過，可以用名字和取回密碼取回身分看回顧與上傳照片。</p>
            {stored ? (
              <p className="rd-mt">
                <Link href={`/ride/${encodeURIComponent(event.id)}`}>查看我在這個活動的頁面</Link>
              </p>
            ) : null}
          </Notice>
          {!stored ? (
            <RecoverForm
              token={token}
              eventId={event.id}
              initialName={recoverPrefillName}
              onRecovered={startPrivacy}
            />
          ) : null}
        </>
      ) : (
        <>
          <div className="rd-mode-tabs" role="tablist" aria-label="加入方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'join'}
              className="rd-mode-tab"
              onClick={() => setMode('join')}
            >
              首次加入
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'recover'}
              className="rd-mode-tab"
              onClick={() => setMode('recover')}
            >
              我已經加入過
            </button>
          </div>
          {mode === 'join' ? (
            <JoinForm
              token={token}
              eventId={event.id}
              maxRiders={event.maxRiders}
              rules={event.rules}
              hasRoute={Boolean(route)}
              onSwitchToRecover={(prefillName) => {
                setRecoverPrefillName(prefillName);
                setMode('recover');
                window.scrollTo(0, 0);
              }}
              onJoined={startPrivacy}
            />
          ) : (
            <RecoverForm
              token={token}
              eventId={event.id}
              initialName={recoverPrefillName}
              onRecovered={startPrivacy}
            />
          )}
        </>
      )}
    </main>
  );
}

function EventHeader({ data }: { data: EventByTokenResponse }) {
  const { event, route } = data;
  return (
    <header className="rd-event">
      <p className="rd-kicker">約騎邀請{event.status === 'live' ? '・進行中' : ''}</p>
      <h1>{event.title}</h1>
      <dl className="rd-dl">
        <dt>時間</dt>
        <dd>{formatEventTime(event.startsAt, event.endsAt)}</dd>
        {event.meetingPoint ? (
          <>
            <dt>集合</dt>
            <dd>{event.meetingPoint}</dd>
          </>
        ) : null}
        {route ? (
          <>
            <dt>路線</dt>
            <dd>
              {route.name}
              <span className="rd-muted">
                {' '}
                ・{formatKm(route.distanceM)}・爬升 {formatM(route.ascentM)}
              </span>
            </dd>
          </>
        ) : null}
      </dl>
      {event.description ? <p className="rd-desc">{event.description}</p> : null}
    </header>
  );
}

export type JoinSubmitError =
  | { kind: 'event_full'; title: string; message: string }
  | { kind: 'name_taken'; title: string; message: string }
  | { kind: 'other'; message: string };

export function resolveJoinSubmitError(err: unknown, maxRiders: number): JoinSubmitError {
  if (err instanceof ApiRequestError) {
    if (err.code === 'event_full') {
      return {
        kind: 'event_full',
        title: '活動人數已滿',
        message: `這場活動已達人數上限（${maxRiders} 人），目前無法新加入。如果你之前已經加入過，請使用「我已經加入過」取回身分。`,
      };
    }
    if (err.code === 'name_taken') {
      return {
        kind: 'name_taken',
        title: '這個名字已經有人用了',
        message: '這個名字已經有人用了；如果是你本人，請用「我已經加入過」取回。',
      };
    }
    if (err.code === 'ride_ended') {
      return { kind: 'other', message: '活動已結束，不能再加入。' };
    }
  }
  return { kind: 'other', message: errorMessage(err) };
}

export function JoinErrorNotice({
  error,
  onSwitchToRecover,
}: {
  error: JoinSubmitError;
  onSwitchToRecover: () => void;
}) {
  const showRecover = error.kind === 'name_taken' || error.kind === 'event_full';
  return (
    <Notice tone="error" title={error.kind === 'other' ? undefined : error.title}>
      <p>{error.message}</p>
      {showRecover ? (
        <div className="rd-row rd-mt">
          <Button type="button" variant="primary" size="sm" onClick={onSwitchToRecover}>
            切換到「我已經加入過」
          </Button>
        </div>
      ) : null}
    </Notice>
  );
}

function JoinForm({
  token,
  eventId,
  maxRiders,
  rules,
  hasRoute,
  onSwitchToRecover,
  onJoined,
}: {
  token: string;
  eventId: string;
  maxRiders: number;
  rules: string[];
  hasRoute: boolean;
  onSwitchToRecover: (prefillName: string) => void;
  onJoined: (res: JoinEventResponse) => void;
}) {
  const [name, setName] = useState('');
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [height, setHeight] = useState('');
  const [weight, setWeight] = useState('');
  const [ftp, setFtp] = useState('');
  const [shareHeartRate, setShareHeartRate] = useState(true);
  const [sharePower, setSharePower] = useState(true);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<JoinSubmitError | null>(null);
  const [tried, setTried] = useState(false);

  const heightNum = height.trim() ? Number(height) : undefined;
  const weightNum = weight.trim() ? Number(weight) : undefined;
  const ftpNum = ftp.trim() ? Number(ftp) : undefined;
  const heightBad = heightNum != null && !(Number.isFinite(heightNum) && heightNum >= 120 && heightNum <= 220);
  const weightBad = weightNum != null && !(Number.isFinite(weightNum) && weightNum >= 30 && weightNum <= 200);
  const ftpBad = ftpNum != null && !(Number.isInteger(ftpNum) && ftpNum >= 50 && ftpNum <= 600);
  const nameBad = !name.trim();
  const pwProblem = validateRecoveryPassword(recoveryPassword);
  const problems = [
    nameBad && '填名字',
    pwProblem,
    heightBad && '身高要在 120–220 cm',
    weightBad && '體重要在 30–200 kg',
    ftpBad && 'FTP 要是 50–600 W 的整數',
    !agreed && '勾選同意條款',
  ].filter(Boolean) as string[];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problems.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await riderApi.join(eventId, {
        inviteToken: token,
        name: name.trim(),
        avatarId: LETTER_AVATAR_ID,
        heightCm: heightNum,
        weightKg: weightNum,
        ftpW: ftpNum,
        shareHeartRate,
        sharePower,
        acceptedRules: true,
        recoveryPassword,
      });
      onJoined(res);
    } catch (err) {
      setError(resolveJoinSubmitError(err, maxRiders));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="rd-form" onSubmit={submit} noValidate>
      <section className="rd-section">
        <h2>你的名字</h2>
        <TextInput
          value={name}
          maxLength={24}
          autoComplete="nickname"
          enterKeyHint="next"
          placeholder="車友會看到的名字"
          aria-label="名字"
          aria-invalid={(tried && nameBad) || error?.kind === 'name_taken'}
          onChange={(e) => {
            setName(e.target.value);
            if (error?.kind === 'name_taken') {
              setError(null);
            }
          }}
        />
        <p className="rd-hint">同一場活動不能重複名字。</p>
      </section>

      <section className="rd-section">
        <h2>取回密碼</h2>
        <div className="rd-pw-row">
          <TextInput
            type={showPassword ? 'text' : 'password'}
            value={recoveryPassword}
            minLength={4}
            maxLength={64}
            autoComplete="new-password"
            enterKeyHint="next"
            placeholder="至少 4 個字"
            aria-label="取回密碼"
            aria-invalid={tried && pwProblem !== null}
            onChange={(e) => setRecoveryPassword(e.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rd-pw-toggle"
            aria-label={showPassword ? '隱藏取回密碼' : '顯示取回密碼'}
            onClick={() => setShowPassword((v) => !v)}
          >
            {showPassword ? '隱藏' : '顯示'}
          </Button>
        </div>
        <p className="rd-pw-warn">
          之後換手機或關掉網頁時，用名字和這組密碼取回身分。<strong>請不要用你平常的密碼</strong>
          ，設一組就算外洩也沒關係的。
        </p>
      </section>

      <section className="rd-section">
        <h2>身體資料（選填）</h2>
        <p className="rd-hint">用來估算沒有功率計時的踩踏功率與 W/kg，不會顯示在觀戰室。</p>
        <div className="rd-fields">
          <Field label="身高（cm）">
            <TextInput
              inputMode="decimal"
              value={height}
              placeholder="選填（120–220）"
              aria-invalid={heightBad}
              onChange={(e) => setHeight(e.target.value)}
            />
          </Field>
          <Field label="體重（kg）">
            <TextInput
              inputMode="decimal"
              value={weight}
              placeholder={`不填以 ${DEFAULT_RIDER_WEIGHT_KG} kg 計算`}
              aria-invalid={weightBad}
              onChange={(e) => setWeight(e.target.value)}
            />
          </Field>
          <Field label="FTP（W）">
            <TextInput
              inputMode="numeric"
              value={ftp}
              placeholder="選填（50–600）"
              aria-invalid={ftpBad}
              onChange={(e) => setFtp(e.target.value)}
            />
          </Field>
        </div>
      </section>

      <section className="rd-section">
        <h2>數據公開設定</h2>
        <label className="rd-switch-row">
          <span>
            <strong>公開心率</strong>
            <span className="rd-hint">關閉後只有你自己看得到，騎乘中也可以隨時改。</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-checked={shareHeartRate}
            className="rd-switch"
            checked={shareHeartRate}
            onChange={(e) => setShareHeartRate(e.target.checked)}
          />
        </label>
        <label className="rd-switch-row rd-switch-divider">
          <span>
            <strong>公開功率</strong>
            <span className="rd-hint">包含估算功率與 W/kg。關閉後只有你自己看得到，騎乘中也可以隨時改。</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-checked={sharePower}
            className="rd-switch"
            checked={sharePower}
            onChange={(e) => setSharePower(e.target.checked)}
          />
        </label>
      </section>

      <section className="rd-section">
        <h2>規則與免責條款</h2>
        {rules.length > 0 ? (
          <ol className="rd-rules">
            {rules.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ol>
        ) : (
          <p className="rd-hint">主辦人沒有列出條款。</p>
        )}
        <label className="rd-agree" data-invalid={tried && !agreed ? 'true' : undefined}>
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            {rules.length > 0 ? '我已閱讀並同意以上全部條款，' : ''}
            也了解活動期間我的位置會公開給同活動的車友與觀眾。
          </span>
        </label>
      </section>

      {error ? <JoinErrorNotice error={error} onSwitchToRecover={() => onSwitchToRecover(name.trim())} /> : null}
      {tried && problems.length > 0 ? <p className="rd-error-text">還需要：{problems.join('、')}</p> : null}
      <Button type="submit" variant="primary" className="rd-big" busy={busy}>
        下一步：設定位置隱私
      </Button>
      {!hasRoute ? <p className="rd-hint rd-center-text">主辦人還沒設定路線，加入後一樣可以回報位置。</p> : null}
    </form>
  );
}

function RecoverForm({
  token,
  eventId,
  initialName,
  onRecovered,
}: {
  token: string;
  eventId: string;
  initialName: string;
  onRecovered: (res: JoinEventResponse) => boolean;
}) {
  const [name, setName] = useState(initialName);
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (initialName) setName(initialName);
  }, [initialName]);

  const nameBad = !name.trim();
  const pwBad = recoveryPassword.length === 0;
  const problems = [nameBad && '填名字', pwBad && '填取回密碼'].filter(Boolean) as string[];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problems.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await riderApi.recover(eventId, {
        inviteToken: token,
        name: name.trim(),
        recoveryPassword,
      });
      const saved = onRecovered(res);
      if (!saved) {
        setError('這支手機無法儲存登入資料（可能是私密瀏覽或關閉了網站資料），請改用一般分頁再試。');
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'invalid_credentials') {
        setError('名字或取回密碼不正確，請確認後再試。');
      } else if (err instanceof ApiRequestError && err.code === 'too_many_attempts') {
        setError('嘗試太多次了，請過 15 分鐘再試。');
      } else if (isLinkExpiredError(err)) {
        setError(LINK_EXPIRED_BODY);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="rd-form" onSubmit={submit} noValidate>
      <section className="rd-section">
        <h2>取回我的身分</h2>
        <p className="rd-hint">輸入你當初加入時的名字和取回密碼，就能拿回原本的身分與 Karoo 配對碼。</p>
        <div className="rd-fields">
          <Field label="你的名字">
            <TextInput
              value={name}
              maxLength={24}
              autoComplete="nickname"
              enterKeyHint="next"
              placeholder="當初加入時填的名字"
              aria-invalid={tried && nameBad}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="取回密碼">
            <div className="rd-pw-row">
              <TextInput
                type={showPassword ? 'text' : 'password'}
                value={recoveryPassword}
                maxLength={64}
                autoComplete="off"
                enterKeyHint="done"
                placeholder="輸入當初設定的取回密碼"
                aria-invalid={tried && pwBad}
                onChange={(e) => setRecoveryPassword(e.target.value)}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="rd-pw-toggle"
                aria-label={showPassword ? '隱藏取回密碼' : '顯示取回密碼'}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? '隱藏' : '顯示'}
              </Button>
            </div>
          </Field>
        </div>
      </section>

      {error ? (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      ) : null}
      {tried && problems.length > 0 ? <p className="rd-error-text">還需要：{problems.join('、')}</p> : null}
      <Button type="submit" variant="primary" className="rd-big" busy={busy}>
        取回身分
      </Button>
      <p className="rd-hint rd-center-text">原本手機或 Karoo 車錶上的連線都會繼續有效。</p>
    </form>
  );
}

/** 「約騎當天」提醒依回報方式不同 */
const RIDE_DAY_TIPS: Record<ActiveDevice, string[]> = {
  traccar: [
    '出發前在 Traccar Client 打開「持續追蹤」，關螢幕也會繼續回報。',
    '伺服器從開始前 30 分鐘起接收位置。',
    '活動結束後記得回到 App 關掉「持續追蹤」，避免耗電。',
  ],
  karoo: [
    '出發前打開 Karoo 上的約騎擴充（上一場還在就按「配對新活動」），輸入上面的配對碼。',
    '這支手機的網頁不會定位，不用一直開著。',
    '活動結束時間一到，車錶會自動停止回報。',
  ],
  garmin: [
    '出發前確認車錶資料頁已加入「CycleEagleEye」，且 Garmin Connect App 裡已填好配對碼。',
    '騎車時手機要帶著、藍牙開著，Garmin Connect App 不要關；這支手機的網頁不會定位。',
    '活動結束時間一到，就會自動停止回報。',
  ],
};

function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Joined({
  res,
  saved,
  event,
  hasRoute,
}: {
  res: JoinEventResponse;
  saved: boolean;
  event: RideEvent;
  hasRoute: boolean;
}) {
  const eventTitle = event.title;
  const eventId = res.rider.eventId;
  const ridePath = `/ride/${encodeURIComponent(eventId)}`;
  const [device, setDevice] = useState<ActiveDevice>(() => {
    const stored = loadDevice(eventId);
    return stored === 'web' ? 'traccar' : stored;
  });
  const garminStoreUrl = useGarminStoreUrl();
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeNote, setRouteNote] = useState<string | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const routeCacheRef = useRef<Route | null>(null);

  // 先把路線抓好：iPhone Safari 只允許在按下按鈕的當下叫出分享選單，中間等網路會被擋
  useEffect(() => {
    if (device !== 'karoo' || !hasRoute || routeCacheRef.current) return;
    void riderApi
      .route(eventId, res.riderToken)
      .then((r) => {
        routeCacheRef.current = r;
      })
      .catch(() => {
        // 按下按鈕時會再抓一次並顯示錯誤
      });
  }, [device, hasRoute, eventId, res.riderToken]);

  const handleShareRoute = async () => {
    setRouteBusy(true);
    setRouteNote(null);
    setRouteError(null);
    try {
      const route = routeCacheRef.current ?? (await riderApi.route(eventId, res.riderToken));
      routeCacheRef.current = route;
      const shareData = buildRouteShareData(eventTitle, route);
      const [file] = shareData.files;
      if (canShareFiles(navigator, shareData)) {
        try {
          await navigator.share(shareData);
          return;
        } catch (err) {
          if (isShareAbortError(err)) return;
        }
      }
      downloadFile(file);
      const msg = `已下載 ${file.name}`;
      setRouteNote(msg);
      toast(msg, 'ok');
    } catch (err) {
      setRouteError(errorMessage(err));
    } finally {
      setRouteBusy(false);
    }
  };

  return (
    <main className="rd-page">
      <header className="rd-event">
        <p className="rd-kicker">已加入</p>
        <h1>{res.rider.name}，歡迎加入</h1>
      </header>
      {!saved ? (
        <Notice tone="error" title="這支手機無法儲存加入資料">
          <p>可能是私密瀏覽或關閉了網站資料。請不要關掉這個頁面，否則要重新加入。</p>
        </Notice>
      ) : null}
      <DeviceChoice
        eventId={eventId}
        value={device}
        pairingCode={res.pairingCode}
        showKarooGuide={false}
        garminStoreUrl={garminStoreUrl}
        onChange={(d) => {
          saveDevice(eventId, d);
          setDevice(d);
        }}
      />
      {device !== 'traccar' && (
        <section className="rd-section">
          <h2>{device === 'garmin' ? 'Garmin 配對碼' : 'Karoo 配對碼'}</h2>
          <p className="rd-pair-code" aria-label={`配對碼 ${res.pairingCode.split('').join(' ')}`}>
            {res.pairingCode}
          </p>
          {device === 'karoo' ? (
            <div className="rd-karoo-steps">
              <KarooPairingSteps pairingCode={res.pairingCode} />
              {hasRoute ? (
                <>
                  <div className="rd-karoo-step">
                    <h3>同步路線</h3>
                    <Button className="rd-big" busy={routeBusy} onClick={() => void handleShareRoute()}>
                      路線分享到 Hammerhead
                    </Button>
                    {routeNote ? (
                      <p className="rd-karoo-note" role="status">
                        {routeNote}
                      </p>
                    ) : null}
                    {routeError ? <p className="rd-error-text">{routeError}</p> : null}
                    <p className="rd-hint">
                      在分享選單選 Hammerhead，路線會同步到車錶，可以用來導航。
                    </p>
                  </div>
                  <RouteFileDownload
                    eventId={eventId}
                    eventTitle={eventTitle}
                    riderToken={res.riderToken}
                    device="karoo"
                  />
                </>
              ) : null}
            </div>
          ) : (
            <div className="rd-karoo-steps">
              <GarminGuide pairingCode={res.pairingCode} garminStoreUrl={garminStoreUrl} />
              {hasRoute ? (
                <RouteFileDownload
                  eventId={eventId}
                  eventTitle={eventTitle}
                  riderToken={res.riderToken}
                  device="garmin"
                />
              ) : null}
            </div>
          )}
        </section>
      )}
      <section className="rd-section">
        <h2>約騎當天</h2>
        <ul className="rd-bullets">
          {RIDE_DAY_TIPS[device].map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
      </section>
      <Button variant="primary" className="rd-big" onClick={() => navigate(ridePath)}>
        前往騎乘頁
      </Button>
    </main>
  );
}
