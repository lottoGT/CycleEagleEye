import { useEffect, useState, type FormEvent } from 'react';
import { navigate } from '../../router.js';
import { Button, Field, Notice, Spinner, TextInput } from '../../ui/index.js';
import { setupApi } from '../setup/api.js';
import { ApiRequestError, errorMessage, hostApi } from './api.js';
import { useHostSession } from './HostShell.js';
import { setKnownHost } from './session.js';
import './host.css';

function loginErrorText(err: unknown): string {
  if (err instanceof ApiRequestError) {
    if (err.code === 'invalid_passcode') return '密碼錯誤。';
    if (err.status === 429) return '嘗試太多次，請一分鐘後再試。';
    if (err.code === 'login_disabled')
      return '伺服器還沒套用主辦人密碼。請在主辦人電腦打開設定頁（/host/setup）設定密碼，再重新啟動伺服器。';
  }
  return errorMessage(err);
}

export default function LoginPage() {
  const session = useHostSession();
  const [passcode, setPasscode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 還沒設定主辦人密碼（首次設定）時改去設定精靈；查詢期間先不顯示登入表單
  const [setupChecked, setSetupChecked] = useState(false);
  const restarted = new URLSearchParams(window.location.search).has('restarted');

  useEffect(() => {
    document.title = '主辦人登入 · CycleEagleEye';
  }, []);
  useEffect(() => {
    if (session === 'host') navigate('/host/events', { replace: true });
  }, [session]);
  useEffect(() => {
    if (session !== 'guest') return;
    let alive = true;
    setupApi
      .fields()
      .then((r) => {
        if (alive && r.firstRun) navigate('/host/setup', { replace: true });
        else if (alive) setSetupChecked(true);
      })
      // 已經設過密碼（401）或不是在主辦人電腦上（403）：照常顯示登入
      .catch(() => alive && setSetupChecked(true));
    return () => {
      alive = false;
    };
  }, [session]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!passcode) return;
    setBusy(true);
    setError(null);
    try {
      await hostApi.login(passcode);
      setKnownHost(true);
      navigate('/host/events', { replace: true });
    } catch (err) {
      setError(loginErrorText(err));
      setBusy(false);
    }
  };

  if (session === 'checking' || session === 'host' || (session === 'guest' && !setupChecked)) {
    return (
      <main className="host-center">
        <Spinner label="載入中" />
      </main>
    );
  }

  return (
    <main className="host-center">
      <form className="ui-panel host-login" onSubmit={(e) => void submit(e)}>
        <h1>主辦人登入</h1>
        <p className="host-muted">CycleEagleEye 約騎後台</p>
        {restarted && !error ? (
          <Notice title="伺服器已重新啟動">
            <p>新設定已經生效。請用主辦人密碼重新登入。</p>
          </Notice>
        ) : null}
        <Field label="主辦人密碼">
          <TextInput
            type="password"
            autoComplete="current-password"
            autoFocus
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
          />
        </Field>
        {error ? (
          <Notice tone="error">
            <p>{error}</p>
          </Notice>
        ) : typeof session === 'object' ? (
          <Notice tone="error">
            <p>{session.error}</p>
          </Notice>
        ) : null}
        <Button type="submit" variant="primary" busy={busy} disabled={!passcode}>
          登入
        </Button>
      </form>
    </main>
  );
}
