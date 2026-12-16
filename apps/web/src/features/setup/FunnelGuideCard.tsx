import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SystemStatusResponse } from '@cgel/shared';
import { Button, confirmDialog, toast } from '../../ui/index.js';
import { ApiRequestError, errorText, setupApi } from './api.js';
import { IconCheck, IconCopy, IconExternal } from './icons.js';
import {
  FRIENDS_NO_TAILSCALE_NOTE,
  funnelFailureView,
  funnelGuide,
  GUIDE_POLL_MS,
  isDesktopApp,
  loginHelp,
  OPEN_TAILSCALE_URL,
  shouldRetryAfterApproval,
  TAILSCALE_DOWNLOAD_URL,
  type FunnelFailureView,
  type GuideStep,
} from './logic.js';
import { copyHostLoginUrl, externalHostLoginUrl } from './copy.js';
import './setup.css';

interface Props {
  data: SystemStatusResponse;
  onChange: (d: SystemStatusResponse) => void;
  /** 重新偵測一次（引導卡開著時每 GUIDE_POLL_MS 呼叫一次） */
  refresh: () => Promise<void>;
}

/**
 * 對外網址四步引導：安裝 Tailscale → 登入 → 開啟對外網址 → 完成。
 * 每一步依 /api/system/status 的偵測結果自動打勾；卡片開著時每 4 秒重新偵測。
 * 第一次使用 Funnel 時，server 會回 funnel_needs_approval ＋ 啟用網址，這裡顯示「打開啟用頁」。
 */
