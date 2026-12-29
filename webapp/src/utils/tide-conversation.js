// A fixed presentation preference. The server decides whether the recipient
// is this person's own bot. Nothing from an unsent draft enters this payload.
export function withTideStyle(payload, enabled) {
  if (!enabled) return payload;
  const message = typeof payload === 'string' ? { content: payload } : payload;
  return { ...message, metadata: { ...message.metadata, conversation_style: 'tide-v1' } };
}

// Keep the original message, actions and accessible text together. The caller
// already handles rich text, mentions, cards and attachments.
export function shortChatParagraphs(text) {
  if (!text || text.length > 240 || !text.includes('\n')) return false;
  const parts = text.trim().split(/\r?\n(?:[\t \u3000]*\r?\n)+/);
  return parts.length >= 2 && parts.length <= 3 && parts.every(part =>
    part.length <= 110 && !/[\r\n`|<>@]|:\/\/|www\.|\b\w+\.\w{2,}\b|^\s*(?:[-*+>#]|\d+[.)、])/i.test(part));
}
