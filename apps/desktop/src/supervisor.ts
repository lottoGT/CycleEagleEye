import { isRunning, spawnLogged, stopChild, type LoggedChild } from './childProcess.js';
import { readLastLogLines } from './logRotator.js';
import { waitForHealth } from './probe.js';
import { decideServerExitAction } from './supervisorLogic.js';

/** 一次啟動 server 要用的指令（每次啟動都重新產生：設定頁可能改了 .env 的 PORT） */
export interface LaunchSpec {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  port: number;
}

export type SupervisorState =
  | { kind: 'idle' }
  | { kind: 'starting'; port: number; message: string }
  | { kind: 'running'; port: number; pid: number }
  | { kind: 'stopping' }
  | { kind: 'error'; title: string; message: string; logTail: string };

export interface SupervisorOptions {
  resolveLaunch: () => LaunchSpec;
  logFile: string;
  onState: (state: SupervisorState) => void;
  /** server 經 IPC 送來的訊息（程式內更新用） */
  onMessage?: (message: unknown) => void;
  healthTimeoutMs?: number;
  retryDelayMs?: number;
  stopGraceMs?: number;
  now?: () => number;
}

/**
 * 監管 server 子行程：
 * - 結束碼 SETUP_RESTART_EXIT_CODE → 立刻重啟。
 * - 其他非 0 結束 → 1 分鐘內最多自動重試 3 次，超過就進入 error（顯示最後 50 行 log）。
 * - 30 秒內 /api/health 沒有回應 → 停掉它並進入 error。
 */
export class ServerSupervisor {
  private current: LoggedChild | null = null;
  private intentionalStop = false;
  private failures: number[] = [];
  private retryTimer: NodeJS.Timeout | null = null;
  private stateValue: SupervisorState = { kind: 'idle' };
  private readonly opts: Required<Omit<SupervisorOptions, 'now' | 'onMessage'>> &
    Pick<SupervisorOptions, 'onMessage'> & { now: () => number };

  constructor(options: SupervisorOptions) {
    this.opts = {
      healthTimeoutMs: 30_000,
      retryDelayMs: 1000,
      stopGraceMs: 5000,
      now: Date.now,
      ...options,
    };
  }

  get state(): SupervisorState {
    return this.stateValue;
  }

  /** 目前 server 子行程的 PID（沒有在跑為 null） */
  get pid(): number | null {
    return this.current && isRunning(this.current.child) ? (this.current.child.pid ?? null) : null;
  }

  /** 送訊息給 server；沒有在跑或通道已關就丟掉 */
  send(message: object): void {
    const child = this.current?.child;
    if (child?.connected) child.send(message, () => {});
  }

  private setState(state: SupervisorState): void {
    this.stateValue = state;
    this.opts.onState(state);
  }

  private clearRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private errorState(title: string, message: string): SupervisorState {
    return { kind: 'error', title, message, logTail: readLastLogLines(this.opts.logFile, 50) };
  }

  /** 啟動 server 並等到 /api/health 正常。已在跑就不動作。 */
  async start(): Promise<void> {
    this.clearRetry();
    if (this.current && isRunning(this.current.child)) return;

    let spec: LaunchSpec;
    try {
      spec = this.opts.resolveLaunch();
    } catch (err) {
      this.setState({ kind: 'error', title: '無法啟動伺服器', message: (err as Error).message, logTail: '' });
      return;
    }

    this.intentionalStop = false;
    this.setState({ kind: 'starting', port: spec.port, message: '正在啟動伺服器…' });
    const handle = spawnLogged(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      logFile: this.opts.logFile,
      ...(this.opts.onMessage ? { onMessage: this.opts.onMessage } : {}),
    });
    this.current = handle;
    void handle.exited.then(({ code, signal }) => this.handleExit(handle, code, signal));

    const healthy = await waitForHealth(spec.port, {
      timeoutMs: this.opts.healthTimeoutMs,
      shouldAbort: () => this.current !== handle || !isRunning(handle.child),
    });
    if (this.current !== handle || !isRunning(handle.child)) return; // 已結束，交給 handleExit
    if (healthy) {
      this.setState({ kind: 'running', port: spec.port, pid: handle.child.pid! });
      return;
    }
    this.intentionalStop = true;
    await stopChild(handle, this.opts.stopGraceMs);
    this.setState(
      this.errorState(
        '伺服器沒有回應',
        `伺服器啟動後 ${Math.round(this.opts.healthTimeoutMs / 1000)} 秒內沒有回應健康檢查，已經把它關掉。`,
      ),
    );
  }

  private handleExit(handle: LoggedChild, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.current !== handle) return;
    const action = decideServerExitAction({
      code,
      signal,
      intentionalStop: this.intentionalStop,
      now: this.opts.now(),
      recentFailures: this.failures,
    });
    this.failures = action.nextFailures;
    switch (action.type) {
      case 'ignore':
        return;
      case 'restart-immediate':
        this.setState({ kind: 'starting', port: 0, message: '設定已儲存，正在重新啟動伺服器…' });
        void this.start();
        return;
      case 'stopped':
        this.setState(this.errorState('伺服器已停止', '伺服器自己結束了（結束碼 0）。'));
        return;
      case 'auto-retry':
        this.setState({
          kind: 'starting',
          port: 0,
          message: `伺服器異常結束，自動重試第 ${action.attempt}／${action.maxRetries} 次…`,
        });
        this.retryTimer = setTimeout(() => void this.start(), this.opts.retryDelayMs);
        return;
      case 'show-error':
        this.setState(
          this.errorState('伺服器一直無法正常執行', `${action.reason}。1 分鐘內已自動重試 3 次，先停下來等你處理。`),
        );
        return;
    }
  }

  /** 停止 server（SIGTERM，5 秒後 SIGKILL）。 */
  async stop(): Promise<void> {
    this.clearRetry();
    const handle = this.current;
    if (!handle) return;
    this.intentionalStop = true;
    this.setState({ kind: 'stopping' });
    await stopChild(handle, this.opts.stopGraceMs);
    if (this.current === handle) this.current = null;
    this.setState({ kind: 'idle' });
  }

  /** 手動重新啟動（選單或錯誤頁按鈕）：清掉失敗計數。 */
  async restart(): Promise<void> {
    await this.stop();
    this.failures = [];
    await this.start();
  }
}
