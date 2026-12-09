import { describe, expect, it } from 'vitest';
import { conversationChatWindow, SIDEBAR_CHAT_RENDER_STEP } from './sidebar-chat-window';

const chatsOf = (count) => Array.from({ length: count }, (_, index) => ({ id: `p2p_${index}`, name: `任务 ${index}` }));

describe('sidebar conversation window', () => {
  it('renders every task while the account stays under the limit', () => {
    const chats = chatsOf(120);
    const result = conversationChatWindow(chats, 200, null);

    expect(result.visible).toHaveLength(120);
    expect(result.hiddenCount).toBe(0);
    expect(result.visible).toBe(chats);
  });

  it('renders only the first window for a long list', () => {
    const chats = chatsOf(500);
    const result = conversationChatWindow(chats, 200, null);

    expect(result.visible).toHaveLength(200);
    expect(result.visible[0].id).toBe('p2p_0');
    expect(result.hiddenCount).toBe(300);
  });

  it('keeps the conversation on screen when it sorts below the window', () => {
    const chats = chatsOf(500);
    const result = conversationChatWindow(chats, 200, 'p2p_420');

    expect(result.visible).toHaveLength(201);
    expect(result.visible[result.visible.length - 1].id).toBe('p2p_420');
    expect(result.hiddenCount).toBe(300);
  });

  it('does not duplicate the conversation when it is already inside the window', () => {
    const chats = chatsOf(500);
    const result = conversationChatWindow(chats, 200, 'p2p_7');

    expect(result.visible).toHaveLength(200);
    expect(result.visible.filter((chat) => chat.id === 'p2p_7')).toHaveLength(1);
  });

  it('reveals a larger window once the limit grows', () => {
    const chats = chatsOf(500);
    const result = conversationChatWindow(chats, 200 + SIDEBAR_CHAT_RENDER_STEP, null);

    expect(result.visible).toHaveLength(400);
    expect(result.hiddenCount).toBe(100);
  });

  it('tolerates a missing list', () => {
    expect(conversationChatWindow(undefined, 200, null)).toEqual({ visible: [], hiddenCount: 0 });
  });
});
