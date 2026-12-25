/**
 * 和桌面主行程的 IPC（Node child process channel）。更新的下載與安裝都在主行程做；
 * server 只轉送主辦人的指令、保存主行程回報的狀態，並回答「現在能不能安裝」。
 */
import {
  TELEMETRY_OPENS_BEFORE_START_MS,
  UpdateDesktopMessage,
  type DesktopUpdateStatus,
  type UpdateBlocker,
  type UpdateCommand,
  type UpdateServerMessage,
} from '@cgel/shared';

/** 進行中，或已到開跑前可以回報位置的時間（車手可能已經連上來），都不能重開 server */
export function blocksUpdate(e: { status: string; startsAt: number; endsAt: number }, now: number): boolean {
  if (e.status === 'live') return true;
  return e.status !== 'ended' && now >= e.startsAt - TELEMETRY_OPENS_BEFORE_START_MS && now < e.endsAt;
}

export interface UpdateChannel {
  send: (message: UpdateServerMessage) => void;
  onMessage: (listener: (message: unknown) => void) => void;
}

/** 由桌面程式啟動（有 IPC 通道）才有；npm start／npm run dev 沒有 */
export function processChannel(supervised: boolean): UpdateChannel | null {
  if (!supervised || !process.send) return null;
  return {
    send: (message) => {
      // 主行程已經不在時 send 會丟錯，忽略即可
      try {
        process.send?.(message);
      } catch {
        /* 通道已關閉 */
      }
    },
    onMessage: (listener) => {
      process.on('message', listener);
    },
  };
}

export class UpdateBridge {
  private current: DesktopUpdateStatus | null = null;

  constructor(
    private readonly channel: UpdateChannel | null,
    readonly blocker: () => UpdateBlocker | null,
  ) {
    channel?.onMessage((raw) => this.receive(raw));
    channel?.send({ type: 'cgel-update:ready' });
  }

  private receive(raw: unknown): void {
    const parsed = UpdateDesktopMessage.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === 'cgel-update:status') this.current = message.status;
    else this.channel?.send({ type: 'cgel-update:blockers', id: message.id, blocker: this.blocker() });
  }

  /** 主行程回報的狀態；null＝不支援更新（不是安裝包版桌面程式） */
  get status(): DesktopUpdateStatus | null {
    return this.current;
  }

  command(command: UpdateCommand): void {
    this.channel?.send({ type: 'cgel-update:command', command });
  }
}
