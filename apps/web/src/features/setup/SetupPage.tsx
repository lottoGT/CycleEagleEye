import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { SETUP_FIELDS, type SetupFieldDef, type SetupFieldState, type SetupFieldsResponse } from '@cgel/shared';
import { Link, navigate } from '../../router.js';
import { Button, confirmDialog, Field, Notice, Spinner, TextInput, toast } from '../../ui/index.js';
import { HostShell } from '../host/HostShell.js';
import { setKnownHost } from '../host/session.js';
import { UpdatePanel } from '../host/UpdateUI.js';
import { isRecapVideoVisible, useRecapVideoFlag } from '../recap/video/index.js';
import { ApiRequestError, errorText, isLocalOnlyError, isUnauthorizedError, setupApi } from './api.js';
import { IconCheck, IconExternal, IconLock, IconMinus } from './icons.js';
import {
  buildCardUpdateValues,
  buildSetupCards,
  buildUpdateValues,
  cardStatus,
  groupCards,
  initialDrafts,
  isCardDirty,
  localSetupUrlHint,
  mergeSavedDrafts,
  observeRestart,
  resetCardDrafts,
  serverErrorField,
  validateUpdate,
  type Drafts,
  type FieldDraft,
  type RestartWatch,
  type SetupCard,
} from './logic.js';
import { SystemStatusPanel } from './SystemStatusPanel.js';
import { useSystemStatus } from './useSystemStatus.js';
import '../host/host.css';
import './setup.css';

const PASSCODE_KEY = 'ADMIN_PASSCODE';
const RESTART_TIMEOUT_MS = 60_000;
export const CARD_SAVED_MS = 3000;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'local-only' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: SetupFieldsResponse };

export default function SetupPage() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    document.title = '設定 · CycleEagleEye';
    let alive = true;
    setupApi
      .fields()
      .then((data) => alive && setState({ kind: 'ready', data }))
      .catch((err) => {
        if (!alive) return;
        if (isLocalOnlyError(err)) setState({ kind: 'local-only' });
        else if (isUnauthorizedError(err)) {
          setKnownHost(null);
          navigate('/host', { replace: true });
        } else setState({ kind: 'error', message: errorText(err) });
      });
    return () => {
      alive = false;
    };
  }, []);

  if (state.kind === 'loading') {
    return (
      <main className="host-center">
        <Spinner label="載入中" />
      </main>
    );
  }
  if (state.kind === 'local-only') return <LocalOnlyView />;
  if (state.kind === 'error') {
    return (
      <main className="host-center">
        <Notice tone="error" title="打不開設定頁">
          <p>{state.message}</p>
        </Notice>
      </main>
    );
  }
  if (state.data.firstRun) {
    return (
      <FirstRunView
        onDone={(data) => {
          // server 存好密碼時已經發了本機主辦人 cookie，不用再登入就能繼續填其他欄位
          setKnownHost(true);
          setState({ kind: 'ready', data });
        }}
      />
    );
  }
  return (
    <HostShell>
      <SetupContent initial={state.data} />
    </HostShell>
  );
}

// ───────────────────────── 不是本機 ─────────────────────────

function LocalOnlyView() {
  const localUrl = typeof window !== 'undefined' ? localSetupUrlHint(window.location.port) : null;
  return (
    <main className="host-center">
      <div className="ui-panel setup-welcome">
        <span className="setup-lock">
          <IconLock />
        </span>
        <h1>設定只能在主辦人電腦上打開</h1>
        <p>
          為了保護密碼和金鑰，設定頁只能在「跑伺服器的那台電腦」上打開。請到主辦人電腦上打開 CycleEagleEye
          桌面程式
          {localUrl ? (
            <>
              ，或用那台電腦的瀏覽器打開 <code>{localUrl}</code>
            </>
          ) : (
            '，或用那台電腦的瀏覽器打開本機的設定頁'
          )}
          。
        </p>
        <p className="host-muted">活動、路線和觀戰在這裡都可以照常使用。</p>
        <Link href="/host">回主辦人登入</Link>
      </div>
    </main>
  );
}

