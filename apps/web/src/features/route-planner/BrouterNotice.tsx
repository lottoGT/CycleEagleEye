import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrouterRecoveryStatus as Status } from '@cgel/shared';
import { Button, Notice, toast } from '../../ui/index.js';
import { getDesktopBridge } from '../host/desktopBridge.js';
import { copyText } from '../setup/copy.js';
import { BROUTER_DOWNLOAD_APPROX_MB } from '../setup/logic.js';
import { routesApi } from './api.js';

function CopyCommand({ command }: { command: string }) {
  const copy = async () => {
    if (await copyText(command).catch(() => false)) toast('已複製指令', 'ok');
    else toast('請選取指令後手動複製', 'error');
  };
  return (
    <div className="rp-engine-command">
      <code>{command}</code>
      <Button size="sm" onClick={copy}>複製指令</Button>
    </div>
  );
}

type Action = 'start' | 'download' | 'check';
interface NoticeProps {
  message: string;
  hasPlan: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

export function BrouterNoticeView({
  message, hasPlan, status, problem, hasBridge, onAction, onRetry, onDismiss,
}: NoticeProps & {
  status: Status | null;
  problem: string | null;
  hasBridge: boolean;
  onAction: (action: Action) => void;
}) {
  const state = status?.state;
  const percent = status?.percent ?? null;
  const missing = state === 'missing';
  const desktop = status && status.mode !== 'dev';
  const canDownload = status?.mode === 'dev' || (status?.mode === 'packaged' && hasBridge);
  const busy = state === 'starting' || state === 'downloading' || (!status && !problem);
  const title = state === 'downloading' ? '正在下載台灣路網'
    : state === 'starting' ? '正在啟動路由引擎'
    : state === 'running' ? '路由引擎已就緒'
    : '路由引擎沒有啟動';
  const progressLabel = state === 'downloading'
    ? `下載中${percent === null ? '…' : ` ${Math.floor(percent)}%`}`
    : status ? '啟動中…' : '檢查中…';
  let help = message;
  if (busy) help = status ? '準備完成後會自動重試剛才的路線。' : '正在檢查路由引擎…';
  else if (state === 'running') help = '現在可以重新規劃剛才的路線。';
  else if (state === 'java_missing') help = '找不到 Java。請在執行伺服器的 Mac 上開啟終端機，安裝 OpenJDK 21 後再按「重新檢查」。';
  else if (missing) help = canDownload
    ? `尚未下載台灣路網（約 ${BROUTER_DOWNLOAD_APPROX_MB} MB）。下載後會自動啟動引擎並重試。`
    : status?.mode === 'packaged' ? '請在 CycleEagleEye 桌面程式下載台灣路網。' : '請在專案目錄執行下方指令下載台灣路網。';
  else if (state === 'external') help = '連不上外部 BRouter，請確認路由服務與連線設定。';
  else if (state === 'failed') help = '引擎啟動失敗，請查看伺服器紀錄後再試。';
  else if (state === 'stopped' && !desktop) help = '台灣路網已就緒。啟動後會自動重試剛才的路線。';

  return (
    <Notice tone={busy || state === 'running' ? 'info' : 'error'} title={title}>
      <p>{help}</p>
      {hasPlan && <p>上一條成功的路線已保留。</p>}
      {problem && <p className="rp-error-text">{problem}</p>}
      {state === 'java_missing' && <CopyCommand command="brew install openjdk@21" />}
      {missing && status?.mode === 'desktop' && <CopyCommand command="npm run brouter:setup" />}
      <div className="rp-engine-actions" aria-live="polite">
        {busy ? (
          <Button busy size="sm">{progressLabel}</Button>
        ) : state === 'running' ? (
          <Button size="sm" variant="primary" onClick={onRetry}>重試路線</Button>
        ) : missing && canDownload ? (
          <Button size="sm" variant="primary" onClick={() => onAction('download')}>下載台灣路網</Button>
        ) : (state === 'stopped' || state === 'failed') && (!desktop || hasBridge) ? (
          <Button size="sm" variant="primary" onClick={() => onAction('start')}>啟動路由引擎</Button>
        ) : (
          <Button size="sm" onClick={() => onAction('check')}>重新檢查</Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDismiss}>知道了</Button>
      </div>
    </Notice>
  );
}

export function BrouterNotice(props: NoticeProps) {
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const current = useRef<AbortController | null>(null);
  const bridge = getDesktopBridge()?.retryBrouterDownload;
  const { onRetry } = props;

  const run = useCallback(async (action: Action, previous: Status | null) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setProblem(null);
    let retry = action !== 'check';
    try {
      let next: Status;
      if (action === 'check' || !previous) {
        setStatus(null);
        next = await routesApi.brouterStatus(signal);
      } else {
        const progress: Status = { ...previous, state: action === 'start' ? 'starting' : 'downloading' };
        setStatus(progress);
        if (previous.mode === 'dev') {
          next = await routesApi.brouterAction(action, signal);
        } else {
          const result = await bridge?.();
          if (!result?.ok) throw new Error(result?.message ?? '請從桌面程式的選單列重新啟動。');
          next = progress;
        }
      }

      // IPC 立即回覆。下載進度檔移除後，Java 可能還要幾秒才開始監聽。
      let waitingSince = Date.now();
      while (!signal.aborted) {
        const waitingForJava = retry && next.mode !== 'dev' && next.state === 'stopped';
        if (next.state !== 'starting' && next.state !== 'downloading' && !waitingForJava) break;
        retry = true;
        if (next.state === 'downloading') waitingSince = Date.now();
        if (Date.now() - waitingSince > 60_000) throw new Error('等待引擎啟動逾時，請重新檢查。');
        setStatus(waitingForJava ? { ...next, state: 'starting' } : next);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (signal.aborted) return;
        next = await routesApi.brouterStatus(signal);
      }
      if (signal.aborted) return;
      setStatus(next);
      if (retry && next.state === 'running') onRetry();
      if (retry && next.state === 'missing') setProblem('下載未完成，請檢查網路後再試。');
    } catch (err) {
      if (signal.aborted) return;
      setStatus(previous);
      setProblem(err instanceof Error ? err.message : '無法檢查路由引擎。');
    }
  }, [bridge, onRetry]);

  useEffect(() => {
    void run('check', null);
    return () => current.current?.abort();
  }, [run]);

  return (
    <BrouterNoticeView
      {...props}
      status={status}
      problem={problem}
      hasBridge={Boolean(bridge)}
      onAction={(action) => void run(action, status)}
    />
  );
}
