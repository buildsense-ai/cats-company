import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ChatMessage from './chat-message';

describe('ChatMessage Artifact V2 link detection', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const baseMessage = {
    id: 101,
    from_uid: 9,
    type: 'text',
    content: 'Check out your app at https://my-todo.app.catsco.fun/tasks?tab=today and ignore https://evil.example/x and https://a.b.app.catsco.fun/bad',
    created_at: '2026-06-01T12:00:00Z',
  };

  it('hides Open in Sidebar when artifactV2Enabled is false and shows it after prop toggle (React.memo)', async () => {
    const onOpenArtifactV2 = vi.fn();
    await act(async () => {
      root.render(
        <ChatMessage
          message={baseMessage}
          isSelf={false}
          isGroup={false}
          senderName="XiaoBa"
          senderIsBot
          artifactV2Enabled={false}
          artifactV2AppDomain="app.catsco.fun"
          artifactV2Apps={[{ id: 'art_123', slug: 'my-todo', title: 'My Todo App', url: 'https://my-todo.app.catsco.fun' }]}
          onOpenArtifactV2={onOpenArtifactV2}
        />,
      );
    });

    expect(container.textContent).not.toContain('Open in Sidebar');

    // Re-render with the exact same message reference while toggling artifactV2Enabled -> true.
    await act(async () => {
      root.render(
        <ChatMessage
          message={baseMessage}
          isSelf={false}
          isGroup={false}
          senderName="XiaoBa"
          senderIsBot
          artifactV2Enabled
          artifactV2AppDomain="app.catsco.fun"
          artifactV2Apps={[{ id: 'art_123', slug: 'my-todo', title: 'My Todo App', url: 'https://my-todo.app.catsco.fun' }]}
          onOpenArtifactV2={onOpenArtifactV2}
        />,
      );
    });

    const buttons = [...container.querySelectorAll('button')].filter((btn) => btn.textContent.includes('Open in Sidebar'));
    expect(buttons).toHaveLength(1);
    expect(container.textContent).toContain('My Todo App');

    await act(async () => {
      buttons[0].click();
    });

    expect(onOpenArtifactV2).toHaveBeenCalledTimes(1);
    expect(onOpenArtifactV2).toHaveBeenCalledWith(expect.objectContaining({
      id: 'art_123',
      slug: 'my-todo',
      title: 'My Todo App',
      url: 'https://my-todo.app.catsco.fun/tasks?tab=today',
    }));
  });

  it('respects custom artifactV2AppDomain and deduplicates repeated links', async () => {
    const onOpenArtifactV2 = vi.fn();
    const customMsg = {
      id: 102,
      from_uid: 9,
      type: 'text',
      content: 'Open https://board.app.staging.catsco.fun/ or again https://board.app.staging.catsco.fun/ (not https://board.app.catsco.fun/)',
      created_at: '2026-06-01T12:01:00Z',
    };

    await act(async () => {
      root.render(
        <ChatMessage
          message={customMsg}
          isSelf={false}
          isGroup={false}
          senderName="XiaoBa"
          senderIsBot
          artifactV2Enabled
          artifactV2AppDomain="app.staging.catsco.fun"
          artifactV2Apps={[]}
          onOpenArtifactV2={onOpenArtifactV2}
        />,
      );
    });

    const buttons = [...container.querySelectorAll('button')].filter((btn) => btn.textContent.includes('Open in Sidebar'));
    expect(buttons).toHaveLength(1);

    await act(async () => {
      buttons[0].click();
    });
    expect(onOpenArtifactV2).toHaveBeenCalledWith(expect.objectContaining({
      id: 'board',
      slug: 'board',
      title: 'board',
      url: 'https://board.app.staging.catsco.fun/',
    }));
  });
});
