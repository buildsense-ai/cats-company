import React, { act } from 'react';
import { MessageDayProvider } from './message-time';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('marked', () => ({
  marked: {
    setOptions: vi.fn(),
    parse: (text) => {
      if (String(text).includes('javascript:')) {
        return '<p><a href="javascript:alert(1)" onclick="alert(2)">bad</a></p>';
      }
      if (String(text).includes('bg-summary-test')) {
        return [
          '<p>下面是本次数据的简版结论。</p>',
          '<table><thead><tr><th>#</th><th>文件夹</th><th>项目</th><th>页面</th></tr></thead><tbody><tr><td>1</td><td>bg-summary-test</td><td>后台子任务回流测试</td><td>index + about + notes</td></tr></tbody></table>',
          '<p>表格之外的补充说明。</p>',
        ].join('');
      }
      if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/m.test(String(text))) {
        return '<table><thead><tr><th>场景</th><th>谁来填</th></tr></thead><tbody><tr><td>情况一</td><td>HR</td></tr></tbody></table>';
      }
      if (String(text).includes('[[toc-preview-fixture]]')) {
        return [
          '<nav><a href="#章节一">章节一</a><a href="#external">外部说明</a></nav>',
          '<h2>章节一</h2>',
          '<p><a href="https://example.com/docs">外部链接</a></p>',
        ].join('');
      }
      if (String(text).includes('artifact-link-test')) {
        return '<p>已发布：<a href="https://artifacts.example.test/by-agent/440/lesson-game/latest/">artifact-link-test</a></p>';
      }
      return `<p>${text}</p>`;
    },
  },
}));

vi.mock('../api', () => ({
  getToken: () => 'test-session', getAuthRevision: () => 1, isCurrentAuthSession: () => true,
  resolveMediaURL: vi.fn((url) => url),
  getApiBaseURL: () => window.location.origin,
}));

vi.mock('./avatar', () => ({
  default: function MockAvatar() {
    return <div data-testid="avatar" />;
  },
}));

vi.mock('./mobile-pdf-preview', () => ({
  default: function MockMobilePdfPreview({ url }) {
    return <div className="v3-mobile-pdf-preview-mock" data-url={url}>PDF reader</div>;
  },
}));

vi.mock('read-excel-file/browser', () => ({
  __esModule: true,
  default: vi.fn(),
}));

import ChatMessage, { artifactSubtitle, createCloudArtifactPreviewFile, FilePreviewPanel, previewFileDescriptor } from './chat-message';
import { resolveMediaURL } from '../api';
import { applyDocumentTheme } from '../utils/theme-access';
import { markdownPreviewDocument } from './markdown-utils';
import readExcelFile from 'read-excel-file/browser';

const catscoUiSystemCss = readFileSync(
  resolve(process.cwd(), 'src/css/catsco-ui-system.css'),
  'utf8',
);

function PreviewHarness({
  message,
  knownArtifacts = [],
  isSelf = false,
  onOpenArtifactApp = undefined,
  onOpenRemoteArtifactFullscreen = vi.fn(),
  onRemoteArtifactFrameChange = vi.fn(),
}) {
  const [previewFile, setPreviewFile] = React.useState(null);
  const chatColumnRef = React.useRef(null);
  return (
    <div className={`v3-message-workspace${previewFile ? ' has-preview' : ''}`}>
      <div ref={chatColumnRef} className="v3-chat-column">
        <ChatMessage
          message={message}
          isSelf={isSelf}
          isGroup={false}
          senderName="CatsCo"
          onPreviewFile={setPreviewFile}
          activePreviewFile={previewFile}
          knownArtifacts={knownArtifacts}
          onOpenArtifactApp={onOpenArtifactApp}
        />
      </div>
      {previewFile && (
        <div className="v3-file-preview-shell">
          <FilePreviewPanel
            file={previewFile}
            onClose={() => setPreviewFile(null)}
            backgroundRef={chatColumnRef}
            onOpenRemoteArtifactFullscreen={onOpenRemoteArtifactFullscreen}
            onRemoteArtifactFrameChange={onRemoteArtifactFrameChange}
          />
        </div>
      )}
    </div>
  );
}

