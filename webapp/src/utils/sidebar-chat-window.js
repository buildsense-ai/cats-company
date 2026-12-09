// Renders the task list in windows once an account has more tasks than this.
// Accounts below the limit render everything, exactly as they always did.
export const SIDEBAR_CHAT_RENDER_LIMIT = 200;
export const SIDEBAR_CHAT_RENDER_STEP = 200;

// The task list keeps every task the account has ever run, so it only grows, and
// rendering all of it makes each sidebar update cost more the longer the account
// is used. `chats` must already be sorted; the first `limit` entries are
// rendered and the rest wait behind the reveal control.
//
// The conversation on screen is always included, even when it sorts below the
// window, so opening a task from a notification never loses its row.
export function conversationChatWindow(chats, limit, activeTopicId) {
  const all = Array.isArray(chats) ? chats : [];
  const size = Number.isFinite(limit) && limit > 0 ? limit : SIDEBAR_CHAT_RENDER_LIMIT;
  if (all.length <= size) {
    return { visible: all, hiddenCount: 0 };
  }

  const visible = all.slice(0, size);
  const activeId = String(activeTopicId ?? '').trim();
  if (activeId) {
    const activeChat = all.find((chat) => String(chat?.id ?? '').trim() === activeId);
    if (activeChat && !visible.includes(activeChat)) visible.push(activeChat);
  }

  return { visible, hiddenCount: all.length - Math.min(size, all.length) };
}
