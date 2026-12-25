import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createRotatingLogWriter, type RotatingLogWriter } from './logRotator.js';

export interface LoggedChild {
  child: ChildProcess;
  /** 子行程結束（exit 與 stdio 都關閉）後 resolve */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/**
 * 啟動子行程，把 stdout／stderr 寫進會輪替的 log 檔（超過 10 MB 改名 .1）。
 * onOutput 讓呼叫端看到即時輸出（例如建置進度畫面）。
 */
export function spawnLogged(
  command: string,
  args: readonly string[],
  options: SpawnOptions & {
    logFile: string;
    onOutput?: (text: string) => void;
    /** 給了就開 Node IPC 通道 */
    onMessage?: (message: unknown) => void;
  },
): LoggedChild {
  const { logFile, onOutput, onMessage, ...spawnOptions } = options;
  const writer: RotatingLogWriter = createRotatingLogWriter(logFile);
  const stamp = new Date().toISOString();
  writer.write(`\n[desktop ${stamp}] 啟動：${command} ${args.join(' ')}\n`);

  const child = spawn(command, args, {
    ...spawnOptions,
    stdio: onMessage ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
  });
  if (onMessage) child.on('message', onMessage);
  const forward = (chunk: Buffer) => {
    writer.write(chunk);
    onOutput?.(chunk.toString('utf8'));
  };
  child.stdout?.on('data', forward);
  child.stderr?.on('data', forward);

  // 用 exit 而不是 close 判斷結束：孫行程（例如影片工作）若還握著 stdout，close 可能永遠不來。
  // log 在 close 時關檔；exit 後 2 秒還沒 close 就直接關。
  let writerClosed = false;
  const closeWriter = () => {
    if (writerClosed) return;
    writerClosed = true;
    writer.close();
  };
  child.once('close', closeWriter);

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    let settled = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      writer.write(`[desktop ${new Date().toISOString()}] 結束：code=${code ?? 'null'} signal=${signal ?? 'null'}\n`);
      setTimeout(closeWriter, 2000).unref();
      resolve({ code, signal });
    };
    child.once('exit', finish);
    child.once('error', (err) => {
      writer.write(`[desktop] 無法啟動：${err.message}\n`);
      finish(null, null);
    });
  });

  return { child, exited };
}

export function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null && child.pid !== undefined;
}

/**
 * 只停自己啟動的那個 PID：先 SIGTERM，graceMs 後還在就 SIGKILL。回傳最後用了哪個訊號（已結束為 null）。
 */
export async function stopChild(
  handle: LoggedChild,
  graceMs = 5000,
): Promise<'SIGTERM' | 'SIGKILL' | null> {
  const { child, exited } = handle;
  if (!isRunning(child)) {
    await exited;
    return null;
  }
  child.kill('SIGTERM');
  let timer: NodeJS.Timeout | undefined;
  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), graceMs);
    }),
  ]);
  clearTimeout(timer);
  if (!timedOut) return 'SIGTERM';
  if (isRunning(child)) child.kill('SIGKILL');
  await exited;
  return 'SIGKILL';
}