async function flushAsync(times = 6) {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

function utf8ArrayBuffer(text) {
  const buffer = Buffer.from(text, 'utf8');
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function controlReplyFrames() {
  let now = performance.now();
  let id = 0;
  const frames = new Map();
  vi.stubGlobal('requestAnimationFrame', callback => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', key => frames.delete(key));
  return async count => {
    for (let i = 0; i < count; i += 1) {
      now += 43;
      const pending = [...frames.values()];
      frames.clear();
      await act(async () => pending.forEach(callback => callback(now)));
    }
  };
}

describe('ChatMessage rich file rendering', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    window.open = vi.fn();
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: false });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(() => Promise.resolve()),
      },
    });
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      text: () => Promise.resolve('<!doctype html><h1>Report</h1><script>window.evil=true</script>'),
    }));

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.liquidVariant;
  });

  it.each(['blocks', 'legacy JSON', 'image file', 'caption'])('copies image data from a %s message before the download completes', async (kind) => {
    const payload = { url: '/uploads/images/photo.png', thumbnail: '/thumb.png', name: 'photo.png' };
    const block = { type: kind === 'image file' ? 'file' : 'image', payload };
    const message = kind === 'legacy JSON' ? { content: JSON.stringify(block) } : {
      content_blocks: kind === 'caption' ? [{ type: 'text', text: '看这里' }, block] : [block],
    };
    vi.stubGlobal('ClipboardItem', class { constructor(formats) { this.formats = formats; } });
    navigator.clipboard.write = vi.fn(([item]) => item.formats['image/png'].then(() => {}));
    let finishDownload;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finishDownload = resolve; })));
    await act(async () => root.render(<ChatMessage message={{ id: 17, ...message }} isSelf />));
    await act(async () => Simulate.click(container.querySelector('[aria-label="复制图片"]')));
    const [{ formats }] = navigator.clipboard.write.mock.calls[0][0];
    expect(Object.keys(formats)).toEqual(kind === 'caption' ? ['image/png', 'text/plain'] : ['image/png']);
    expect(fetch).toHaveBeenCalledWith(payload.url);
    expect(container.querySelector('[aria-label="已复制"]')).toBeNull();
    const png = new Blob(['test image'], { type: 'image/png' });
    await act(async () => finishDownload({ ok: true, blob: async () => png }));
    expect(await formats['image/png']).toBe(png);
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="已复制"]')).not.toBeNull();
  });

  it('shows a copy failure when the browser only supports text', async () => {
    const payload = { url: '/uploads/images/photo.png' };
    await act(async () => root.render(<ChatMessage message={{ content: { type: 'image', payload } }} isSelf />));
    await act(async () => Simulate.click(container.querySelector('[aria-label="复制图片"]')));
    expect(container.textContent).toContain('图片复制失败');
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="已复制"]')).toBeNull();
  });

  it('renders an old device share request as history without polling or approval controls', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const payload = {
      title: '设备使用授权申请',
      text: '借用 pcB',
      group_device_share: { topic_id: 'grp_2', request_id: 'request-b', requested_by_name: 'botB', requester_name: 'userA' },
    };
    await act(async () => root.render(<ChatMessage message={{
      id: 118, seq_id: 118, topic_id: 'grp_2', from_uid: 1, msg_type: 'text',
      content: payload, content_blocks: [{ type: 'card', payload }],
    }} isSelf={false} isGroup senderName="userA" />));
    const card = container.querySelector('[aria-label="历史设备授权申请"]');
    expect(card.textContent).toContain('借用 pcB');
    expect(card.textContent).toContain('botB 代 userA 申请');
    expect(card.querySelector('button, select')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(7000));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('previews uploaded HTML as a sandboxed workflow report artifact', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 1,
            from_uid: 2,
            content: '[文件] report.html',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'report.html',
                url: 'https://app.catsco.cc/uploads/files/report.html',
                size: 2048,
                mime_type: 'text/html',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-attachment-name').textContent).toBe('report.html');
    expect(container.querySelector('.v3-attachment-size').textContent).toContain('HTML');
    expect(container.querySelector('.v3-attachment-size').textContent).toBe('HTML · 2.0 KB');
    expect(container.querySelector('.v3-message').classList.contains('has-file-only')).toBe(true);

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/uploads/files/report.html',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(container.querySelector('.v3-file-preview-panel')).not.toBeNull();
    const frame = container.querySelector('iframe.v3-file-preview-frame');
    expect(frame).not.toBeNull();
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts');
    expect(frame.getAttribute('sandbox')).toContain('allow-forms');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Report</h1>');
    expect(
      container.querySelector('a[aria-label="在新窗口打开"]').getAttribute('href'),
    ).toBe('https://app.catsco.cc/uploads/files/report.html');
  });

  it('describes a failed preview as a temporary service problem when the media endpoint returns a gateway error', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 502 });

    await act(async () => {
      root.render(
        <FilePreviewPanel
          file={{
            name: 'notes.txt',
            url: '/uploads/files/notes.txt',
            size: 128,
            mime_type: 'text/plain',
          }}
          onClose={vi.fn()}
        />,
      );
      await flushAsync();
    });

    expect(container.querySelector('.v3-file-preview-state.error')?.textContent).toBe(
      '预览加载失败：服务暂时不可用，请稍后重试',
    );
  });

  it('previews an image file in the side panel without fetching it as text', async () => {
    const image = {
      type: 'image',
      name: '课堂照片.jpg',
      url: '/uploads/images/classroom.jpg',
      mime_type: 'image/jpeg',
      size: 2048,
    };
    const descriptor = previewFileDescriptor(image);
    expect(descriptor?.isImage).toBe(true);
    expect(descriptor?.canPreview).toBe(true);

    await act(async () => {
      root.render(<FilePreviewPanel file={image} onClose={vi.fn()} />);
      await flushAsync();
    });

    expect(global.fetch).not.toHaveBeenCalled();
    const panel = container.querySelector('.v3-file-preview-panel');
    expect(panel).not.toBeNull();
    const preview = panel.querySelector('.v3-file-preview-image img');
    expect(panel.querySelector('[data-loading-kind="image"]')).not.toBeNull();
    expect(preview?.getAttribute('src')).toBe('/uploads/images/classroom.jpg');
    expect(preview?.getAttribute('alt')).toBe('课堂照片.jpg');
    expect(panel.querySelector('a[download]')?.getAttribute('href')).toBe('/uploads/images/classroom.jpg?' + new URLSearchParams({ download: '1', name: '课堂照片.jpg' }));

    await act(async () => {
      Simulate.error(preview);
      await Promise.resolve();
    });
    expect(panel.textContent).toContain('图片加载失败');
    expect(panel.querySelector('[data-loading-kind="image"]')).toBeNull();
  });

  it('removes image loading motion once the real image is loaded', async () => {
    await act(async () => {
      root.render(<FilePreviewPanel file={{ type: 'image', name: 'photo.png', url: '/uploads/images/photo.png', mime_type: 'image/png' }} onClose={vi.fn()} />);
    });
    expect(container.querySelector('[data-loading-kind="image"]')).not.toBeNull();
    const image = container.querySelector('.image-viewport img');
    Object.defineProperties(image, { naturalWidth: { value: 600 }, naturalHeight: { value: 400 } });
    await act(async () => { Simulate.load(image); });
    expect(container.querySelector('[data-loading-kind="image"]')).toBeNull();
    expect(container.querySelector('.image-viewport-percentage').textContent).not.toBe('—');
  });

  it('hides file annotations while the displayed Office file is unsynced', async () => {
    const file = {
      type: 'image', name: 'preview.png', url: '/uploads/images/preview.png', mime_type: 'image/png',
      annotation_source: { topic_id: 'p2p_1_2', message_id: 30, attachment_index: 0, file_key: 'source.pptx' },
      office_version_unsynced: true,
    };
    await act(async () => {
      root.render(<FilePreviewPanel file={file} annotationApi={{}} onClose={vi.fn()} />);
      await flushAsync();
    });
    expect(container.querySelector('.file-annotation-editor')).toBeNull();

    await act(async () => {
      root.render(<FilePreviewPanel file={{ ...file, office_version_unsynced: false }}
        annotationApi={{}} onClose={vi.fn()} />);
      await flushAsync();
    });
    expect(container.querySelector('.file-annotation-editor')).not.toBeNull();
  });

  it('normalizes a disconnected media endpoint instead of showing the browser error', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    await act(async () => {
      root.render(
        <FilePreviewPanel
          file={{
            name: 'notes.txt',
            url: '/uploads/files/notes.txt',
            size: 128,
            mime_type: 'text/plain',
          }}
          onClose={vi.fn()}
        />,
      );
      await flushAsync();
    });

    expect(container.querySelector('.v3-file-preview-state.error')?.textContent).toBe(
      '预览加载失败：暂时无法连接服务，请稍后重试',
    );
  });

  it('renders an Agent delivery artifact before text from the same message', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 20,
            from_uid: 2,
            content: '交付说明',
            content_blocks: [
              { type: 'text', text: '交付说明' },
              {
                type: 'file',
                payload: {
                  name: 'game.zip',
                  url: '/uploads/files/game.zip',
                  size: 4096,
                  mime_type: 'application/zip',
                },
              },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
          artifactsFirst
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    const content = container.querySelector('.v3-message-content');
    const artifactSection = content.querySelector('.v3-message-deliverables');
    const summarySection = content.querySelector('.v3-message-followup-text');
    const artifact = artifactSection?.querySelector('.v3-attachment-card');
    expect(container.querySelector('.v3-message').classList.contains('artifacts-first')).toBe(true);
    expect(artifactSection?.dataset.messagePart).toBe('artifacts');
    expect(summarySection?.dataset.messagePart).toBe('summary');
    expect(artifact).not.toBeNull();
    expect(summarySection?.textContent).toBe('交付说明');
    expect(artifactSection.compareDocumentPosition(summarySection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll('.v3-message')).toHaveLength(1);
    expect(container.querySelectorAll('.v3-msg-time')).toHaveLength(1);
  });

  it('reports growing text under a file to the liquid timeline independently of the execution steps', async () => {
    document.documentElement.dataset.theme = 'liquid';
    const resized = new Map();
    vi.stubGlobal('ResizeObserver', class {
      constructor(notify) { this.notify = notify; }
      observe(element) { resized.set(element, this.notify); }
      disconnect() {}
    });
    const events = [];
    container.addEventListener('cc:reply-layout', event => events.push(event.target));
    await act(async () => {
      root.render(<ChatMessage artifactsFirst senderIsBot senderName="CatsCo" isSelf={false} message={{
        id: 20, from_uid: 2, content_blocks: [
          { type: 'file', payload: { name: 'report.zip', url: '/uploads/files/report.zip' } },
          { type: 'text', text: '交付说明' },
        ],
      }} />);
    });
    const summary = container.querySelector('.v3-message-followup-text');
    expect(summary).not.toBeNull();
    events.length = 0;
    resized.get(summary)();
    expect(events).toEqual([summary]);
  });

  it('hides returned attachments from the chat bubble when they belong to the compute panel', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 22,
            from_uid: 2,
            content: '成片已发回。',
            content_blocks: [
              {
                type: 'file',
                payload: {
                  name: 'agent-notes.pdf',
                  url: '/uploads/files/agent-notes.pdf',
                  size: 1024,
                  mime_type: 'application/pdf',
                },
              },
              {
                type: 'file',
                payload: {
                  name: 'render.mp4',
                  url: '/uploads/files/render.mp4',
                  size: 2048,
                  mime_type: 'video/mp4',
                },
                _compute_deliverable: true,
              },
              { type: 'text', text: '成片已发回。', presentation_role: 'result' },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
          artifactsFirst
          suppressDeliveryArtifacts
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelectorAll('.v3-attachment-card')).toHaveLength(1);
    expect(container.querySelector('.v3-attachment-name')?.textContent).toBe('agent-notes.pdf');
    expect(container.textContent).not.toContain('render.mp4');
    expect(container.textContent).toContain('成片已发回。');
  });

  it('removes a redundant artifact delivery announcement from the result summary', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 21,
            from_uid: 2,
            content: 'market-report.pdf 已发出。\n\n报告覆盖近期公开资讯。',
            content_blocks: [
              {
                type: 'file',
                payload: {
                  name: 'market-report.pdf',
                  url: '/uploads/files/market-report.pdf',
                  size: 4096,
                  mime_type: 'application/pdf',
                },
              },
              {
                type: 'text',
                text: 'market-report.pdf 已发出。\n\n报告覆盖近期公开资讯。',
                presentation_role: 'result',
              },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
          artifactsFirst
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    const summary = container.querySelector('.v3-message-followup-text');
    expect(summary?.textContent).toBe('报告覆盖近期公开资讯。');
    expect(container.textContent).not.toContain('market-report.pdf 已发出。');
    expect(container.querySelector('.v3-attachment-name')?.textContent).toBe('market-report.pdf');
  });

  it('moves Agent process text into the completed tool trace and keeps only the result below the artifact', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 23,
            from_uid: 2,
            content: '已完成验收。\n\n文件已经发送。',
            content_blocks: [
              {
                type: 'file',
                payload: {
                  name: 'game.zip',
                  url: '/uploads/files/game.zip',
                  size: 4096,
                  mime_type: 'application/zip',
                },
              },
              { type: 'text', text: '已完成验收。', presentation_role: 'process' },
              {
                type: 'tool_use',
                id: 'verify-1',
                name: 'execute_shell',
                input: { command: 'npm test', description: '验证交付文件' },
              },
              {
                type: 'tool_result',
                tool_use_id: 'verify-1',
                content: 'Tests passed',
              },
              { type: 'text', text: '文件已经发送。', presentation_role: 'result' },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
          artifactsFirst
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    const sections = container.querySelectorAll('.v3-message-followup-section');
    expect(sections).toHaveLength(1);
    expect(sections[0].dataset.messagePart).toBe('result');
    expect(sections[0].textContent).toBe('文件已经发送。');
    expect(container.querySelector('.v3-working-label')?.textContent).toBe('已完成');
    expect(container.querySelector('.v3-working-toggle')?.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      Simulate.click(container.querySelector('.v3-working-toggle'));
      await Promise.resolve();
    });

    const toolStep = container.querySelector('.v3-wpi-tool-step');
    const narrative = toolStep?.querySelector('.v3-wpi-narrative');
    const tool = toolStep?.querySelector('.v3-wpi-tool');
    expect(narrative?.textContent).toBe('已完成验收。');
    const action = tool?.querySelector('.v3-wpi-tool-name');
    expect(action?.textContent).toBe('运行命令');
    expect(action?.nextElementSibling?.textContent).toBe('验证交付文件');
    expect(tool?.querySelector('.v3-wpi-tool-name')?.getAttribute('title')).toBe('execute_shell');
    expect(narrative?.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('.v3-message-followup-text')?.textContent).not.toContain('已完成验收。');
    expect(container.querySelectorAll('.v3-message')).toHaveLength(1);
    expect(container.querySelectorAll('.v3-msg-time')).toHaveLength(1);
  });

  it('uses compact paragraphs while preserving intra-paragraph line breaks in group messages', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 21,
            from_uid: 2,
            content: '第一段\n\n第二段 @usr535\n第三段',
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={true}
          senderName="CatsCo"
          mentionDisplayNames={{ 535: '自迭代测试' }}
        />,
      );
      await Promise.resolve();
    });

    const paragraphs = container.querySelectorAll('.oc-plain-text-paragraph');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].classList.contains('is-first')).toBe(true);
    expect(paragraphs[1].classList.contains('is-first')).toBe(false);
    expect(paragraphs[0].textContent).toBe('第一段');
    expect(paragraphs[1].textContent).toBe('第二段 @自迭代测试\n第三段');
    expect(container.querySelector('.oc-mention')?.dataset.mentionUid).toBe('535');
    expect(container.querySelector('.v3-message-deliverables')).toBeNull();
    expect(container.querySelector('.v3-message-followup-text')).toBeNull();
  });

  it('renders a structured bot mention with the bot display name while retaining its uid', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 23,
            from_uid: 2,
            content: '请让 @usr535 回顾这个任务',
            created_at: '2026-08-18T00:00:00Z',
          }}
          isSelf={false}
          isGroup={true}
          senderName="布鲁斯"
          mentionDisplayNames={{ 535: '自迭代测试' }}
        />,
      );
      await Promise.resolve();
    });

    const mention = container.querySelector('.oc-mention');
    expect(mention?.textContent).toBe('@自迭代测试');
    expect(mention?.dataset.mentionUid).toBe('535');
    expect(container.textContent).not.toContain('@usr535');
  });

  it('uses compact paragraph spacing for direct plain text messages', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 22,
            from_uid: 2,
            content: 'First paragraph.\n\nSecond paragraph.',
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    const paragraphs = container.querySelectorAll('.oc-plain-text-paragraph');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].textContent).toBe('First paragraph.');
    expect(paragraphs[1].textContent).toBe('Second paragraph.');
    expect(container.querySelector('.oc-markdown')).toBeNull();
  });

  it.each([false, true])('normalizes paragraph starts without changing source text or internal whitespace (group=%s)', async (isGroup) => {
    const content = '\u3000\u3000第一段\r\n\u3000\r\n  第二段\r\n  段内换行';
    const message = Object.freeze({
      id: 24,
      from_uid: 2,
      content,
      created_at: '2026-06-09T00:00:00Z',
    });
    await act(async () => {
      root.render(
        <ChatMessage
          message={message}
          isSelf={false}
          isGroup={isGroup}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    const paragraphs = container.querySelectorAll('.oc-plain-text-paragraph');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].classList.contains('is-first')).toBe(true);
    expect(paragraphs[1].classList.contains('is-first')).toBe(false);
    expect(paragraphs[0].textContent).toBe('第一段');
    expect(paragraphs[1].textContent).toBe('第二段\r\n  段内换行');
    expect(message.content).toBe(content);
  });

  it('previews uploaded XLSX files as a spreadsheet artifact', async () => {
    readExcelFile.mockResolvedValue([
      {
        sheet: '名单',
        data: [
          ['姓名', '分数', '状态'],
          ['张三', 88, '正常'],
          ['李四', 54, '复核'],
        ],
      },
      {
        sheet: '统计',
        data: [
          ['指标', '值'],
          ['平均分', 71],
        ],
      },
    ]);
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(16)),
    }));

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 31,
            from_uid: 2,
            content: '[文件] grade.xlsx',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'grade.xlsx',
                url: '/uploads/files/grade.xlsx',
                size: 4096,
                mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    expect(container.querySelector('.v3-attachment-size').textContent).toContain('Excel');

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync(12);
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/uploads/files/grade.xlsx',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(readExcelFile).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    expect(container.querySelector('.v3-spreadsheet-preview')).not.toBeNull();
    expect(container.textContent).toContain('名单');
    expect(container.textContent).toContain('张三');
    expect(container.textContent).toContain('复核');

    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('.v3-spreadsheet-tabs button')).find((button) => button.textContent === '统计'));
      await flushAsync();
    });

    expect(container.textContent).toContain('平均分');
  });

  it('previews CSV files with the same spreadsheet grid', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      arrayBuffer: () => Promise.resolve(utf8ArrayBuffer('姓名,分数,状态\n张三,88,正常\n李四,54,复核\n')),
    }));

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 32,
            from_uid: 2,
            content: '[文件] grade.csv',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'grade.csv',
                url: '/uploads/files/grade.csv',
                size: 128,
                mime_type: 'text/csv',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync(16);
    });

    expect(readExcelFile).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-spreadsheet-preview')).not.toBeNull();
    expect(container.textContent).toContain('CSV');
    expect(container.textContent).toContain('张三');
    expect(container.textContent).toContain('复核');
  });

  it('previews CSV files by MIME type even when the filename has no CSV extension', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      arrayBuffer: () => Promise.resolve(utf8ArrayBuffer('姓名,分数\n张三,88\n')),
    }));

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 321,
            from_uid: 2,
            content: '[文件] grade-data',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'grade-data',
                url: '/uploads/files/grade-data',
                size: 64,
                mime_type: 'text/csv',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync(12);
    });

    expect(readExcelFile).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-spreadsheet-preview')).not.toBeNull();
    expect(container.textContent).toContain('张三');
  });

  it('truncates CSV previews while retaining total row and column counts', async () => {
    const header = Array.from({ length: 60 }, (_, index) => `C${index + 1}`).join(',');
    const rows = Array.from({ length: 205 }, (_, rowIndex) => (
      Array.from({ length: 60 }, (_, columnIndex) => `R${rowIndex + 1}C${columnIndex + 1}`).join(',')
    ));
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      arrayBuffer: () => Promise.resolve(utf8ArrayBuffer([header, ...rows].join('\n'))),
    }));

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 322,
            from_uid: 2,
            content: '[文件] wide.csv',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'wide.csv',
                url: '/uploads/files/wide.csv',
                size: 4096,
                mime_type: 'text/csv',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync(12);
    });

    expect(container.querySelector('.v3-spreadsheet-preview')).not.toBeNull();
    expect(container.textContent).toContain('206 行 · 60 列');
    expect(container.textContent).toContain('仅预览前 200 行、50 列');
    expect(container.textContent).toContain('R199C50');
    expect(container.textContent).not.toContain('R200C1');
    expect(container.textContent).not.toContain('C51');
  });

  it('keeps legacy XLS files download-only until browser parsing is supported', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 33,
            from_uid: 2,
            content: '[文件] legacy.xls',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'legacy.xls',
                url: '/uploads/files/legacy.xls',
                size: 2048,
                mime_type: 'application/vnd.ms-excel',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    expect(container.querySelector('.v3-attachment-size').textContent).toContain('Excel');
    expect(container.querySelector('.v3-artifact-action[disabled]')).not.toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync();
    });

    expect(window.open).toHaveBeenCalledWith('/uploads/files/legacy.xls', '_blank');
    expect(container.querySelector('.v3-file-preview-panel')).toBeNull();
  });

  it('blocks oversized spreadsheet previews before reading the full response body', async () => {
    const arrayBuffer = vi.fn(() => Promise.resolve(new ArrayBuffer(16)));
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      headers: {
        get: (name) => (name.toLowerCase() === 'content-length' ? String(13 * 1024 * 1024) : ''),
      },
      arrayBuffer,
    }));

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 34,
            from_uid: 2,
            content: '[文件] large.xlsx',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'large.xlsx',
                url: '/uploads/files/large.xlsx',
                mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync(8);
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/uploads/files/large.xlsx',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(container.textContent).toContain('当前最多预览');
    expect(container.querySelector('.v3-spreadsheet-preview')).toBeNull();
  });

  it('blocks oversized spreadsheet previews after reading the response body when the header is missing', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(13 * 1024 * 1024)),
    }));

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 35,
            from_uid: 2,
            content: '[文件] large.xlsx',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'large.xlsx',
                url: '/uploads/files/large.xlsx',
                mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync(8);
    });

    expect(readExcelFile).not.toHaveBeenCalled();
    expect(container.textContent).toContain('当前最多预览');
    expect(container.querySelector('.v3-spreadsheet-preview')).toBeNull();
  });

  it('keeps markdown preview table-of-contents links inside the preview frame', () => {
    const html = markdownPreviewDocument('[[toc-preview-fixture]]');
    const doc = new DOMParser().parseFromString(html, 'text/html');

    expect(doc.querySelector('base').getAttribute('href')).toBe('about:srcdoc');
    const tocLink = doc.querySelector('a[href="#章节一"]');
    expect(tocLink).not.toBeNull();
    expect(tocLink.getAttribute('target')).toBe('_self');
    expect(tocLink.getAttribute('rel')).toBeNull();
    expect(doc.querySelector('h2#章节一')).not.toBeNull();

    const externalLink = doc.querySelector('a[href="https://example.com/docs"]');
    expect(externalLink).not.toBeNull();
    expect(externalLink.getAttribute('target')).toBe('_blank');
    expect(externalLink.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('does not leave javascript links active in markdown message rendering', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 2,
            from_uid: 2,
            content: '[bad](javascript:alert(1))',
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    const link = container.querySelector('a');
    expect(link).not.toBeNull();
    expect(link.getAttribute('href')).toBeNull();
    expect(link.getAttribute('onclick')).toBeNull();
  });

  it('renders pure markdown tables in assistant replies with the table styling hook', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 22,
            from_uid: 2,
            content: [
              '| 场景 | 谁来填 |',
              '| -- | -- |',
              '| 情况一 | HR/管理人员直接录入 |',
            ].join('\n'),
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-markdown-table')).not.toBeNull();
    expect(container.querySelector('.oc-markdown table')).not.toBeNull();
    expect(container.querySelectorAll('.oc-markdown th')).toHaveLength(2);
    expect(container.querySelector('.oc-markdown').textContent).toContain('情况一');
  });

  it('renders aligned plain text tables in assistant replies as bordered text table blocks', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 23,
            from_uid: 2,
            content: [
              '下面是本次数据的简版结论。',
              '',
              '#   文件夹            项目              页面',
              '1   bg-summary-test   后台子任务回流测试   index + about + notes',
              '2   bg-group-test     后台子任务组测试     index + about + notes',
              '',
              '表格之外的补充说明。',
            ].join('\n'),
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-plain-text-table')).not.toBeNull();
    expect(container.querySelector('.oc-markdown table')).toBeNull();
    expect(container.querySelector('.oc-plain-text-table').textContent).toContain('bg-summary-test');
  });

  it('renders loose model-generated text tables as bordered plain text table blocks', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 24,
            from_uid: 2,
            content: [
              '# 文件夹 项目 页面',
              '1bg-summary-test后台子任务回流测试index + about + notes',
              '2bg-group-test后台子任务组测试index + about + notes',
            ].join('\n'),
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-plain-text-table')).not.toBeNull();
    expect(container.querySelector('.oc-markdown table')).toBeNull();
    expect(container.querySelector('.oc-plain-text-table').textContent).toContain('bg-summary-test');
  });

  it('renders numbered single-space text tables as bordered plain text table blocks', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 25,
            from_uid: 2,
            content: [
              '序号 名称 数量 状态',
              '1 苹果 12 正常',
              '2 香蕉 0 缺货',
              '3 橙子 8 正常',
            ].join('\n'),
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-plain-text-table')).not.toBeNull();
    expect(container.querySelector('.oc-markdown table')).toBeNull();
    expect(container.querySelector('.oc-plain-text-table').textContent).toContain('香蕉');
  });

  it('quotes the complete rendered reply by default and respects an explicit selection', async () => {
    const onReply = vi.fn();
    await act(async () => {
      root.render(<ChatMessage message={{ id: 20, from_uid: 2, content: '**bg-summary-test**' }}
        senderName="云准助手" onReply={onReply} />);
    });
    const reply = container.querySelector('.v3-reply-action');
    await act(async () => Simulate.click(reply));
    const body = container.querySelector('.v3-message-content');
    const [text, author, source] = onReply.mock.lastCall;
    expect(author).toBe('云准助手');
    expect(text).toContain('下面是本次数据的简版结论。');
    expect(text).toContain('后台子任务回流测试');
    expect(text).toContain('表格之外的补充说明。');
    expect(source).toMatchObject({ start: 0, end: body.textContent.length });

    const range = document.createRange();
    range.selectNodeContents(container.querySelector('.oc-markdown p:last-child'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    await act(async () => {
      Simulate.pointerDown(reply);
      selection.removeAllRanges();
      Simulate.click(reply);
    });
    expect(onReply).toHaveBeenLastCalledWith('表格之外的补充说明。', '云准助手', expect.objectContaining({ end: expect.any(Number) }));
  });

  it('keeps the selected text and offsets on a persisted group reply', async () => {
    const onLocateReply = vi.fn();
    const excerpt = { start: 3, end: 6, match: '方案乙' };
    const message = { id: 11, from_uid: 2, reply_to: 10, content: '选这个', metadata: { reply_excerpt: excerpt } };
    const original = { id: 10, seq_id: 10, content: '方案甲\n\n  方案乙\n\n方案丙' };
    await act(async () => root.render(<ChatMessage isGroup message={message} replyMessage={original} onLocateReply={onLocateReply} />));
    const quote = container.querySelector('.v3-inline-reply');
    expect(quote.textContent).toBe('方案乙');
    await act(async () => Simulate.click(quote));
    expect(onLocateReply).toHaveBeenCalledWith(10, excerpt, 10);
  });

  it('never displays an unverified reply excerpt and rejects a mismatch after loading the original', async () => {
    const onLocateReply = vi.fn();
    const excerpt = { start: 3, end: 6, match: '伪造句' };
    const message = { id: 11, reply_to: 10, content: '选这个', metadata: { reply_excerpt: excerpt } };
    const original = { id: 10, seq_id: 10, content: '方案甲方案乙方案丙' };
    await act(async () => root.render(<ChatMessage isGroup message={message} onLocateReply={onLocateReply} />));
    const quote = container.querySelector('.v3-inline-reply');
    expect(quote.textContent).toBe('查看引用的原消息');
    await act(async () => Simulate.click(quote));
    expect(onLocateReply).toHaveBeenLastCalledWith(10, excerpt, 10);
    await act(async () => root.render(<ChatMessage isGroup message={message} replyMessage={original} onLocateReply={onLocateReply} />));
    expect(quote.textContent).toBe(original.content);
    expect(quote.title).toBe(original.content);
    await act(async () => Simulate.click(quote));
    expect(onLocateReply).toHaveBeenLastCalledWith(10, null, 10);
  });

  it('opens the source of a historical attachment quote and retains it on edit and resend', async () => {
    const onLocateReply = vi.fn();
    const onEdit = vi.fn();
    const message = { id: 21, from_uid: 1, reply_to: 20, content: '请看附件' };
    const replyMessage = { id: 20, seq_id: 12, from_name: '助手',
      content: JSON.stringify({ type: 'file', payload: { name: '报告.pdf' } }) };
    await act(async () => root.render(<ChatMessage isSelf message={message} replyMessage={replyMessage}
      onEdit={onEdit} onLocateReply={onLocateReply} />));
    const quote = container.querySelector('.v3-inline-reply');
    expect(quote.textContent).toBe('[文件] 报告.pdf');
    await act(async () => Simulate.click(quote));
    expect(onLocateReply).toHaveBeenCalledWith(12, null, 20);
    await act(async () => Simulate.click(container.querySelector('[aria-label="修改后重新发送（原消息保留）"]')));
    expect(onEdit).toHaveBeenCalledWith(message, {
      id: 20, anchorId: 12, author: '助手', excerpt: '[文件] 报告.pdf',
    });
  });

  it('does not inspect the application catalogue for history without links', async () => {
    const readURL = vi.fn(() => 'https://example.test/app/');
    const artifact = { get url() { return readURL(); } };
    await act(async () => root.render(<ChatMessage
      message={{ id: 1, content: '历史消息里没有链接。' }}
      knownArtifacts={[artifact]} />));
    expect(container.textContent).toContain('历史消息里没有链接。');
    expect(readURL).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-01-01T00:03:00', '今天 00:03', '2026年1月1日 00:03'],
    ['2025-12-31T23:59:00', '昨天 23:59', '2025年12月31日 23:59'],
    ['2025-12-30T09:05:00', '2025年12月30日 09:05', '2025年12月30日 09:05'],
  ])('labels local calendar days across New Year for %s', async (local, label, full) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 12));
    const created_at = new Date(local).toISOString();
    await act(async () => root.render(<ChatMessage message={{ id: 1, content: '记录', created_at }} />));
    const stamp = container.querySelector('time.v3-msg-time');
    expect(stamp.textContent).toBe(label);
    expect(stamp.title).toBe(full);
    expect(stamp.getAttribute('datetime')).toBe(created_at);
  });

  it('refreshes existing message dates at midnight and after resuming a sleeping tab', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 10, 23, 59, 59));
    await act(async () => root.render(<MessageDayProvider>
      <ChatMessage isSelf message={{ id: 1, content: '记录', created_at: '2026-06-09T23:45:00' }} />
      <ChatMessage message={{ id: 2, content: '回复', created_at: '2026-06-10T12:02:00' }} />
    </MessageDayProvider>));
    const labels = () => Array.from(container.querySelectorAll('time.v3-msg-time'), t => t.textContent);
    expect(labels()).toEqual(['昨天 23:45', '今天 12:02']);
    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(labels()).toEqual(['6月9日 23:45', '昨天 12:02']);
    vi.setSystemTime(new Date(2026, 5, 13));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(labels()).toEqual(['6月9日 23:45', '6月10日 12:02']);
  });

  it.each(['bad timestamp', undefined])('skips unusable timestamps (%s)', async (created_at) => {
    await act(async () => root.render(<ChatMessage message={{ id: 1, content: '记录', created_at }} />));
    expect(container.querySelector('time.v3-msg-time')).toBeNull();
  });

  it('renders message actions at the lower left and time at the lower right', async () => {
    const onReply = vi.fn();
    const onRegenerate = vi.fn(() => Promise.resolve());
    const onCreateConversationShare = vi.fn();
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 20,
            from_uid: 2,
            content: '这是一条可以复制的消息',
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          onReply={onReply}
          onRegenerate={onRegenerate}
          onCreateConversationShare={onCreateConversationShare}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[aria-label="Add Reaction"]')).toBeNull();
    const footer = container.querySelector('.v3-message-footer');
    expect(footer).not.toBeNull();
    expect(footer.previousElementSibling?.classList.contains('v3-message-bubble')).toBe(true);
    expect(container.querySelector('.v3-message-bubble')?.contains(footer)).toBe(false);
    expect(Array.from(footer.children).map((node) => node.className)).toEqual([
      'v3-message-actions',
      'v3-msg-time',
    ]);
    expect(container.querySelector('.v3-msg-header .v3-msg-time')).toBeNull();
    expect(footer.querySelector('time.v3-msg-time')?.getAttribute('datetime')).toBe('2026-06-09T00:00:00Z');

    const actionButtons = Array.from(footer.querySelectorAll(':scope > .v3-message-actions .v3-action-btn'));
    expect(actionButtons.map((button) => button.getAttribute('aria-label'))).toEqual([
      '复制',
      '重新生成',
      '回复',
      '更多操作',
    ]);

    vi.useFakeTimers();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="复制"]'));
      await Promise.resolve();
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('这是一条可以复制的消息');
    expect(container.querySelector('[aria-label="已复制"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="已复制"] .cc-copy-success-icon')).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(container.querySelector('[aria-label="复制"] .lucide-copy')).not.toBeNull();
    vi.useRealTimers();
    expect(container.querySelector('[aria-label="点赞"]')).toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="重新生成"]'));
      await Promise.resolve();
    });
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(onRegenerate).toHaveBeenCalledWith(expect.objectContaining({ id: 20 }));

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="回复"]'));
      await Promise.resolve();
    });
    expect(onReply).toHaveBeenCalledTimes(1);

    const moreActionsButton = container.querySelector('[aria-label="更多操作"]');
    await act(async () => {
      Simulate.click(moreActionsButton);
      await Promise.resolve();
    });
    const moreActionsMenu = container.querySelector('.v3-message-action-menu');
    expect(moreActionsButton.getAttribute('aria-expanded')).toBe('true');
    expect(moreActionsMenu?.getAttribute('role')).toBe('menu');
    expect(moreActionsMenu?.textContent).toContain('制作分享图');
    expect(moreActionsButton.parentElement?.classList.contains('v3-message-more-actions')).toBe(true);
    expect(moreActionsMenu?.parentElement).toBe(moreActionsButton.parentElement);

    await act(async () => {
      Simulate.click(moreActionsMenu.querySelector('[role="menuitem"]'));
      await Promise.resolve();
    });
    expect(onCreateConversationShare).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.v3-message-action-menu')).toBeNull();
  });

  it('copies a conversation from the message menu and preserves keyboard and pending states', async () => {
    const onCreateConversationFork = vi.fn();
    const message = { id: 22, from_uid: 2, content: 'Conversation reply', created_at: '2026-06-09T00:00:00Z' };
    // The copy entry needs an anchor: it is only actionable on the last message
    // of a reply, because the server cuts whole turns.
    const renderMessage = async (disabled = false, anchorId = 22) => act(async () => {
      root.render(<ChatMessage message={message} isSelf={false} senderName="CatsCo"
        onCreateConversationShare={vi.fn()} onCreateConversationFork={onCreateConversationFork}
        conversationForkDisabled={disabled} conversationForkAnchorId={anchorId} />);
    });
    await renderMessage();
    const trigger = container.querySelector('[aria-label="更多操作"]');
    await act(async () => Simulate.click(trigger));
    let items = container.querySelectorAll('[role="menuitem"]');
    expect(Array.from(items).map(item => item.textContent)).toEqual(['制作分享图', '复制对话']);
    expect(document.activeElement).toBe(items[0]);
    await act(async () => Simulate.keyDown(items[0], { key: 'ArrowDown' }));
    expect(document.activeElement).toBe(items[1]);
    await act(async () => Simulate.click(items[1]));
    expect(onCreateConversationFork).toHaveBeenCalledTimes(1);
    expect(onCreateConversationFork).toHaveBeenCalledWith(22);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await renderMessage(true);
    await act(async () => Simulate.click(trigger));
    items = container.querySelectorAll('[role="menuitem"]');
    expect(items[1].disabled).toBe(true);
    await act(async () => items[1].click());
    expect(onCreateConversationFork).toHaveBeenCalledTimes(1);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Without an anchor the entry cannot address a turn, so it is not offered.
    await renderMessage(false, 0);
    await act(async () => Simulate.click(trigger));
    items = container.querySelectorAll('[role="menuitem"]');
    expect(items[1].disabled).toBe(true);
  });

  it('opens message actions after a mobile tap and keeps buttons clickable', async () => {
    const onReply = vi.fn();
    const originalMatchMedia = window.matchMedia;
    await act(async () => {
      root.render(
        <ChatMessage
          message={{ id: 21, from_uid: 2, content: '点击查看操作', created_at: '2026-06-09T00:00:00Z' }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          onReply={onReply}
          onCreateConversationShare={vi.fn()}
        />,
      );
      await Promise.resolve();
    });

    const bubble = container.querySelector('.v3-message-bubble');
    const actions = container.querySelector('.v3-message-actions');
    expect(actions?.classList.contains('open')).toBe(false);

    try {
      window.matchMedia = vi.fn().mockReturnValue({ matches: true, addListener: vi.fn(), removeListener: vi.fn() });
      await act(async () => {
        Simulate.click(bubble);
        await Promise.resolve();
      });
      expect(container.querySelector('.v3-message-actions')?.classList.contains('open')).toBe(true);

      await act(async () => {
        Simulate.click(container.querySelector('[aria-label="更多操作"]'));
        await Promise.resolve();
      });
      expect(container.querySelector('.v3-message-action-menu')).not.toBeNull();

      await act(async () => {
        Simulate.click(container.querySelector('[aria-label="回复"]'));
        await Promise.resolve();
      });
      expect(onReply).toHaveBeenCalledTimes(1);
      expect(container.querySelector('.v3-message-actions')?.classList.contains('open')).toBe(true);
      expect(container.querySelector('.v3-message-action-menu')).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('shows a direct edit action for the current user message', async () => {
    const onEdit = vi.fn();
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 26,
            from_uid: 1,
            content: 'Edit this instruction',
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf
          isGroup={false}
          senderName="Me"
          questionAnchorKey="question-26"
          onEdit={onEdit}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('[aria-label="更多操作"]')).toBeNull();
    const editButton = container.querySelector('[aria-label="修改后重新发送（原消息保留）"]');
    expect(editButton).not.toBeNull();
    expect(container.querySelector('[data-conversation-question="question-26"]')).not.toBeNull();
    await act(async () => {
      Simulate.click(editButton);
      await Promise.resolve();
    });
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 26 }));
  });

  it('writes an internal attachment token when a chat image is dragged', async () => {
    const setData = vi.fn();
    const dataTransfer = { setData, effectAllowed: 'none' };
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 27,
            from_uid: 1,
            content: '拖动图片',
            content_blocks: [
              { type: 'text', text: '拖动图片' },
              { type: 'image', payload: { file_key: 'cat.png', url: '/uploads/images/cat.png', name: 'cat.png' } },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf
          isGroup={false}
          senderName="Me"
        />,
      );
      await Promise.resolve();
    });

    const image = container.querySelector('img.oc-rich-image-thumb');
    expect(image).not.toBeNull();
    expect(image.draggable).toBe(true);
    await act(async () => {
      Simulate.dragStart(image, { dataTransfer });
    });

    expect(setData).toHaveBeenCalledWith(
      'application/x-catsco-chat-attachment',
      expect.stringMatching(/^(?:[0-9a-f-]{36}|[0-9a-f]{48})$/i),
    );
    expect(dataTransfer.effectAllowed).toBe('copy');
  });

  it('opens a keyboard-accessible image dialog outside the message layout', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 2701,
            from_uid: 1,
            content: 'Preview image',
            content_blocks: [
              {
                type: 'image',
                payload: {
                  file_key: 'poster.png',
                  url: '/uploads/images/poster.png',
                  name: 'poster.png',
                },
              },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf
          isGroup={false}
          senderName="Me"
        />,
      );
      await Promise.resolve();
    });

    const trigger = container.querySelector('button.oc-rich-image-trigger');
    expect(trigger.getAttribute('aria-label')).toBe('预览图片 poster.png');
    trigger.focus();
    await act(async () => {
      Simulate.keyDown(trigger, { key: 'Enter' });
      await Promise.resolve();
    });

    const preview = document.body.querySelector('.oc-rich-image-preview');
    const previewImage = preview?.querySelector('.oc-rich-image-preview-media');
    const closeButton = preview?.querySelector('button.oc-rich-image-preview-close');
    const download = preview?.querySelector('a.oc-rich-media-preview-download');
    expect(preview).not.toBeNull();
    expect(container.contains(preview)).toBe(false);
    expect(preview.getAttribute('role')).toBe('dialog');
    expect(preview.getAttribute('aria-modal')).toBe('true');
    expect(preview.getAttribute('aria-label')).toBe('图片预览 poster.png');
    expect(previewImage?.getAttribute('src')).toBe('/uploads/images/poster.png');
    expect(previewImage?.getAttribute('alt')).toBe('poster.png preview');
    expect(closeButton?.getAttribute('aria-label')).toBe('关闭图片预览');
    expect(download?.getAttribute('aria-label')).toBe('下载图片 poster.png');
    expect(download?.getAttribute('href')).toBe('/uploads/images/poster.png?download=1&name=poster.png');
    expect(download?.getAttribute('download')).toBe('poster.png');
    expect(document.activeElement).toBe(closeButton);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(closeButton);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });
    expect(document.body.querySelector('.oc-rich-image-preview')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      Simulate.click(trigger);
      await Promise.resolve();
    });
    const reopenedPreview = document.body.querySelector('.oc-rich-image-preview');
    const reopenedCloseButton = reopenedPreview.querySelector('button.oc-rich-image-preview-close');
    await act(async () => {
      Simulate.click(reopenedCloseButton);
      await Promise.resolve();
    });
    expect(document.body.querySelector('.oc-rich-image-preview')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens a gallery image when its render index differs from the gallery index', async () => {
    const onOpenImage = vi.fn();
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 2702,
            from_uid: 1,
            content: 'Preview image',
            content_blocks: [{
              type: 'image',
              payload: {
                file_key: 'fallback.png',
                url: '/uploads/images/fallback.png',
                name: 'fallback.png',
              },
            }],
          }}
          imageGallery={[{
            id: 'stable-gallery-id',
            payload: { url: '/uploads/images/fallback.png', name: 'fallback.png' },
          }]}
          onOpenImage={onOpenImage}
          isSelf
          isGroup={false}
          senderName="Me"
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('button.oc-rich-image-trigger'));
      await Promise.resolve();
    });

    expect(onOpenImage).toHaveBeenCalledWith(
      'stable-gallery-id',
      expect.anything(),
      expect.objectContaining({ url: '/uploads/images/fallback.png' }),
    );
  });

  it('does not match an earlier gallery image when both thumbnails are absent', async () => {
    const onOpenImage = vi.fn();
    const selectedPayload = {
      file_key: 'selected.png',
      url: '/uploads/images/selected.png',
      name: 'selected.png',
    };
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 2703,
            from_uid: 1,
            content: 'Preview selected image',
            content_blocks: [{ type: 'image', payload: selectedPayload }],
          }}
          imageGallery={[
            {
              id: 'earlier-image-id',
              payload: {
                file_key: 'earlier.png',
                url: '/uploads/images/earlier.png',
                name: 'earlier.png',
              },
            },
            { id: 'selected-image-id', payload: selectedPayload },
          ]}
          imageId="selected-image-id"
          onOpenImage={onOpenImage}
          isSelf
          isGroup={false}
          senderName="Me"
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('button.oc-rich-image-trigger'));
      await Promise.resolve();
    });

    expect(onOpenImage).toHaveBeenCalledWith(
      'selected-image-id',
      expect.anything(),
      selectedPayload,
    );
  });

  it('writes an internal attachment token when a system file is dragged', async () => {
    const setData = vi.fn();
    const dataTransfer = { setData, effectAllowed: 'none' };
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 28,
            from_uid: 1,
            content: '[文件] report.pdf',
            content_blocks: [{ type: 'file', payload: { file_key: 'report.pdf', url: '/uploads/files/report.pdf', name: 'report.pdf' } }],
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf
          isGroup={false}
          senderName="Me"
        />,
      );
      await Promise.resolve();
    });

    const card = container.querySelector('.v3-attachment-card');
    expect(card.draggable).toBe(true);
    await act(async () => {
      Simulate.dragStart(card, { dataTransfer });
    });
    expect(setData).toHaveBeenCalledWith('application/x-catsco-chat-attachment', expect.any(String));
  });

  it('does not expose URL-only images as reusable chat attachments', async () => {
    const setData = vi.fn();
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 29,
            from_uid: 2,
            content: '[图片] remote.png',
            content_blocks: [{ type: 'image', payload: { file_key: 'forged-key', url: 'https://example.com/remote.png', name: 'remote.png' } }],
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="Other"
        />,
      );
      await Promise.resolve();
    });

    const image = container.querySelector('img.oc-rich-image-thumb');
    expect(image.draggable).toBe(false);
    await act(async () => {
      Simulate.dragStart(image, { dataTransfer: { setData, effectAllowed: 'none' } });
    });
    expect(setData).not.toHaveBeenCalled();
  });

  it('does not create a hidden avatar column for current-user messages', async () => {
    await act(async () => {
      root.render(
        <>
          <ChatMessage
            message={{
              id: 2601,
              from_uid: 1,
              content: 'Current-user message',
              created_at: '2026-06-09T00:00:00Z',
            }}
            isSelf
            isGroup={false}
            senderName="Me"
          />
          <ChatMessage
            message={{
              id: 2602,
              from_uid: 2,
              content: 'Peer message',
              created_at: '2026-06-09T00:01:00Z',
            }}
            isSelf={false}
            isGroup={false}
            senderName="CatsCo"
          />
        </>,
      );
      await Promise.resolve();
    });

    const selfMessage = container.querySelector('.v3-message.is-self');
    const peerMessage = container.querySelector('.v3-message.is-peer');
    expect(selfMessage.querySelector('.v3-avatar-col')).toBeNull();
    expect(selfMessage.querySelector('[data-testid="avatar"]')).toBeNull();
    expect(peerMessage.querySelector('.v3-avatar-col')).not.toBeNull();
    expect(peerMessage.querySelector('[data-testid="avatar"]')).not.toBeNull();
  });

  it('keeps the larger current-user bubble shrink-wrapped with balanced padding', () => {
    expect(catscoUiSystemCss).toContain('.v3-message.is-self .v3-message-bubble');
    const messageRule = catscoUiSystemCss.match(
      /\.v3-message\.is-self\s*\{[^}]*\}/,
    )?.[0];
    const bubbleRule = catscoUiSystemCss.match(
      /\.v3-message\.is-self \.v3-message-bubble\s*\{[^}]*\}/,
    )?.[0];

    expect(messageRule).toContain('max-width: min(74%, 700px);');
    expect(bubbleRule).toContain('width: fit-content;');
    expect(bubbleRule).toContain('max-width: 100%;');
    expect(bubbleRule).toContain('padding-block: 10px;');
    expect(bubbleRule).toContain('padding-inline: 14px;');
  });

  it('uses the larger shared body text for both user and Agent messages', async () => {
    await act(async () => {
      root.render(
        <>
          <ChatMessage
            message={{ id: 27, from_uid: 1, content: 'User message', created_at: '2026-06-09T00:00:00Z' }}
            isSelf
            isGroup={false}
            senderName="Me"
          />
          <ChatMessage
            message={{ id: 28, from_uid: 2, content: 'Agent message', created_at: '2026-06-09T00:01:00Z' }}
            isSelf={false}
            isGroup={false}
            senderName="CatsCo"
            senderIsBot
          />
        </>,
      );
      await Promise.resolve();
    });

    const messageContents = container.querySelectorAll('.v3-message-content');
    expect(messageContents).toHaveLength(2);
    expect(messageContents[0].textContent).toContain('User message');
    expect(messageContents[1].textContent).toContain('Agent message');

    const contentRule = catscoUiSystemCss.match(
      /\.v3-message \.v3-message-content\s*\{[^}]*\}/,
    )?.[0];
    expect(contentRule).toContain('font-size: 15px;');
    expect(contentRule).toContain('line-height: 1.62;');
  });

  it('renders update_plan working tools as a plan card fallback', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 21,
            from_uid: 2,
            content: '',
            created_at: '2026-06-09T00:00:00Z',
          }}
          workingMessages={[
            {
              type: 'tool_use',
              content: 'update_plan',
              metadata: {
                id: 'plan-1',
                input: {
                  steps: [
                    { status: 'in_progress', step: '创建临时工作目录' },
                    { status: 'pending', step: '设计 analyzeReply 函数' },
                    { status: 'pending', step: '写测试用例' },
                  ],
                },
              },
            },
            {
              type: 'tool_result',
              content: '计划已更新：0/3 已完成\n进行中：创建临时工作目录\n1. 进行中 - 创建临时工作目录\n2. 待处理 - 设计 analyzeReply 函数\n3. 待处理 - 写测试用例',
              metadata: {
                tool_use_id: 'plan-1',
              },
            },
          ]}
          workingOnly
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-wpi-plan')).not.toBeNull();
    expect(container.querySelector('.v3-wpi-plan-title').textContent).toBe('计划记录');
    expect(container.querySelector('.v3-wpi-plan-count').textContent).toBe('3 项 · 暂无完成记录');
    expect(container.querySelector('.v3-wpi-plan').textContent).toContain('创建临时工作目录');
    expect(container.querySelector('.v3-wpi-plan').textContent).toContain('设计 analyzeReply 函数');
    expect(container.querySelector('.v3-working-status')).not.toBeNull();
    expect(container.querySelector('.v3-working-toggle')).toBeNull();
    expect(container.querySelector('.v3-working-steps')).toBeNull();
    expect(container.querySelector('.v3-wpi-tool-name')).toBeNull();
    expect(container.querySelector('.v3-message-footer')).toBeNull();
  });

  it.each([
    ['running', '正在执行', 0],
    ['completed', '已完成', 0],
    ['replied', '已回复', 0],
    ['failed', '执行失败', 1],
    ['cancelled', '已停止', 2],
  ])('counts tool calls independently of plan checkmarks when %s', async (executionState, label, checked) => {
    const steps = ['读取资料', '整理数据', '生成文件', '校验结果'].map((step, index) => ({
      step, status: index < checked ? 'completed' : index === checked ? 'in_progress' : 'pending',
    }));
    const workingMessages = [
      { type: 'tool_use', content: 'update_plan', metadata: { id: 'plan', input: { steps } } },
      { type: 'tool_result', content: '计划已更新', metadata: { tool_use_id: 'plan' } },
      { type: 'thinking', content: '准备读取资料' },
      ...Array.from({ length: 23 }, (_, i) => [
        { type: 'tool_use', content: 'read_file', metadata: { id: `read-${i}`, input: { path: `${i}.txt` } } },
        { type: 'tool_result', content: '资料', metadata: { tool_use_id: `read-${i}` } },
      ]).flat(),
    ];
    await act(async () => root.render(
      <ChatMessage message={{ id: 23, from_uid: 2, content: '', created_at: '2026-06-09T00:00:00Z' }}
        workingOnly workingMessages={workingMessages} executionState={executionState} senderIsBot senderName="CatsCo" />,
    ));

    const toggle = container.querySelector('.v3-working-toggle');
    expect(toggle.querySelector('.v3-working-summary').textContent).toBe('23 项');
    expect(toggle.querySelectorAll('.cc-agent-reply-dots > span')).toHaveLength(executionState === 'running' ? 5 : 0);
    expect(toggle.getAttribute('aria-label')).toBe(`执行详情 23 项，${label}，展开任务步骤`);
    expect(container.textContent).not.toContain('0/4');
    await act(async () => Simulate.click(toggle));
    expect(container.querySelector('.v3-working-steps > h4').textContent).toBe('工具调用 · 23 项');
    const olderToggle = container.querySelector('.v3-working-steps-toggle');
    expect(olderToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(olderToggle?.textContent).toBe('展开更早的 22 项');
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    expect(container.querySelector('.v3-wpi-tool-desc')?.textContent).toBe('22.txt');
    await act(async () => Simulate.click(olderToggle));
    expect(olderToggle.getAttribute('aria-expanded')).toBe('true');
    expect(olderToggle.textContent).toBe('收起更早的 22 项');
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(23);
    expect(container.querySelector('.v3-wpi-plan-count').textContent).toBe(checked ? `${checked}/4 已勾选` : '4 项 · 暂无完成记录');
    expect(container.querySelectorAll('.v3-wpi-plan-step.completed')).toHaveLength(checked);
    await act(async () => Simulate.click(olderToggle));
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    await act(async () => Simulate.click(olderToggle));
    await act(async () => Simulate.click(toggle));
    expect(container.querySelector('.v3-working-details-inline')).toBeNull();
    await act(async () => Simulate.click(toggle));
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    expect(container.querySelector('.v3-working-steps-toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the latest step across refreshes and clears older-step expansion at boundaries', async () => {
    const message = { id: 24, from_uid: 2, content: '', created_at: '2026-06-09T00:00:00Z' };
    const steps = (count) => Array.from({ length: count }, (_, i) => [
      { type: 'tool_use', content: 'read_file', metadata: { id: `read-${i}`, input: { path: `${i}.txt` } } },
      { type: 'tool_result', content: '资料', metadata: { tool_use_id: `read-${i}` } },
    ]).flat();
    const render = (workingMessages) => root.render(<ChatMessage message={message}
      workingOnly workingMessages={workingMessages} executionState="running"
      isSelf={false} isGroup={false} senderName="CatsCo" senderIsBot />);
    await act(async () => render(steps(4)));
    await act(async () => Simulate.click(container.querySelector('.v3-working-toggle')));
    const toggle = container.querySelector('.v3-working-steps-toggle');
    expect(toggle.textContent).toBe('展开更早的 3 项');
    await act(async () => Simulate.click(toggle));
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(4);
    expect(container.querySelectorAll('.v3-wpi-tool-desc')[3]?.textContent).toBe('3.txt');

    // A refreshed list with one step drops the older-step control and resets it.
    await act(async () => render(steps(1)));
    expect(container.querySelector('.v3-working-steps-toggle')).toBeNull();
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    await act(async () => render(steps(4)));
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    expect(container.querySelector('.v3-working-steps-toggle')?.getAttribute('aria-expanded')).toBe('false');

    // New steps during a reconnect keep the newest step visible while collapsed.
    await act(async () => render(steps(5)));
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    expect(container.querySelector('.v3-wpi-tool-desc')?.textContent).toBe('4.txt');
    expect(container.querySelector('.v3-working-steps-toggle')?.textContent).toBe('展开更早的 4 项');

    // Details disappearing and returning must not reopen the old disclosure.
    await act(async () => render([
      { type: 'tool_use', content: 'update_plan', metadata: { id: 'plan', input: { steps: [{ step: '继续', status: 'completed' }] } } },
      { type: 'tool_result', content: '计划已更新', metadata: { tool_use_id: 'plan' } },
    ]));
    expect(container.querySelector('.v3-working-details-inline')).toBeNull();
    await act(async () => render(steps(4)));
    expect(container.querySelector('.v3-working-details-inline')).toBeNull();
    await act(async () => Simulate.click(container.querySelector('.v3-working-toggle')));
    expect(container.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
  });

  it('replaces earlier plan snapshots in place and marks the completed working process once', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 22,
            from_uid: 2,
            content: '',
            created_at: '2026-06-09T00:00:00Z',
          }}
          workingMessages={[
            {
              type: 'tool_use',
              content: 'update_plan',
              metadata: {
                id: 'plan-1',
                input: {
                  steps: [
                    { status: 'in_progress', step: '实现功能' },
                    { status: 'pending', step: '运行测试' },
                  ],
                },
              },
            },
            {
              type: 'tool_result',
              content: '计划已更新：0/2 已完成',
              metadata: { tool_use_id: 'plan-1' },
            },
            {
              type: 'tool_use',
              content: 'execute_shell',
              metadata: {
                id: 'shell-1',
                input: { command: 'npm test' },
              },
            },
            {
              type: 'tool_result',
              content: 'Tests passed',
              metadata: { tool_use_id: 'shell-1' },
            },
            {
              type: 'tool_use',
              content: 'update_plan',
              metadata: {
                id: 'plan-2',
                input: {
                  steps: [
                    { status: 'completed', step: '实现功能' },
                    { status: 'completed', step: '运行测试' },
                  ],
                },
              },
            },
            {
              type: 'tool_result',
              content: '计划已更新：2/2 已完成',
              metadata: { tool_use_id: 'plan-2' },
            },
          ]}
          workingOnly
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-working-label')?.textContent).toBe('已完成');
    expect(container.querySelector('.v3-working-summary')?.textContent).toBe('1 项');
    expect(container.querySelector('.v3-message')?.classList.contains('is-working')).toBe(false);
    expect(container.querySelector('.v3-message')?.classList.contains('is-complete')).toBe(true);
    expect(container.querySelectorAll('.v3-wpi-plan')).toHaveLength(1);
    expect(container.querySelector('.v3-wpi-plan-count')?.textContent).toBe('2/2 已勾选');
    expect(container.querySelectorAll('.v3-wpi-plan-step.completed')).toHaveLength(2);
    expect(container.querySelector('.v3-working-steps')).toBeNull();
    expect(container.querySelector('.v3-working-plan')?.classList.contains('is-after-details')).toBe(false);
    expect(container.querySelector('.v3-working-hint')).toBeNull();

    const processToggle = container.querySelector('.v3-working-toggle');
    await act(async () => {
      Simulate.click(processToggle);
      await Promise.resolve();
    });

    expect(container.querySelectorAll('.v3-wpi-plan')).toHaveLength(1);
    const persistentPlan = container.querySelector('.v3-working-plan');
    const inlineDetails = container.querySelector('.v3-working-details-inline');
    expect(inlineDetails).not.toBeNull();
    expect(inlineDetails?.parentElement).toBe(processToggle.closest('.cc-execution-disclosure'));
    expect(processToggle.compareDocumentPosition(inlineDetails) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(inlineDetails?.compareDocumentPosition(persistentPlan) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(persistentPlan?.classList.contains('is-after-details')).toBe(true);
    expect(inlineDetails?.querySelectorAll('.v3-wpi-tool-name')).toHaveLength(1);
    expect(inlineDetails?.querySelector('.v3-wpi-tool-name')?.textContent).toBe('运行命令');
    expect(inlineDetails?.querySelector('.v3-wpi-tool-name')?.getAttribute('title')).toBe('execute_shell');
  });

  it('animates only steps that become completed while the plan is mounted', async () => {
    vi.useFakeTimers();
    const renderPlan = async (status, extraCompleted = false) => {
      await act(async () => root.render(
        <ChatMessage
          message={{ id: 22, from_uid: 2, content: '', created_at: '2026-06-09T00:00:00Z' }}
          workingMessages={[{
            type: 'tool_use', content: 'update_plan',
            metadata: { id: `plan-${status}`, input: { steps: [
              { status: 'completed', step: '已有完成步骤' },
              { status, step: '实时更新步骤' },
              ...(extraCompleted ? [{ status: 'completed', step: '补充历史步骤' }] : []),
            ] } },
          }]}
          workingOnly isSelf={false} isGroup={false} senderName="CatsCo"
        />,
      ));
    };
    await renderPlan('in_progress');
    expect(container.querySelector('.is-just-completed')).toBeNull();
    await renderPlan('completed', true);
    expect(container.querySelectorAll('.is-just-completed')).toHaveLength(1);
    expect(container.querySelector('.is-just-completed').textContent).toBe('实时更新步骤');
    await act(async () => vi.advanceTimersByTime(320));
    expect(container.querySelector('.is-just-completed')).toBeNull();
    await renderPlan('completed', true);
    expect(container.querySelector('.is-just-completed')).toBeNull();
    await act(async () => root.render(null));
    await renderPlan('completed', true);
    expect(container.querySelector('.is-just-completed')).toBeNull();
  });

  it.each(['light', 'dark', 'liquid', 'liquid-green'])(
    'expands a finished turn below the original avatar at full width in %s', async (theme) => {
      applyDocumentTheme(theme);
      const styles = ['src/widgets/chat-activity.css', 'src/css/catsco-liquid-messages.css']
        .map(path => readFileSync(resolve(process.cwd(), path), 'utf8')).join('\n');
      const blocks = Array.from({ length: 4 }, (_, i) => ({
        type: 'tool_use', name: 'read_file', id: `read-${i}`, input: { path: `${i}.txt` },
      }));
      blocks.push({ type: 'text', text: '处理完成。' });
      await act(async () => root.render(<>
        <style>{styles}</style>
        <ChatMessage message={{ id: 28, content_blocks: blocks }}
          senderName="Saturday" senderIsBot executionState="replied" />
      </>));

      const identity = container.querySelector('.cc-execution-identity');
      const avatar = identity.querySelector('[data-testid="avatar"]');
      expect(avatar).not.toBeNull();
      const toggle = identity.querySelector('button[aria-label^="执行详情 4 项"]');
      await act(async () => Simulate.click(toggle));
      expect(container.querySelector('[data-testid="avatar"]')).toBe(avatar);
      const details = document.getElementById(toggle.getAttribute('aria-controls'));
      const disclosure = identity.closest('.cc-execution-disclosure');
      expect(disclosure.firstElementChild).toBe(identity);
      expect(details.parentElement).toBe(disclosure);
      expect(details.hasAttribute('popover')).toBe(false);
      expect(details.querySelectorAll('.v3-wpi-tool-step')).toHaveLength(1);
      const olderToggle = details.querySelector('.v3-working-steps-toggle');
      expect(olderToggle?.textContent).toBe('展开更早的 3 项');
      await act(async () => Simulate.click(olderToggle));
      expect(details.querySelectorAll('.v3-wpi-tool-step')).toHaveLength(4);
      // A flex parent would let a theme's negative order move the list above the avatar.
      expect(getComputedStyle(disclosure).display).toBe('flow-root');
      expect(getComputedStyle(disclosure).inlineSize).toBe('100%');
      expect(getComputedStyle(details).inlineSize).toBe('100%');
      expect(details.compareDocumentPosition(container.querySelector('.v3-message-content'))
        & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await act(async () => Simulate.click(toggle));
      expect(details.isConnected).toBe(false);
      expect(container.querySelector('[data-testid="avatar"]')).toBe(avatar);
    },
  );

  it('summarizes working steps and mounts large tool results only on demand', async () => {
    const longResult = 'result line\n'.repeat(1200);
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 29,
            from_uid: 2,
            content: '',
            created_at: '2026-06-09T00:00:00Z',
          }}
          workingMessages={[
            {
              type: 'tool_use',
              content: 'execute_shell',
              metadata: {
                id: 'shell-1',
                input: { command: 'npm test' },
              },
            },
            {
              type: 'tool_result',
              content: longResult,
              metadata: { tool_use_id: 'shell-1' },
            },
          ]}
          workingOnly
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    const message = container.querySelector('.v3-message');
    const processToggle = container.querySelector('.v3-working-toggle');
    expect(message.classList.contains('is-working')).toBe(true);
    expect(container.querySelector('.v3-working-label')?.textContent).toBe('正在执行');
    expect(processToggle.getAttribute('aria-expanded')).toBe('false');
    expect(processToggle.getAttribute('aria-label')).toContain('展开任务步骤');
    expect(processToggle.getAttribute('aria-controls')).toMatch(/^working-steps-/);
    expect(container.querySelector('.v3-working-summary')?.textContent).toBe('1 项');
    expect(container.querySelector('.v3-wpi-tool-result')).toBeNull();

    await act(async () => {
      Simulate.click(processToggle);
      await Promise.resolve();
    });

    const inlineDetails = container.querySelector('.v3-working-details-inline');
    const resultToggle = inlineDetails?.querySelector('.v3-wpi-tool-header.is-toggle');
    const workingSteps = inlineDetails?.querySelector('.v3-working-steps');
    expect(resultToggle).not.toBeNull();
    expect(workingSteps).not.toBeNull();
    expect(inlineDetails?.parentElement).toBe(processToggle.closest('.cc-execution-disclosure'));
    expect(inlineDetails?.id).toBe(processToggle.getAttribute('aria-controls'));
    expect(resultToggle.getAttribute('aria-expanded')).toBe('false');
    expect(inlineDetails?.querySelector('.v3-wpi-tool-result')).toBeNull();

    await act(async () => {
      Simulate.click(resultToggle);
      await Promise.resolve();
    });

    expect(resultToggle.getAttribute('aria-expanded')).toBe('true');
    expect(inlineDetails?.querySelector('.v3-wpi-tool-result')?.textContent)
      .toContain('result line');

    await act(async () => {
      inlineDetails
        .querySelector('.v3-wpi-code-block.result pre')
        .dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 }));
      await Promise.resolve();
    });

    expect(resultToggle.getAttribute('aria-expanded')).toBe('true');
    expect(inlineDetails?.querySelector('.v3-wpi-tool-result')).not.toBeNull();

    resultToggle.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-working-details-inline')).toBeNull();
    expect(document.activeElement).toBe(processToggle);
  });

  it('uses an explicit completed turn signal and strips the process protocol prefix', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 30,
            from_uid: 2,
            content: '',
            created_at: '2026-06-09T00:00:00Z',
          }}
          workingMessages={[
            {
              type: 'text',
              content: 'AI文本:Checking the implementation.',
              _display_text_role: 'process',
            },
            {
              type: 'tool_use',
              content: 'execute_shell',
              metadata: { id: 'shell-1', input: { command: 'npm test' } },
            },
            {
              type: 'tool_result',
              content: 'Tests passed',
              metadata: { tool_use_id: 'shell-1' },
            },
          ]}
          workingOnly
          workingComplete
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          senderIsBot
        />,
      );
      await Promise.resolve();
    });

    const message = container.querySelector('.v3-message');
    expect(message.classList.contains('is-working')).toBe(false);
    expect(message.classList.contains('is-complete')).toBe(true);
    expect(container.querySelector('.v3-working-label')?.textContent).toBe('已完成');

    await act(async () => {
      Simulate.click(container.querySelector('.v3-working-toggle'));
      await Promise.resolve();
    });

    const expand = container.querySelector('.v3-working-steps-toggle');
    if (expand) await act(async () => Simulate.click(expand));
    expect(container.querySelector('.v3-wpi-narrative')?.textContent)
      .toBe('Checking the implementation.');
    expect(container.textContent).not.toContain('AI文本:');
  });

  it('surfaces only explicit progress messages while preserving their tool details', async () => {
    await act(async () => {
      root.render(<ChatMessage
        message={{ id: 31, content: '', content_blocks: [
          { type: 'thinking', thinking: 'Internal reasoning stays in the details.' },
          { type: 'text', presentation_role: 'process', text: '手机号没找到，我先留空。' },
          { type: 'tool_use', id: 'fill-1', name: 'apply_fields', input: { field: 'name' } },
          { type: 'tool_result', tool_use_id: 'fill-1', content: 'raw result payload' },
          { type: 'text', presentation_role: 'process', text: '姓名填好了，接下来填写工作信息。' },
        ] }} workingOnly isSelf={false} senderIsBot senderName="CatsCo"
      />);
    });
    const conversation = container.querySelector('.cc-working-conversation');
    expect(Array.from(conversation.querySelectorAll('.cc-process-message')).map(node => node.textContent))
      .toEqual(['手机号没找到，我先留空。', '姓名填好了，接下来填写工作信息。']);
    expect(conversation.textContent).not.toContain('Internal reasoning');
    expect(conversation.textContent).not.toContain('raw result payload');
    expect(container.querySelector('.v3-working-details-inline')).toBeNull();
    await act(async () => { Simulate.click(container.querySelector('.v3-working-toggle')); });
    const details = container.querySelector('.v3-working-details-inline');
    expect(details.compareDocumentPosition(conversation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const expand = container.querySelector('.v3-working-steps-toggle');
    expect(expand?.textContent).toContain('展开更早的');
    await act(async () => { Simulate.click(expand); });
    expect(container.querySelector('.v3-wpi-tool-name')?.textContent).toBe('apply_fields');
    expect(container.querySelector('.v3-wpi-narrative.is-thinking')?.textContent).toContain('Internal reasoning');
    expect(container.querySelectorAll('.cc-process-message')).toHaveLength(2);
  });

  it('shows liquid process communication without exposing hidden thinking or duplicating the source text', async () => {
    await act(async () => {
      root.render(<ChatMessage message={{ id: 33, type: 'text', content: 'AI文本:我先核对资料。' }}
        workingMessages={[
          { id: 33, type: 'text', content: 'AI文本:我先核对资料。' },
          { id: 34, type: 'thinking', content: 'private reasoning' },
        ]} workingOnly executionState="running" showThinking={false} isSelf={false} senderIsBot senderName="CatsCo" />);
    });
    expect(container.querySelector('.cc-process-message').textContent).toBe('我先核对资料。');
    expect(container.querySelectorAll('.v3-message-content')).toHaveLength(0);
    expect(container.textContent).not.toContain('private reasoning');
    expect(container.querySelector('.v3-working-toggle')).toBeNull();
    expect(container.querySelectorAll('.cc-agent-reply-dots > span')).toHaveLength(5);
  });

  it.each(['idle', 'disconnected', 'reconnecting', 'stopping', 'stop-requested', 'replied'])(
    'updates a mounted conversation to %s without keeping running dots', async (state) => {
      const message = { id: 35, content: '', content_blocks: [
        { type: 'text', presentation_role: 'process', text: '公司已填好，手机号留空。' },
        { type: 'tool_use', id: 'plan-1', name: 'update_plan', input: { plan: [{ step: '填表', status: 'completed' }] } },
        { type: 'tool_result', tool_use_id: 'plan-1', content: 'done' },
      ] };
      const render = executionState => root.render(<ChatMessage message={message} workingOnly executionState={executionState}
        isSelf={false} senderIsBot senderName="CatsCo" />);
      await act(async () => render('running'));
      expect(container.querySelectorAll('.cc-agent-reply-dots > span')).toHaveLength(5);
      await act(async () => render(state));
      expect(container.querySelector('.cc-agent-reply-dots')).toBeNull();
      expect(container.querySelector('.v3-working-process').dataset.executionState).toBe(state);
      expect(container.querySelector('.v3-working-label').textContent).not.toBe('已完成');
      expect(container.querySelector('.cc-process-message').textContent).toBe('公司已填好，手机号留空。');
    },
  );

  it('stops running decoration when a task becomes stale', async () => {
    const message = { id: 36, content: '', content_blocks: [
      { type: 'text', presentation_role: 'process', text: '公司已填好，手机号留空。' },
      { type: 'tool_use', id: 'plan-1', name: 'update_plan', input: { plan: [{ step: '填表', status: 'completed' }] } },
      { type: 'tool_result', tool_use_id: 'plan-1', content: 'done' },
    ] };
    const render = executionState => root.render(<ChatMessage message={message} workingOnly executionState={executionState}
      isSelf={false} senderIsBot senderName="CatsCo" />);
    await act(async () => render('running'));
    expect(container.querySelectorAll('.cc-agent-reply-dots > span')).toHaveLength(5);
    expect(container.querySelector('.v3-working-process').classList.contains('is-running')).toBe(true);
    await act(async () => render('stale'));
    expect(container.querySelector('.cc-agent-reply-dots')).toBeNull();
    expect(container.querySelector('.v3-working-process').classList.contains('is-finished')).toBe(true);
    expect(container.querySelector('.v3-working-process').classList.contains('is-running')).toBe(false);
    expect(container.querySelector('.v3-working-label').textContent).toBe('任务已自动中止');
  });

  it('keeps a Tide pause local to the quiet wait and resets on reply or disconnection', async () => {
    vi.useFakeTimers();
    const show = (replyPending, extra = {}) => act(async () => root.render(
      <ChatMessage tide senderIsBot isSelf={false} senderName="小巴"
        message={{ id: 'wait', content: '' }} replyPending={replyPending} {...extra} />));
    const tick = ms => act(async () => vi.advanceTimersByTime(ms));
    await show('waiting');
    expect(container.querySelector('svg.tide-cat')).toBeTruthy();
    await tick(2499);
    expect(container.textContent).toContain('正在思考');
    await tick(1);
    expect(container.querySelector('.tide-aside')?.textContent).toBe('嗯……');
    expect(container.querySelector('.tide-wait-label').textContent).toBe('正在思考');
    await show('reconnecting');
    expect(container.querySelector('.tide-aside')).toBeNull();
    await show('waiting');
    await tick(2400);
    await show(undefined, { message: { id: 22, content: '嗯，我也喜欢。' } });
    await tick(2500);
    expect(container.querySelector('.tide-aside')).toBeNull();
    expect(container.textContent).toContain('嗯，我也喜欢。');
    await show('waiting', { personalTide: false });
    await tick(5000);
    expect(container.querySelector('.tide-aside, svg.tide-cat')).toBeNull();
  });

  it('puts only short Tide chat paragraphs in separate bubbles within one reply', async () => {
    const content = '风吹进来的时候。\n\n我突然不烦了。';
    const show = (text, extra = {}) => act(async () => root.render(
      <ChatMessage tide senderIsBot isSelf={false} senderName="小巴"
        message={{ id: 21, from_uid: 2, content: text }} {...extra} />));
    for (const isGroup of [true, false]) {
      await show(content, { isGroup });
      expect(container.querySelectorAll('.v3-message')).toHaveLength(1);
      expect(container.textContent).not.toContain('已完成');
      expect(Array.from(container.querySelectorAll('.tide-chat-parts > p'), p => p.textContent)).toEqual(content.split('\n\n'));
    }
    for (const extra of [{ isSelf: true }, { senderIsBot: false }, { tide: false }, { executionState: 'failed' }]) {
      await show(content, extra);
      expect(container.querySelector('.tide-chat-parts')).toBeNull();
    }
    for (const text of [content + '\n\n三\n\n四', content + '风'.repeat(115),
      '第一段\n\nhttps://example.com', '第一段\n\n```js\ncode\n```', '第一段\n\n|a|b|\n|---|---|']) {
      await show(text);
      expect(container.querySelector('.tide-chat-parts')).toBeNull();
    }
    await show(content, { senderAvatarUrl: '/mine.png' });
    expect(container.querySelector('svg.tide-cat')).toBeNull();
  });

  it('shows thinking under the assistant name, then keeps one liquid surface for the reply', async () => {
    const advance = controlReplyFrames();
    document.documentElement.dataset.theme = 'liquid';
    const render = (message, replyPending) => root.render(<ChatMessage message={message} replyPending={replyPending}
      isSelf={false} senderIsBot senderName="CatsCo" onRegenerate={() => {}} />);
    await act(async () => render({ id: 'waiting', content: '' }, 'waiting'));
    const identity = container.querySelector('.cc-execution-identity-labels');
    expect(identity.querySelector('.v3-msg-name').textContent).toBe('CatsCo');
    const status = identity.querySelector('.v3-working-status[role="status"]');
    expect(status.textContent).toBe('正在思考');
    expect(status.querySelectorAll('.cc-agent-reply-dots > span')).toHaveLength(5);
    expect(container.querySelector('.v3-message-content')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.v3-message-actions')).toBeNull();
    await act(async () => render({ id: 'stream:1', content: '公司已填好。', _streaming: true }));
    const surface = container.querySelector('.v3-message-text');
    expect(container.querySelector('.cc-execution-identity-labels')).toBe(identity);
    expect(container.querySelector('.v3-working-status')).toBe(status);
    expect(status.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.cc-agent-reply-dots')).toBeNull();
    expect(container.querySelector('.oc-streaming-cursor')).toBeNull();
    expect(surface.textContent).toBe('');
    await act(async () => render({ id: 'stream:1', content: '公司已填好。手机号留空。', _streaming: true }));
    expect(container.querySelector('.v3-message-text')).toBe(surface);
    expect(surface.textContent).toBe('');
    expect(container.querySelector('.v3-message-actions')).toBeNull();
    await act(async () => render({ id: 44, content: '公司已填好。手机号留空。' }));
    expect(container.querySelector('.v3-message-text')).toBe(surface);
    expect(container.querySelector('.cc-execution-identity-labels')).toBe(identity);
    expect(container.querySelector('.v3-working-status')).toBe(status);
    expect(status.getAttribute('aria-hidden')).toBe('true');
    expect(status.textContent).toBe('');
    expect(surface.textContent).toBe('');
    expect(container.querySelector('.v3-message-actions')).toBeNull();
    await advance(25);
    expect(surface.textContent).toBe('公司已填好。手机号留空。');
    expect(status.getAttribute('aria-hidden')).toBeNull();
    expect(status.textContent).toBe('已完成');
    expect(container.querySelector('.cc-reply-new-text')).toBeNull();
    expect(container.querySelector('.v3-message-footer')).not.toBeNull();
    expect(container.querySelector('button[aria-label="重新生成"]')).not.toBeNull();
  });

  it('drains received markdown after final delivery without dumping the queue', async () => {
    const advance = controlReplyFrames();
    document.documentElement.dataset.theme = 'liquid';
    const render = (content, streaming = true) => root.render(<ChatMessage
      message={{ id: 45, content, _streaming: streaming }} isSelf={false} senderIsBot senderName="CatsCo" />);
    await act(async () => render('**先核对资料**'));
    expect(container.querySelector('.v3-message-text').textContent).toBe('');
    await act(async () => render('**先核对资料**，手机号留空。'));
    expect(container.querySelector('.v3-message-text').textContent).toBe('');
    await act(async () => render('**先核对资料**，手机号留空。', false));
    expect(container.querySelector('.v3-message-text').textContent).toBe('');
    await advance(30);
    expect(container.querySelector('.cc-reply-new-text')).toBeNull();
    expect(container.querySelector('.oc-markdown').textContent).toBe('**先核对资料**，手机号留空。');
  });

  it('keeps the Agent avatar static and defers its actions outside liquid light during streaming', async () => {
    document.documentElement.dataset.theme = 'liquid';
    document.documentElement.dataset.liquidVariant = 'green';
    await act(async () => root.render(<ChatMessage message={{ id: 46, content: '正在回复', _streaming: true }}
      isSelf={false} senderIsBot senderName="CatsCo" />));
    expect(container.querySelector('.oc-streaming-cursor')).toBeNull();
    expect(container.querySelector('.v3-message-actions')).toBeNull();
    expect(container.querySelector('.v3-message').classList.contains('is-working')).toBe(false);
    expect(container.querySelector('.cc-reply-new-text')).toBeNull();
  });

  it('keeps the live header in place when the final reply adds a quote and a file', async () => {
    const render = (message, replyPending) => root.render(<ChatMessage message={message} replyPending={replyPending}
      replyArriving={!replyPending} isSelf={false} senderIsBot senderName="CatsCo" />);
    await act(async () => render({ id: 'waiting', content: '' }, 'waiting'));
    const identity = container.querySelector('.cc-execution-identity');
    await act(async () => render({ id: 46, content: '', reply_to: 30, content_blocks: [
      { type: 'file', payload: { name: '报告.pdf', url: '/uploads/files/report.pdf' } },
    ] }));
    expect(container.querySelector('.cc-execution-identity')).toBe(identity);
    expect(identity.querySelector('.v3-working-status').textContent).toBe('已完成');
    const quote = container.querySelector('.v3-inline-reply');
    expect(quote.previousElementSibling.contains(identity)).toBe(true);
    expect(container.querySelector('.v3-message-content').textContent).toContain('报告.pdf');
  });

  it('does not show a second typing indicator beside a streaming process bubble', async () => {
    document.documentElement.dataset.theme = 'liquid';
    await act(async () => root.render(<ChatMessage message={{ id: 47, content: '' }}
      workingMessages={[{ id: 'stream:process', type: 'text', content: '我先核对资料。', _streaming: true,
        metadata: { presentation_role: 'process' } }]}
      executionState="running" workingOnly isSelf={false} senderIsBot senderName="CatsCo" />));
    expect(container.querySelector('.cc-process-message').textContent).toBe('');
    expect(container.querySelector('.cc-agent-reply-dots')).toBeNull();
  });

  it('does not report a stopped execution as complete', async () => {
    await act(async () => {
      root.render(<ChatMessage
        message={{ id: 32, content: '', _stopped: true, content_blocks: [
          { type: 'text', presentation_role: 'process', text: '我先核对资料。' },
          { type: 'tool_use', id: 'read-1', name: 'read_page_context' },
        ] }} workingOnly isSelf={false} senderIsBot senderName="CatsCo"
      />);
    });
    expect(container.querySelector('.v3-working-label')?.textContent).toBe('已停止');
    expect(container.querySelector('.v3-message').classList.contains('is-working')).toBe(false);
    expect(container.querySelector('.v3-message').classList.contains('is-complete')).toBe(false);
  });

  it('opens external HTML files instead of fetching them into the preview panel', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 3,
            from_uid: 2,
            content: '[文件] report.html',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'report.html',
                url: 'https://example.com/report.html',
                size: 2048,
                mime_type: 'text/html',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(window.open).toHaveBeenCalledWith('https://example.com/report.html', '_blank');
    expect(container.querySelector('.v3-file-preview-panel')).toBeNull();
  });

  it('constructs the first managed Artifact preview from its immutable version URL', () => {
    const preview = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      title: '课堂小游戏',
      url: 'https://agent-440.artifacts.catsco.fun:19991/artifacts/lesson-game/latest/',
      publish_version: 2,
      agent_uid: 440,
    });
    expect(preview.url).toBe(
      'https://agent-440.artifacts.catsco.fun:19991/artifacts/lesson-game/v2/',
    );
  });

  it('renders a registry-matched Artifact URL as a card and previews the remote page in the side panel', async () => {
    const artifact = {
      id: 'lesson-game',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      publish_version: 2,
    };
    const onOpenRemoteArtifactFullscreen = vi.fn();
    const onRemoteArtifactFrameChange = vi.fn();
    const previewURL = 'https://artifacts.example.test/by-agent/440/lesson-game/v2/';
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 30,
            from_uid: 440,
            content: `[artifact-link-test](${artifact.url})`,
            created_at: '2026-07-27T00:00:00Z',
          }}
          knownArtifacts={[artifact]}
          onOpenRemoteArtifactFullscreen={onOpenRemoteArtifactFullscreen}
          onRemoteArtifactFrameChange={onRemoteArtifactFrameChange}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-message-artifact-list')).not.toBeNull();
    expect(container.querySelector('.v3-attachment-name').textContent).toBe('课堂小游戏');
    expect(container.querySelector('.v3-attachment-size').textContent).toContain('v2');
    expect(container.querySelector('.oc-artifact-source-link')).not.toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });

    expect(global.fetch).not.toHaveBeenCalled();
    const panel = container.querySelector('.v3-file-preview-panel');
    expect(panel).not.toBeNull();
    const frame = panel.querySelector('iframe.v3-file-preview-frame');
    expect(frame.getAttribute('src')).toBe(previewURL);
    expect(frame.getAttribute('sandbox')).toContain('allow-same-origin');
    expect(frame.hasAttribute('credentialless')).toBe(true);
    const fullscreenButton = panel.querySelector('button[aria-label="在新标签页打开"]');
    expect(fullscreenButton).not.toBeNull();
    expect(container.querySelector('.v3-artifact-action[href]')).toBeNull();
    expect(panel.querySelector('.v3-remote-artifact-preview-state').textContent).toContain('正在加载');

    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    expect(panel.querySelector('.v3-remote-artifact-preview-state')).toBeNull();
    const firstBinding = onRemoteArtifactFrameChange.mock.calls.at(-1)?.[0];
    expect(firstBinding?.artifactId).toBe('lesson-game');
    expect(firstBinding?.signal?.aborted).toBe(false);

    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    expect(firstBinding.signal.aborted).toBe(true);
    expect(onRemoteArtifactFrameChange.mock.calls.at(-1)?.[0]).toBeNull();
    expect(panel.querySelector('.v3-remote-artifact-preview-state.error').textContent).toContain('预览加载失败');
    await act(async () => Simulate.click(
      panel.querySelector('.v3-remote-artifact-preview-state.error button'),
    ));
    expect(onOpenRemoteArtifactFullscreen).toHaveBeenCalledWith(expect.objectContaining({
      artifact_id: 'lesson-game',
      publish_version: 2,
      url: previewURL,
    }));
  });

  it('keeps the current Artifact visible until the hidden refresh frame answers through the page bridge', async () => {
    const current = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      publish_version: 2,
    });
    const pending = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/?artifact_version=3',
      publish_version: 3,
    });
    const onReady = vi.fn();
    const onFailed = vi.fn();
    function RefreshHarness() {
      const [activeFile, setActiveFile] = React.useState(current);
      const [pendingFile, setPendingFile] = React.useState(pending);
      return (
        <FilePreviewPanel
          file={activeFile}
          pendingRemoteArtifactFile={pendingFile}
          onRemoteArtifactRefreshReady={(candidate) => {
            onReady(candidate);
            setActiveFile(candidate);
            setPendingFile(null);
          }}
          onRemoteArtifactRefreshFailed={onFailed}
          onClose={vi.fn()}
        />
      );
    }

    await act(async () => {
      root.render(<RefreshHarness />);
      await flushAsync();
    });

    const visibleFrame = container.querySelector('iframe[title="Cloud Artifact Preview"]');
    const refreshFrame = container.querySelector('iframe[title="Cloud Artifact Refresh Check"]');
    expect(visibleFrame?.getAttribute('src')).toBe(current.url);
    expect(refreshFrame?.getAttribute('src')).toBe(pending.url);

    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe('https://artifacts.example.test');
        const event = new Event('message');
        Object.defineProperties(event, {
          source: { value: frameWindow },
          origin: { value: 'https://artifacts.example.test' },
          data: {
            value: {
              type: 'catsco.artifact.context.response.v1',
              request_id: message.request_id,
              context: {
                contract_version: 'catsco.artifact-page-context.v1',
                observed_at: '2026-08-07T12:00:00Z',
                title: '课堂小游戏',
                location: { pathname: '/by-agent/440/lesson-game/latest/' },
              },
            },
          },
        });
        window.dispatchEvent(event);
      },
    };
    Object.defineProperty(refreshFrame, 'contentWindow', {
      configurable: true,
      value: frameWindow,
    });

    await act(async () => {
      Simulate.load(refreshFrame);
      await flushAsync();
    });

    expect(onReady).toHaveBeenCalledWith(pending);
    expect(onFailed).not.toHaveBeenCalled();
    const promotedFrame = container.querySelector('iframe[title="Cloud Artifact Preview"]');
    expect(promotedFrame).toBe(refreshFrame);
    expect(promotedFrame.getAttribute('src')).toBe(pending.url);
    expect(visibleFrame.isConnected).toBe(false);
    expect(container.querySelector('iframe[title="Cloud Artifact Refresh Check"]')).toBeNull();
  });

  it('replays a refresh-frame load that occurs before the passive attempt effect', async () => {
    const current = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      publish_version: 2,
    });
    const pending = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/?artifact_version=3',
      publish_version: 3,
    });
    const onReady = vi.fn();
    const onFailed = vi.fn();

    function EarlyLoadTrigger({ enabled }) {
      React.useLayoutEffect(() => {
        if (!enabled) return;
        const refreshFrame = container.querySelector('iframe[title="Cloud Artifact Refresh Check"]');
        const frameWindow = {
          postMessage(message, targetOrigin) {
            expect(targetOrigin).toBe('https://artifacts.example.test');
            const event = new Event('message');
            Object.defineProperties(event, {
              source: { value: frameWindow },
              origin: { value: 'https://artifacts.example.test' },
              data: {
                value: {
                  type: 'catsco.artifact.context.response.v1',
                  request_id: message.request_id,
                  context: {
                    contract_version: 'catsco.artifact-page-context.v1',
                    observed_at: '2026-08-10T12:00:00Z',
                    title: '课堂小游戏',
                  },
                },
              },
            });
            window.dispatchEvent(event);
          },
        };
        Object.defineProperty(refreshFrame, 'contentWindow', {
          configurable: true,
          value: frameWindow,
        });
        Simulate.load(refreshFrame);
      }, [enabled]);
      return null;
    }

    function EarlyLoadHarness() {
      const [pendingFile, setPendingFile] = React.useState(null);
      React.useEffect(() => {
        setPendingFile(pending);
      }, []);
      return (
        <>
          <FilePreviewPanel
            file={current}
            pendingRemoteArtifactFile={pendingFile}
            onRemoteArtifactRefreshReady={onReady}
            onRemoteArtifactRefreshFailed={onFailed}
            onClose={vi.fn()}
          />
          <EarlyLoadTrigger enabled={Boolean(pendingFile)} />
        </>
      );
    }

    await act(async () => {
      root.render(<EarlyLoadHarness />);
      await flushAsync();
    });

    expect(onReady).toHaveBeenCalledWith(pending);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('does not let an old same-key refresh attempt settle its replacement', async () => {
    const current = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      publish_version: 2,
    });
    const pendingA = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/?artifact_version=3',
      publish_version: 3,
    });
    const pendingB = createCloudArtifactPreviewFile({
      id: 'lesson-game',
      agent_uid: 440,
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/?artifact_version=3',
      publish_version: 3,
    });
    const onReady = vi.fn();
    const onFailed = vi.fn();
    const responders = [];
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe('https://artifacts.example.test');
        responders.push(() => {
          const event = new Event('message');
          Object.defineProperties(event, {
            source: { value: frameWindow },
            origin: { value: 'https://artifacts.example.test' },
            data: {
              value: {
                type: 'catsco.artifact.context.response.v1',
                request_id: message.request_id,
                context: {
                  contract_version: 'catsco.artifact-page-context.v1',
                  observed_at: '2026-08-10T12:00:00Z',
                  title: '课堂小游戏',
                },
              },
            },
          });
          window.dispatchEvent(event);
        });
      },
    };
    let replacePending = null;
    function RefreshHarness() {
      const [pendingFile, setPendingFile] = React.useState(pendingA);
      replacePending = () => setPendingFile(pendingB);
      return (
        <FilePreviewPanel
          file={current}
          pendingRemoteArtifactFile={pendingFile}
          onRemoteArtifactRefreshReady={onReady}
          onRemoteArtifactRefreshFailed={onFailed}
          onClose={vi.fn()}
        />
      );
    }

    await act(async () => {
      root.render(<RefreshHarness />);
      await flushAsync();
    });
    let refreshFrame = container.querySelector('iframe[title="Cloud Artifact Refresh Check"]');
    Object.defineProperty(refreshFrame, 'contentWindow', {
      configurable: true,
      value: frameWindow,
    });
    await act(async () => {
      Simulate.load(refreshFrame);
      await flushAsync();
    });
    expect(responders).toHaveLength(1);

    await act(async () => {
      replacePending();
      await flushAsync();
    });
    refreshFrame = container.querySelector('iframe[title="Cloud Artifact Refresh Check"]');
    await act(async () => {
      Simulate.load(refreshFrame);
      await flushAsync();
    });
    expect(responders).toHaveLength(2);

    await act(async () => {
      responders[0]();
      await flushAsync();
    });
    expect(onReady).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();

    await act(async () => {
      responders[1]();
      await flushAsync();
    });
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onReady.mock.calls[0][0]).toBe(pendingB);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('rejects an onLoad-only refresh frame when the Artifact page bridge does not answer', async () => {
    vi.useFakeTimers();
    try {
      const current = createCloudArtifactPreviewFile({
        id: 'lesson-game',
        agent_uid: 440,
        title: '课堂小游戏',
        url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
        publish_version: 2,
      });
      const pending = createCloudArtifactPreviewFile({
        id: 'lesson-game',
        agent_uid: 440,
        title: '课堂小游戏',
        url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/?artifact_version=3',
        publish_version: 3,
      });
      const onReady = vi.fn();
      const onFailed = vi.fn();

      await act(async () => {
        root.render(
          <FilePreviewPanel
            file={current}
            pendingRemoteArtifactFile={pending}
            onRemoteArtifactRefreshReady={onReady}
            onRemoteArtifactRefreshFailed={onFailed}
            onClose={vi.fn()}
          />,
        );
        await flushAsync();
      });

      const visibleFrame = container.querySelector('iframe[title="Cloud Artifact Preview"]');
      const refreshFrame = container.querySelector('iframe[title="Cloud Artifact Refresh Check"]');
      Object.defineProperty(refreshFrame, 'contentWindow', {
        configurable: true,
        value: { postMessage: vi.fn() },
      });

      await act(async () => {
        Simulate.load(refreshFrame);
        await vi.advanceTimersByTimeAsync(1200);
        await flushAsync();
      });

      expect(onReady).not.toHaveBeenCalled();
      expect(onFailed).toHaveBeenCalledWith(pending);
      expect(visibleFrame.getAttribute('src')).toBe(current.url);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses the side preview external-open action and returns to the managed Artifact list', async () => {
    const artifact = {
      id: 'managed-game',
      title: 'Managed Game',
      url: 'https://artifacts.example.test/by-agent/440/managed-game/latest/',
      publish_version: 3,
    };
    const onBack = vi.fn();
    const onClose = vi.fn();
    const onOpenRemoteArtifactFullscreen = vi.fn();

    await act(async () => {
      root.render(
        <FilePreviewPanel
          file={createCloudArtifactPreviewFile(artifact)}
          onBack={onBack}
          onClose={onClose}
          onOpenRemoteArtifactFullscreen={onOpenRemoteArtifactFullscreen}
        />,
      );
      await Promise.resolve();
    });

    const panel = container.querySelector('.v3-file-preview-panel');
    const externalButton = panel.querySelector('button[aria-label="在新标签页打开"]');
    expect(externalButton).not.toBeNull();
    expect(panel.querySelector('a[download]')).toBeNull();

    await act(async () => Simulate.click(externalButton));
    expect(onOpenRemoteArtifactFullscreen).toHaveBeenCalledWith(expect.objectContaining({
      artifact_id: 'managed-game',
      publish_version: 3,
      url: 'https://artifacts.example.test/by-agent/440/managed-game/v3/',
    }));

    await act(async () => {
      Simulate.click(panel.querySelector('button[aria-label="返回云文件"]'));
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('previews a same-origin registry Artifact in the side panel with an opaque sandbox', async () => {
    const artifactURL = new URL('/artifacts/by-agent/440/same-origin/latest/', window.location.origin).toString();
    const previewURL = 'http://localhost:3000/artifacts/by-agent/440/same-origin/v1/';
    const artifact = {
      id: 'same-origin',
      title: 'Same-origin artifact',
      kind: 'html',
      url: artifactURL,
      publish_version: 1,
    };
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 37,
            from_uid: 440,
            content: `Published: ${artifactURL}`,
            created_at: '2026-07-27T00:00:00Z',
          }}
          knownArtifacts={[artifact]}
        />,
      );
      await Promise.resolve();
    });

    const previewButton = container.querySelector('.v3-artifact-actions button');
    expect(previewButton.disabled).toBe(false);

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });

    expect(window.open).not.toHaveBeenCalled();
    const panel = container.querySelector('.v3-file-preview-panel');
    expect(panel).not.toBeNull();
    const frame = panel.querySelector('iframe.v3-file-preview-frame');
    const frameURL = new URL(frame?.getAttribute('src'));
    expect(`${frameURL.origin}${frameURL.pathname}${frameURL.search}`).toBe(previewURL);
    expect(frameURL.hash).toContain('catsco_bridge_nonce=');
    expect(frame?.getAttribute('srcdoc')).toBeNull();
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-popups allow-modals');
    expect(frame?.hasAttribute('credentialless')).toBe(true);
  });

  it('invalidates the opaque bridge when the preview iframe loads a second document', async () => {
    const artifactURL = new URL('/artifacts/by-agent/440/reloadable/latest/', window.location.origin).toString();
    const onBindingChange = vi.fn();
    await act(async () => {
      root.render(
        <FilePreviewPanel
          file={createCloudArtifactPreviewFile({
            id: 'reloadable',
            agent_uid: 440,
            title: 'Reloadable artifact',
            url: artifactURL,
            publish_version: 1,
          })}
          onRemoteArtifactFrameChange={onBindingChange}
          onClose={vi.fn()}
        />,
      );
      await flushAsync();
    });

    const frame = container.querySelector('iframe.v3-file-preview-frame');
    await act(async () => {
      Simulate.load(frame);
      await flushAsync();
    });
    const firstBinding = onBindingChange.mock.calls.at(-1)?.[0];
    expect(firstBinding?.bridge).toBe('catsco.artifact-frame-bridge.v1');
    expect(firstBinding?.bridgeReady).toBe(true);
    expect(firstBinding?.signal?.aborted).toBe(false);

    await act(async () => {
      Simulate.load(frame);
      await flushAsync();
    });
    expect(firstBinding.signal.aborted).toBe(true);
    expect(onBindingChange.mock.calls.at(-1)?.[0]).toBeNull();
    expect(container.querySelector('.v3-remote-artifact-preview-state.error')).not.toBeNull();
  });

  it('aborts the active opaque bridge when the preview unmounts', async () => {
    const artifactURL = new URL('/artifacts/by-agent/440/unmountable/latest/', window.location.origin).toString();
    const onBindingChange = vi.fn();
    await act(async () => {
      root.render(
        <FilePreviewPanel
          file={createCloudArtifactPreviewFile({
            id: 'unmountable',
            agent_uid: 440,
            title: 'Unmountable artifact',
            url: artifactURL,
            publish_version: 1,
          })}
          onRemoteArtifactFrameChange={onBindingChange}
          onClose={vi.fn()}
        />,
      );
      await flushAsync();
    });

    const frame = container.querySelector('iframe.v3-file-preview-frame');
    await act(async () => {
      Simulate.load(frame);
      await flushAsync();
    });
    const binding = onBindingChange.mock.calls.at(-1)?.[0];
    expect(binding?.signal?.aborted).toBe(false);

    await act(async () => {
      root.render(null);
      await flushAsync();
    });

    expect(binding.signal.aborted).toBe(true);
  });

  it('keeps an unknown external URL as an ordinary link', async () => {
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 31,
            from_uid: 440,
            content: '[artifact-link-test](https://artifacts.example.test/by-agent/440/lesson-game/latest/)',
            created_at: '2026-07-27T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          knownArtifacts={[]}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-message-artifact-list')).toBeNull();
    expect(container.querySelector('.oc-markdown a:not(.oc-artifact-source-link)')).not.toBeNull();
  });

  it('does not trust a message payload that declares itself to be a remote Artifact', async () => {
    const externalURL = 'https://example.com/forged-artifact.html';
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 34,
            from_uid: 440,
            content: {
              type: 'file',
              payload: {
                name: 'forged-artifact.html',
                url: externalURL,
                mime_type: 'text/html',
                preview_mode: 'remote-static-artifact',
              },
            },
            created_at: '2026-07-27T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-file-preview-panel')).toBeNull();
    expect(window.open).toHaveBeenCalledWith(externalURL, '_blank');
  });

  it('does not match a known Artifact URL used as the prefix of a different URL', async () => {
    const artifact = {
      id: 'query-game',
      title: 'Query Game',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/query-game/latest/',
    };
    const differentURL = `${artifact.url}?mode=test`;
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 35,
            from_uid: 440,
            content: `调试地址：${differentURL}`,
            created_at: '2026-07-27T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          knownArtifacts={[artifact]}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-message-artifact-list')).toBeNull();
    expect(container.querySelector('.v3-message-content').textContent).toContain(differentURL);
  });

  it('requires a URL token boundary and preserves fragment-specific deep links', async () => {
    const artifact = {
      id: 'boundary-game',
      title: 'Boundary Game',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/boundary-game/latest/',
    };
    const prefixedURL = `prefix${artifact.url}`;
    const fragmentURL = `${artifact.url}#step-2`;
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 36,
            from_uid: 440,
            content: `${prefixedURL}\n${fragmentURL}`,
            created_at: '2026-07-27T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          knownArtifacts={[artifact]}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-message-artifact-list')).toBeNull();
    expect(container.querySelector('.v3-message-content').textContent).toContain(prefixedURL);
    expect(container.querySelector('.v3-message-content').textContent).toContain(fragmentURL);
  });

  it('turns an exact bare Artifact URL into a card', async () => {
    const artifact = {
      id: 'bare-game',
      title: 'Bare URL Game',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/bare-game/latest/',
      publish_version: 1,
    };
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 32,
            from_uid: 440,
            content: `已发布：${artifact.url}。`,
            created_at: '2026-07-27T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          knownArtifacts={[artifact]}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-message-artifact-list')).not.toBeNull();
    expect(container.querySelector('.v3-message-content').textContent).not.toContain(artifact.url);
  });

  it('turns an Artifact URL inside a plain text table into a card', async () => {
    const artifact = {
      id: 'table-game',
      title: 'Table URL Game',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/table-game/latest/',
    };
    await act(async () => {
      root.render(
        <ChatMessage
          message={{
            id: 33,
            from_uid: 440,
            content: [
              '序号 名称 地址 状态',
              `1 游戏 ${artifact.url} 已发布`,
              '2 说明 无 正常',
            ].join('\n'),
            created_at: '2026-07-27T00:00:00Z',
          }}
          isSelf={false}
          isGroup={false}
          senderName="CatsCo"
          knownArtifacts={[artifact]}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-plain-text-table')).not.toBeNull();
    expect(container.querySelector('.oc-plain-text-table').textContent).not.toContain(artifact.url);
    expect(container.querySelector('.v3-message-artifact-list')).not.toBeNull();
  });

  it('previews PDF files without fetching their content', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 4,
            from_uid: 2,
            content: '[文件] report.pdf',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'report.pdf',
                url: '/uploads/files/report.pdf',
                size: 2048,
                mime_type: 'application/pdf',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });

    expect(global.fetch).not.toHaveBeenCalled();
    const panel = container.querySelector('.v3-file-preview-panel');
    expect(panel).not.toBeNull();
    expect(panel.querySelector('.v3-mobile-pdf-preview-mock').dataset.url).toBe('/uploads/files/report.pdf');
    const downloadLink = panel.querySelector('.v3-file-preview-actions a');
    expect(downloadLink.getAttribute('href')).toBe('/uploads/files/report.pdf?download=1&name=report.pdf');
    expect(downloadLink.getAttribute('download')).toBe('report.pdf');
    expect(downloadLink.getAttribute('target')).toBe('_blank');
  });

  it('renders the pdf.js reader for Safari desktop and the iframe viewer elsewhere', async () => {
    const message = {
      id: 46,
      from_uid: 2,
      content: '[文件] safari-report.pdf',
      content_blocks: [{
        type: 'file',
        payload: {
          name: 'safari-report.pdf',
          url: '/uploads/files/safari-report.pdf',
          size: 2048,
          mime_type: 'application/pdf',
        },
      }],
      created_at: '2026-06-09T00:00:00Z',
    };
    const originalUA = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
    const originalMatchMedia = window.matchMedia;
    // Desktop width so the sheet-mode reader is not selected on its own.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    const openPreview = async () => {
      await act(async () => {
        root.render(<PreviewHarness message={message} />);
        await Promise.resolve();
      });
      await act(async () => {
        Simulate.click(container.querySelector('.v3-artifact-main'));
        await Promise.resolve();
      });
      return container.querySelector('.v3-file-preview-panel');
    };

    try {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
      });
      const safariPanel = await openPreview();
      expect(safariPanel).not.toBeNull();
      expect(safariPanel.querySelector('.v3-mobile-pdf-preview-mock').dataset.url)
        .toBe('/uploads/files/safari-report.pdf');
      expect(safariPanel.querySelector('iframe.v3-file-preview-frame')).toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);

      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      });
      const chromePanel = await openPreview();
      expect(chromePanel).not.toBeNull();
      expect(chromePanel.querySelector('iframe.v3-file-preview-frame')).not.toBeNull();
      expect(chromePanel.querySelector('.v3-mobile-pdf-preview-mock')).toBeNull();
    } finally {
      if (originalUA) Object.defineProperty(navigator, 'userAgent', originalUA);
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });

  it('keeps PDF sharing inside the preview and shares the inline URL', async () => {
    const originalShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: share,
    });

    try {
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{
              id: 44,
              from_uid: 2,
              content: '[文件] report.pdf',
              content_blocks: [{
                type: 'file',
                payload: {
                  name: 'report.pdf',
                  url: '/uploads/files/report.pdf',
                  size: 2048,
                  mime_type: 'application/pdf',
                },
              }],
              created_at: '2026-06-09T00:00:00Z',
            }}
          />,
        );
        await flushAsync();
      });

      await act(async () => {
        Simulate.click(container.querySelector('.v3-artifact-main'));
        await flushAsync();
      });

      const panel = container.querySelector('.v3-file-preview-panel');
      const shareButton = panel.querySelector('button[aria-label="分享 PDF"]');
      expect(shareButton).not.toBeNull();
      expect(container.querySelector('.v3-artifact-actions button[aria-label="分享 PDF"]')).toBeNull();
      expect(panel.querySelector('a[download]').getAttribute('href'))
        .toBe('/uploads/files/report.pdf?download=1&name=report.pdf');

      await act(async () => {
        Simulate.click(shareButton);
        await flushAsync();
      });

      expect(share).toHaveBeenCalledWith({
        title: 'report.pdf',
        url: new URL('/uploads/files/report.pdf?preview=1&name=report.pdf', window.location.href).toString(),
      });
    } finally {
      if (originalShare) Object.defineProperty(navigator, 'share', originalShare);
      else delete navigator.share;
    }
  });

  it('keeps HTML sharing inside the preview while preserving the download action', async () => {
    const originalShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: share,
    });

    try {
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{
              id: 45,
              from_uid: 2,
              content: '[文件] report.html',
              content_blocks: [{
                type: 'file',
                payload: {
                  name: 'report.html',
                  url: '/uploads/files/report.html',
                  size: 2048,
                  mime_type: 'text/html',
                },
              }],
              created_at: '2026-06-09T00:00:00Z',
            }}
          />,
        );
        await flushAsync();
      });

      await act(async () => {
        Simulate.click(container.querySelector('.v3-artifact-main'));
        await flushAsync();
      });

      const panel = container.querySelector('.v3-file-preview-panel');
      const shareButton = panel.querySelector('button[aria-label="分享 HTML"]');
      expect(shareButton).not.toBeNull();
      expect(container.querySelector('.v3-artifact-actions button[aria-label^="分享"]')).toBeNull();
      expect(panel.querySelector('a[download]').getAttribute('href'))
        .toBe('/uploads/files/report.html?download=1&name=report.html');

      await act(async () => {
        Simulate.click(shareButton);
        await flushAsync();
      });

      expect(share).toHaveBeenCalledWith({
        title: 'report.html',
        url: new URL('/uploads/files/report.html?preview=1&name=report.html', window.location.href).toString(),
      });
    } finally {
      if (originalShare) Object.defineProperty(navigator, 'share', originalShare);
      else delete navigator.share;
    }
  });

  it('closes the file preview from its backdrop and the Escape key', async () => {
    const message = {
      id: 41,
      from_uid: 2,
      content: '[文件] mobile-report.pdf',
      content_blocks: [{
        type: 'file',
        payload: {
          name: 'mobile-report.pdf',
          url: '/uploads/files/mobile-report.pdf',
          size: 2048,
          mime_type: 'application/pdf',
        },
      }],
      created_at: '2026-06-09T00:00:00Z',
    };

    await act(async () => {
      root.render(<PreviewHarness message={message} />);
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-file-preview-panel')).not.toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('.v3-file-preview-backdrop'));
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-file-preview-panel')).toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-file-preview-panel')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-file-preview-panel')).toBeNull();
  });

  it('makes the narrow file preview modal, traps focus, and restores the chat on close', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((query) => ({
        matches: query === '(max-width: 1024px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    const message = {
      id: 42,
      from_uid: 2,
      content: '[文件] accessible-report.pdf',
      content_blocks: [{
        type: 'file',
        payload: {
          name: 'accessible-report.pdf',
          url: '/uploads/files/accessible-report.pdf',
          size: 2048,
          mime_type: 'application/pdf',
        },
      }],
      created_at: '2026-06-09T00:00:00Z',
    };

    try {
      await act(async () => {
        root.render(<PreviewHarness message={message} />);
        await Promise.resolve();
      });
      const opener = container.querySelector('.v3-artifact-main');
      opener.focus();

      await act(async () => {
        Simulate.click(opener);
        await flushAsync();
      });

      const panel = container.querySelector('.v3-file-preview-panel');
      const chatColumn = container.querySelector('.v3-chat-column');
      const closeButton = panel.querySelector('button[aria-label="关闭预览"]');
      expect(panel.getAttribute('role')).toBe('dialog');
      expect(panel.getAttribute('aria-modal')).toBe('true');
      expect(panel.querySelector('.v3-mobile-pdf-preview-mock').dataset.url).toBe('/uploads/files/accessible-report.pdf');
      expect(panel.querySelector('iframe.v3-file-preview-frame')).toBeNull();
      expect(chatColumn.hasAttribute('inert')).toBe(true);
      expect(chatColumn.getAttribute('aria-hidden')).toBe('true');
      expect(document.activeElement).toBe(closeButton);

      const focusable = panel.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
      focusable[focusable.length - 1].focus();
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await Promise.resolve();
      });
      expect(document.activeElement).toBe(panel.querySelector('.v3-file-preview-drag-handle'));

      const dragHandle = panel.querySelector('.v3-file-preview-drag-handle');
      expect(document.activeElement).toBe(dragHandle);
      await act(async () => {
        Simulate.keyDown(dragHandle, { key: 'Enter' });
        await Promise.resolve();
      });
      expect(panel.className).toContain('is-dismissing');

      await act(async () => {
        Simulate.transitionEnd(panel, { propertyName: 'transform' });
        await Promise.resolve();
      });
      expect(container.querySelector('.v3-file-preview-panel')).toBeNull();
      expect(chatColumn.hasAttribute('inert')).toBe(false);
      expect(chatColumn.hasAttribute('aria-hidden')).toBe(false);
      expect(document.activeElement).toBe(opener);

      const committedFrames = [];
      const observer = new MutationObserver((records) => {
        records.forEach((record) => record.addedNodes.forEach((node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          if (node.matches?.('iframe.v3-file-preview-frame')) committedFrames.push(node);
          committedFrames.push(...node.querySelectorAll?.('iframe.v3-file-preview-frame') || []);
        }));
      });
      observer.observe(container, { childList: true, subtree: true });
      await act(async () => {
        Simulate.click(opener);
        await flushAsync();
      });
      observer.disconnect();

      expect(committedFrames).toHaveLength(0);
      expect(container.querySelector('.v3-mobile-pdf-preview-mock')).not.toBeNull();
      expect(container.querySelector('iframe.v3-file-preview-frame')).toBeNull();
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
    }
  });

  it('dismisses the mobile file preview immediately when reduced motion is requested', async () => {
    const originalMatchMedia = window.matchMedia;
    const matchMedia = vi.fn((query) => ({
      matches: query === '(max-width: 1024px)' || query === '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: matchMedia,
    });

    try {
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{
              id: 43,
              from_uid: 2,
              content: '[文件] reduced-motion-report.pdf',
              content_blocks: [{
                type: 'file',
                payload: {
                  name: 'reduced-motion-report.pdf',
                  url: '/uploads/files/reduced-motion-report.pdf',
                  size: 2048,
                  mime_type: 'application/pdf',
                },
              }],
              created_at: '2026-06-09T00:00:00Z',
            }}
          />,
        );
        await flushAsync();
      });

      await act(async () => {
        Simulate.click(container.querySelector('.v3-artifact-main'));
        await flushAsync();
      });
      const handle = container.querySelector('.v3-file-preview-drag-handle');
      expect(handle).not.toBeNull();

      await act(async () => {
        Simulate.keyDown(handle, { key: 'Enter' });
        await Promise.resolve();
      });

      expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
      expect(container.querySelector('.v3-file-preview-panel')).toBeNull();
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
    }
  });

  it('keeps the desktop file preview as a non-modal side panel', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    try {
      await act(async () => {
        root.render(
          <FilePreviewPanel
            file={{
              name: 'desktop-report.pdf',
              url: '/uploads/files/desktop-report.pdf',
              size: 2048,
              mime_type: 'application/pdf',
            }}
            onClose={vi.fn()}
          />,
        );
        await flushAsync();
      });
      const panel = container.querySelector('.v3-file-preview-panel');
      expect(panel.hasAttribute('role')).toBe(false);
      expect(panel.hasAttribute('aria-modal')).toBe(false);
      expect(panel.querySelector('iframe.v3-file-preview-frame').getAttribute('src')).toBe('/uploads/files/desktop-report.pdf#view=Fit');
      expect(
        panel.querySelector('a[aria-label="在新窗口打开"]').getAttribute('href'),
      ).toBe('/uploads/files/desktop-report.pdf');
      expect(panel.querySelector('.v3-mobile-pdf-preview-mock')).toBeNull();
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
    }
  });

  it('closes the mobile file preview when its handle is dragged down past the threshold', async () => {
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <FilePreviewPanel
          file={{
            name: 'mobile-report.pdf',
            url: '/uploads/files/mobile-report.pdf',
            size: 2048,
            mime_type: 'application/pdf',
          }}
          onClose={onClose}
        />,
      );
      await Promise.resolve();
    });

    const handle = container.querySelector('.v3-file-preview-drag-handle');
    expect(handle).not.toBeNull();

    await act(async () => {
      Simulate.pointerDown(handle, { pointerId: 1, pointerType: 'touch', clientY: 100 });
      Simulate.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientY: 160 });
      Simulate.pointerUp(handle, { pointerId: 1, pointerType: 'touch', clientY: 160 });
      await Promise.resolve();
    });

    const panel = container.querySelector('.v3-file-preview-panel');
    expect(onClose).not.toHaveBeenCalled();
    expect(panel.style.getPropertyValue('--v3-preview-drag-offset')).toBe('0px');

    await act(async () => {
      Simulate.pointerDown(handle, { pointerId: 1, pointerType: 'touch', clientY: 100 });
      Simulate.pointerMove(handle, { pointerId: 1, pointerType: 'touch', clientY: 180 });
      Simulate.pointerUp(handle, { pointerId: 1, pointerType: 'touch', clientY: 180 });
      await Promise.resolve();
    });

    expect(panel.className).toContain('is-dismissing');
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.transitionEnd(panel, { propertyName: 'transform' });
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('switches the side preview when another file card is clicked', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 5,
            from_uid: 2,
            content: '[文件] report.html, summary.md',
            content_blocks: [
              {
                type: 'file',
                payload: {
                  name: 'report.html',
                  url: '/uploads/files/report.html',
                  size: 2048,
                  mime_type: 'text/html',
                },
              },
              {
                type: 'file',
                payload: {
                  name: 'summary.md',
                  url: '/uploads/files/summary.md',
                  size: 1024,
                  mime_type: 'text/markdown',
                },
              },
            ],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const cards = container.querySelectorAll('.v3-attachment-card');
    await act(async () => {
      Simulate.click(cards[0].querySelector('.v3-artifact-main'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-file-preview-title h3').textContent).toBe('report.html');

    await act(async () => {
      Simulate.click(cards[1].querySelector('.v3-artifact-main'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelectorAll('.v3-file-preview-panel')).toHaveLength(1);
    expect(container.querySelector('.v3-file-preview-title h3').textContent).toBe('summary.md');
    expect(container.querySelector('a[aria-label="在新窗口打开"]').getAttribute('href')).toBe(
      new URL('/uploads/files/summary.md?preview=1&name=summary.md', window.location.href).toString(),
    );
  });

  it('uses the side preview for legacy JSON file messages', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 6,
            from_uid: 2,
            content: {
              type: 'file',
              payload: {
                name: 'legacy-report.html',
                url: '/uploads/files/legacy-report.html',
                size: 2048,
                mime_type: 'text/html',
              },
            },
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.open).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      '/uploads/files/legacy-report.html',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(container.querySelectorAll('.v3-file-preview-panel')).toHaveLength(1);
    expect(container.querySelector('.v3-file-preview-title h3').textContent).toBe('legacy-report.html');
  });

  it('shows separate preview and download actions on file cards', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 7,
            from_uid: 2,
            content: '[文件] report.pdf',
            content_blocks: [{
              type: 'file',
              payload: {
                name: '【电商带货主播_广州 4-6K】何荧 25年应届生.pdf',
                url: '/uploads/files/20260715_f547bf132d510e621877d89214098db5.pdf',
                size: 2048,
                mime_type: 'application/pdf',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const actions = container.querySelectorAll('.v3-artifact-action');
    expect(actions).toHaveLength(2);
    expect(actions[0].textContent).toContain('预览');
    expect(actions[1].textContent).toContain('下载');
    expect(actions[1].getAttribute('href')).toBe('/uploads/files/20260715_f547bf132d510e621877d89214098db5.pdf?' + new URLSearchParams({ download: '1', name: '【电商带货主播_广州 4-6K】何荧 25年应届生.pdf' }));
    expect(actions[1].hasAttribute('download')).toBe(true);
    expect(actions[1].getAttribute('download')).toBe('【电商带货主播_广州 4-6K】何荧 25年应届生.pdf');
    expect(actions[1].getAttribute('target')).toBe('_blank');
  });

  it('keeps CatsCo OSS downloads in the current context only in an installed PWA', async () => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    const file = {
      name: 'report.pdf',
      url: '/uploads/files/report.pdf',
      size: 2048,
      mime_type: 'application/pdf',
    };

    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 71,
            from_uid: 2,
            content: '[文件] report.pdf',
            content_blocks: [{ type: 'file', payload: file }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await flushAsync();
    });

    expect(container.querySelector('.v3-artifact-action[download]').getAttribute('target')).toBeNull();
    await act(async () => {
      Simulate.click(container.querySelector('.v3-artifact-main'));
      await flushAsync();
    });
    expect(container.querySelector('.v3-file-preview-actions a[download]').getAttribute('target')).toBeNull();
    expect(container.querySelector('.v3-file-preview-mobile-actions a[download]').getAttribute('target')).toBeNull();
  });

  it('renders MP4 attachments as image-sized thumbnails that open a video preview', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          isSelf
          message={{
            id: 8,
            from_uid: 2,
            content: '[文件] product-demo.mp4',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'product-demo.mp4',
                url: '/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4',
                size: 4096,
                mime_type: 'video/mp4',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const thumbnail = container.querySelector('video.oc-rich-video-thumb');
    const trigger = container.querySelector('button.oc-rich-video-trigger');
    expect(thumbnail).not.toBeNull();
    expect(thumbnail.getAttribute('src')).toBe('/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4');
    expect(thumbnail.muted).toBe(true);
    expect(thumbnail.playsInline).toBe(true);
    expect(thumbnail.preload).toBe('metadata');
    expect(trigger.getAttribute('aria-label')).toBe('预览视频 product-demo.mp4');
    expect(container.querySelector('.v3-message').classList.contains('has-file-only')).toBe(false);
    expect(container.querySelector('video.oc-rich-video-player')).toBeNull();
    expect(container.querySelector('.v3-attachment-card')).toBeNull();
    expect(container.querySelector('.v3-file-preview-panel')).toBeNull();

    Object.defineProperties(thumbnail, {
      videoHeight: { configurable: true, value: 540 },
      videoWidth: { configurable: true, value: 1920 },
    });
    await act(async () => {
      thumbnail.dispatchEvent(new Event('loadedmetadata', { bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('.oc-rich-video').classList.contains('is-ultrawide')).toBe(false);

    trigger.focus();
    await act(async () => {
      Simulate.click(trigger);
      await Promise.resolve();
    });

    const preview = container.querySelector('video.oc-rich-video-player');
    const closeButton = container.querySelector('button.oc-rich-video-preview-close');
    const download = container.querySelector('a.oc-rich-media-preview-download');
    expect(preview).not.toBeNull();
    expect(preview.getAttribute('src')).toBe('/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4');
    expect(preview.controls).toBe(true);
    expect(preview.autoplay).toBe(true);
    expect(preview.getAttribute('aria-label')).toBe('product-demo.mp4');
    expect(download.getAttribute('aria-label')).toBe('下载视频 product-demo.mp4');
    expect(download.getAttribute('href')).toBe('/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4?download=1&name=product-demo.mp4');
    expect(download.getAttribute('download')).toBe('product-demo.mp4');
    expect(container.querySelector('.oc-rich-video-preview').getAttribute('role')).toBe('dialog');
    expect(document.activeElement).toBe(closeButton);

    preview.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(closeButton);

    closeButton.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(preview);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-rich-video-preview')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      Simulate.click(trigger);
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('button.oc-rich-video-preview-close'));
      await Promise.resolve();
    });

    expect(container.querySelector('.oc-rich-video-preview')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('shares a video metadata preview URL while preserving the download action', async () => {
    const originalShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: share,
    });

    try {
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{
              id: 81,
              from_uid: 2,
              content: '[文件] product-demo.mp4',
              content_blocks: [{
                type: 'file',
                payload: {
                  name: 'product-demo.mp4',
                  url: '/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4',
                  size: 4096,
                  mime_type: 'video/mp4',
                },
              }],
              created_at: '2026-06-09T00:00:00Z',
            }}
          />,
        );
        await flushAsync();
      });

      await act(async () => {
        Simulate.click(container.querySelector('button.oc-rich-video-trigger'));
        await flushAsync();
      });

      const preview = container.querySelector('.oc-rich-video-preview');
      const shareButton = preview.querySelector('button[aria-label="分享视频"]');
      const download = preview.querySelector('a.oc-rich-media-preview-download');
      expect(shareButton).not.toBeNull();
      expect(download.getAttribute('href')).toBe('/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4?download=1&name=product-demo.mp4');

      await act(async () => {
        Simulate.click(shareButton);
        await flushAsync();
      });

      expect(share).toHaveBeenCalledWith({
        title: 'product-demo.mp4',
        url: new URL(
          '/uploads/files/20260727_1234567890abcdef1234567890abcdef.mp4?preview=1&name=product-demo.mp4',
          window.location.href,
        ).toString(),
      });
    } finally {
      if (originalShare) Object.defineProperty(navigator, 'share', originalShare);
      else delete navigator.share;
    }
  });

  it.each([
    'product-demo.webm',
    'product-demo.ogv',
    'product-demo.m4v',
    'product-demo.mov',
  ])('embeds %s attachments by extension', async (fileName) => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 9,
            from_uid: 2,
            content: `[文件] ${fileName}`,
            content_blocks: [{
              type: 'file',
              payload: {
                name: fileName,
                url: `/uploads/files/20260727_abcdef1234567890abcdef1234567890-${fileName}`,
                size: 4096,
                mime_type: 'application/octet-stream',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const video = container.querySelector('video.oc-rich-video-thumb');
    expect(video).not.toBeNull();
    expect(video.getAttribute('src')).toContain(fileName);
    expect(container.querySelector('button.oc-rich-video-trigger').getAttribute('aria-label')).toBe(`预览视频 ${fileName}`);
  });

  it('recognizes signed video URLs when name and MIME metadata are absent', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 91,
            from_uid: 2,
            content: '[文件] signed video',
            content_blocks: [{
              type: 'file',
              payload: {
                url: 'https://media.example.com/product-demo.mp4?token=abc123#preview',
                size: 4096,
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('video.oc-rich-video-thumb')).not.toBeNull();
    expect(container.querySelector('.v3-attachment-card')).toBeNull();
  });

  it('recognizes Ogg video by MIME and falls back to the file card after a playback error', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 10,
            from_uid: 2,
            content: '[文件] product-demo.ogg',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'product-demo.ogg',
                url: '/uploads/files/20260727_fedcba0987654321fedcba0987654321.ogg',
                size: 4096,
                mime_type: 'video/ogg',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const video = container.querySelector('video.oc-rich-video-thumb');
    expect(video).not.toBeNull();

    await act(async () => {
      Simulate.error(video);
      await Promise.resolve();
    });

    expect(container.querySelector('video.oc-rich-video-thumb')).toBeNull();
    expect(container.querySelector('.v3-attachment-name').textContent).toBe('product-demo.ogg');
    expect(container.querySelector('a.v3-artifact-action').getAttribute('href')).toContain('download=1');
  });

  it('moves focus to the download fallback and announces a preview playback error', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 101,
            from_uid: 2,
            content: '[文件] broken-preview.mp4',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'broken-preview.mp4',
                url: '/uploads/files/broken-preview.mp4',
                size: 4096,
                mime_type: 'video/mp4',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.oc-rich-video-trigger'));
      await Promise.resolve();
    });
    const player = container.querySelector('.oc-rich-video-player');
    player.focus();

    await act(async () => {
      Simulate.error(player);
      await Promise.resolve();
    });

    const fallbackAction = container.querySelector('.v3-artifact-main');
    expect(document.activeElement).toBe(fallbackAction);
    expect(container.querySelector('[role="status"]').textContent).toContain('视频无法播放');
    expect(container.querySelector('.oc-rich-video-preview')).toBeNull();
  });

  it('recognizes Ogg video MIME types with codec parameters', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 102,
            from_uid: 2,
            content: '[文件] product-demo.ogg',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'product-demo.ogg',
                url: '/uploads/files/20260727_fedcba0987654321fedcba0987654321.ogg',
                size: 4096,
                mime_type: 'video/ogg; codecs=theora',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('video.oc-rich-video-thumb')).not.toBeNull();
    expect(container.querySelector('.v3-attachment-card')).toBeNull();
  });

  it('plays browser-supported audio attachments inline and preserves an explicit download', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 11,
            from_uid: 2,
            content: '[文件] recording.ogg',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'recording.ogg',
                url: '/uploads/files/20260727_00112233445566778899aabbccddeeff.ogg',
                size: 4096,
                mime_type: 'audio/ogg',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const player = container.querySelector('audio.oc-rich-audio-player');
    const download = container.querySelector('a.oc-rich-audio-download');

    expect(container.querySelector('video.oc-rich-video-player')).toBeNull();
    expect(player).not.toBeNull();
    expect(player.getAttribute('src')).toBe('/uploads/files/20260727_00112233445566778899aabbccddeeff.ogg');
    expect(player.controls).toBe(true);
    expect(player.preload).toBe('metadata');
    expect(player.getAttribute('aria-label')).toBe('播放音频 recording.ogg');
    expect(container.querySelector('.oc-rich-audio-name').textContent).toBe('recording.ogg');
    expect(download.getAttribute('href')).toContain('download=1');
    expect(download.getAttribute('download')).toBe('recording.ogg');
    expect(download.getAttribute('target')).toBe('_blank');
    expect(download.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each([
    ['recording.mp3', 'audio/mpeg'],
    ['recording.wav', 'audio/wav'],
  ])('plays %s attachments inline', async (name, mimeType) => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: `audio-${name}`,
            from_uid: 2,
            content: `[文件] ${name}`,
            content_blocks: [{
              type: 'file',
              payload: {
                name,
                url: `/uploads/files/20260812_00112233445566778899aabbccddeeff-${name}`,
                size: 4096,
                mime_type: mimeType,
              },
            }],
            created_at: '2026-08-12T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('audio.oc-rich-audio-player')).not.toBeNull();
    expect(container.querySelector('.v3-attachment-card')).toBeNull();
  });

  it('accepts explicit voice blocks for inline playback and forced download without a filename', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 111,
            from_uid: 2,
            content: '[语音]',
            content_blocks: [{
              type: 'voice',
              payload: {
                url: '/uploads/files/20260812_00112233445566778899aabbccddeeff.ogg',
                size: 4096,
                mime_type: 'audio/ogg; codecs=opus',
              },
            }],
            created_at: '2026-08-12T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('audio.oc-rich-audio-player')).not.toBeNull();
    expect(container.querySelector('a.oc-rich-audio-download').getAttribute('href'))
      .toBe('/uploads/files/20260812_00112233445566778899aabbccddeeff.ogg?download=1');
  });

  it('keeps the forced-download query when the API uses a relative path prefix', async () => {
    const originalImplementation = resolveMediaURL.getMockImplementation();
    resolveMediaURL.mockImplementation((url) => `/api${url}`);
    try {
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{
              id: 1111,
              from_uid: 2,
              content: '[语音]',
              content_blocks: [{
                type: 'voice',
                payload: {
                  url: '/uploads/files/20260812_00112233445566778899aabbccddeeff.ogg',
                  size: 4096,
                  mime_type: 'audio/ogg; codecs=opus',
                },
              }],
              created_at: '2026-08-12T00:00:00Z',
            }}
          />,
        );
        await Promise.resolve();
      });

      expect(container.querySelector('a.oc-rich-audio-download').getAttribute('href'))
        .toBe('/api/uploads/files/20260812_00112233445566778899aabbccddeeff.ogg?download=1');
    } finally {
      resolveMediaURL.mockImplementation(originalImplementation);
    }
  });

  it('falls back to a downloadable file card when audio playback fails', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 112,
            from_uid: 2,
            content: '[文件] broken.ogg',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'broken.ogg',
                url: '/uploads/files/20260812_ffeeddccbbaa99887766554433221100.ogg',
                size: 4096,
                mime_type: 'audio/ogg',
              },
            }],
            created_at: '2026-08-12T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    const player = container.querySelector('audio.oc-rich-audio-player');
    await act(async () => {
      Simulate.error(player);
      await Promise.resolve();
    });

    expect(container.querySelector('audio.oc-rich-audio-player')).toBeNull();
    expect(container.querySelector('[role="status"]').textContent).toContain('音频无法播放');
    expect(container.querySelector('.v3-attachment-name').textContent).toBe('broken.ogg');
    expect(container.querySelector('a.v3-artifact-action').getAttribute('href')).toContain('download=1');
  });

  it('keeps unsupported explicit voice formats as a download card', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 113,
            from_uid: 2,
            content: '[语音] legacy.amr',
            content_blocks: [{
              type: 'voice',
              payload: {
                name: 'legacy.amr',
                url: '/uploads/files/20260812_00112233445566778899aabbccddeeff.amr',
                size: 4096,
                mime_type: 'audio/amr',
              },
            }],
            created_at: '2026-08-12T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('audio.oc-rich-audio-player')).toBeNull();
    expect(container.querySelector('.v3-attachment-name').textContent).toBe('legacy.amr');
    expect(container.querySelector('a.v3-artifact-action').getAttribute('href')).toContain('download=1');
  });

  it.each([
    ['legacy.opus', 'audio/opus'],
    ['legacy.opus', 'audio/ogg'],
    ['mislabelled.ogg', 'audio/opus'],
  ])('keeps %s download-only when MIME is %s', async (name, mimeType) => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: `opus-${name}-${mimeType}`,
            from_uid: 2,
            content: `[语音] ${name}`,
            content_blocks: [{
              type: 'voice',
              payload: {
                name,
                url: `/uploads/files/20260812_00112233445566778899aabbccddeeff.${name.split('.').pop()}`,
                size: 4096,
                mime_type: mimeType,
              },
            }],
            created_at: '2026-08-12T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('audio.oc-rich-audio-player')).toBeNull();
    expect(container.querySelector('.v3-attachment-name').textContent).toBe(name);
    expect(container.querySelector('a.v3-artifact-action').getAttribute('href')).toContain('download=1');
  });

  it('restores the video thumbnail when a reused attachment changes URL', async () => {
    const renderVideo = async (url) => {
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{
              id: 12,
              from_uid: 2,
              content: '[文件] product-demo.mp4',
              content_blocks: [{
                type: 'file',
                payload: {
                  name: 'product-demo.mp4',
                  url,
                  size: 4096,
                  mime_type: 'video/mp4',
                },
              }],
              created_at: '2026-06-09T00:00:00Z',
            }}
          />,
        );
        await Promise.resolve();
      });
    };

    await renderVideo('/uploads/files/first.mp4');
    await act(async () => {
      Simulate.error(container.querySelector('video.oc-rich-video-thumb'));
      await Promise.resolve();
    });
    expect(container.querySelector('video.oc-rich-video-thumb')).toBeNull();

    await renderVideo('/uploads/files/second.mp4');
    expect(container.querySelector('video.oc-rich-video-thumb').getAttribute('src')).toBe('/uploads/files/second.mp4');
  });

  it('offers an in-browser preview for DOCX instead of a download-only card', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness
          message={{
            id: 8,
            from_uid: 2,
            content: '[文件] handout.docx',
            content_blocks: [{
              type: 'file',
              payload: {
                name: 'handout.docx',
                url: '/uploads/files/handout.docx',
                size: 2048,
                mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              },
            }],
            created_at: '2026-06-09T00:00:00Z',
          }}
        />,
      );
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-attachment-name').textContent).toBe('handout.docx');
    expect(container.querySelector('.v3-attachment-size').textContent).toContain('Word');
    // DOCX moved from download-only to the office canvas. The download link stays, so
    // a user who wants the original file is not worse off than before.
    const previewButton = container.querySelector('button.v3-artifact-action');
    expect(previewButton.disabled).toBe(false);
    expect(container.querySelector('a.v3-artifact-action').getAttribute('href')).toBe('/uploads/files/handout.docx?download=1&name=handout.docx');
  });

  describe('gateway application cards, end to end', () => {
    // These go through the real path a user sees: a URL written in the message, a
    // known-artifact list, and the card that renders. The unit tests around
    // mergeArtifactSources and gatewayAppsAsArtifacts cannot catch the list being
    // wired up wrong or dropped entirely, which is exactly how this feature would
    // regress.
    const gatewayArtifact = {
      id: 'mario-test',
      title: 'Mini Mario 测试页',
      kind: 'mini_app',
      url: 'https://artifact.catsco.cc/mario-test/',
      agent_uid: 365,
      updated_at: null,
    };
    const gatewayMessage = {
      id: 31,
      from_uid: 365,
      content: `已发布：${gatewayArtifact.url}`,
      created_at: '2026-10-08T00:00:00Z',
    };

    it('renders a card for a gateway application named in the message', async () => {
      await act(async () => {
        root.render(<PreviewHarness message={gatewayMessage} knownArtifacts={[gatewayArtifact]} />);
        await Promise.resolve();
      });

      expect(container.querySelector('.v3-message-artifact-list')).not.toBeNull();
      expect(container.querySelector('.v3-attachment-name').textContent).toBe('Mini Mario 测试页');
      expect(container.querySelector('.v3-attachment-size').textContent).toBe('小应用 · 云端生成物');
    });

    it('does not render a card when the application is missing from the known list', async () => {
      // The list is what makes the card appear; without the gateway entry there is
      // nothing to match, which is the bug this change fixes.
      await act(async () => {
        root.render(<PreviewHarness message={gatewayMessage} knownArtifacts={[]} />);
        await Promise.resolve();
      });

      expect(container.querySelector('.v3-message-artifact-list')).toBeNull();
    });

    it('opens the gateway application through the application viewer, not the file preview', async () => {
      // The sidebar opens an application through the hosted viewer, which carries
      // the conversation and the visitor's identity. A card has to take the same
      // path: the generic file preview has neither, which is what made "open in a
      // new page" fail and what this test pins.
      const onOpenArtifactApp = vi.fn();
      await act(async () => {
        root.render(
          <PreviewHarness
            message={gatewayMessage}
            knownArtifacts={[gatewayArtifact]}
            onOpenArtifactApp={onOpenArtifactApp}
          />,
        );
        await Promise.resolve();
      });

      const main = container.querySelector('.v3-artifact-main');
      expect(main.disabled).toBe(false);
      await act(async () => {
        Simulate.click(main);
        await Promise.resolve();
      });

      expect(onOpenArtifactApp).toHaveBeenCalledTimes(1);
      expect(onOpenArtifactApp.mock.calls[0][0]).toMatchObject({ id: 'mario-test', kind: 'mini_app' });
      expect(container.querySelector('iframe.v3-file-preview-frame')).toBeNull();
    });

    it('does not offer the viewer for an application the viewer cannot address', async () => {
      // The viewer addresses an application by its owning bot. An entry without
      // one would give the card a button that silently does nothing, which reads
      // as a broken application. Such an entry keeps the preview path instead.
      const ownerless = {
        id: 'ownerless',
        title: '缺 owner 的应用',
        kind: 'mini_app',
        url: 'https://artifact.catsco.cc/ownerless/',
      };
      const onOpenArtifactApp = vi.fn();
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{ id: 33, from_uid: 365, content: `已发布：${ownerless.url}`, created_at: '2026-10-08T00:00:00Z' }}
            knownArtifacts={[ownerless]}
            onOpenArtifactApp={onOpenArtifactApp}
          />,
        );
        await Promise.resolve();
      });

      await act(async () => {
        Simulate.click(container.querySelector('.v3-artifact-main'));
        await Promise.resolve();
      });

      expect(onOpenArtifactApp).not.toHaveBeenCalled();
      expect(container.querySelector('.v3-file-preview-frame')).not.toBeNull();
    });

    it('offers "open in a new page" on the card itself, asking for the viewer handoff', async () => {
      // The card is where a reader meets the application, so the handoff belongs
      // there too. It asks the caller for the new-page form, which is what
      // attaches this conversation's topic and the application's owner.
      const onOpenArtifactApp = vi.fn();
      await act(async () => {
        root.render(
          <PreviewHarness
            message={gatewayMessage}
            knownArtifacts={[gatewayArtifact]}
            onOpenArtifactApp={onOpenArtifactApp}
          />,
        );
        await Promise.resolve();
      });

      const actions = [...container.querySelectorAll('button.v3-artifact-action')];
      expect(actions.map((button) => button.textContent)).toEqual(['预览', '新页面', '分享']);

      const newPage = container.querySelector('button[title="在新页面打开"]');
      expect(newPage).not.toBeNull();
      await act(async () => {
        Simulate.click(newPage);
        await Promise.resolve();
      });

      expect(onOpenArtifactApp).toHaveBeenCalledTimes(1);
      expect(onOpenArtifactApp.mock.calls[0][1]).toEqual({ newPage: true });
    });

    it('stops promising a shared private application opens for the recipient', async () => {
      // The share action copies the gateway address. A public application opens
      // for whoever receives the link; a private one asks the gateway for its
      // owner, so the same link only works for the sender.
      const secret = {
        id: 'secret',
        title: '私有应用',
        kind: 'mini_app',
        url: 'https://artifact.catsco.cc/secret/',
        agent_uid: 365,
        visibility: 'private',
      };
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{ id: 35, from_uid: 365, content: `已发布：${secret.url}`, created_at: '2026-10-08T00:00:00Z' }}
            knownArtifacts={[secret]}
            onOpenArtifactApp={vi.fn()}
          />,
        );
        await Promise.resolve();
      });

      const share = container.querySelector('button[title^="复制分享链接"]');
      expect(share.getAttribute('title')).toContain('只有你自己能打开');
    });

    it('offers no new-page action for an application the viewer cannot address', async () => {
      // The handoff needs an owner to build its URL from. Without one the button
      // would be live and do nothing, so it is not offered at all.
      const ownerless = {
        id: 'ownerless',
        title: '缺 owner 的应用',
        kind: 'mini_app',
        url: 'https://artifact.catsco.cc/ownerless/',
      };
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{ id: 34, from_uid: 365, content: `已发布：${ownerless.url}`, created_at: '2026-10-08T00:00:00Z' }}
            knownArtifacts={[ownerless]}
            onOpenArtifactApp={vi.fn()}
          />,
        );
        await Promise.resolve();
      });

      expect(container.querySelector('button[title="在新页面打开"]')).toBeNull();
    });

    it('keeps the file preview for a stored artifact rather than routing it to the viewer', async () => {
      // Only a gateway application is a running service. A stored page has no
      // viewer identity to hand over, so it must keep the existing preview path.
      const stored = {
        id: 'stored-page',
        title: '已发布页面',
        kind: 'html',
        url: 'https://artifacts.example.test/by-agent/365/stored-page/latest/',
      };
      const onOpenArtifactApp = vi.fn();
      await act(async () => {
        root.render(
          <PreviewHarness
            message={{ id: 32, from_uid: 365, content: `已发布：${stored.url}`, created_at: '2026-10-08T00:00:00Z' }}
            knownArtifacts={[stored]}
            onOpenArtifactApp={onOpenArtifactApp}
          />,
        );
        await Promise.resolve();
      });

      await act(async () => {
        Simulate.click(container.querySelector('.v3-artifact-main'));
        await Promise.resolve();
      });

      expect(onOpenArtifactApp).not.toHaveBeenCalled();
      expect(container.querySelector('.v3-file-preview-frame')).not.toBeNull();
    });
  });

});

