import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EXTERNAL_LINK_TTL_AFTER_END_MS, MAX_SUPPORT_VEHICLES, type SupportInvite } from '@cgel/shared';
import { Button, confirmDialog, Notice, Panel, Spinner, toast } from '../../ui/index.js';
import { errorMessage, hostApi, type HostEventLinks } from './api.js';
import { setupApi } from '../setup/api.js';
import { linkReachability, shareOrigin, shareUrls } from './links.js';
import { QrCode } from './QrCode.js';
import { redirectIfUnauthorized } from './session.js';
import { formatMonthDay } from './time.js';

async function copyText(text: string, fallbackInput: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // http 的區網網址沒有 Clipboard API，退回選取＋execCommand
    if (!fallbackInput) return false;
    fallbackInput.select();
    return document.execCommand('copy');
  }
}

function LinkRow({ title, hint, url }: { title: string; hint: ReactNode; url: string }) {
  const [showQr, setShowQr] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const copy = async () => {
    if (await copyText(url, inputRef.current)) toast(`已複製${title}`, 'ok');
    else toast('無法自動複製，請長按連結手動複製', 'error');
  };
  return (
    <div className="host-link">
      <div className="host-link-head">
        <strong style={{ overflowWrap: 'anywhere' }}>{title}</strong>
        <span className="host-muted">{hint}</span>
      </div>
      <div className="host-link-row">
        <input
          ref={inputRef}
          className="ui-input host-link-input"
          readOnly
          value={url}
          aria-label={title}
          onFocus={(e) => e.target.select()}
        />
        <span className="host-inline-actions">
          <Button size="sm" variant="primary" onClick={() => void copy()}>
            複製
          </Button>
          <Button size="sm" aria-expanded={showQr} onClick={() => setShowQr((v) => !v)}>
            {showQr ? '收起 QR' : 'QR code'}
          </Button>
          <a href={url} target="_blank" rel="noopener" className="ui-btn ui-btn-sm" aria-label={`開啟${title}`}>
            開啟
          </a>
        </span>
      </div>
      {showQr ? (
        <div className="host-qr-wrap">
          <QrCode value={url} label={`${title} QR code`} />
        </div>
      ) : null}
    </div>
  );
}