// ───────────────────────── 首次設定：步驟 1 ─────────────────────────

function FirstRunView({ onDone }: { onDone: (data: SetupFieldsResponse) => void }) {
  const [pass, setPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = '歡迎 · 設定主辦人密碼';
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const values = { [PASSCODE_KEY]: pass };
    const errors = validateUpdate(SETUP_FIELDS, values, confirm);
    if (errors[PASSCODE_KEY]) {
      setError(errors[PASSCODE_KEY]);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await setupApi.updateFields({ values });
      toast('已設定主辦人密碼', 'ok');
      onDone(data);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <main className="host-center">
      <form className="ui-panel setup-welcome" onSubmit={(e) => void submit(e)}>
        <span className="setup-step">步驟 1：設定主辦人密碼</span>
        <h1>歡迎使用 CycleEagleEye！</h1>
        <p className="host-muted">
          先設定一個主辦人密碼，之後登入後台、建立活動都要用它。只有你知道，請記下來。
        </p>
        <Field label="主辦人密碼">
          <TextInput
            type="password"
            autoComplete="new-password"
            autoFocus
            value={pass}
            placeholder="至少 8 個字"
            onChange={(e) => setPass(e.target.value)}
            aria-invalid={error ? 'true' : undefined}
          />
        </Field>
        <Field label="再輸入一次">
          <TextInput
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={error ? 'true' : undefined}
          />
        </Field>
        <p className="host-hint">不能用雙引號 " 和反斜線 \。</p>
        {error ? (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        ) : null}
        <Button type="submit" variant="primary" busy={busy} disabled={!pass || !confirm}>
          儲存密碼，下一步
        </Button>
        <p className="host-hint">下一步可以填地圖、天氣等金鑰，全部都可以之後再填。</p>
      </form>
    </main>
  );
}

// ───────────────────────── 重新啟動橫幅 ─────────────────────────

type RestartPhase = 'idle' | 'requesting' | 'waiting' | 'timeout';

function RestartBanner({ supervised }: { supervised: boolean }) {
  const [phase, setPhase] = useState<RestartPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const waitForServer = () => {
    let watch: RestartWatch = { sawDown: false };
    const started = Date.now();
    const tick = async () => {
      const healthOk = await setupApi.health();
      const hostSession = healthOk ? await setupApi.hostSession() : null;
      const result = observeRestart(watch, { healthOk, hostSession });
      watch = result.watch;
      if (result.done) {
        window.location.assign('/host?restarted=1');
        return;
      }
      if (Date.now() - started > RESTART_TIMEOUT_MS) {
        setPhase('timeout');
        return;
      }
      timer.current = setTimeout(() => void tick(), 1000);
    };
    timer.current = setTimeout(() => void tick(), 1000);
  };

  const restart = async () => {
    setPhase('requesting');
    setError(null);
    try {
      await setupApi.restart();
    } catch (err) {
      // 伺服器可能在回應送達前就結束；連不上就當作已經開始重新啟動
      if (!(err instanceof ApiRequestError && err.code === 'network')) {
        setError(errorText(err));
        setPhase('idle');
        return;
      }
    }
    setPhase('waiting');
    waitForServer();
  };

  if (!supervised) {
    return (
      <div className="setup-banner" data-tone="warn" role="status">
        <div className="setup-banner-text">
          <strong>已儲存，重新啟動後生效</strong>
          <p>請關掉伺服器再打開（或在終端機按 Ctrl+C 後重新執行 npm start）。重新啟動後要用主辦人密碼重新登入。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="setup-banner" role="status">
      <div className="setup-banner-text">
        <strong>
          {phase === 'waiting'
            ? '正在重新啟動…'
            : phase === 'timeout'
              ? '伺服器好像沒有回來'
              : '已儲存，重新啟動後生效'}
        </strong>
        <p>
          {phase === 'waiting'
            ? '大約幾秒鐘，好了會自動回到登入頁。'
            : phase === 'timeout'
              ? '等了一分鐘還連不上。請把桌面程式關掉再打開。'
              : '重新啟動之後要重新登入，請用你設定的主辦人密碼。'}
        </p>
        {error ? <p className="setup-field-error">{error}</p> : null}
      </div>
      {phase === 'idle' || phase === 'requesting' ? (
        <div className="setup-banner-actions">
          <Button variant="primary" busy={phase === 'requesting'} onClick={() => void restart()}>
            立即重新啟動
          </Button>
        </div>
      ) : phase === 'waiting' ? (
        <Spinner label="等待伺服器重新啟動" />
      ) : null}
    </div>
  );
}

// ───────────────────────── 欄位卡片 ─────────────────────────

export interface SetupFieldCardProps {
  card: SetupCard;
  states: SetupFieldState[];
  drafts: Drafts;
  errors: Record<string, string>;
  cardError?: string | null;
  saving?: boolean;
  disableSave?: boolean;
  saved?: boolean;
  passcodeConfirm: string;
  onPasscodeConfirm: (v: string) => void;
  onDraft: (key: string, draft: FieldDraft) => void;
  onSave: () => void;
  onReset: () => void;
}

export function SetupFieldCard({
  card,
  states,
  drafts,
  errors,
  cardError = null,
  saving = false,
  disableSave = false,
  saved = false,
  passcodeConfirm,
  onPasscodeConfirm,
  onDraft,
  onSave,
  onReset,
}: SetupFieldCardProps) {
  const status = cardStatus(card, states);
  const dirty = isCardDirty(card, states, drafts);
  const required = card.fields.some((f) => f.required);
  const badge =
    status === 'set'
      ? { text: '已設定', icon: <IconCheck /> }
      : status === 'partial'
        ? { text: '只填了一半', icon: <IconMinus /> }
        : { text: required ? '必填，還沒設定' : '未設定', icon: <IconMinus /> };
  const showActions = dirty || saving;
  const showSaved = saved && !dirty && !saving;
  const showFoot = Boolean(card.applyUrl || showActions || showSaved);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty && !saving && !disableSave) onSave();
  };

  return (
    <article
      className="setup-card"
      data-dirty={dirty ? 'true' : 'false'}
      data-saved={showSaved ? 'true' : undefined}
      aria-labelledby={`setup-card-${card.id}`}
    >
      <form className="setup-card-form" onSubmit={handleSubmit}>
        <div className="setup-card-head">
          <div>
            <h3 id={`setup-card-${card.id}`}>{card.title}</h3>
            <p className="setup-card-purpose">{card.purpose}</p>
          </div>
          <span className="setup-badge" data-state={status}>
            {badge.icon}
            {badge.text}
          </span>
        </div>

        <div className="setup-compare">
          <div className="setup-compare-side" data-side="without">
            <span className="setup-tone-icon">
              <IconMinus />
            </span>
            <span>
              <strong>沒填</strong>
              {card.withoutIt}
            </span>
          </div>
          <div className="setup-compare-side" data-side="with">
            <span className="setup-tone-icon" data-tone="ok">
              <IconCheck />
            </span>
            <span>
              <strong>填了</strong>
              {card.withIt}
            </span>
          </div>
        </div>

        <div className="setup-inputs">
          {card.fields.map((def) => (
            <FieldInput
              key={def.key}
              def={def}
              state={states.find((s) => s.key === def.key)}
              draft={drafts[def.key] ?? { input: '', clear: false }}
              error={errors[def.key]}
              single={card.fields.length === 1}
              onDraft={(d) => onDraft(def.key, d)}
              passcodeConfirm={passcodeConfirm}
              onPasscodeConfirm={onPasscodeConfirm}
            />
          ))}
        </div>

        {cardError ? (
          <Notice tone="error" title="沒有儲存">
            <p>{cardError}</p>
          </Notice>
        ) : null}

        {showFoot ? (
          <div className="setup-card-foot">
            {card.applyUrl ? (
              <a className="ui-btn ui-btn-sm setup-apply" href={card.applyUrl} target="_blank" rel="noopener">
                去申請（另開網頁）
                <IconExternal />
              </a>
            ) : null}
            <div className="setup-card-actions">
              {showSaved ? (
                <span className="setup-card-saved" role="status">
                  <IconCheck />
                  已儲存
                </span>
              ) : null}
              {showActions ? (
                <>
                  <Button size="sm" variant="ghost" disabled={saving || disableSave} onClick={onReset}>
                    還原
                  </Button>
                  <Button type="submit" variant="primary" busy={saving} disabled={disableSave}>
                    儲存
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </form>
    </article>
  );
}

function FieldInput({
  def,
  state,
  draft,
  error,
  single,
  onDraft,
  passcodeConfirm,
  onPasscodeConfirm,
}: {
  def: SetupFieldDef;
  state: SetupFieldState | undefined;
  draft: FieldDraft;
  error: string | undefined;
  single: boolean;
  onDraft: (d: FieldDraft) => void;
  passcodeConfirm: string;
  onPasscodeConfirm: (v: string) => void;
}) {
  const isSet = state?.isSet ?? false;
  const isPasscode = def.key === PASSCODE_KEY;
  const label = single ? (def.secret ? (isPasscode ? '新密碼' : '金鑰') : '值') : def.label;
  const placeholder = def.secret
    ? isSet
      ? isPasscode
        ? '要改密碼才填，留白＝不變'
        : '已設定，要換才重新貼上；留白＝不變'
      : (def.placeholder ?? '貼上金鑰')
    : (def.placeholder ?? '');
  const canClear = !def.required && isSet;

  const clear = async () => {
    const ok = await confirmDialog({
      title: `清除「${def.label}」？`,
      message: `按「儲存」後才會真的清除。清除後：${def.withoutIt}`,
      confirmLabel: '清除',
      danger: true,
    });
    if (ok) onDraft({ input: '', clear: true });
  };

  return (
    <div>
      <div className="setup-input-row">
        <Field label={label}>
          <TextInput
            type={def.secret ? 'password' : 'text'}
            autoComplete={isPasscode ? 'new-password' : 'off'}
            spellCheck={false}
            inputMode={def.key === 'PORT' ? 'numeric' : undefined}
            value={draft.input}
            placeholder={draft.clear ? '儲存後會清除' : placeholder}
            disabled={draft.clear}
            aria-invalid={error ? 'true' : undefined}
            onChange={(e) => onDraft({ input: e.target.value, clear: false })}
          />
        </Field>
        {draft.clear ? (
          <Button size="sm" variant="ghost" onClick={() => onDraft({ input: def.secret ? '' : (state?.value ?? ''), clear: false })}>
            復原
          </Button>
        ) : canClear ? (
          <Button size="sm" variant="ghost" onClick={() => void clear()}>
            清除
          </Button>
        ) : null}
      </div>
      {isPasscode && draft.input ? (
        <div className="setup-input-row setup-confirm-row">
          <Field label="再輸入一次新密碼">
            <TextInput
              type="password"
              autoComplete="new-password"
              value={passcodeConfirm}
              aria-invalid={error ? 'true' : undefined}
              onChange={(e) => onPasscodeConfirm(e.target.value)}
            />
          </Field>
        </div>
      ) : null}
      {draft.clear ? <p className="setup-field-note">按「儲存」後會清除這一格。</p> : null}
      {error ? (
        <p className="setup-field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export type CardSaveResult =
  | { kind: 'noop' }
  | { kind: 'validation-error'; fieldErrors: Record<string, string> }
  | { kind: 'saved'; updated: SetupFieldsResponse; savedKeys: string[]; nextDrafts: Drafts }
  | { kind: 'unauthorized' }
  | { kind: 'field-error'; key: string; message: string }
  | { kind: 'card-error'; message: string };

/** 單卡儲存流程：只驗證並送出這張卡片的欄位，成功後只重設該卡草稿並保留其他卡片的未儲存輸入 */
export async function submitCardSave(opts: {
  card: SetupCard;
  states: readonly SetupFieldState[];
  drafts: Drafts;
  passcodeConfirm: string;
  updateFields: (body: { values: Record<string, string> }) => Promise<SetupFieldsResponse>;
}): Promise<CardSaveResult> {
  const cardValues = buildCardUpdateValues(opts.card, opts.states, opts.drafts);
  if (Object.keys(cardValues).length === 0) return { kind: 'noop' };

  const fieldErrors = validateUpdate(opts.card.fields, cardValues, opts.passcodeConfirm);
  if (Object.keys(fieldErrors).length > 0) {
    return { kind: 'validation-error', fieldErrors };
  }

  try {
    const updated = await opts.updateFields({ values: cardValues });
    const savedKeys = opts.card.fields.map((f) => f.key);
    const nextDrafts = mergeSavedDrafts(savedKeys, SETUP_FIELDS, updated.fields, opts.drafts);
    return { kind: 'saved', updated, savedKeys, nextDrafts };
  } catch (err) {
    if (isUnauthorizedError(err)) return { kind: 'unauthorized' };
    if (err instanceof ApiRequestError && err.code === 'setup_invalid_value') {
      const key = serverErrorField(opts.card.fields, err.message, Object.keys(cardValues));
      if (key) return { kind: 'field-error', key, message: err.message };
    }
    return { kind: 'card-error', message: errorText(err) };
  }
}

// ───────────────────────── 設定頁主體 ─────────────────────────

function SetupContent({ initial }: { initial: SetupFieldsResponse }) {
  const [data, setData] = useState(initial);
  const [drafts, setDrafts] = useState<Drafts>(() => initialDrafts(SETUP_FIELDS, initial.fields));
  const [passcodeConfirm, setPasscodeConfirm] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [savedCards, setSavedCards] = useState<Record<string, boolean>>({});
  const [saveAllError, setSaveAllError] = useState<string | null>(null);
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const savedTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const status = useSystemStatus();
  const recapVideoFlag = useRecapVideoFlag();

  useEffect(() => {
    document.title = '設定 · CycleEagleEye';
  }, []);

  useEffect(
    () => () => {
      for (const t of Object.values(savedTimers.current)) clearTimeout(t);
    },
    [],
  );

  const cards = useMemo(() => buildSetupCards(SETUP_FIELDS), []);
  const groups = useMemo(() => groupCards(cards), [cards]);
  const values = buildUpdateValues(SETUP_FIELDS, data.fields, drafts);
  const changedCount = Object.keys(values).length;
  const anySaving = savingTarget !== null;

  const clearCardSaved = (cardId: string) => {
    const existing = savedTimers.current[cardId];
    if (existing) {
      clearTimeout(existing);
      delete savedTimers.current[cardId];
    }
    setSavedCards((prev) => {
      if (!prev[cardId]) return prev;
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
  };

  const markCardsSaved = (cardIds: readonly string[]) => {
    for (const cardId of cardIds) {
      const existing = savedTimers.current[cardId];
      if (existing) clearTimeout(existing);
      savedTimers.current[cardId] = setTimeout(() => {
        delete savedTimers.current[cardId];
        setSavedCards((prev) => {
          if (!prev[cardId]) return prev;
          const next = { ...prev };
          delete next[cardId];
          return next;
        });
      }, CARD_SAVED_MS);
    }
    setSavedCards((prev) => {
      const next = { ...prev };
      for (const cardId of cardIds) next[cardId] = true;
      return next;
    });
  };

  const onCardDraft = (cardId: string, key: string, draft: FieldDraft) => {
    setDrafts((prev) => ({ ...prev, [key]: draft }));
    clearCardSaved(cardId);
    setSaveAllError(null);
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setCardErrors((prev) => {
      if (!prev[cardId]) return prev;
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
  };

  const onPasscodeConfirmChange = (value: string) => {
    setPasscodeConfirm(value);
    setSaveAllError(null);
    setErrors((prev) => {
      if (!prev[PASSCODE_KEY]) return prev;
      const next = { ...prev };
      delete next[PASSCODE_KEY];
      return next;
    });
    setCardErrors((prev) => {
      if (!prev[PASSCODE_KEY]) return prev;
      const next = { ...prev };
      delete next[PASSCODE_KEY];
      return next;
    });
  };

  const resetCard = (card: SetupCard) => {
    setDrafts((prev) => resetCardDrafts(card, data.fields, prev));
    if (card.fields.some((f) => f.key === PASSCODE_KEY)) setPasscodeConfirm('');
    setErrors((prev) => {
      const next = { ...prev };
      for (const f of card.fields) delete next[f.key];
      return next;
    });
    setCardErrors((prev) => {
      if (!prev[card.id]) return prev;
      const next = { ...prev };
      delete next[card.id];
      return next;
    });
    setSaveAllError(null);
  };

  const resetAll = () => {
    setDrafts(initialDrafts(SETUP_FIELDS, data.fields));
    setPasscodeConfirm('');
    setErrors({});
    setCardErrors({});
    setSaveAllError(null);
  };

  const saveCard = async (card: SetupCard) => {
    if (!isCardDirty(card, data.fields, drafts)) return;
    setCardErrors((prev) => {
      if (!prev[card.id]) return prev;
      const next = { ...prev };
      delete next[card.id];
      return next;
    });
    setSavingTarget(card.id);
    try {
      const result = await submitCardSave({
        card,
        states: data.fields,
        drafts,
        passcodeConfirm,
        updateFields: (body) => setupApi.updateFields(body),
      });
      switch (result.kind) {
        case 'noop':
          return;
        case 'validation-error':
          setErrors((prev) => {
            const next = { ...prev };
            for (const f of card.fields) delete next[f.key];
            return { ...next, ...result.fieldErrors };
          });
          return;
        case 'saved':
          setData(result.updated);
          setDrafts((prev) => mergeSavedDrafts(result.savedKeys, SETUP_FIELDS, result.updated.fields, prev));
          if (result.savedKeys.includes(PASSCODE_KEY)) setPasscodeConfirm('');
          setErrors((prev) => {
            const next = { ...prev };
            for (const key of result.savedKeys) delete next[key];
            return next;
          });
          markCardsSaved([card.id]);
          toast('已儲存，重新啟動後生效', 'ok');
          return;
        case 'unauthorized':
          setKnownHost(null);
          navigate('/host', { replace: true });
          return;
        case 'field-error':
          setErrors((prev) => ({ ...prev, [result.key]: result.message }));
          return;
        case 'card-error':
          setCardErrors((prev) => ({ ...prev, [card.id]: result.message }));
          return;
      }
    } finally {
      setSavingTarget(null);
    }
  };

  const saveAll = async () => {
    if (changedCount === 0) return;
    setSaveAllError(null);
    const dirtyCardIds = cards.filter((c) => isCardDirty(c, data.fields, drafts)).map((c) => c.id);
    const clientErrors = validateUpdate(SETUP_FIELDS, values, passcodeConfirm);
    if (Object.keys(clientErrors).length > 0) {
      setErrors(clientErrors);
      toast('有欄位需要修正，請看紅字。', 'error');
      return;
    }
    setSavingTarget('all');
    try {
      const passcodeChanged = values[PASSCODE_KEY] !== undefined;
      const updated = await setupApi.updateFields({ values });
      if (passcodeChanged) {
        setKnownHost(false);
        toast(
          updated.restartPending
            ? '主辦人密碼已更新，請用新密碼重新登入（其他設定需重新啟動才會生效）'
            : '主辦人密碼已更新，請用新密碼重新登入',
          'ok',
        );
        navigate('/host', { replace: true });
        return;
      }
      setData(updated);
      setDrafts(initialDrafts(SETUP_FIELDS, updated.fields));
      setPasscodeConfirm('');
      setErrors({});
      setCardErrors({});
      markCardsSaved(dirtyCardIds);
      toast('已儲存，重新啟動後生效', 'ok');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        setKnownHost(null);
        navigate('/host', { replace: true });
        return;
      }
      if (err instanceof ApiRequestError && err.code === 'setup_invalid_value') {
        const key = serverErrorField(SETUP_FIELDS, err.message, Object.keys(values));
        if (key) {
          setErrors({ [key]: err.message });
          toast('有欄位需要修正，請看紅字。', 'error');
          return;
        }
      }
      setSaveAllError(errorText(err));
    } finally {
      setSavingTarget(null);
    }
  };

  return (
    <main className="host-page setup-page">
      <header className="host-page-header">
        <div className="host-title-block">
          <h1>設定</h1>
          <p className="host-subtitle">主辦人密碼、API 金鑰和系統狀態。這一頁只在主辦人電腦上打得開。</p>
        </div>
      </header>

      {data.restartPending ? <RestartBanner supervised={data.supervised} /> : null}

      <div className="host-update-slot">
        <UpdatePanel />
      </div>

      <div className="setup-stack">
        <SystemStatusPanel status={status} />

        <section aria-labelledby="setup-keys-title">
          <header className="setup-section-head">
            <div>
              <h2 id="setup-keys-title">密碼與金鑰</h2>
              <p>除了主辦人密碼，其他都可以之後再填。每張卡片修改後可直接按該卡右下角的「儲存」。</p>
            </div>
          </header>
          {groups.map((g) => (
            <div key={g.group} className="setup-group">
              <h3 className="setup-group-title">
                {g.title}
                <span>{g.hint}</span>
              </h3>
              <div className="setup-cards">
                {g.cards.map((card) => (
                  <SetupFieldCard
                    key={card.id}
                    card={card}
                    states={data.fields}
                    drafts={drafts}
                    errors={errors}
                    cardError={cardErrors[card.id] ?? null}
                    saving={savingTarget === card.id}
                    disableSave={anySaving && savingTarget !== card.id}
                    saved={Boolean(savedCards[card.id])}
                    passcodeConfirm={passcodeConfirm}
                    onPasscodeConfirm={onPasscodeConfirmChange}
                    onDraft={(key, draft) => onCardDraft(card.id, key, draft)}
                    onSave={() => void saveCard(card)}
                    onReset={() => resetCard(card)}
                  />
                ))}
              </div>
            </div>
          ))}
        </section>

        {isRecapVideoVisible(recapVideoFlag) ? (
          <p className="host-hint">
            紀念影片要存在哪裡，請到 <Link href="/host/settings">紀念影片存放位置</Link> 設定。
          </p>
        ) : null}
      </div>

      {changedCount > 0 ? (
        <div className="setup-savebar">
          <p>有 {changedCount} 個欄位尚未儲存。</p>
          <div className="setup-banner-actions">
            <Button variant="ghost" disabled={anySaving} onClick={resetAll}>
              全部還原
            </Button>
            <Button variant="primary" busy={savingTarget === 'all'} disabled={anySaving && savingTarget !== 'all'} onClick={() => void saveAll()}>
              全部儲存
            </Button>
          </div>
          {saveAllError ? (
            <Notice tone="error" title="沒有儲存">
              <p>{saveAllError}</p>
            </Notice>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