describe('artifact card subtitle', () => {
  it('describes a gateway application as an application, not as HTML', () => {
    // A gateway application is a running service behind the tunnel. Its entry
    // point happens to be HTML, but calling the card "HTML" tells the reader it
    // is a static page, which is exactly the confusion this label avoids.
    expect(artifactSubtitle({ kind: 'mini_app' })).toBe('小应用 · 云端生成物');
  });

  it('keeps the HTML wording for a stored cloud artifact', () => {
    expect(artifactSubtitle({ kind: 'html' })).toBe('HTML · 云端生成物');
  });

  it('appends the published version only when there is one', () => {
    expect(artifactSubtitle({ kind: 'mini_app', publish_version: 3 })).toBe('小应用 · 云端生成物 · v3');
    expect(artifactSubtitle({ kind: 'html', publish_version: 0 })).toBe('HTML · 云端生成物');
    expect(artifactSubtitle({ kind: 'html', publish_version: null })).toBe('HTML · 云端生成物');
  });

  it('treats a missing artifact as a plain cloud artifact rather than throwing', () => {
    expect(artifactSubtitle(undefined)).toBe('HTML · 云端生成物');
  });
});

describe('ChatMessage gateway annotation card', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('opens the app batch in annotation order even with an intervening text-only note', async () => {
    const annotations = ['a1', 'a2', 'a3'].map(id => ({
      id, kind: 'element', body: '修改' + id, target: { element_id: id },
    }));
    const blocks = [['a3', 'crop'], ['a1', 'full'], ['a1', 'crop']].map(([id, role]) => ({
      type: 'image', payload: { annotation_id: id, screenshot_role: role, url: `/uploads/images/${id}-${role}.jpg` },
    }));
    const gallery = blocks.map(({ payload }, i) => ({ id: `23:${i}:${payload.url}`, payload }));
    const onOpenImage = vi.fn();
    await act(async () => root.render(<ChatMessage isSelf isGroup={false} senderName="Me"
      imageGallery={gallery} onOpenImage={onOpenImage} message={{
        id: 23, type: 'text', content: '一起调整', content_blocks: blocks,
        metadata: { gateway_annotations: {
          contract_version: 'catsco.gateway-annotations.v1', agent_uid: 7, app_id: 'demo',
          page: { path: '/board' }, annotations,
        } },
      }} />));
    await act(async () => container.querySelector('.v3-file-annotation-evidence-button').click());
    expect(onOpenImage).toHaveBeenCalledWith(gallery[2].id, expect.any(HTMLElement), gallery[2].payload,
      [[gallery[2].id, gallery[1].id], [], [gallery[0].id]]);
  });

  it('keeps application and target details behind one disclosure, including distinct notes', async () => {
    const message = {
      id: 7,
      seq_id: 7,
      from_uid: 1,
      type: 'text',
      content: '请按标注调整',
      created_at: '2026-10-06T12:00:00Z',
      metadata: {
        gateway_annotations: {
          contract_version: 'catsco.gateway-annotations.v1',
          agent_uid: 7,
          app_id: 'saturday-demo',
          page: { path: '/board', revision: 'r7' },
          annotations: [{
            id: 'a1',
            kind: 'element',
            label: '发布按钮',
            body: '改成蓝色',
            target: { element_id: 'submit-btn', selector: 'button#submit-btn' },
          }, {
            id: 'a2',
            kind: 'text',
            label: '',
            body: '这句文案不对',
            target: { text: '将上架时间定为下周一' },
          }],
        },
      },
    };
    await act(async () => {
      root.render(
        <PreviewHarness message={message} />,
      );
      await flushAsync();
    });

    const card = container.querySelector('.v3-app-annotation');
    const toggle = card.querySelector('button');
    expect(card.textContent).toBe('应用标注 · 2 处');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).toContain('请按标注调整');
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(card.textContent).toContain('saturday-demo');
    expect(card.textContent).toContain('/board');
    expect(card.textContent).toContain('（r7）');
    expect(card.textContent).toContain('发布按钮');
    expect(card.textContent).toContain('改成蓝色');
    expect(card.textContent).toContain('这句文案不对');
    await act(async () => toggle.click());
    expect(card.textContent).not.toContain('/board');
  });

  it.each(['', '\n\n共同要求：请一起修改'])('omits redundant details for a legacy region with an unlinked screenshot (%s)', async extra => {
    const body = '试剂盒也选不中了';
    const content = body + extra;
    await act(async () => root.render(<PreviewHarness isSelf message={{
      id: 17, type: 'text', content,
      content_blocks: [{ type: 'text', text: content }, { type: 'image', payload: { url: '/uploads/images/app.jpg' } }],
      metadata: { gateway_annotations: {
        contract_version: 'catsco.gateway-annotations.v1', agent_uid: 7,
        app_id: 'yunzhun-console', page: { path: '/yunzhun-console/' },
        annotations: [{ id: 'a1', kind: 'region', label: '区域 50%, 38%', body,
          target: { rect: { x: .25, y: .26, width: .51, height: .24 },
            coordinate_space: 'viewport', viewport: { width: 960, height: 640 } } }],
      } },
    }} />));
    expect(container.querySelector('.v3-app-annotation-heading').textContent).toBe('应用标注');
    expect(container.querySelector('.v3-app-annotation-toggle')).toBeNull();
    expect(container.querySelector('.oc-rich-image-thumb')).not.toBeNull();
    expect(container.textContent).not.toContain('25%,26%');
    expect(container.textContent).not.toContain('50%, 38%');
    expect(container.textContent.split(body)).toHaveLength(2);
    expect(container.textContent).not.toContain('共同要求：');
    if (extra) expect(container.textContent.split('请一起修改')).toHaveLength(2);
  });

  it.each(['', '\n\n共同要求：一起调整'])('compacts a single app screenshot pair without an annotation id (%s)', async extra => {
    const body = '这里是什么？';
    const content = body + extra;
    const images = ['full', 'crop'].map(role => ({ type: 'image', payload: {
      name: `gateway-${role}.jpg`, screenshot_role: role, url: `/uploads/images/${role}.jpg`,
    } }));
    await act(async () => root.render(<PreviewHarness isSelf message={{
      id: 21, type: 'text', content,
      content_blocks: [{ type: 'text', text: content }, ...images,
        { type: 'image', payload: { ...images[1].payload, annotation_id: 'other', url: '/uploads/images/other.jpg' } }],
      metadata: { gateway_annotations: {
        contract_version: 'catsco.gateway-annotations.v1', agent_uid: 7, app_id: 'demo', page: { path: '/board' },
        annotations: [{ id: 'a1', kind: 'element', body, target: { element_id: 'submit' } }],
      } },
    }} />));
    const card = container.querySelector('.v3-app-annotation');
    expect(card.querySelector('.v3-app-annotation-toggle')).toBeNull();
    expect(card.querySelector('img')?.getAttribute('src')).toBe('/uploads/images/crop.jpg');
    expect(container.querySelectorAll('.oc-rich-image-thumb')).toHaveLength(2);
    expect(container.querySelector('.oc-rich-image img')?.getAttribute('src')).toBe('/uploads/images/other.jpg');
    expect(container.textContent.split(body)).toHaveLength(2);
    expect(container.textContent).not.toContain('共同要求：');
    if (extra) expect(container.textContent.split('一起调整')).toHaveLength(2);
    expect(card.textContent).not.toContain('#submit');
    expect(card.textContent).not.toContain('完整截图');
    await act(async () => card.querySelector('.v3-file-annotation-evidence-button').click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog.querySelector('img').getAttribute('src')).toBe('/uploads/images/crop.jpg');
    const switchImage = dialog.querySelector('.v3-annotation-preview-switch');
    await act(async () => switchImage.click());
    expect(dialog.querySelector('img').getAttribute('src')).toBe('/uploads/images/full.jpg');
    expect(dialog.querySelector('a').getAttribute('href')).toContain('full.jpg');
    await act(async () => switchImage.click());
    expect(dialog.querySelector('img').getAttribute('src')).toBe('/uploads/images/crop.jpg');
  });

  it.each([false, true])('hides only the generated label in a saved app comment (with screenshot: %s)', async withImage => {
    const body = '检查这个字段';
    const content = body + '\n\n共同要求：其他页面也检查一遍。\n\n共同要求：这句话是我写的。';
    await act(async () => root.render(<PreviewHarness isSelf message={{
      id: 23, type: 'text', content,
      content_blocks: withImage ? [{ type: 'image', payload: {
        annotation_id: 'a1', screenshot_role: 'crop', url: '/uploads/images/crop.jpg',
      } }] : [],
      metadata: { gateway_annotations: {
        contract_version: 'catsco.gateway-annotations.v1', agent_uid: 7, app_id: 'demo', page: { path: '/board' },
        annotations: [{ id: 'a1', kind: 'element', body, target: { element_id: 'submit' } }],
      } },
    }} />));
    const toggle = container.querySelector('.v3-app-annotation-toggle');
    expect(Boolean(toggle)).toBe(!withImage);
    for (const expanded of withImage ? [false] : [false, true, false]) {
      if (toggle) expect(toggle.getAttribute('aria-expanded')).toBe(String(expanded));
      expect(container.textContent.split(body)).toHaveLength(2);
      expect(container.textContent.split('其他页面也检查一遍。')).toHaveLength(2);
      expect(container.textContent.match(/共同要求：/g)).toHaveLength(1);
      expect(container.textContent).toContain('共同要求：这句话是我写的。');
      if (toggle) await act(async () => toggle.click());
    }
  });

  it('renders one file comment with compact evidence that opens the original screenshot', async () => {
    const content = '对文件「report.pdf」做了 1 处批注：[1] 把这个标题放大';
    const screenshot = { type: 'image', payload: { name: 'file-crop.jpg', url: '/uploads/images/crop.jpg', screenshot_role: 'crop' } };
    await act(async () => root.render(<PreviewHarness message={{
      id: 9, content, type: 'text',
      content_blocks: [
        { type: 'text', text: content },
        { type: 'image', payload: { name: 'file-full.jpg', url: '/uploads/images/full.jpg', screenshot_role: 'full' } },
        screenshot,
      ],
      metadata: { file_annotations: {
        contract_version: 'catsco.file-annotations.v1',
        source: { topic_id: 'p2p_7_9', message_id: 8, attachment_index: 0, name: 'report.pdf',
          url: '/uploads/files/report.pdf', size: 123, type: 'file', version: 'a'.repeat(64) },
        annotations: [{ id: 'a1', kind: 'pdf', body: '把这个标题放大',
          target: { page: 2, rect: { x: .1, y: .2, width: .3, height: .4 } } }],
      } },
    }} />));
    expect(container.textContent.match(/把这个标题放大/g)).toHaveLength(1);
    expect(container.querySelector('.oc-rich-image')).toBeNull();
    const toggle = container.querySelector('.v3-file-annotation button[aria-expanded]');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[aria-label="预览完整截图"]')).toBeNull();
    const crop = container.querySelector('[aria-label="预览选区截图"]');
    expect(crop).not.toBeNull();
    await act(async () => toggle.click());
    expect(container.textContent).toContain('第 2 页');
    expect(container.textContent).not.toContain('10%,20%');
    expect(container.querySelector('[aria-label="预览完整截图"]')).toBeNull();
    expect(container.querySelector('[aria-label="预览选区截图"]')).toBe(crop);
    await act(async () => container.querySelector('[aria-label="预览选区截图"]').click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe(screenshot.payload.url);
  });

  it.each([2, 5, 8])('starts with ordered selection thumbnails for %i HTML comments and keeps full images in details', async count => {
    const annotations = Array.from({ length: count }, (_, i) => ({
      id: 'n' + i, kind: 'html', body: '调整位置 ' + i,
      target: { rect: { x: .12, y: .42, width: .3, height: .2 },
        viewport: { width: 800, height: 600, scroll_x: 0, scroll_y: 0, revision: 0 } },
    }));
    const evidence = annotations.flatMap(({ id }) => ['crop', 'full'].map(role => ({
      type: 'image', payload: { name: `file-${role}.jpg`, url: `/uploads/images/${id}-${role}.jpg`,
        annotation_id: id, screenshot_role: role },
    }))).reverse();
    const content = `对文件「index.html」做了 ${count} 处批注：[1] 调整位置 0`;
    const doc = {
      contract_version: 'catsco.file-annotations.v1',
      source: { topic_id: 'p2p_7_9', message_id: 8, attachment_index: 0, name: 'index.html',
        url: '/uploads/files/index.html', size: 123, type: 'file', version: 'a'.repeat(64) },
      annotations, ...(count > 2 ? { supplement: '一起修改' } : {}),
    };
    await act(async () => root.render(<PreviewHarness isSelf message={{
      id: 18, content, type: 'text', metadata: { file_annotations: doc },
      content_blocks: [{ type: 'text', text: content }, ...evidence,
        { type: 'image', payload: { url: '/uploads/images/other.jpg' } }],
    }} />));
    const card = container.querySelector('.v3-file-annotation');
    const toggle = card.querySelector('button[aria-expanded]');
    expect(toggle.textContent).toContain(`${count} 处`);
    expect(container.querySelector('.oc-rich-image img')).not.toBeNull();
    for (const expanded of [false, true, false]) {
      expect(toggle.getAttribute('aria-expanded')).toBe(String(expanded));
      expect(container.textContent).not.toContain('页面滚动');
      expect(card.querySelector('.v3-file-annotation-position')).toBeNull();
      expect(container.textContent.includes('调整位置 0')).toBe(expanded);
      if (doc.supplement) expect(container.textContent.match(/一起修改/g)).toHaveLength(1);
      const rows = [...card.querySelectorAll('li')];
      expect(rows).toHaveLength(expanded ? count : Math.min(count, 5));
      rows.forEach((row, i) => {
        const urls = [...row.querySelectorAll('img')].map(img => img.getAttribute('src'));
        expect(urls).toEqual([`/uploads/images/n${i}-crop.jpg`]);
        expect(row.textContent).not.toContain('完整截图');
      });
      if (expanded) expect(rows[1].textContent).toContain('调整位置 1');
      await act(async () => toggle.click());
    }
    await act(async () => card.querySelector('[aria-label="预览第 2 处选区截图"]').click());
    await act(async () => document.querySelector('[role="dialog"] .v3-annotation-preview-switch').click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('/uploads/images/n1-full.jpg');
  });

  it('keeps screenshot pairs with the right comments when expanding one file batch', async () => {
    const annotations = ['a1', 'a2', 'a3', 'a4'].map((id, i) => ({
      id, kind: 'pdf', body: `修改第 ${i + 1} 页`,
      target: { page: i + 1, rect: { x: .1, y: .2, width: .3, height: .4 } },
    }));
    const evidence = ['a1', 'a4'].flatMap(id => ['full', 'crop'].map(role => ({
      type: 'image', payload: { name: `file-${role}.jpg`, url: `/uploads/images/${id}-${role}.jpg`,
        annotation_id: id, screenshot_role: role },
    })));
    const content = '对文件「report.pdf」做了 4 处批注';
    await act(async () => root.render(<PreviewHarness message={{
      id: 10, content, type: 'text', content_blocks: [{ type: 'text', text: content }, ...evidence],
      metadata: { file_annotations: {
        contract_version: 'catsco.file-annotations.v1',
        source: { topic_id: 'p2p_7_9', message_id: 8, attachment_index: 0, name: 'report.pdf',
          url: '/uploads/files/report.pdf', size: 123, type: 'file', version: 'a'.repeat(64) },
        annotations, supplement: '统一标题字体',
      } },
    }} />));
    const card = container.querySelector('.v3-file-annotation');
    expect(card.querySelectorAll('li')).toHaveLength(3);
    expect(card.textContent).toContain('修改第 2 页');
    expect(card.textContent).not.toContain('修改第 4 页');
    expect(container.textContent.match(/统一标题字体/g)).toHaveLength(1);
    expect(card.querySelectorAll('.v3-file-annotation-evidence-button')).toHaveLength(1);
    await act(async () => card.querySelector('button[aria-expanded]').click());
    const rows = [...card.querySelectorAll('li')];
    expect(rows.map(row => row.querySelectorAll('.v3-file-annotation-evidence-button').length))
      .toEqual([1, 0, 0, 1]);
    await act(async () => rows[3].querySelector('[aria-label="预览第 4 处选区截图"]').click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('/uploads/images/a4-crop.jpg');
  });

  it.each([0, 2, 4])('renders one four-selection app message with %i screenshot pairs', async (count) => {
    const annotations = Array.from({ length: 4 }, (_, i) => ({
      id: 'a' + i, kind: 'element', body: '意见 ' + i, target: { element_id: 'node-' + i },
    }));
    const screenshots = annotations.slice(0, count).flatMap(({ id }) => ['crop', 'full'].map(role => ({
      type: 'image', payload: { annotation_id: id, screenshot_role: role, url: '/uploads/images/' + id + '-' + role + '.jpg' },
    })));
    const content = '应用标注 · 4 处';
    await act(async () => root.render(<PreviewHarness isSelf message={{
      id: 20, type: 'text', content,
      content_blocks: count ? [{ type: 'text', text: content }, ...screenshots.reverse()] : [],
      metadata: { gateway_annotations: {
        contract_version: 'catsco.gateway-annotations.v1', agent_uid: 7,
        app_id: 'demo', page: { path: '/board/' }, annotations,
      } },
    }} />));
    expect(container.querySelectorAll('.v3-message-bubble')).toHaveLength(1);
    expect(container.textContent.split(content)).toHaveLength(2);
    expect(container.querySelectorAll('.oc-rich-image-thumb')).toHaveLength(count);
    const toggle = container.querySelector('.v3-app-annotation-toggle');
    if (!count) {
      expect(toggle).toBeNull();
      expect(container.textContent).toContain('意见 3');
    } else {
      await act(async () => toggle.click());
    }
    const rows = [...container.querySelectorAll('.v3-app-annotation-previews li')];
    expect(rows).toHaveLength(4);
    rows.forEach((row, index) => {
      expect(row.textContent).toContain('意见 ' + index);
      expect(row.querySelector('img')?.getAttribute('src')).toBe(index < count
        ? '/uploads/images/a' + index + '-crop.jpg' : undefined);
    });
    if (count) {
      expect(rows[1].textContent).not.toContain('完整截图');
      await act(async () => rows[1].querySelector('.v3-file-annotation-evidence-button').click());
      await act(async () => document.querySelector('[role="dialog"] .v3-annotation-preview-switch').click());
      expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('/uploads/images/a1-full.jpg');
    }
  });

  it('pairs grouped app screenshots by selection id and keeps unrelated images separate', async () => {
    const annotations = Array.from({ length: 5 }, (_, i) => ({
      id: `a${i}`, kind: 'element', body: `意见 ${i}`, target: { element_id: `node-${i}` },
    }));
    const screenshots = annotations.map(({ id }) => ({
      type: 'image', payload: { annotation_id: id, screenshot_role: 'crop', url: `/uploads/images/${id}.png` },
    }));
    await act(async () => root.render(<PreviewHarness isSelf message={{
      id: 19, type: 'text', content: '一起调整',
      content_blocks: [{ type: 'text', text: '一起调整' }, ...screenshots.reverse(),
        { type: 'image', payload: { url: '/uploads/images/other.png' } }],
      metadata: { gateway_annotations: {
        contract_version: 'catsco.gateway-annotations.v1', agent_uid: 7,
        app_id: 'demo', page: { path: '/board/' }, annotations,
      } },
    }} />));
    const toggle = container.querySelector('.v3-app-annotation-toggle');
    const rows = [...container.querySelectorAll('.v3-app-annotation-previews li')];
    expect(rows).toHaveLength(5);
    expect(container.querySelectorAll('.oc-rich-image-thumb')).toHaveLength(6);
    expect(container.textContent).not.toContain('意见 1');
    await act(async () => toggle.click());
    rows.forEach((row, i) => {
      expect(row.querySelector('img').getAttribute('src')).toBe(`/uploads/images/a${i}.png`);
      expect(row.textContent).toContain(`意见 ${i}`);
    });
    expect(container.textContent).not.toContain('/board/');
    expect(container.textContent.match(/一起调整/g)).toHaveLength(1);
    await act(async () => toggle.click());
    expect(container.textContent).not.toContain('意见 1');
  });

  it('collapses long annotation lists behind an expand toggle', async () => {
    const annotations = Array.from({ length: 5 }, (_, index) => ({
      id: `a${index}`,
      kind: 'element',
      label: '',
      body: `批注 ${index}`,
      target: { element_id: `node-${index}` },
    }));
    await act(async () => {
      root.render(
        <PreviewHarness message={{
          id: 8,
          seq_id: 8,
          from_uid: 1,
          type: 'text',
          content: '按全部标注处理',
          metadata: {
            gateway_annotations: {
              contract_version: 'catsco.gateway-annotations.v1',
              agent_uid: 7,
              app_id: 'saturday-demo',
              page: { path: '/board' },
              annotations,
            },
          },
        }} />,
      );
      await flushAsync();
    });
    const card = container.querySelector('.v3-app-annotation');
    expect(card.textContent).not.toContain('批注 4');
    expect(card.textContent).toBe('应用标注 · 5 处');
    await act(async () => {
      card.querySelector('button').click();
      await flushAsync();
    });
    expect(card.querySelectorAll('li')).toHaveLength(5);
    expect(card.textContent).toContain('批注 4');
  });

  it('does not render a card for invalid or foreign metadata values', async () => {
    await act(async () => {
      root.render(
        <PreviewHarness message={{
          id: 9,
          seq_id: 9,
          from_uid: 1,
          type: 'text',
          content: '普通消息',
          metadata: {
            // Wrong contract version: the normalizer drops it entirely.
            gateway_annotations: {
              contract_version: 'catsco.gateway-annotations.v0',
              agent_uid: 7,
              app_id: 'saturday-demo',
              page: { path: '/board' },
              annotations: [{
                id: 'a1',
                kind: 'element',
                label: '',
                body: '恶意数据',
                target: { element_id: 'a' },
              }],
            },
          },
        }} />,
      );
      await flushAsync();
    });
    expect(container.querySelector('.v3-app-annotation')).toBeNull();
  });
});