export function ShareLinks({
  eventId,
  endsAt,
  initialLinks,
  initialSupportVehicles,
  originOverride,
}: {
  eventId: string;
  endsAt: number;
  initialLinks?: HostEventLinks;
  initialSupportVehicles?: SupportInvite[];
  originOverride?: string;
}) {
  const [links, setLinks] = useState<HostEventLinks | null>(initialLinks ?? null);
  const [error, setError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [reopening, setReopening] = useState(false);
  // 本機開啟（例如桌面程式視窗）時，向本機系統狀態查 Tailscale Funnel 的對外網址；不是本機或查不到就不用
  const [publicUrl, setPublicUrl] = useState<string | null>(null);

  useEffect(() => {
    if (originOverride) return;
    if (linkReachability(window.location.origin) === 'ok') return;
    let alive = true;
    setupApi
      .status()
      .then((s) => alive && setPublicUrl(s.tailscale.funnelOn ? s.tailscale.publicUrl : null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [originOverride]);

  useEffect(() => {
    if (initialLinks) return;
    hostApi
      .links(eventId)
      .then(setLinks)
      .catch((err) => {
        if (!redirectIfUnauthorized(err)) setError(errorMessage(err));
      });
  }, [eventId, initialLinks]);

  const regenerate = async () => {
    const ok = await confirmDialog({
      title: '重新產生連結？',
      message:
        '舊的車手邀請連結與觀戰連結會立刻失效，正在觀戰的人會被中斷，需要改用新連結。已加入的車手和補給車邀請不受影響。',
      confirmLabel: '重新產生',
      danger: true,
    });
    if (!ok) return;
    setRegenerating(true);
    try {
      setLinks(await hostApi.regenerateLinks(eventId));
      toast('已產生新連結，舊連結已失效', 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`重新產生失敗：${errorMessage(err)}`, 'error');
    } finally {
      setRegenerating(false);
    }
  };

  const reopen = async () => {
    setReopening(true);
    try {
      const res = await hostApi.reopenLinks(eventId);
      setLinks((prev) => (prev ? { ...prev, externalLinksExpireAt: res.externalLinksExpireAt } : prev));
      toast(`已重新開放對外連結至 ${formatMonthDay(res.externalLinksExpireAt)}`, 'ok');
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(`重新開放失敗：${errorMessage(err)}`, 'error');
    } finally {
      setReopening(false);
    }
  };

  const currentOrigin = originOverride ?? window.location.origin;
  const origin = shareOrigin(currentOrigin, publicUrl);
  const usingPublicUrl = origin !== currentOrigin;
  const reach = linkReachability(origin);
  const urls = links ? shareUrls(origin, links) : null;
  const expireAt = links?.externalLinksExpireAt ?? endsAt + EXTERNAL_LINK_TTL_AFTER_END_MS;
  const expired = Date.now() >= expireAt;

  return (
    <Panel
      title="分享連結"
      actions={
        <Button size="sm" variant="ghost" busy={regenerating} disabled={!links} onClick={() => void regenerate()}>
          重新產生
        </Button>
      }
    >
      {usingPublicUrl ? (
        <p className="host-hint">已自動換成 Tailscale 對外網址，可以直接複製傳給車友與親友。</p>
      ) : null}
      {reach !== 'ok' ? (
        <Notice title={reach === 'local' ? '外面的人連不到這個網址' : '這個網址不是 https'}>
          <p>
            {reach === 'local'
              ? `目前用 ${origin} 開啟，連結只有這台電腦或同一個網路連得到。`
              : `目前用 ${origin} 開啟，手機瀏覽器在非 https 網址上不會提供定位。`}
            要分享給車友與親友，請改用 Tailscale Funnel 的 https 網址（例如 <code>https://your-mac.example.ts.net</code>
            ）開啟這個後台，再複製連結。
          </p>
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="error">
          <p>無法載入連結：{error}</p>
        </Notice>
      ) : !urls ? (
        <Spinner label="載入中" />
      ) : (
        <div className="host-links">
          <div className="host-link-expiry" data-expired={expired ? 'true' : 'false'}>
            <span>
              {expired
                ? `對外連結已於 ${formatMonthDay(expireAt)} 失效（主辦人不受影響）`
                : `對外連結到 ${formatMonthDay(expireAt)} 失效`}
            </span>
            <Button
              size="sm"
              variant={expired ? 'primary' : 'default'}
              busy={reopening}
              onClick={() => void reopen()}
            >
              重新開放 7 天
            </Button>
          </div>
          <p className="host-share-reminder">
            <strong>把這兩個連結分享出去，不要分享主機網址。</strong>
          </p>
          <LinkRow title="車手邀請連結" hint="車友用這個連結加入活動並回報位置" url={urls.rider} />
          <LinkRow title="觀戰連結" hint="親友用這個連結看即時戰況" url={urls.spectator} />
          <SupportLinks key={eventId} eventId={eventId} origin={origin} initialVehicles={initialSupportVehicles} />
        </div>
      )}
    </Panel>
  );
}

function SupportLinks({
  eventId,
  origin,
  initialVehicles,
}: {
  eventId: string;
  origin: string;
  initialVehicles?: SupportInvite[];
}) {
  const [vehicles, setVehicles] = useState<SupportInvite[]>(initialVehicles ?? []);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const full = vehicles.length >= MAX_SUPPORT_VEHICLES;
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (busy) return;
    let alive = true;
    let timer: number;
    async function refresh() {
      try {
        const list = await hostApi.supportLinks(eventId);
        if (alive) {
          setVehicles(list);
          setFailed(false);
        }
      } catch (err) {
        if (alive && !redirectIfUnauthorized(err)) setFailed(true);
      } finally {
        if (alive) timer = window.setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [eventId, busy]);

  function reset() {
    setEditing(null);
    setName('');
  }

  async function save(remove?: SupportInvite) {
    if (remove && !await confirmDialog({
      title: `刪除「${remove.name}」？`,
      message: '邀請連結會立刻失效，補給車也會下線。',
      confirmLabel: '刪除', danger: true,
    })) return;
    setBusy(true);
    try {
      if (remove) await hostApi.deleteSupport(eventId, remove.id);
      else if (editing) await hostApi.renameSupport(eventId, editing, { name: name.trim() });
      else await hostApi.addSupport(eventId, { name: name.trim() });
      if (!remove || editing === remove.id) reset();
    } catch (err) {
      if (!redirectIfUnauthorized(err)) toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="host-links" aria-label="補給車" style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
      <div>
        <div className="host-link-head">
          <strong>補給車</strong>
          <span className="host-muted">{vehicles.length} / {MAX_SUPPORT_VEHICLES} 台 · 每台車使用自己的邀請連結</span>
        </div>
        <form className="host-link-row" onSubmit={e => { e.preventDefault(); void save(); }}>
          <input ref={input} className="ui-input" style={{ flex: 1, minWidth: 0 }} aria-label="補給車名稱"
            placeholder="補給車名稱，例如補給車 A" maxLength={32} value={name}
            disabled={busy || (full && !editing)} onChange={e => setName(e.target.value)} />
          <div className="host-inline-actions">
            <Button type="submit" size="sm" variant="primary" busy={busy} disabled={!name.trim() || (full && !editing)}>
              {editing ? '儲存名稱' : full ? '已達上限' : '新增補給車'}
            </Button>
            {editing && <Button size="sm" onClick={reset} disabled={busy}>取消</Button>}
          </div>
        </form>
      </div>
      {failed && <Notice tone="error">無法更新補給車狀態，稍後自動重試。</Notice>}
      {vehicles.map(v => (
        <div key={v.id}>
          <LinkRow title={v.name} url={`${origin}/support#${v.inviteToken}`} hint={<>
            <strong style={{ color: v.sharing ? 'var(--ok)' : 'var(--muted)' }}>{v.sharing ? '● 分享中' : '下線'}</strong>
            {' · '}{v.lastReportAt === null ? '尚未回報' :
              `最後回報 ${new Date(v.lastReportAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })}`}
          </>} />
          <div className="host-inline-actions" style={{ marginTop: 6 }}>
            <Button size="sm" disabled={busy} onClick={() => {
              setEditing(v.id);
              setName(v.name);
              requestAnimationFrame(() => input.current?.select());
            }}>改名</Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void save(v)}>刪除</Button>
          </div>
        </div>
      ))}
    </section>
  );
}
