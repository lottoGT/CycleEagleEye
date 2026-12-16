import { useState } from 'react';
import type { Rider } from '@cgel/shared';
import { Button, confirmDialog, toast } from '../../ui/index.js';
import { errorMessage, riderApi } from './api.js';
import type { RiderDevice } from './riderDevice.js';
import { FINISH_CONFIRM_MESSAGE, stopReminder } from './view.js';

export function FinishRideBar({ eventId, riderToken, device, onFinished }: {
  eventId: string;
  riderToken: string;
  device: RiderDevice;
  onFinished: (rider: Rider) => void;
}) {
  const [busy, setBusy] = useState(false);
  const reminder = stopReminder(device);
  async function finish() {
    const ok = await confirmDialog({
      title: '完成約騎？',
      message: reminder
        ? `完成後伺服器會停止接收位置，保留紀錄。活動結束前仍可繼續騎。${reminder}。`
        : FINISH_CONFIRM_MESSAGE,
      confirmLabel: '完成約騎',
    });
    if (!ok) return;
    setBusy(true);
    try {
      onFinished(await riderApi.finish(eventId, riderToken));
      toast(`已完成約騎，${reminder || '已停止回報位置'}`, 'ok');
    } catch (err) {
      toast(`完成約騎失敗：${errorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rd-finish-bar">
      <Button variant="primary" className="rd-finish-btn" busy={busy} onClick={() => void finish()}>
        完成約騎
      </Button>
      <span className="rd-finish-hint">{reminder ? `完成後${reminder}` : '騎完按這裡，保留約騎紀錄'}</span>
    </div>
  );
}