export function FunnelGuideCard({ data, onChange, refresh }: Props) {
  const ts = data.tailscale;
  const guide = funnelGuide(ts);
  const desktop = typeof navigator !== 'undefined' && isDesktopApp(navigator.userAgent);

  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<FunnelFailureView | null>(null);
  const autoRetried = useRef(false);

  // 引導卡開著時定時重新偵測；頁面藏起來就先停
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, GUIDE_POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  // Funnel 開起來了：清掉舊的錯誤
  useEffect(() => {
    if (ts.funnelOn) setFailure(null);
  }, [ts.funnelOn]);

  const turnOn = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      onChange(await setupApi.setFunnel(true));
      toast('已打開對外開放', 'ok');
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setFailure(funnelFailureView({ code: err.code, message: err.message, details: err.details }));
      } else {
        setFailure({ kind: 'message', message: errorText(err) });
      }
      // 失敗也重新偵測：可能剛登入、或剛在網站啟用
      void refresh();
    } finally {
      setBusy(false);
    }
  }, [onChange, refresh]);

  const turnOff = async () => {
    const ok = await confirmDialog({
      title: '關閉對外開放？',
      message: '關掉之後，車友和親友就連不進來了，只有這台電腦看得到。',
      confirmLabel: '關閉',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setFailure(null);
    try {
      onChange(await setupApi.setFunnel(false));
      toast('已關閉對外開放', 'ok');
    } catch (err) {
      setFailure({ kind: 'message', message: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  // 使用者到 Tailscale 網站按了「啟用」：偵測到 funnelAllowed 變 true 就自動再試一次（只自動一次）
  const awaitingApproval = failure?.kind === 'approval';
  useEffect(() => {
    if (autoRetried.current) return;
    if (shouldRetryAfterApproval({ awaitingApproval, funnelAllowed: ts.funnelAllowed, busy })) {
      autoRetried.current = true;
      void turnOn();
    }
  }, [awaitingApproval, ts.funnelAllowed, busy, turnOn]);

  const onManualRetry = () => {
    autoRetried.current = false;
    void turnOn();
  };

  const bodyFor = (step: GuideStep): ReactNode => {
    switch (step.id) {
      case 'install':
        return (
          <>
            <p>Mac 可以從 Tailscale 官網下載，也可以從 App Store 安裝，兩種都偵測得到。裝好後這裡會自動打勾。</p>
            <a className="ui-btn ui-btn-primary setup-apply" href={TAILSCALE_DOWNLOAD_URL} target="_blank" rel="noopener">
              去下載
              <IconExternal />
            </a>
          </>
        );
      case 'login': {
        const help = loginHelp(ts.backendState);
        return (
          <>
            <p>
              <strong>{help.headline}</strong>
              {help.next}
            </p>
            {desktop ? (
              <a className="ui-btn ui-btn-primary" href={OPEN_TAILSCALE_URL}>
                打開 Tailscale 登入
              </a>
            ) : (
              <p className="setup-guide-note">請從螢幕上方選單列的 Tailscale 圖示打開並登入。登入後這裡會自動打勾。</p>
            )}
          </>
        );
      }
      case 'funnel':
        return (
          <>
            <p>按一下，這台電腦就會有一個對外網址，車友和親友的連結都用它。</p>
            {failure?.kind === 'approval' ? (
              <div className="setup-guide-alert" data-kind="approval" role="alert">
                <p>
                  <strong>第一次使用要到 Tailscale 網站按一下「啟用」。</strong>
                  啟用後回到這裡，會自動接著開啟；沒有反應就按「再試一次」。
                </p>
                <div className="setup-guide-actions">
                  <a
                    className="ui-btn ui-btn-primary"
                    href={failure.approveUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      autoRetried.current = false;
                    }}
                  >
                    打開啟用頁
                    <IconExternal />
                  </a>
                  <Button busy={busy} onClick={onManualRetry}>
                    再試一次
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {failure ? (
                  <p className="setup-field-error" role="alert">
                    {failure.message}
                  </p>
                ) : null}
                {ts.funnelAllowed === false && !failure ? (
                  <p className="setup-guide-note">
                    這個 Tailscale 帳號還沒啟用對外網址。按下去之後，會帶你到 Tailscale 網站按一下「啟用」。
                  </p>
                ) : null}
                <Button variant="primary" busy={busy} onClick={onManualRetry}>
                  {busy ? '開啟中…' : failure ? '再試一次' : '開啟對外網址'}
                </Button>
              </>
            )}
          </>
        );
      case 'done': {
        const hostLoginUrl = ts.publicUrl ? externalHostLoginUrl(ts.publicUrl) : null;
        return (
          <>
            {ts.publicUrl && hostLoginUrl ? (
              <>
                <div className="setup-url-row">
                  <span className="setup-url-label">對外主機網址</span>
                  <code className="setup-url">{ts.publicUrl}</code>
                </div>
                <p className="setup-guide-warn">
                  這是你主機的網址，<strong>不要直接分享</strong>。要給車友與親友的是每個活動裡的「邀請連結」和「觀戰連結」。
                </p>
                <div className="setup-url-row">
                  <span className="setup-url-label">主辦人登入網址</span>
                  <code className="setup-url">{hostLoginUrl}</code>
                  <Button size="sm" variant="primary" onClick={() => void copyHostLoginUrl(hostLoginUrl)}>
                    <IconCopy />
                    複製主辦人登入網址
                  </Button>
                </div>
              </>
            ) : null}
            <p>邀請連結與觀戰連結會自動換成這個網址。</p>
            <p className="setup-guide-friends">{FRIENDS_NO_TAILSCALE_NOTE}</p>
            <div className="setup-guide-actions">
              <Button size="sm" variant="ghost" busy={busy} onClick={() => void turnOff()}>
                關閉對外開放
              </Button>
            </div>
            {failure ? (
              <p className="setup-field-error" role="alert">
                {failure.message}
              </p>
            ) : null}
          </>
        );
      }
    }
  };

  const doneSummary: Record<GuideStep['id'], string> = {
    install: '已安裝',
    login: '已登入',
    funnel: '已開啟',
    done: '',
  };

  return (
    <section className="setup-guide" data-complete={guide.allDone} aria-labelledby="setup-guide-title">
      <header className="setup-guide-head">
        <h3 id="setup-guide-title">對外網址</h3>
        <p>{guide.allDone ? '對外主機網址已開啟，活動頁的邀請與觀戰連結會自動換成它。' : '照順序做完四步，外面的車友和親友就能連進來。'}</p>
        {!guide.allDone ? <p className="setup-guide-friends">{FRIENDS_NO_TAILSCALE_NOTE}</p> : null}
      </header>
      <ol className="setup-guide-steps">
        {guide.steps.map((step, i) => {
          const expanded = step.state === 'current' || (guide.allDone && step.id === 'done');
          return (
            <li key={step.id} className="setup-guide-step" data-state={step.state} data-step={step.id} aria-current={step.state === 'current' ? 'step' : undefined}>
              <span className="setup-guide-mark" aria-hidden="true">
                {step.state === 'done' ? <IconCheck /> : i + 1}
              </span>
              <div className="setup-guide-body">
                <div className="setup-guide-title-row">
                  <strong>{step.title}</strong>
                  <span className="setup-guide-state">
                    {step.state === 'done' && step.id !== 'done' ? doneSummary[step.id] : null}
                  </span>
                </div>
                {expanded ? <div className="setup-guide-content">{bodyFor(step)}</div> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
