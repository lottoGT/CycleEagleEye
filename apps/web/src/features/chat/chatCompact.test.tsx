import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatMessage } from '@cgel/shared';
import { ChatComposer } from './ChatComposer.js';
import { ChatMessageList } from './ChatMessageList.js';

const sampleMessages: ChatMessage[] = [
  {
    id: 'm1',
    eventId: 'evt-1',
    kind: 'spectator',
    nickname: '小騾',
    text: '測試一',
    sentAt: Date.UTC(2026, 11, 10, 0, 5),
    quickId: null,
    riderId: null,
    clientId: null,
  },
];

describe('Chat compact quarter classes', () => {
  it('exposes every sender kind and its marker in panel and overlay chat', () => {
    const vehicle: ChatMessage = { ...sampleMessages[0]!, kind: 'support', nickname: '補給車 A' };
    const messages: ChatMessage[] = [vehicle, { ...vehicle, id: '2', kind: 'host' },
      { ...vehicle, id: '3', kind: 'rider' }, { ...vehicle, id: '4', kind: 'spectator' }];
    for (const variant of ['panel', 'overlay'] as const) {
      const html = renderToStaticMarkup(<ChatMessageList messages={messages} variant={variant} />);
      for (const { kind } of messages) expect(html).toContain(`data-kind="${kind}"`);
      for (const marker of ['ch-badge-support', 'ch-badge-host', 'ch-rider-dot', 'ch-badge-spectator']) {
        expect(html).toContain(marker);
      }
      expect(html).toContain('補給車 A');
    }
  });

  it('applies ch-list-compact on ChatMessageList only when compact=true', () => {
    const normalHtml = renderToStaticMarkup(
      <ChatMessageList messages={sampleMessages} variant="panel" />,
    );
    expect(normalHtml).not.toContain('ch-list-compact');

    const compactHtml = renderToStaticMarkup(
      <ChatMessageList messages={sampleMessages} variant="panel" compact />,
    );
    expect(compactHtml).toContain('ch-list-compact');
  });

  it('applies ch-composer-compact on ChatComposer only when compact=true', () => {
    const noopSend = async () => sampleMessages[0]!;

    const normalHtml = renderToStaticMarkup(
      <ChatComposer onSend={noopSend} requireNickname danmakuEnabled onToggleDanmaku={() => {}} />,
    );
    expect(normalHtml).not.toContain('ch-composer-compact');

    const compactHtml = renderToStaticMarkup(
      <ChatComposer onSend={noopSend} requireNickname danmakuEnabled onToggleDanmaku={() => {}} compact />,
    );
    expect(compactHtml).toContain('ch-composer-compact');
    expect(compactHtml).toContain('aria-label="設定聊天暱稱"');
  });

  it('renders host identity badge on host watch page and host/spectator switcher on spectator link', () => {
    const noopSend = async () => sampleMessages[0]!;

    const hostWatchHtml = renderToStaticMarkup(
      <ChatComposer
        onSend={noopSend}
        requireNickname={false}
        hostSender={{ activeAsHost: true, canSwitchToSpectator: false }}
      />,
    );
    expect(hostWatchHtml).toContain('以主辦人身分發言');
    expect(hostWatchHtml).toContain('data-host-mode="true"');
    expect(hostWatchHtml).not.toContain('ch-nick-pill');
    expect(hostWatchHtml).not.toContain('ch-role-switch');

    const switchHostHtml = renderToStaticMarkup(
      <ChatComposer
        onSend={noopSend}
        requireNickname={false}
        hostSender={{ activeAsHost: true, canSwitchToSpectator: true, onChangeAsHost: () => {} }}
      />,
    );
    expect(switchHostHtml).toContain('ch-role-switch');
    expect(switchHostHtml).toContain('主辦人');
    expect(switchHostHtml).toContain('觀眾');
    expect(switchHostHtml).toContain('data-host-mode="true"');
    expect(switchHostHtml).not.toContain('ch-nick-pill');

    const switchSpectatorHtml = renderToStaticMarkup(
      <ChatComposer
        onSend={noopSend}
        requireNickname
        hostSender={{ activeAsHost: false, canSwitchToSpectator: true, onChangeAsHost: () => {} }}
      />,
    );
    expect(switchSpectatorHtml).toContain('ch-role-switch');
    expect(switchSpectatorHtml).toContain('ch-nick-pill');
    expect(switchSpectatorHtml).not.toContain('data-host-mode="true"');
  });
});
