/**
 * 共用對話輸入欄元件（觀戰室用，T-24-10 車手頁與主辦人後台也可重用）：
 * - 輸入框、送出鍵（↵）、彈幕開關（Ø，選填）、字數計數（CHAT_MAX_CHARS）
 * - requireNickname（觀戰者）：首次送出前要求填暱稱（CHAT_NICKNAME_MAX_CHARS），存 localStorage；之後可點暱稱修改
 * - clientId：首次用 crypto.randomUUID() 產生並存 localStorage
 * - 錯誤處理：429 頻率提示、403 禁言並停用、409 關閉並停用、網路錯誤保留輸入內容
 * - 手機橫放鍵盤模式：輸入框對焦時通知父層收起名次與 CCTV，送出或取消後恢復
 */
import { useCallback, useEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';
import {
  CHAT_MAX_CHARS,
  CHAT_NICKNAME_MAX_CHARS,
  type ChatMessage,
  type SendChatRequest,
} from '@cgel/shared';
import { classifyChatSendError, type ChatDisableReason } from './logic.js';
import { getOrCreateClientId, loadChatNickname, saveChatNickname } from './storage.js';
import './chat.css';

export interface HostSenderControl {
  /** 目前是否以主辦人身分發言 */
  activeAsHost: boolean;
  /** 是否允許切換回觀眾身分（觀眾連結已登入主辦人為 true；主辦人觀戰室為 false） */
  canSwitchToSpectator: boolean;
  onChangeAsHost?: (asHost: boolean) => void;
}

export interface ChatComposerProps {
  onSend: (payload: SendChatRequest) => Promise<ChatMessage>;
  /** 觀戰者為 true（需要自填暱稱與 clientId）；車手與主辦人可傳 false */
  requireNickname?: boolean;
  /** 選填：已登入主辦人時的身分標示或「主辦人／觀眾」切換 */
  hostSender?: HostSenderControl;
  /** 彈幕開關狀態（傳入時顯示 Ø 按鈕） */
  danmakuEnabled?: boolean;
  onToggleDanmaku?: () => void;
  /** 活動已明顯超出聊天開放時段時由外部告知 */
  windowClosed?: boolean;
  /** 外部暫時鎖定打字（例如車手騎乘中禁止打字），非空字串時停用輸入並顯示該說明，保留已輸入草稿 */
  lockedMessage?: string | null;
  /** 手機直式 1/4 緊湊單行樣式（將暱稱按鈕縮為圖示並縮小輸入列高度） */
  compact?: boolean;
  /** 手機橫放緊湊模式：聚焦輸入框時回呼父層收起名次與 CCTV */
  compactLandscape?: boolean;
  keyboardOpen?: boolean;
  onKeyboardModeChange?: (open: boolean) => void;
  placeholder?: string;
}

export function ChatComposer({
  onSend,
  requireNickname = true,
  hostSender,
  danmakuEnabled,
  onToggleDanmaku,
  windowClosed = false,
  lockedMessage = null,
  compact = false,
  compactLandscape = false,
  keyboardOpen = false,
  onKeyboardModeChange,
  placeholder,
}: ChatComposerProps) {
  const activeAsHost = Boolean(hostSender?.activeAsHost);
  const effectiveRequireNickname = requireNickname && !activeAsHost;
  const resolvedPlaceholder =
    placeholder ?? (activeAsHost ? '以主辦人身分發言…' : '說點什麼為車手加油…');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [disableReason, setDisableReason] = useState<ChatDisableReason | null>(null);

  const [nickname, setNickname] = useState(() =>
    requireNickname || hostSender?.canSwitchToSpectator ? loadChatNickname() : '',
  );
  const [nickModalOpen, setNickModalOpen] = useState(false);
  const [nickDraft, setNickDraft] = useState('');
  const [nickError, setNickError] = useState<string | null>(null);
  /** 第一次發言尚未設暱稱時暫存要送出的內容，填完暱稱後自動送出 */
  const [pendingText, setPendingText] = useState<string | null>(null);

  const clientIdRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nickInputRef = useRef<HTMLInputElement>(null);

  const effectiveDisable: ChatDisableReason | null = disableReason ?? (windowClosed ? 'closed' : null);
  const externalLocked = effectiveDisable === null && Boolean(lockedMessage);
  const disabled = effectiveDisable !== null || externalLocked;

  // 離開緊湊橫式時自動退出鍵盤模式
  useEffect(() => {
    if (!compactLandscape && keyboardOpen) {
      onKeyboardModeChange?.(false);
    }
  }, [compactLandscape, keyboardOpen, onKeyboardModeChange]);

  // 429 這類短暫錯誤 4 秒後自動清除（禁言／關閉則持續顯示）
  useEffect(() => {
    if (!errorMsg || effectiveDisable) return;
    const id = window.setTimeout(() => setErrorMsg(null), 4000);
    return () => window.clearTimeout(id);
  }, [errorMsg, effectiveDisable]);

  // 開啟暱稱輸入列時自動聚焦
  useEffect(() => {
    if (nickModalOpen) {
      nickInputRef.current?.focus();
    }
  }, [nickModalOpen]);

  const exitKeyboardMode = useCallback(() => {
    inputRef.current?.blur();
    nickInputRef.current?.blur();
    onKeyboardModeChange?.(false);
  }, [onKeyboardModeChange]);

  const ensureClientId = useCallback(() => {
    if (!clientIdRef.current) {
      clientIdRef.current = getOrCreateClientId();
    }
    return clientIdRef.current;
  }, []);

  const executeSend = useCallback(
    async (rawText: string, senderNickname: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || sending || disabled) return;
      setSending(true);
      setErrorMsg(null);
      try {
        const payload: SendChatRequest = effectiveRequireNickname
          ? { text: trimmed, nickname: senderNickname, clientId: ensureClientId() }
          : { text: trimmed };
        await onSend(payload);
        setDraft('');
        setPendingText(null);
        if (compactLandscape) {
          exitKeyboardMode();
        }
      } catch (err: unknown) {
        const info = classifyChatSendError(err);
        setErrorMsg(info.message);
        if (info.disableReason) {
          setDisableReason(info.disableReason);
        }
        // info.keepDraft 為 true 時保留 draft，不清空使用者打好的字
      } finally {
        setSending(false);
      }
    },
    [sending, disabled, effectiveRequireNickname, ensureClientId, onSend, compactLandscape, exitKeyboardMode],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled || sending) return;
    const trimmed = draft.trim();
    if (!trimmed) return;

    if (effectiveRequireNickname && !nickname) {
      setPendingText(trimmed);
      setNickDraft('');
      setNickError(null);
      setNickModalOpen(true);
      return;
    }

    void executeSend(trimmed, nickname);
  };

  const handleOpenNickEdit = () => {
    if (disabled) return;
    setPendingText(null);
    setNickDraft(nickname);
    setNickError(null);
    setNickModalOpen(true);
  };

  const handleNickSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = nickDraft.trim();
    if (!cleaned) {
      setNickError('請輸入暱稱');
      return;
    }
    const saved = saveChatNickname(cleaned);
    setNickname(saved);
    setNickModalOpen(false);
    setNickError(null);

    if (pendingText) {
      const toSend = pendingText;
      setPendingText(null);
      void executeSend(toSend, saved);
    } else {
      inputRef.current?.focus();
    }
  };

  const handleNickCancel = () => {
    setNickModalOpen(false);
    setNickError(null);
    setPendingText(null);
    if (compactLandscape) {
      exitKeyboardMode();
    }
  };

  const handleFocusIn = () => {
    if (compactLandscape && !disabled) {
      onKeyboardModeChange?.(true);
    }
  };

  const handleBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!compactLandscape) return;
    const next = e.relatedTarget as Node | null;
    if (next && rootRef.current?.contains(next)) return;
    if (!nickModalOpen) {
      onKeyboardModeChange?.(false);
    }
  };

  const bannerMessage =
    effectiveDisable === 'muted'
      ? '你已被主辦人禁言'
      : effectiveDisable === 'closed'
        ? '聊天室已關閉'
        : externalLocked
          ? lockedMessage
          : errorMsg;

  const inputPlaceholder =
    effectiveDisable === 'muted'
      ? '你已被主辦人禁言'
      : effectiveDisable === 'closed'
        ? '聊天室已關閉'
        : externalLocked
          ? (lockedMessage ?? resolvedPlaceholder)
          : resolvedPlaceholder;

  const nearLimit = draft.length >= CHAT_MAX_CHARS - 10;

  return (
    <div
      ref={rootRef}
      className={compact ? 'ch-composer-wrap ch-composer-compact' : 'ch-composer-wrap'}
      data-disabled={disabled ? 'true' : undefined}
      data-host-mode={activeAsHost ? 'true' : undefined}
      onFocus={handleFocusIn}
      onBlur={handleBlur}
    >
      {bannerMessage ? (
        <div
          className="ch-composer-banner"
          data-tone={effectiveDisable ? 'locked' : 'warn'}
          role="alert"
        >
          {bannerMessage}
        </div>
      ) : null}

      {nickModalOpen ? (
        <form className="ch-nick-bar" onSubmit={handleNickSubmit} aria-label="設定聊天暱稱">
          <span className="ch-nick-label">
            {pendingText ? '第一次發言，先填個暱稱：' : '修改暱稱：'}
          </span>
          <input
            ref={nickInputRef}
            type="text"
            className="ch-nick-input"
            value={nickDraft}
            maxLength={CHAT_NICKNAME_MAX_CHARS}
            placeholder={`輸入暱稱（最多 ${CHAT_NICKNAME_MAX_CHARS} 字）`}
            aria-label="暱稱"
            onChange={(e) => {
              setNickDraft(e.target.value);
              if (nickError) setNickError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                handleNickCancel();
              }
            }}
          />
          <span className="ch-counter">
            {nickDraft.length}/{CHAT_NICKNAME_MAX_CHARS}
          </span>
          {nickError ? <span className="ch-nick-err">{nickError}</span> : null}
          <button type="submit" className="ch-nick-confirm" disabled={!nickDraft.trim()}>
            {pendingText ? '確定並送出' : '確定'}
          </button>
          <button type="button" className="ch-nick-cancel" onClick={handleNickCancel}>
            取消
          </button>
        </form>
      ) : null}

      <form className="ch-composer" onSubmit={handleSubmit} aria-label="聊天輸入欄">
        {hostSender && !hostSender.canSwitchToSpectator ? (
          <span className="ch-host-identity" role="status" aria-label="以主辦人身分發言">
            <span className="ch-badge-host">主辦</span>
            <span className="ch-host-identity-txt">以主辦人身分發言</span>
          </span>
        ) : null}

        {hostSender && hostSender.canSwitchToSpectator ? (
          <div className="ch-role-switch" role="group" aria-label="發言身分切換">
            <button
              type="button"
              className="ch-role-btn"
              data-role="host"
              aria-pressed={hostSender.activeAsHost}
              disabled={disabled}
              onClick={() => {
                setNickModalOpen(false);
                hostSender.onChangeAsHost?.(true);
              }}
              title="以主辦人身分發言（所有端顯示為主辦人橘色）"
            >
              <span className="ch-badge-host">主辦</span>
              <span>主辦人</span>
            </button>
            <button
              type="button"
              className="ch-role-btn"
              data-role="spectator"
              aria-pressed={!hostSender.activeAsHost}
              disabled={disabled}
              onClick={() => hostSender.onChangeAsHost?.(false)}
              title="以觀眾身分發言"
            >
              觀眾
            </button>
          </div>
        ) : null}

        {effectiveRequireNickname ? (
          <button
            type="button"
            className="ch-nick-pill"
            disabled={disabled}
            onClick={handleOpenNickEdit}
            aria-label={nickname ? `目前暱稱「${nickname}」，點擊修改` : '設定聊天暱稱'}
            title={nickname ? `目前暱稱「${nickname}」，點擊修改` : '設定聊天暱稱'}
          >
            <span className="ch-nick-pill-name">{nickname || '設暱稱'}</span>
            <span className="ch-nick-pill-edit" aria-hidden="true">
              ✎
            </span>
          </button>
        ) : null}

        <div className="ch-input-box">
          <input
            ref={inputRef}
            type="text"
            className="ch-input"
            value={draft}
            maxLength={CHAT_MAX_CHARS}
            disabled={disabled}
            placeholder={inputPlaceholder}
            aria-label="聊天訊息"
            enterKeyHint="send"
            onChange={(e) => {
              setDraft(e.target.value);
              if (errorMsg && !effectiveDisable) setErrorMsg(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && compactLandscape && keyboardOpen) {
                e.preventDefault();
                exitKeyboardMode();
              }
            }}
          />
          <span className="ch-counter" data-near={nearLimit ? 'true' : undefined}>
            {draft.length}/{CHAT_MAX_CHARS}
          </span>
        </div>

        {typeof danmakuEnabled === 'boolean' && onToggleDanmaku ? (
          <button
            type="button"
            className="ch-danmaku-toggle"
            aria-pressed={danmakuEnabled}
            data-enabled={danmakuEnabled ? 'true' : 'false'}
            aria-label={danmakuEnabled ? '關閉彈幕' : '開啟彈幕'}
            title={danmakuEnabled ? '彈幕已開啟（點此關閉）' : '彈幕已關閉（點此開啟）'}
            onPointerDown={(e) => e.preventDefault()}
            onClick={onToggleDanmaku}
          >
            Ø
          </button>
        ) : null}

        <button
          type="submit"
          className="ch-send-btn"
          disabled={disabled || sending || !draft.trim()}
          aria-label="送出訊息"
          title="送出（Enter）"
          onPointerDown={(e) => e.preventDefault()}
        >
          ↵
        </button>

        {compactLandscape && keyboardOpen ? (
          <button
            type="button"
            className="ch-kb-cancel"
            onPointerDown={(e) => e.preventDefault()}
            onClick={exitKeyboardMode}
          >
            取消
          </button>
        ) : null}
      </form>
    </div>
  );
}
