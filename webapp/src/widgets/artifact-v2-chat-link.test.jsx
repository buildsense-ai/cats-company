import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ChatMessage from './chat-message';
import { findArtifactV2AuthLinksInText } from '../utils/artifact-v2';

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

  it('hides 在侧栏打开 when artifactV2 is disabled and shows it after prop toggle (React.memo)', async () => {
    const onOpenArtifactV2 = vi.fn();
    await act(async () => {
      root.render(
        <ChatMessage
          message={baseMessage}
          isSelf={false}
          isGroup={false}
          senderName="XiaoBa"
          senderIsBot
          artifactV2={null}
        />,
      );
    });

    expect(container.textContent).not.toContain('在侧栏打开');

    // Re-render with the exact same message reference while toggling artifactV2 -> enabled object.
    await act(async () => {
      root.render(
        <ChatMessage
          message={baseMessage}
          isSelf={false}
          isGroup={false}
          senderName="XiaoBa"
          senderIsBot
          artifactV2={{
            enabled: true,
            appDomain: 'app.catsco.fun',
            apps: [{ id: 'art_123', slug: 'my-todo', title: 'My Todo App', url: 'https://my-todo.app.catsco.fun' }],
            onOpen: onOpenArtifactV2,
          }}
        />,
      );
    });

    const buttons = [...container.querySelectorAll('button')].filter((btn) => btn.textContent.includes('在侧栏打开'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('title')).toBe('在侧栏打开');
    expect(buttons[0].getAttribute('aria-label')).toBe('在侧栏打开 My Todo App');
    expect(container.querySelector('.v3-artifact-card.v3-artifact-v2-card')).toBeTruthy();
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

  it('respects custom artifactV2.appDomain and deduplicates repeated links', async () => {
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
          artifactV2={{
            enabled: true,
            appDomain: 'app.staging.catsco.fun',
            apps: [],
            onOpen: onOpenArtifactV2,
          }}
        />,
      );
    });

    const buttons = [...container.querySelectorAll('button')].filter((btn) => btn.textContent.includes('在侧栏打开'));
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

  it('extracts *.app.catsco.fun URLs wrapped in Markdown bold, italic, links, and parens with non-standard ports', async () => {
    const onOpenArtifactV2 = vi.fn();
    const markdownMsg = {
      id: 103,
      from_uid: 9,
      type: 'text',
      content: [
        '1. 粗体：**https://bold-app.app.catsco.fun:18443**，请查收',
        '2. 斜体：_https://italic-app.app.catsco.fun:18443/my_tasks_',
        '3. 链接：打开[看板应用](https://link-app.app.catsco.fun:18443/board?tab=all_items)即可使用',
        '4. 括号：(https://paren-app.app.catsco.fun:18443/wiki/Item_(1)) 和（https://cn-paren.app.catsco.fun:18443）',
      ].join('\n'),
      created_at: '2026-06-01T12:02:00Z',
    };

    await act(async () => {
      root.render(
        <ChatMessage
          message={markdownMsg}
          isSelf={false}
          isGroup={false}
          senderName="XiaoBa"
          senderIsBot
          artifactV2={{
            enabled: true,
            appDomain: 'app.catsco.fun',
            apps: [
              { id: 'art_bold', slug: 'bold-app', title: 'Bold App' },
              { id: 'art_italic', slug: 'italic-app', title: 'Italic App' },
              { id: 'art_link', slug: 'link-app', title: 'Link App' },
            ],
            onOpen: onOpenArtifactV2,
          }}
        />,
      );
    });

    const cards = [...container.querySelectorAll('.v3-artifact-card.v3-artifact-v2-card')];
    expect(cards).toHaveLength(5);

    const openButtons = [...container.querySelectorAll('button.v3-artifact-action')].filter(
      (btn) => btn.textContent.trim() === '在侧栏打开',
    );
    expect(openButtons).toHaveLength(5);

    for (const btn of openButtons) {
      await act(async () => {
        btn.click();
      });
    }

    expect(onOpenArtifactV2.mock.calls.map(([arg]) => arg.url)).toEqual([
      'https://bold-app.app.catsco.fun:18443/',
      'https://italic-app.app.catsco.fun:18443/my_tasks',
      'https://link-app.app.catsco.fun:18443/board?tab=all_items',
      'https://paren-app.app.catsco.fun:18443/wiki/Item_(1)',
      'https://cn-paren.app.catsco.fun:18443/',
    ]);
  });

  it('renders a clear device authorization card for /cli-auth?code=... links only when artifactV2 is enabled', async () => {
    const authMsg = {
      id: 104,
      from_uid: 9,
      type: 'text',
      content: [
        '请点击链接授权设备：**https://artifacts.catsco.cc:18443/cli-auth?code=XNX2-RC8Q**',
        '备用链接：[立即批准](https://artifacts.catsco.cc:18443/cli-auth?code=XNX2-RC8Q)',
        '忽略恶意站点：https://evil.example.com/cli-auth?code=EVIL-9999',
      ].join('\n'),
      created_at: '2026-06-01T12:03:00Z',
    };

    // Disabled -> zero auth cards rendered.
    await act(async () => {
      root.render(
        <ChatMessage
          message={authMsg}
          isSelf={false}
          isGroup={false}
          senderName="Saturday"
          senderIsBot
          artifactV2={null}
        />,
      );
    });
    expect(container.querySelector('.v3-artifact-v2-auth-card')).toBeNull();
    expect(container.textContent).not.toContain('前往授权');

    // Enabled -> single deduplicated card with code, action link, and safe new-tab target.
    await act(async () => {
      root.render(
        <ChatMessage
          message={authMsg}
          isSelf={false}
          isGroup={false}
          senderName="Saturday"
          senderIsBot
          artifactV2={{
            enabled: true,
            appDomain: 'app.catsco.fun',
            apps: [],
            onOpen: vi.fn(),
          }}
        />,
      );
    });

    const authCards = [...container.querySelectorAll('.v3-artifact-v2-auth-card')];
    expect(authCards).toHaveLength(1);
    expect(authCards[0].textContent).toContain('Artifact 平台设备授权');
    expect(authCards[0].textContent).toContain('核对码 XNX2-RC8Q');

    const actionLink = authCards[0].querySelector('a.v3-artifact-action');
    expect(actionLink).toBeTruthy();
    expect(actionLink.textContent.trim()).toBe('前往授权');
    expect(actionLink.getAttribute('href')).toBe('https://artifacts.catsco.cc:18443/cli-auth?code=XNX2-RC8Q');
    expect(actionLink.getAttribute('target')).toBe('_blank');
    expect(actionLink.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('aligns artifacts.catsco.cc / .cn auth card URLs to the current browser host domain', () => {
    const cnLinks = findArtifactV2AuthLinksInText(
      '请批准：https://artifacts.catsco.cc:18443/cli-auth?code=7E74-LR7D',
      { currentHostname: 'app.catsco.cn' },
    );
    expect(cnLinks).toEqual([
      {
        code: '7E74-LR7D',
        hostname: 'artifacts.catsco.cn',
        url: 'https://artifacts.catsco.cn:18443/cli-auth?code=7E74-LR7D',
      },
    ]);

    const ccLinks = findArtifactV2AuthLinksInText(
      '请批准：[确认](https://artifacts.catsco.cn:18443/cli-auth?code=ABCD-1234)',
      { currentHostname: 'app.catsco.cc' },
    );
    expect(ccLinks).toEqual([
      {
        code: 'ABCD-1234',
        hostname: 'artifacts.catsco.cc',
        url: 'https://artifacts.catsco.cc:18443/cli-auth?code=ABCD-1234',
      },
    ]);

    // Rejects untrusted host or missing code.
    expect(findArtifactV2AuthLinksInText('https://evil.example/cli-auth?code=ABCD-1234')).toEqual([]);
    expect(findArtifactV2AuthLinksInText('https://artifacts.catsco.cc:18443/cli-auth')).toEqual([]);
  });
});
