import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../api', () => ({
  resolveMediaURL: vi.fn((url) => url),
  getAuthRevision: vi.fn(() => 0),
  getToken: vi.fn(() => 'test-token'),
  api: {
    getCloudArtifacts: vi.fn(),
    listArtifactApps: vi.fn(),
    requestArtifactLaunch: vi.fn(),
    revokeArtifactOpenBinding: vi.fn(async () => ({})),
    getAgentFiles: vi.fn(),
    getTopicFiles: vi.fn(),
    publishCloudArtifact: vi.fn(),
    uploadFile: vi.fn(),
    deleteCloudArtifact: vi.fn(),
    restoreCloudArtifact: vi.fn(),
    getCloudArtifactTags: vi.fn(),
    setCloudArtifactTags: vi.fn(),
    deleteCloudArtifactTag: vi.fn(),
    deleteCloudArtifactTagEverywhere: vi.fn(),
    renameCloudArtifactTag: vi.fn(),
  },
}));

import { api } from '../api';
import { getToken, setToken } from '../auth-session';
import { FeedbackProvider } from '../components/feedback-system';
import CloudArtifactsPanel from './cloud-artifacts-panel';
import { promoGatewayApp, promoRegistryArtifact } from '../test-fixtures/promo-gateway';

function toolbarAction(container, label) {
  const directAction = container.querySelector(`.cloud-artifacts-header-actions > button[title="${label}"]`);
  if (directAction) return directAction;
  const menu = container.querySelector('.cloud-artifacts-overflow');
  if (!menu.open) menu.querySelector('summary').click();
  expect(menu.open).toBe(true);
  return [...menu.querySelectorAll('button')].find((button) => button.textContent === label);
}

const activeArtifact = {
  id: 'lesson-game',
  title: '课堂小游戏',
  kind: 'html',
  url: 'https://example.test/lesson-game/latest/',
  status: 'active',
  updated_at: '2026-07-22T06:00:00.000Z',
  publish_version: 2,
  source_title: '课堂任务',
  source_topic_id: 'p2p_7_440',
  creator_type: 'user',
  creator_uid: '8',
  creator_name: '成员甲',
  uploader_uid: '8',
  uploader_name: '成员甲',
  can_delete: true,
};

const deletedArtifact = {
  ...activeArtifact,
  status: 'deleted',
  deleted_at: '2026-07-22T07:00:00.000Z',
  can_delete: false,
  can_restore: true,
};

const historicalFile = {
  id: '820:0',
  name: '期末学情报告.pdf',
  url: '/uploads/files/term-report.pdf',
  file_key: 'term-report.pdf',
  mime_type: 'application/pdf',
  size: 728341,
  message_id: 820,
  topic_id: 'p2p_7_440',
  topic_name: '期末材料',
  created_at: '2026-07-29T02:20:00.000Z',
};

const historicalImage = {
  id: '821:0',
  type: 'image',
  name: '课堂照片.jpg',
  url: '/uploads/images/classroom.jpg',
  thumbnail: '/uploads/images/classroom-thumb.jpg',
  mime_type: 'image/jpeg',
  size: 182341,
  message_id: 821,
  topic_id: 'p2p_7_440',
  topic_name: '期末材料',
  created_at: '2026-07-29T03:20:00.000Z',
};

function TestPanel({
  initialTab = 'active',
  initialApp,
  topicId = 'p2p_7_440',
  agentUid = 440,
  onPreviewArtifact,
  onPreviewFile,
  onGatewayFrameChange,
  onGatewayAnnotationMode,
  onGatewayAnnotationState,
  onStartAnnotation,
  ...workspaceProps
}) {
  const [tab, setTab] = React.useState(initialTab);
  return (
    <FeedbackProvider>
      <CloudArtifactsPanel
        {...workspaceProps}
        agentUid={agentUid}
        topicId={topicId}
        tab={tab}
        initialApp={initialApp}
        onTabChange={setTab}
        onClose={vi.fn()}
        onPreviewArtifact={onPreviewArtifact}
        onPreviewFile={onPreviewFile}
        onGatewayFrameChange={onGatewayFrameChange}
        onGatewayAnnotationMode={onGatewayAnnotationMode}
        onGatewayAnnotationState={onGatewayAnnotationState}
        onStartAnnotation={onStartAnnotation}
      />
    </FeedbackProvider>
  );
}

describe('CloudArtifactsPanel', () => {
  let container;
  let root;
  let onPreviewArtifact;
  let onPreviewFile;
  let onGatewayFrameChange;
  let gatewayFrameChanges;
  let onGatewayAnnotationMode;
  let annotationModeRequests;
  let onGatewayAnnotationState;

  beforeEach(() => {
    api.listArtifactApps.mockReset();
    api.requestArtifactLaunch.mockReset();
    api.getCloudArtifacts.mockReset().mockResolvedValue({
      artifacts: [activeArtifact],
      viewer_relation: 'owner',
      visibility: 'agent_users',
    });
    api.getAgentFiles.mockReset().mockResolvedValue({
      files: [historicalFile],
      has_more: false,
      next_before_id: 0,
    });
    api.getTopicFiles.mockReset().mockResolvedValue({
      files: [historicalFile],
      has_more: false,
      next_before_id: 0,
    });
    api.deleteCloudArtifact.mockReset().mockResolvedValue({ ok: true, artifact: deletedArtifact });
    api.restoreCloudArtifact.mockReset().mockResolvedValue({ ok: true, artifact: activeArtifact });
    api.publishCloudArtifact.mockReset().mockResolvedValue({ ok: true, artifact: activeArtifact });
    api.uploadFile.mockReset().mockResolvedValue({ url: '/uploads/files/result.html' });
    api.getCloudArtifactTags.mockReset().mockResolvedValue({ tags: [] });
    api.setCloudArtifactTags.mockReset().mockImplementation(async (_agentUid, _artifactId, tags) => ({ tags }));
    api.deleteCloudArtifactTag.mockReset().mockResolvedValue({ ok: true });
    api.deleteCloudArtifactTagEverywhere.mockReset().mockResolvedValue({ ok: true, removed: 0 });
    api.renameCloudArtifactTag.mockReset().mockResolvedValue({ ok: true, renamed: 0 });
    onPreviewArtifact = vi.fn();
    onPreviewFile = vi.fn();
    gatewayFrameChanges = [];
    annotationModeRequests = [];
    onGatewayAnnotationMode = (mode) => {
      annotationModeRequests.push(mode);
    };
    onGatewayAnnotationState = vi.fn();
    onGatewayFrameChange = (value) => {
      gatewayFrameChanges.push(value
        ? {
          framePresent: Boolean(value.frame),
          url: value.url,
          artifact: value.artifact,
          signal: value.signal,
          annotationApp: value.annotationApp,
        }
        : null);
    };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: false });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  test('hands parameters to a ready bound frame once and does not equate opening with running', async () => {
    const app = { id: 'handoff-test', title: 'Handoff test', url: 'https://app.example/', handoff: {
      request_id: 'panel-request-123', topic_id: 'p2p_7_440', action: 'initialize',
      expires_at: Date.now() + 60000, parameters: { data_path: '/data/sample' },
    } };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: 'https://app.example/_launch/code' });
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={app} />));
    const frame = container.querySelector('iframe');
    expect(frame.getAttribute('sandbox').split(' ')).toContain('allow-downloads');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    await act(async () => Simulate.load(frame));
    expect(container.textContent).toContain('尚未交接');
    const hello = post.mock.calls[0][0];
    await act(async () => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://app.example', source: frame.contentWindow,
      data: { ...hello, type: 'ready', schema: { data_path: { type: 'path' } } },
    })));
    expect(post).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('等待应用确认');
    await act(async () => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://app.example', source: frame.contentWindow,
      data: { ...hello, type: 'ack', status: 'initialized' },
    })));
    expect(container.textContent).toContain('未运行');
    await act(async () => Simulate.load(frame));
    expect(post).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('不会重复发送');
  });

  test('retires only the handshake when a resident panel is parked before ready', async () => {
    const app = { id: 'parked-handoff', title: 'Parked', url: 'https://app.example/', handoff: {
      request_id: 'parked-request-123', topic_id: 'p2p_7_440', action: 'initialize',
      expires_at: Date.now() + 60000, parameters: { data_path: '/data/parked' },
    } };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: 'https://app.example/_launch/parked' });
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={app} isActive />));
    const frame = container.querySelector('iframe');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    await act(async () => Simulate.load(frame));
    const hello = post.mock.calls[0][0];
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={app} isActive={false} />));
    await act(async () => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://app.example', source: frame.contentWindow,
      data: { ...hello, type: 'ready', schema: { data_path: { type: 'path' } } },
    })));
    expect(post.mock.calls.map(call => call[0].type)).toEqual(['hello']);
    expect(container.querySelector('iframe')).toBe(frame);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    await act(async () => Simulate.load(frame));
    expect(post).toHaveBeenCalledTimes(1);
  });


  test.each(['before-ready', 'after-ready', 'before-load'])('keeps the resident frame for a new handoff %s without another launch or load', async (timing) => {
    const app = { id: 'resident-' + timing, title: 'Resident', url: 'https://app.example/', handoff: {
      request_id: 'resident-first-' + timing, topic_id: 'p2p_7_440', action: 'initialize',
      expires_at: Date.now() + 60000, parameters: { data_path: '/data/first' },
    } };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch
      .mockResolvedValueOnce({ launch_url: 'https://app.example/_launch/first-' + timing })
      .mockResolvedValueOnce({ launch_url: 'https://app.example/_launch/second-' + timing });
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={app} />));
    const frame = container.querySelector('iframe');
    const src = frame.src;
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    const ready = async (hello) => act(async () => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://app.example', source: frame.contentWindow,
      data: { ...hello, type: 'ready', schema: { data_path: { type: 'path' } } },
    })));
    if (timing !== 'before-load') await act(async () => Simulate.load(frame));
    const firstHello = post.mock.calls[0]?.[0];
    if (timing === 'after-ready') await ready(firstHello);
    const next = { ...app, handoff: { ...app.handoff, request_id: 'resident-second-' + timing, parameters: { data_path: '/data/second' } } };
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={next} />));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(frame.src).toBe(src);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    if (timing === 'before-load') {
      expect(post).not.toHaveBeenCalled();
      await act(async () => Simulate.load(frame));
    }
    const secondHello = post.mock.calls.at(-1)[0];
    expect(secondHello.type).toBe('hello');
    expect(secondHello.request_id).toBe(next.handoff.request_id);
    if (firstHello) {
      expect(secondHello.nonce).not.toBe(firstHello.nonce);
      const count = post.mock.calls.length;
      await ready(firstHello);
      expect(post).toHaveBeenCalledTimes(count);
    }
    await ready(secondHello);
    expect(post.mock.calls.at(-1)[0]).toMatchObject({ type: 'handoff', request_id: next.handoff.request_id, parameters: { data_path: '/data/second' } });
    const count = post.mock.calls.length;
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={{ ...next }} />));
    expect(post).toHaveBeenCalledTimes(count);
  });

  test('does not send a replacement handoff while parked or through a visitor frame', async () => {
    const app = { id: 'resident-visitor', title: 'Visitor', url: 'https://app.example/', handoff: {
      request_id: 'visitor-first-request', topic_id: 'p2p_7_440', action: 'initialize',
      expires_at: Date.now() + 60000, parameters: {},
    } };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockRejectedValue(new Error('offline'));
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={app} />));
    const frame = container.querySelector('iframe');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    await act(async () => Simulate.load(frame));
    const next = { ...app, handoff: { ...app.handoff, request_id: 'visitor-next-request' } };
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={next} isActive={false} />));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(post).not.toHaveBeenCalled();
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={next} isActive />));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(post).not.toHaveBeenCalled();
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
  });

  test.each(['topic', 'auth'])('discards a real pending launch after %s changes', async (boundary) => {
    const app = { id: 'pending-' + boundary, title: 'Pending', url: 'https://app.example/', handoff: {
      request_id: 'pending-request-' + boundary, topic_id: 'p2p_7_440', action: 'initialize',
      expires_at: Date.now() + 60000, parameters: {},
    } };
    let finish;
    const previousToken = getToken();
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => root.render(<TestPanel initialTab="gateway" initialApp={app} />));
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(container.querySelector('iframe')).toBeNull();
    if (boundary === 'topic') {
      await act(async () => root.render(<TestPanel initialTab="gateway" topicId="p2p_7_other" />));
    } else {
      await act(async () => setToken('resident-new-login'));
    }
    await act(async () => finish({ launch_url: 'https://app.example/_launch/stale-' + boundary }));
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).not.toContain('等待应用就绪');
    if (boundary === 'auth') await act(async () => setToken(previousToken));
  });

  test('shows files and apps with legacy results available from the overflow', async () => {
    await renderPanel({ initialTab: 'files' });
    expect([...container.querySelectorAll('button[role="tab"]')].map((button) => button.textContent))
      .toEqual(['文件', '应用']);
    await act(async () => { toolbarAction(container, '旧版应用').click(); });
    expect(container.querySelector('.cloud-artifacts-overflow')).toBeNull();
    expect(container.querySelector('[aria-label="返回文件"]')).not.toBeNull();
    expect(container.textContent).toContain('共享成果');
    expect(container.querySelector('.cloud-artifacts-role-badge')).toBeNull();
    expect(container.textContent).not.toContain('你可管理全部成果');
    expect(container.textContent).not.toContain('已添加该 Agent');
    expect(container.querySelector('.cloud-artifact-filter-trigger')?.textContent).toContain('筛选');
    expect(container.querySelector('.cloud-artifact-filter-trigger')?.getAttribute('aria-label')).toContain('范围：当前任务');
    expect(container.textContent).toContain('成员甲');
    expect(container.querySelector('.cloud-artifact-kind-icon.application .lucide-cloud')).not.toBeNull();
    expect(container.textContent).not.toContain('Agent 用户可见');
    expect(container.textContent).not.toContain('技能');
  });

  test('does not present an Agent as the uploader of a legacy result', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: '',
        creator_uid: '',
        creator_name: '',
        uploader_uid: '',
        uploader_name: '',
        agent_name: '豆包',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('上传用户未知');
    expect(container.textContent).not.toContain('豆包 生成');
    expect(container.textContent).not.toContain('Agent 用户可见');
  });

  test('shows the Agent creator name when no uploading account is present', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: 'agent',
        creator_name: '自迭代',
        uploader_uid: '',
        uploader_name: '',
        agent_name: '自迭代',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).not.toContain('Cycren');
    expect(container.textContent).toContain('自迭代 生成');
    expect(container.textContent).not.toContain('上传用户未知');
  });

  test('falls back to the Agent name when creator name is missing', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: 'agent',
        creator_name: '',
        uploader_uid: '',
        uploader_name: '',
        agent_name: '豆包',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('豆包 生成');
    expect(container.textContent).not.toContain('上传用户未知');
  });

  test('keeps Agent provenance when both Agent names are unavailable', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: 'agent',
        creator_name: '',
        uploader_name: '旧版成员',
        agent_name: '',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('Agent 生成');
    expect(container.textContent).not.toContain('旧版成员');
    expect(container.textContent).not.toContain('上传用户未知');
  });

  test('shows Agent provenance ahead of a legacy uploading account name', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: 'agent',
        creator_name: '自迭代',
        agent_name: '自迭代',
        uploader_name: 'Cycren',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('自迭代 生成');
    expect(container.textContent).not.toContain('Cycren');
  });

  test('prefers canonical user provenance over a legacy uploading account name', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: 'user',
        creator_name: '规范成员',
        uploader_name: '旧版成员',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('规范成员');
    expect(container.textContent).not.toContain('旧版成员');
  });

  test('uses the API unknown label for historical results with no provenance', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{
        ...activeArtifact,
        creator_type: 'unknown',
        creator_uid: '',
        creator_name: '',
        uploader_uid: '',
        uploader_name: '旧版上传账号',
        agent_name: '',
      }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('来源未知');
    expect(container.textContent).not.toContain('上传用户未知');
    expect(container.textContent).not.toContain('旧版上传账号');
  });

  test('filters results by the current task and can show all Agent results', async () => {
    const otherTaskArtifact = {
      ...activeArtifact,
      id: 'other-task-result',
      title: '其他任务成果',
      source_topic_id: 'grp_80',
    };
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [activeArtifact, otherTaskArtifact],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('课堂小游戏');
    expect(container.textContent).not.toContain('其他任务成果');

    const filterPopover = await openFilters();
    expect(filterPopover.getAttribute('role')).toBe('dialog');
    expect(filterPopover.style.position).toBe('fixed');
    await act(async () => filterPopover.querySelector('input[type="radio"][value="all"]').click());

    expect(container.textContent).toContain('课堂小游戏');
    expect(container.textContent).toContain('其他任务成果');
  });

  test('supports keyboard controls and Escape without closing the cloud panel', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [
        activeArtifact,
        { ...activeArtifact, id: 'other-task-result', source_topic_id: 'grp_80' },
      ],
      viewer_relation: 'owner',
    });
    await renderPanel();

    const scopeTrigger = container.querySelector('.cloud-artifact-filter-trigger');
    const filterPopover = await openFilters();
    await act(async () => filterPopover.querySelector('input[type="radio"][value="all"]').click());
    expect(scopeTrigger.getAttribute('aria-label')).toContain('范围：全部成果');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(scopeTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
  });

  test('summarizes active filters and keeps the popover outside the scroll container', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{ ...activeArtifact, tags: ['游戏'] }],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags.mockResolvedValueOnce({ tags: [{ tag: '游戏', count: 1 }] });
    await renderPanel();

    const scrollContainer = container.querySelector('.cloud-artifacts-body');
    scrollContainer.scrollTop = 24;
    const filterPopover = await openFilters();
    const trigger = container.querySelector('.cloud-artifact-filter-trigger');

    expect(scrollContainer.contains(filterPopover)).toBe(false);
    expect(scrollContainer.scrollTop).toBe(24);
    expect(filterPopover.getAttribute('data-cc-focus-group')).toBe('true');
    expect(filterPopover.querySelector('.cloud-artifact-filter-scope-section legend')).toBeNull();
    expect(filterPopover.querySelector('.cloud-artifact-filter-scope-section')?.getAttribute('aria-label'))
      .toBe('成果范围');
    expect(trigger.textContent).toContain('1');
    expect(filterPopover.textContent).not.toContain('选择后即时更新列表');
    expect(filterPopover.querySelector('button[aria-label="关闭筛选"]')).toBeNull();
    expect(filterPopover.querySelector('.cloud-artifact-filter-popover-footer')).not.toBeNull();

    await act(async () => filterPopover.querySelector('input[type="radio"][value="all"]').click());
    expect(trigger.querySelector('.cloud-artifact-filter-trigger-count')).toBeNull();
    expect(filterPopover.querySelector('.cloud-artifact-filter-popover-footer').textContent).toBe('管理标签');

    await act(async () => filterPopover.querySelector('input[type="checkbox"]').click());
    expect(trigger.querySelector('.cloud-artifact-filter-trigger-count')?.textContent).toBe('1');
    expect(container.querySelector('.cloud-artifact-active-filter-chip')?.textContent).toBe('游戏');
    expect(filterPopover.querySelector('.cloud-artifact-filter-tag-item.is-selected')).not.toBeNull();

    await act(async () => [...filterPopover.querySelectorAll('button')].find(button => button.textContent === '清除筛选').click());
    expect(trigger.querySelector('.cloud-artifact-filter-trigger-count')).toBeNull();
    expect(container.querySelector('.cloud-artifact-active-filter-chip')).toBeNull();
  });

  test('keeps legacy results without a task source visible in the current-task view', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{ ...activeArtifact, source_topic_id: undefined }],
      viewer_relation: 'owner',
    });
    await renderPanel();

    expect(container.textContent).toContain('课堂小游戏');
    expect(container.querySelector('.cloud-artifact-filter-trigger')?.getAttribute('aria-label')).toContain('范围：全部成果');
    expect(container.querySelector('.cloud-artifact-filter-trigger').getAttribute('aria-disabled')).toBe('true');
    expect(await openFilters()).toBeNull();
  });

  test('shows document motion while files load and replaces it with the file list', async () => {
    let resolveFiles;
    api.getTopicFiles.mockImplementationOnce(() => new Promise(resolve => { resolveFiles = resolve; }));
    await renderPanel({ initialTab: 'files' });

    expect(container.querySelector('.cloud-artifacts-body.is-loading [data-loading-kind="document"]')).not.toBeNull();
    expect(container.querySelector('.cc-loading-state[role="status"]')?.textContent).toContain('正在读取文件');
    await act(async () => {
      resolveFiles({ files: [historicalFile], has_more: false });
    });

    expect(container.querySelector('.cloud-artifacts-body.is-loading')).toBeNull();
    expect(container.querySelector('.cc-loading-state')).toBeNull();
    expect(container.textContent).toContain(historicalFile.name);
  });

  test('replaces file motion with an actionable error and retries', async () => {
    let rejectFiles;
    api.getTopicFiles.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectFiles = reject; }));
    await renderPanel({ initialTab: 'files' });
    await act(async () => { rejectFiles(new Error('offline')); });

    expect(container.querySelector('.cc-loading-state')).toBeNull();
    expect(container.querySelector('.cloud-artifacts-body.is-loading')).toBeNull();
    const error = container.querySelector('[role="alert"]');
    expect(error).not.toBeNull();
    await act(async () => { error.querySelector('button').click(); });
    expect(container.textContent).toContain(historicalFile.name);
  });

  test('shows stacked windows while gateway applications load', async () => {
    let resolveApps;
    api.listArtifactApps.mockImplementationOnce(() => new Promise(resolve => { resolveApps = resolve; }));
    await renderPanel({ initialTab: 'gateway' });
    expect(container.querySelector('.cloud-artifacts-body.is-loading [data-loading-kind="apps"]')).not.toBeNull();
    await act(async () => { resolveApps({ apps: [] }); });
    expect(container.querySelector('.cc-loading-state')).toBeNull();
    // The catalogue belongs to the signed-in user, not to the conversation's
    // Agent, so an empty one is phrased that way.
    expect(container.textContent).toContain('你还没有发布应用。');
  });

  test('labels a catalogue entry with the Agent that published it and its creator', async () => {
    api.listArtifactApps.mockResolvedValue({ apps: [{
      id: 'saturday-demo',
      title: 'Saturday',
      url: 'https://artifact.catsco.cc/saturday-demo/',
      agent_name: '设计助手',
      creator_name: '成员甲',
    }] });
    await renderPanel({ initialTab: 'gateway' });
    await flush();

    const item = container.querySelector('.cloud-artifacts-list .cloud-artifact-item');
    expect(item?.textContent).toContain('设计助手 发布');
    expect(item?.textContent).toContain('创建人 成员甲');
    // The labels are part of what the entry says, so a screen reader gets them
    // even though the button's own label overrides its content.
    expect(item?.querySelector('.cloud-artifact-main')?.getAttribute('aria-label'))
      .toContain('由 设计助手 发布');
    // Names cost a user read per distinct uid; only the label view asks.
    expect(api.listArtifactApps).toHaveBeenCalledWith(440, { names: true, agentCatalog: true });
  });

  test('loads conversation files without an Agent sender filter and opens the preview', async () => {
    await renderPanel({ initialTab: 'files' });

    expect(api.getTopicFiles).toHaveBeenCalledWith('p2p_7_440', {
      beforeId: 0,
      limit: 40,
    });
    expect(api.getAgentFiles).not.toHaveBeenCalled();
    expect(container.textContent).toContain('期末学情报告.pdf');
    expect(container.textContent).toContain('711.3 KB');

    await act(async () => {
      container.querySelector('button[aria-label="预览文件 期末学情报告.pdf"]').click();
    });
    expect(onPreviewFile).toHaveBeenCalledWith(historicalFile);
  });

  test('retries an older file page at the same cursor and keeps the existing files', async () => {
    let finishRetry;
    api.getTopicFiles
      .mockResolvedValueOnce({
        files: [historicalFile],
        has_more: true,
        next_before_id: 820,
        next_before_created_at: historicalFile.created_at,
      })
      .mockRejectedValueOnce(new Error('加载较早文件失败'))
      .mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve; }));
    await renderPanel({ initialTab: 'files' });

    await act(async () => {
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent === '加载更多')
        .click();
      await Promise.resolve();
    });

    const olderFileRequest = {
      beforeId: 820,
      beforeCreatedAt: historicalFile.created_at,
      limit: 40,
    };
    expect(api.getTopicFiles).toHaveBeenLastCalledWith('p2p_7_440', olderFileRequest);
    const list = container.querySelector('.cloud-artifacts-list');
    const failure = list.nextElementSibling;
    expect(failure.getAttribute('role')).toBe('alert');
    expect(failure.textContent).toContain('加载较早文件失败');
    expect(container.querySelector('.cloud-artifacts-load-more')).toBeNull();
    expect(container.textContent).toContain(historicalFile.name);

    const retry = failure.querySelector('button');
    await act(async () => {
      retry.focus();
      retry.click();
    });

    expect(failure.querySelector('button')).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    expect(retry.textContent).toBe('重试中');
    await act(async () => retry.click());
    expect(api.getTopicFiles).toHaveBeenCalledTimes(3);
    expect(api.getTopicFiles).toHaveBeenLastCalledWith('p2p_7_440', olderFileRequest);
    await act(async () => finishRetry({
      files: [{ ...historicalFile, id: '700:0', message_id: 700, name: '复习清单.docx' }],
      has_more: false,
      next_before_id: 0,
    }));

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain(historicalFile.name);
    expect(api.getAgentFiles).not.toHaveBeenCalled();
    expect(container.textContent).toContain('复习清单.docx');
  });

  test('shows images with thumbnails and keeps files sorted newest first', async () => {
    const olderFile = {
      ...historicalFile,
      id: '819:0',
      name: '较早报告.pdf',
      created_at: '2026-07-29T01:20:00.000Z',
    };
    api.getTopicFiles.mockResolvedValueOnce({
      files: [olderFile, historicalFile, historicalImage],
      has_more: false,
      next_before_id: 0,
    });
    await renderPanel({ initialTab: 'files' });

    const names = [...container.querySelectorAll('.cloud-file-item h4')].map((node) => node.textContent);
    expect(names).toEqual(['课堂照片.jpg', '期末学情报告.pdf', '较早报告.pdf']);
    expect(container.querySelector('.cloud-file-item img')?.getAttribute('src'))
      .toBe('/uploads/images/classroom-thumb.jpg');
    expect(container.querySelector('.cloud-file-item .cloud-file-meta-type')?.textContent).toBe('图片');
    expect(container.querySelector('button[aria-label="预览图片 课堂照片.jpg"] .cloud-artifact-open-icon'))
      .toBeNull();

    await act(async () => {
      container.querySelector('button[aria-label="预览图片 课堂照片.jpg"]').click();
    });
    expect(onPreviewFile).toHaveBeenCalledWith(historicalImage);
  });

  test('previews and copies an active result', async () => {
    await renderPanel();

    expect(container.querySelector('button[aria-label="预览 课堂小游戏"] .cloud-artifact-open-icon'))
      .toBeNull();

    await act(async () => {
      container.querySelector('button[aria-label="预览 课堂小游戏"]').click();
    });
    expect(onPreviewArtifact).toHaveBeenCalledWith(activeArtifact);

    await act(async () => {
      container.querySelector('button[aria-label="复制 课堂小游戏 链接"]').click();
      await Promise.resolve();
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(activeArtifact.url);
    expect(container.querySelector('[aria-label="已复制 课堂小游戏 链接"] .cc-copy-success-icon')).not.toBeNull();
  });

  test('does not show copy success when the clipboard rejects the request', async () => {
    navigator.clipboard.writeText.mockRejectedValueOnce(new Error('clipboard denied'));
    await renderPanel();
    await act(async () => {
      container.querySelector('button[aria-label="复制 课堂小游戏 链接"]').click();
    });
    expect(container.querySelector('.cc-copy-success-icon')).toBeNull();
    expect(container.textContent).toContain('链接复制失败');
  });

  test('lets the Agent owner delete and restore a result', async () => {
    api.getCloudArtifacts
      .mockResolvedValueOnce({
        artifacts: [{ ...activeArtifact, can_delete: false }],
        viewer_relation: 'owner',
      })
      .mockResolvedValueOnce({
        artifacts: [{ ...deletedArtifact, can_restore: false }],
        viewer_relation: 'owner',
      });
    await renderPanel();

    await act(async () => {
      container.querySelector('button[aria-label="下架 课堂小游戏"]').click();
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-confirm-actions button.danger').click();
      await Promise.resolve();
    });
    expect(api.deleteCloudArtifact).toHaveBeenCalledWith(440, 'lesson-game');
    expect(document.body.querySelector('.cc-toast')?.textContent).toContain('已下架共享成果');

    await act(async () => {
      container.querySelector('button[aria-label="打开回收站"]').click();
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector('button[aria-label="恢复 课堂小游戏"]').click();
      await Promise.resolve();
    });
    expect(api.restoreCloudArtifact).toHaveBeenCalledWith(440, 'lesson-game');
    expect([...document.body.querySelectorAll('.cc-toast')].some(
      (toast) => toast.textContent.includes('已恢复共享成果'),
    )).toBe(true);
  });

  test('keeps a friend viewer read-only', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [{ ...activeArtifact, can_delete: false }],
      viewer_relation: 'friend',
      visibility: 'agent_users',
    });
    await renderPanel();

    expect(container.querySelector('button[aria-label="打开回收站"]')).toBeNull();
    expect(container.querySelector('button[aria-label="下架 课堂小游戏"]')).toBeNull();
    expect(container.querySelector('button[aria-label="复制 课堂小游戏 链接"]')).not.toBeNull();
  });

  test('lets a member publish immediately when the artifact service advertises the capability', async () => {
    const publishedArtifact = {
      ...activeArtifact,
      id: 'member-result',
      title: '课堂网页',
      uploader_name: '成员甲',
      uploaded_by_me: true,
      can_delete: true,
    };
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [],
      viewer_relation: 'friend',
      visibility: 'agent_users',
      can_publish: true,
      publish_mode: 'immediate',
    });
    api.publishCloudArtifact.mockResolvedValueOnce({ ok: true, artifact: publishedArtifact });
    await renderPanel();

    const file = new File(['<h1>result</h1>'], '课堂网页.html', { type: 'text/html' });
    const input = container.querySelector('input[type="file"]');
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });

    expect(api.uploadFile).toHaveBeenCalledWith(file, 'file');
    expect(api.publishCloudArtifact).toHaveBeenCalledWith(440, {
      title: '课堂网页',
      kind: 'html',
      url: 'http://localhost:3000/uploads/files/result.html',
      source_topic_id: 'p2p_7_440',
    });
    expect(container.textContent).toContain('课堂网页');
    expect(container.textContent).toContain('成员甲');
    expect(container.textContent).not.toContain('我上传');
    expect(container.querySelector('.cloud-artifacts-role-badge')).toBeNull();
    expect(container.textContent).not.toContain('你可以查看和上传成果，并可管理成果标签');
    expect(container.querySelector('button[aria-label="下架 课堂网页"]')).not.toBeNull();
    expect(container.textContent).not.toContain('待审核');
    expect(document.body.querySelector('.cc-toast')?.textContent).toContain('已共享内容到云端');
  });

  test('keeps the upload control hidden for a legacy artifact service', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [activeArtifact],
      viewer_relation: 'friend',
      visibility: 'agent_users',
    });
    await renderPanel();

    expect(container.querySelector('button[aria-label="上传成果"]')).toBeNull();
    expect(container.querySelector('.cloud-artifacts-role-badge')).toBeNull();
    expect(container.textContent).not.toContain('你可以查看成果，并可管理成果标签');
  });

  test('shows a file heading when the current conversation has no Agent', async () => {
    await renderPanel({ initialTab: 'files', agentUid: 0 });

    expect(container.querySelector('.cloud-artifacts-header h2')?.textContent).toBe('文件');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(api.getTopicFiles).toHaveBeenCalledWith('p2p_7_440', {
      beforeId: 0,
      limit: 40,
    });
    expect(api.getAgentFiles).not.toHaveBeenCalled();
    expect(api.getCloudArtifacts).not.toHaveBeenCalled();
    expect(container.querySelector('.cloud-artifact-filter-trigger')).toBeNull();
  });

  test('opens all Agent results when no conversation exists', async () => {
    const otherTaskArtifact = {
      ...activeArtifact,
      id: 'other-task-result',
      title: '其他任务成果',
      source_topic_id: 'grp_80',
    };
    api.getCloudArtifacts.mockResolvedValueOnce({
      artifacts: [activeArtifact, otherTaskArtifact],
      viewer_relation: 'owner',
    });

    await renderPanel({ topicId: '', initialTab: 'active' });

    expect(container.textContent).toContain('课堂小游戏');
    expect(container.textContent).toContain('其他任务成果');
    expect(container.querySelector('.cloud-artifact-filter-trigger')?.getAttribute('aria-label'))
      .toContain('范围：全部成果');
    expect(container.querySelector('.cloud-artifacts-header h2')?.textContent).toBe('旧版应用');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(api.getAgentFiles).not.toHaveBeenCalled();
  });

  test('shows a useful empty state and retry action', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({ artifacts: [], viewer_relation: 'owner' });
    await renderPanel();
    expect(container.textContent).toContain('当前任务还没有共享成果');

    api.getCloudArtifacts.mockRejectedValueOnce(new Error('成果服务暂时不可用'));
    await act(async () => {
      container.querySelector('button[aria-label="刷新当前栏目"]').click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('成果服务暂时不可用');
    expect([...container.querySelectorAll('button')].some((button) => button.textContent === '重试')).toBe(true);
  });

  test('offers workspace expansion for cloud lists', async () => {
    api.getCloudArtifacts.mockResolvedValueOnce({ artifacts: [activeArtifact], viewer_relation: 'owner' });
    const onToggleWorkspaceFullscreen = vi.fn();
    await renderPanel({ onToggleWorkspaceFullscreen });
    const button = container.querySelector('[aria-label="全屏查看云内容"]');
    expect(button).not.toBeNull();
    await act(async () => button.click());
    expect(onToggleWorkspaceFullscreen).toHaveBeenCalledTimes(1);
  });

  test('offers workspace expansion for cloud content and retains an open app iframe', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    // An app launched directly stays visible even if the catalogue is empty.
    api.listArtifactApps.mockResolvedValue({ apps: [] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url });
    const onWorkspacePreviewChange = vi.fn();
    const onToggleWorkspaceFullscreen = vi.fn();
    const props = { initialTab: 'gateway', initialApp: app, onWorkspacePreviewChange, onToggleWorkspaceFullscreen };
    await renderPanel(props);
    await flush();
    const frame = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(frame).not.toBeNull();
    expect(container.textContent).not.toContain('你还没有发布应用。');
    expect(onWorkspacePreviewChange).toHaveBeenLastCalledWith(true);
    await act(async () => container.querySelector('[aria-label="全屏查看应用"]').click());
    expect(onToggleWorkspaceFullscreen).toHaveBeenCalledTimes(1);
    await renderPanel({ ...props, workspaceFullscreen: true });
    expect(container.querySelector('[aria-label="还原应用视图"]')).not.toBeNull();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBe(frame);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    await act(async () => container.querySelector('[aria-label="返回应用列表"]').click());
    expect(onWorkspacePreviewChange).toHaveBeenLastCalledWith(false);
    expect(container.querySelector('.cc-workspace-fullscreen-action')).toBeNull();
  });

  test('keeps a cn binding when the app advertises both cc and cn roots', async () => {
    const app = {
      id: 'saturday-demo',
      title: 'Saturday',
      url: 'https://artifact.catsco.cc/saturday-demo/',
      urls: ['https://artifact.catsco.cc/saturday-demo/', 'https://artifact.catsco.cn/saturday-demo/'],
    };
    const binding = {
      contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: 'aob_cn_open_123456789',
      topic_id: 'p2p_7_440',
      agent_uid: 440,
      app_id: app.id,
      app_origin: 'https://artifact.catsco.cn',
      expires_at: '2099-01-01T00:00:00Z',
    };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({
      launch_url: 'https://artifact.catsco.cn/_launch/code',
      open_binding: binding,
    });

    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();

    expect(api.revokeArtifactOpenBinding).not.toHaveBeenCalled();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src'))
      .toBe('https://artifact.catsco.cn/_launch/code');
    expect(container.querySelector('[aria-label="批注应用"]')?.disabled).toBe(false);
  });

  test('refreshing an open application reloads the frame instead of only the catalogue', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url });
    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();

    const before = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(before).not.toBeNull();
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);

    // Re-assigning the same `src` keeps the existing document, so a republished
    // application would keep showing its first response. Refresh has to remount
    // the frame and re-mint the launch binding, like entering the app again.
    api.requestArtifactLaunch.mockClear();
    await act(async () => {
      toolbarAction(container, '刷新应用').click();
    });
    await flush();

    const after = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
    expect(after.getAttribute('src')).toBe(app.url);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
  });

  test('a failed refresh keeps the open binding and the current application', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    const binding = { contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: 'aob_refresh_keep_123456789', topic_id: 'p2p_7_440', agent_uid: 440,
      app_id: 'saturday-demo', app_origin: 'https://artifact.catsco.cc', expires_at: '2099-01-01T00:00:00Z' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url, open_binding: binding });
    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();

    const before = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(before).not.toBeNull();
    api.revokeArtifactOpenBinding.mockClear();

    // A refresh that cannot mint a new launch must not cost the visitor the
    // session they already have: no revoke, no guest downgrade, frame untouched.
    api.requestArtifactLaunch.mockRejectedValueOnce(new Error('artifact_launch_rate_limited'));
    await act(async () => {
      toolbarAction(container, '刷新应用').click();
    });
    await flush();

    expect(api.revokeArtifactOpenBinding).not.toHaveBeenCalled();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBe(before);
    expect(container.textContent).not.toContain('身份未附带');
    expect(container.textContent).toContain('应用刷新失败');
  });

  test('a visitor refresh remounts the plain URL instead of reporting a failure', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    // No launch reaches the gateway, so the application opens as a guest.
    api.requestArtifactLaunch.mockRejectedValue(new Error('artifact_launch_unavailable'));
    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();

    const before = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(before).not.toBeNull();
    expect(before.getAttribute('src')).toBe(app.url);

    // A guest holds no binding, so remounting the plain URL cannot cost them a
    // session. Refusing here reported a failure while the safe action was free.
    await act(async () => {
      toolbarAction(container, '刷新应用').click();
    });
    await flush();

    const after = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
    expect(after.getAttribute('src')).toBe(app.url);
    expect(container.textContent).not.toContain('应用刷新失败');
  });

  test('retry beside an open application reloads the frame, not just the catalogue', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    const binding = { contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: 'aob_retry_focus_123456789', topic_id: 'p2p_7_440', agent_uid: 440,
      app_id: 'saturday-demo', app_origin: 'https://artifact.catsco.cc', expires_at: '2099-01-01T00:00:00Z' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url, open_binding: binding });
    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();

    // Fail one refresh so the error block (and its retry button) is on screen
    // while an application is open. This open holds a binding, so it keeps the
    // frame and reports the failure.
    api.requestArtifactLaunch.mockRejectedValueOnce(new Error('artifact_launch_rate_limited'));
    await act(async () => {
      toolbarAction(container, '刷新应用').click();
    });
    await flush();
    expect(container.textContent).toContain('应用刷新失败');

    // That button must repeat the action that failed. Reading the catalogue
    // would leave the frame showing the document it already had.
    const catalogueCallsBefore = api.listArtifactApps.mock.calls.length;
    api.requestArtifactLaunch.mockClear();
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url, open_binding: binding });
    await act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === '重试').click();
    });
    await flush();

    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(api.listArtifactApps.mock.calls.length).toBe(catalogueCallsBefore);
  });


  test('refreshing an open application does not re-read the catalogue', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url });
    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();

    // Reading the catalogue here would use the `tab` captured at click time, so a
    // tab switch mid-refresh could let a stale response overwrite another tab.
    const catalogueCallsBefore = api.listArtifactApps.mock.calls.length;
    await act(async () => {
      toolbarAction(container, '刷新应用').click();
    });
    await flush();

    expect(api.listArtifactApps.mock.calls.length).toBe(catalogueCallsBefore);
  });

  test('consumes a quick application selection once across tab changes and reopening the list', async () => {
    const app = { id: 'saturday-demo', title: 'Saturday', url: 'https://artifact.catsco.cc/saturday-demo/' };
    api.listArtifactApps.mockReset().mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockReset().mockResolvedValue({ launch_url: app.url });
    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src')).toBe(app.url);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);

    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
    });
    await renderPanel({ initialApp: app });
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBeNull();
    await act(async () => {
      [...container.querySelectorAll('button[role="tab"]')].find((button) => button.textContent === '文件').click();
    });
    await act(async () => {
      [...container.querySelectorAll('button[role="tab"]')].find((button) => button.textContent === '应用').click();
    });
    await flush();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBeNull();
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);

    const nextApp = { id: 'other-app', title: 'Other', url: 'https://artifact.catsco.cc/other-app/' };
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: nextApp.url });
    await renderPanel({ initialApp: nextApp });
    await flush();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src')).toBe(nextApp.url);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(2);
  });

  test('opens the initial application after StrictMode replays mount effects', async () => {
    const app = { id: 'strict-app', title: 'Strict', url: 'https://artifact.catsco.cc/strict-app/' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url });
    await act(async () => {
      root.render(<React.StrictMode><TestPanel initialTab="gateway" initialApp={app} /></React.StrictMode>);
    });
    await flush();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src')).toBe(app.url);
    expect(container.querySelector('.cloud-artifacts-tabs')).toBeNull();
    await act(async () => { container.querySelector('[aria-label="返回应用列表"]').click(); });
    await act(async () => {
      [...container.querySelectorAll('button[role="tab"]')].find((button) => button.textContent === '文件').click();
    });
    api.requestArtifactLaunch.mockClear();
    await act(async () => {
      [...container.querySelectorAll('button[role="tab"]')].find((button) => button.textContent === '应用').click();
    });
    await flush();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBeNull();
    expect(api.requestArtifactLaunch).not.toHaveBeenCalled();
  });

  test('does not relaunch the same application when the parent rebuilds its record', async () => {
    const app = { id: 'stable-app', title: 'Stable', url: 'https://artifact.catsco.cc/stable-app/' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url });

    await renderPanel({ initialTab: 'gateway', initialApp: app });
    await flush();
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src')).toBe(app.url);

    // Switching conversations hands the panel a freshly built record for the
    // same application. Treating that as a new application would tear the
    // iframe down and lose everything it was holding.
    api.requestArtifactLaunch.mockClear();
    await renderPanel({
      initialTab: 'gateway',
      initialApp: { id: 'stable-app', title: 'Stable', url: app.url },
    });
    await flush();
    expect(api.requestArtifactLaunch).not.toHaveBeenCalled();
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src')).toBe(app.url);

    // A genuinely different application still opens.
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: 'https://artifact.catsco.cc/second-app/' });
    await renderPanel({
      initialTab: 'gateway',
      initialApp: { id: 'second-app', title: 'Second', url: 'https://artifact.catsco.cc/second-app/' },
    });
    await flush();
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
  });

  test('shares the gateway public address, not the conversation-bound viewer URL', async () => {
    api.listArtifactApps.mockResolvedValueOnce({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        urls: ['https://artifact.catsco.cc/saturday-demo/', 'https://artifact.catsco.cn/saturday-demo/'],
        status: 'ready',
      }],
    });

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });

    await act(async () => {
      container.querySelector('button[aria-label="复制 Saturday 演示应用 的分享链接"]').click();
      await Promise.resolve();
    });

    // The gateway address needs no identity, so a recipient without an account
    // still opens it. The viewer URL would carry this conversation instead.
    const copied = navigator.clipboard.writeText.mock.calls.at(-1)[0];
    expect(copied).toBe('https://artifact.catsco.cc/saturday-demo/');
    expect(copied).not.toContain('artifact-viewer');
    expect(copied).not.toContain('topic');
    expect(container.querySelector('button[aria-label="已复制 Saturday 演示应用 的分享链接"]')).not.toBeNull();
  });

  test('lists gateway applications and opens one inside the sidebar', async () => {
    api.listArtifactApps.mockResolvedValueOnce({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        status: 'ready',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });

    expect(api.listArtifactApps).toHaveBeenCalledWith(440, { names: true, agentCatalog: true });
    expect(container.textContent).toContain('Saturday 演示应用');
    expect(container.textContent).toContain('ready');

    // Opening an application keeps the user in the sidebar.
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });
    const frame = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(frame?.getAttribute('src')).toBe('https://artifact.catsco.cc/saturday-demo/');
    expect(openSpy).not.toHaveBeenCalled();

    // Opening in a new page stays available as a secondary action, but it is
    // confirmed first: the new tab no longer belongs to this conversation.
    await act(async () => {
      toolbarAction(container, '新页面打开').click();
      await Promise.resolve();
    });
    expect(openSpy).not.toHaveBeenCalled();
    // The confirmation is portalled onto the document, outside the panel.
    expect(document.body.textContent).toContain('新页面打开，则不再绑定会话');
    await act(async () => {
      [...document.querySelectorAll('button')]
        .find((button) => button.textContent === '仍然打开').click();
      await Promise.resolve();
    });
    // A new tab opens the application's own address, never the hosted viewer:
    // the viewer URL would carry this conversation into the address bar.
    expect(openSpy).toHaveBeenCalledWith('https://artifact.catsco.cc/saturday-demo/', '_blank', 'noopener,noreferrer');

    // Going back returns to the list.
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBeNull();
    expect(container.textContent).toContain('Saturday 演示应用');
    openSpy.mockRestore();
  });

  test('opens a gateway application through a one-time code so it knows the viewer', async () => {
    api.listArtifactApps.mockResolvedValueOnce({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        status: 'ready',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });
    api.requestArtifactLaunch.mockResolvedValue({
      app_id: 'saturday-demo',
      launch_url: 'https://artifact.catsco.cc/_launch/code-123?next=/saturday-demo/',
    });
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });

    expect(api.requestArtifactLaunch).toHaveBeenCalledWith({ app: 'saturday-demo', topic_id: 'p2p_7_440' });
    // The frame loads the launch address, because that is what carries the
    // visitor's identity: the plain application address is a guest, and an
    // application that has to know who is asking refuses to run.
    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src'))
      .toBe('https://artifact.catsco.cc/_launch/code-123?next=/saturday-demo/');
    expect(container.textContent).not.toContain('身份未附带');

    const loadedFrame = container.querySelector('.cloud-artifacts-gateway-frame');
    await act(async () => {
      Simulate.load(loadedFrame);
      await Promise.resolve();
    });
    const loadedBinding = gatewayFrameChanges.at(-1);
    expect(loadedBinding).toMatchObject({
      url: 'https://artifact.catsco.cc/_launch/code-123?next=/saturday-demo/',
      framePresent: true,
      signal: expect.any(AbortSignal),
    });
    expect(loadedBinding.signal.aborted).toBe(false);

    // A new page opens the application's own address and never spends a launch
    // code: that address is the one to show and to share, and the gateway
    // recognises the visitor from the platform's domain cookie on its own.
    api.requestArtifactLaunch.mockClear();
    await act(async () => {
      toolbarAction(container, '新页面打开').click();
      await Promise.resolve();
    });
    // The tab loses the conversation binding, so the user is asked first.
    await act(async () => {
      [...document.querySelectorAll('button')]
        .find((button) => button.textContent === '仍然打开').click();
      await Promise.resolve();
    });
    expect(openSpy).toHaveBeenCalledWith(
      'https://artifact.catsco.cc/saturday-demo/',
      '_blank',
      'noopener,noreferrer',
    );
    expect(api.requestArtifactLaunch).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  test('keeps a gateway-only app annotatable without a visible notice', async () => {
    api.listArtifactApps.mockResolvedValueOnce({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        status: 'ready',
      }],
    });
    api.requestArtifactLaunch.mockResolvedValueOnce({
      launch_url: 'https://artifact.catsco.cc/_launch/code-123?next=/saturday-demo/',
    });
    api.getCloudArtifacts.mockRejectedValue(new Error('artifact_registry_down'));

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });

    // The task-registry mismatch stays internal: it must not surface a notice,
    // and it must not disable annotation for a gateway-only app.
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain('浏览与标注不受影响');
    expect(container.querySelector('[aria-label="批注应用"]')).not.toBeNull();
  });

  test('binds the loaded gateway frame with application metadata and an abort signal', async () => {
    const gatewayArtifact = {
      ...activeArtifact,
      ...promoRegistryArtifact,
      agent_uid: '440',
      url: 'https://artifact.catsco.cc/promo-content-studio/',
    };
    api.listArtifactApps.mockResolvedValueOnce({
      apps: [{
        ...promoGatewayApp,
      }],
    });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [gatewayArtifact] });
    api.requestArtifactLaunch.mockResolvedValueOnce({
      launch_url: 'data:text/html,<p>gateway</p>',
    });

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    await act(() => {
      container.querySelector('.cloud-artifact-main').click();
    });

    const frame = container.querySelector('.cloud-artifacts-gateway-frame');
    expect(frame).not.toBeNull();
    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    const change = gatewayFrameChanges.at(-1);
    expect(change).toMatchObject({
      // The frame loads what the launch returned, which is what carries the
      // visitor's identity for this one open.
      url: 'data:text/html,<p>gateway</p>',
      framePresent: true,
      artifact: expect.objectContaining({ id: 'promo-content-studio', publish_version: 18 }),
      signal: expect.any(AbortSignal),
    });
    expect(change.signal.aborted).toBe(false);
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    expect(change.signal.aborted).toBe(true);
    expect(gatewayFrameChanges.at(-1)).toBeNull();
  });

  test('falls back to the plain URL and says so when no code can be obtained', async () => {
    api.listArtifactApps.mockResolvedValueOnce({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        status: 'ready',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });
    api.requestArtifactLaunch.mockRejectedValue(new Error('artifact_gateway_unavailable'));
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });

    expect(container.querySelector('.cloud-artifacts-gateway-frame')?.getAttribute('src'))
      .toBe('https://artifact.catsco.cc/saturday-demo/');
    expect(container.textContent).toContain('身份未附带');

    await act(async () => {
      toolbarAction(container, '新页面打开').click();
      await Promise.resolve();
    });
    await act(async () => {
      // The confirmation is portalled onto the document, outside the panel.
      [...document.querySelectorAll('button')]
        .find((button) => button.textContent === '仍然打开').click();
      await Promise.resolve();
    });
    // No launch could be obtained, so the tab still opens the application's own
    // address rather than a viewer that would only show a guest.
    expect(openSpy).toHaveBeenCalledWith(
      'https://artifact.catsco.cc/saturday-demo/',
      '_blank',
      'noopener,noreferrer',
    );
    openSpy.mockRestore();
  });

  test('closes the embedded application when the conversation changes', async () => {
    api.listArtifactApps.mockResolvedValue({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        status: 'ready',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });

    await renderPanel({ initialTab: 'active' });
    await act(async () => {
      container.querySelector('[aria-label="返回应用列表"]').click();
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).not.toBeNull();

    await renderPanel({ initialTab: 'active', topicId: 'p2p_9_441', agentUid: 441 });

    expect(container.querySelector('.cloud-artifacts-gateway-frame')).toBeNull();
  });

  test('shows one state while loading, after failure, and after retrying an empty application list', async () => {
    let rejectList;
    api.listArtifactApps.mockImplementationOnce(() => new Promise((_, reject) => { rejectList = reject; }))
      .mockResolvedValueOnce({ apps: [] });

    await renderPanel({ initialTab: 'gateway', topicId: '' });
    expect(container.textContent.match(/正在读取应用/g)).toHaveLength(1);
    expect(container.querySelector('.cloud-artifacts-status')).toBeNull();

    await act(async () => rejectList(new Error('artifact_gateway_unavailable')));
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(container.textContent.match(/应用清单暂时不可用/g)).toHaveLength(1);
    expect(container.textContent).not.toContain('你还没有发布应用。');

    await act(async () => container.querySelector('[role="alert"] button').click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('.cloud-artifacts-status')?.textContent).toBe('你还没有发布应用。');
    expect(container.querySelectorAll('.cloud-artifacts-status')).toHaveLength(1);
    expect(container.querySelector('.cloud-artifacts-list')).toBeNull();
  });

  test('unbound preview can create an annotation task and retains errors for retry', async () => {
    const app = { id: 'board', title: '看板', url: 'https://artifact.catsco.cc/board/' };
    api.listArtifactApps.mockResolvedValue({ apps: [app] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: app.url });
    const onStartAnnotation = vi.fn().mockRejectedValueOnce(new Error('创建任务失败')).mockResolvedValue({});
    await renderPanel({ initialTab: 'gateway', initialApp: app, topicId: '', onStartAnnotation });
    await flush();
    const button = container.querySelector('[aria-label="新建任务并标注"]');
    expect(button.disabled).toBe(false);
    expect(api.requestArtifactLaunch).toHaveBeenCalledWith({ app: 'board' });
    await act(async () => { button.click(); await Promise.resolve(); });
    expect(onStartAnnotation).toHaveBeenCalledWith(expect.objectContaining({ id: 'board' }), { signal: expect.any(AbortSignal) });
    expect(container.textContent).toContain('创建任务失败');
    expect(container.querySelector('.cloud-artifacts-gateway-frame')).not.toBeNull();
    await act(async () => { button.click(); await Promise.resolve(); });
    expect(onStartAnnotation).toHaveBeenCalledTimes(2);
  });

  async function renderPanel({
    initialTab = 'active',
    initialApp,
    topicId = 'p2p_7_440',
    agentUid = 440,
    onStartAnnotation,
    ...workspaceProps
  } = {}) {
    await act(async () => {
      root.render(
        <TestPanel
          {...workspaceProps}
          initialTab={initialTab}
          initialApp={initialApp}
          topicId={topicId}
          agentUid={agentUid}
          onPreviewArtifact={onPreviewArtifact}
          onPreviewFile={onPreviewFile}
          onGatewayFrameChange={onGatewayFrameChange}
          onGatewayAnnotationMode={onGatewayAnnotationMode}
          onGatewayAnnotationState={onGatewayAnnotationState}
          onStartAnnotation={onStartAnnotation}
        />,
      );
      await Promise.resolve();
    });
  }

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function openFilters() {
    const trigger = container.querySelector('.cloud-artifact-filter-trigger');
    trigger.getBoundingClientRect = () => ({
      bottom: 80, height: 36, left: 240, right: 324, top: 44, width: 84,
      x: 240, y: 44, toJSON: () => ({}),
    });
    await act(async () => {
      trigger.click();
      await Promise.resolve();
    });
    return document.body.querySelector('.cloud-artifact-filter-popover');
  }

  async function manageTags(panel) {
    await act(async () => [...panel.querySelectorAll('button')].find(button => button.textContent === '管理标签').click());
  }

  test('groups multi-tag results by full and partial matches', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [
        { ...activeArtifact, tags: ['游戏', '演示'] },
        { ...activeArtifact, id: 'lesson-poster', title: '课堂海报', tags: ['游戏'] },
        { ...activeArtifact, id: 'reading-notes', title: '读书笔记', tags: ['阅读'] },
      ],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags.mockResolvedValue({
      tags: [
        { tag: '游戏', count: 2 },
        { tag: '演示', count: 1 },
        { tag: '阅读', count: 1 },
      ],
    });
    await renderPanel();

    const filterPopover = await openFilters();
    const tagItems = [...filterPopover.querySelectorAll('.cloud-artifact-filter-tag-item')];
    expect(tagItems.map((item) => item.textContent)).toEqual(['游戏2', '演示1', '阅读1']);
    expect(container.textContent).toContain('课堂海报');

    await act(async () => {
      tagItems.find((item) => item.textContent === '游戏2')
        .querySelector('input[type="checkbox"]')
        .click();
    });
    await flush();
    expect([...container.querySelectorAll('.cloud-artifact-item')]).toHaveLength(2);
    expect(container.textContent).not.toContain('读书笔记');

    await act(async () => {
      [...document.querySelectorAll('.cloud-artifact-filter-tag-item')]
        .find((item) => item.textContent === '演示1')
        .querySelector('input[type="checkbox"]')
        .click();
    });
    await flush();
    const visible = [...container.querySelectorAll('.cloud-artifact-item')];
    expect(visible).toHaveLength(2);
    expect(visible[0].textContent).toContain('课堂小游戏');
    expect(visible[1].textContent).toContain('课堂海报');
    expect(container.textContent).toContain('全部匹配');
    expect(container.textContent).toContain('部分匹配');
    expect(container.textContent).toContain('清除标签');

    await act(async () => {
      container.querySelector('.cloud-artifact-active-filter-clear').click();
    });
    await flush();
    expect([...container.querySelectorAll('.cloud-artifact-item')]).toHaveLength(3);
  });

  test('single-tag filtering stays ungrouped', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [
        { ...activeArtifact, tags: ['游戏', '演示'] },
        { ...activeArtifact, id: 'lesson-poster', title: '课堂海报', tags: ['游戏'] },
      ],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '游戏', count: 2 }, { tag: '演示', count: 1 }] });
    await renderPanel();

    const filterPopover = await openFilters();
    const gameItem = [...filterPopover.querySelectorAll('.cloud-artifact-filter-tag-item')]
      .find((item) => item.textContent === '游戏2');
    await act(async () => gameItem.querySelector('input[type="checkbox"]').click());
    await flush();

    expect(container.textContent).not.toContain('全部匹配');
    expect(container.textContent).not.toContain('部分匹配');
    expect([...container.querySelectorAll('.cloud-artifact-item')]).toHaveLength(2);
  });

  test('owner adds and removes tags from the inline editor', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ ...activeArtifact, tags: ['游戏'] }],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '游戏', count: 1 }] });
    await renderPanel();

    await act(async () => {
      container.querySelector('button[aria-label="编辑 课堂小游戏 的标签"]').click();
    });
    await flush();

    const input = container.querySelector('.cloud-artifact-tag-editor input');
    expect(input).not.toBeNull();
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      ).set;
      valueSetter.call(input, '演示');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-tag-add').click();
    });
    await flush();

    expect(api.setCloudArtifactTags).toHaveBeenCalledWith(440, 'lesson-game', ['游戏', '演示']);
    const removeButtons = [...container.querySelectorAll('button[aria-label="移除标签 游戏"]')];
    expect(removeButtons).toHaveLength(1);

    await act(async () => {
      removeButtons[0].click();
    });
    await flush();
    expect(api.setCloudArtifactTags).toHaveBeenLastCalledWith(440, 'lesson-game', ['演示']);
  });

  test('friend can edit tags', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ ...activeArtifact, tags: ['游戏'] }],
      viewer_relation: 'friend',
    });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '游戏', count: 1 }] });
    await renderPanel();

    expect(container.querySelector('.cloud-artifacts-role-badge')).toBeNull();
    expect(container.textContent).not.toContain('你可以查看成果，并可管理成果标签');

    const editButton = container.querySelector('button[aria-label="编辑 课堂小游戏 的标签"]');
    expect(editButton).not.toBeNull();

    await act(async () => {
      editButton.click();
    });
    await flush();

    const input = container.querySelector('.cloud-artifact-tag-editor input');
    expect(input).not.toBeNull();
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      ).set;
      valueSetter.call(input, '演示');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container.querySelector('.cloud-artifact-tag-add').click();
    });
    await flush();

    expect(api.setCloudArtifactTags).toHaveBeenCalledWith(440, 'lesson-game', ['游戏', '演示']);
    const removeButtons = [...container.querySelectorAll('button[aria-label="移除标签 游戏"]')];
    expect(removeButtons).toHaveLength(1);

    await act(async () => {
      removeButtons[0].click();
    });
    await flush();
    expect(api.setCloudArtifactTags).toHaveBeenLastCalledWith(440, 'lesson-game', ['演示']);
  });

  test('friend removes a tag from the tag editor', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ ...activeArtifact, tags: ['游戏'] }],
      viewer_relation: 'friend',
    });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '游戏', count: 1 }] });
    await renderPanel();

    await act(async () => {
      container.querySelector('button[aria-label="编辑 课堂小游戏 的标签"]').click();
    });
    await flush();

    const editorChipRemove = container.querySelector(
      '.cloud-artifact-tag-editor button[aria-label="移除标签 游戏"]',
    );
    expect(editorChipRemove).not.toBeNull();
    await act(async () => {
      editorChipRemove.click();
    });
    await flush();
    expect(api.setCloudArtifactTags).toHaveBeenLastCalledWith(440, 'lesson-game', []);
  });
test('friend tag editor exposes only direct tag actions', async () => {
  api.getCloudArtifacts.mockResolvedValue({
    artifacts: [{ ...activeArtifact, tags: ['游戏', '演示'] }],
    viewer_relation: 'friend',
  });
  api.getCloudArtifactTags.mockResolvedValue({ tags: [] });
  await renderPanel();

  await act(async () => {
    container.querySelector('button[aria-label="编辑 课堂小游戏 的标签"]').click();
  });
  await flush();

  const editor = container.querySelector('.cloud-artifact-tag-editor');
  expect(editor.textContent).not.toContain('多选');
  expect(editor.textContent).not.toContain('删除所选');
  expect(editor.querySelectorAll('button[aria-label^="移除标签 "]')).toHaveLength(2);
  expect(editor.querySelector('.cloud-artifact-tag-add')).not.toBeNull();
  expect(editor.querySelector('.cloud-artifact-tag-done')?.textContent).toBe('完成');
  });

  test('shows unpublish errors inside the confirmation and keeps retry available', async () => {
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [activeArtifact], viewer_relation: 'owner' });
    api.deleteCloudArtifact.mockRejectedValueOnce(new Error('服务暂时不可用，请重试'));
    await renderPanel();
    const trigger = container.querySelector('button[aria-label="下架 课堂小游戏"]');
    await act(async () => { trigger.focus(); trigger.click(); });
    const dialog = container.querySelector('[aria-label="确认下架成果"]');
    const cancel = dialog.querySelector('button');
    expect(document.activeElement).toBe(cancel);
    await act(async () => { dialog.querySelector('.danger').click(); });
    await flush();
    expect(dialog.querySelector('[role="alert"]').textContent).toBe('服务暂时不可用，请重试');
    expect(dialog.querySelector('.danger').disabled).toBe(false);
    expect(container.querySelector('.cloud-artifacts-error')).toBeNull();
    await act(async () => { cancel.click(); });
    expect(document.activeElement).toBe(trigger);
    expect(container.querySelector('[aria-label="确认下架成果"]')).toBeNull();
  });

  test('keeps tag-delete errors in its focused confirmation instead of behind it', async () => {
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [{ ...activeArtifact, tags: ['素材'] }], viewer_relation: 'owner' });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '素材', count: 1 }] });
    api.deleteCloudArtifactTagEverywhere.mockRejectedValueOnce(new Error('标签删除失败'));
    await renderPanel();
    const filters = await openFilters();
    await manageTags(filters);
    await act(async () => { filters.querySelector('button[aria-label="删除标签 素材"]').click(); });
    const dialog = container.querySelector('[aria-label="确认删除标签"]');
    await act(async () => { dialog.querySelector('.danger').click(); });
    await flush();
    expect(dialog.querySelector('[role="alert"]').textContent).toBe('标签删除失败');
    expect(dialog.querySelector('.danger').disabled).toBe(false);
    await act(async () => {
      dialog.querySelector('.danger').focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(dialog.querySelector('button'));
  });

  test('returns focus to the stable filter trigger after cancelling tag deletion', async () => {
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [{ ...activeArtifact, tags: ['素材'] }], viewer_relation: 'owner' });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '素材', count: 1 }] });
    await renderPanel();
    const trigger = container.querySelector('.cloud-artifact-filter-trigger');
    const filters = await openFilters();
    await manageTags(filters);
    const deleteButton = filters.querySelector('button[aria-label="删除标签 素材"]');
    await act(async () => { deleteButton.focus(); deleteButton.click(); });
    const dialog = container.querySelector('[aria-label="确认删除标签"]');
    expect(deleteButton.isConnected).toBe(false);
    expect(document.activeElement).toBe(dialog.querySelector('button'));
    await act(async () => { dialog.querySelector('button').click(); });
    expect(container.querySelector('[aria-label="确认删除标签"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(api.deleteCloudArtifactTagEverywhere).not.toHaveBeenCalled();
  });

  test('owner deletes a tag from the tag system', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [
        { ...activeArtifact, tags: ['素材'] },
        { ...activeArtifact, id: 'reading-notes', title: '读书笔记', tags: ['素材', '游戏'] },
      ],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags
      .mockResolvedValueOnce({ tags: [{ tag: '素材', count: 2 }, { tag: '游戏', count: 1 }] })
      .mockResolvedValue({ tags: [{ tag: '游戏', count: 1 }] });
    api.deleteCloudArtifactTagEverywhere.mockResolvedValue({ ok: true, removed: 2 });
    await renderPanel();

    let filterPopover = await openFilters();
    await manageTags(filterPopover);
    const removeButton = filterPopover.querySelector('button[aria-label="删除标签 素材"]');
    expect(removeButton).not.toBeNull();
    await act(async () => { removeButton.click(); });
    await flush();

    const dialog = document.querySelector('.cloud-artifact-confirm[aria-label="确认删除标签"]');
    expect(dialog).not.toBeNull();
    await act(async () => {
      [...dialog.querySelectorAll('button')].find((b) => b.textContent === '删除').click();
    });
    await flush();

    expect(api.deleteCloudArtifactTagEverywhere).toHaveBeenCalledWith(440, '素材');
    filterPopover = await openFilters();
    const tagRows = [...filterPopover.querySelectorAll('.cloud-artifact-filter-tag-item')]
      .map((item) => item.textContent);
    expect(tagRows).toEqual(['游戏1']);
    expect(filterPopover.textContent).not.toContain('素材2');
  });

  test('owner renames a tag from the chip', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ ...activeArtifact, tags: ['游戏'] }],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '游戏', count: 1 }] });
    api.renameCloudArtifactTag.mockResolvedValue({ ok: true, renamed: 1 });
    await renderPanel();

    const filterPopover = await openFilters();
    await manageTags(filterPopover);
    await act(async () => {
      filterPopover.querySelector('button[aria-label="编辑标签 游戏"]').click();
    });
    await flush();

    const input = document.querySelector('.cloud-artifact-filter-rename-input');
    expect(input).not.toBeNull();
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      ).set;
      valueSetter.call(input, '互动游戏');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      document.querySelector('button[aria-label="确认重命名"]').click();
    });
    await flush();

    expect(api.renameCloudArtifactTag).toHaveBeenCalledWith(440, '游戏', '互动游戏');
    expect(container.textContent).toContain('互动游戏');
  });

  test('clears a stale tag filter when the selected tag disappears', async () => {
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ ...activeArtifact, tags: ['游戏'] }],
      viewer_relation: 'owner',
    });
    api.getCloudArtifactTags
      .mockResolvedValueOnce({ tags: [{ tag: '游戏', count: 1 }] })
      .mockResolvedValue({ tags: [] });
    await renderPanel();

    const filterPopover = await openFilters();
    await act(async () => {
      filterPopover.querySelector('input[type="checkbox"]').click();
    });
    await flush();
    expect(container.textContent).toContain('课堂小游戏');

    await act(async () => {
      container.querySelector('button[aria-label="移除标签 游戏"]').click();
    });
    await flush();

    expect(container.textContent).toContain('课堂小游戏');
    expect(container.textContent).not.toContain('没有匹配所选标签的成果');
  });

test('escape closes the tag-delete confirm dialog without closing the panel', async () => {
  api.getCloudArtifacts.mockResolvedValue({
    artifacts: [{ ...activeArtifact, tags: ['素材'] }],
    viewer_relation: 'owner',
  });
  api.getCloudArtifactTags.mockResolvedValue({ tags: [{ tag: '素材', count: 1 }] });
  await renderPanel();

  const filterPopover = await openFilters();
  await manageTags(filterPopover);
  await act(async () => {
    filterPopover.querySelector('button[aria-label="删除标签 素材"]').click();
  });
  await flush();
  const dialog = document.querySelector('[aria-label="确认删除标签"]');
  expect(dialog).not.toBeNull();

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await flush();

  expect(document.querySelector('[aria-label="确认删除标签"]')).toBeNull();
  expect(container.textContent).toContain('共享成果');
  expect(api.deleteCloudArtifactTagEverywhere).not.toHaveBeenCalled();
});

test('gateway annotation toolbar reports user intent to the host and renders host state', async () => {
  api.requestArtifactLaunch.mockResolvedValueOnce({
    launch_url: 'https://artifact.catsco.cc/saturday-demo/',
    open_binding: { contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: 'aob_toolbar_test_123456789', topic_id: 'p2p_7_440', agent_uid: 440,
      app_id: 'saturday-demo', app_origin: 'https://artifact.catsco.cc', expires_at: '2099-01-01T00:00:00Z' },
  });
  api.listArtifactApps.mockResolvedValueOnce({
    apps: [{
      id: 'saturday-demo',
      title: 'Saturday 演示应用',
      url: 'https://artifact.catsco.cc/saturday-demo/',
      status: 'ready',
      updated_at: '2026-09-17T08:36:11.972Z',
    }],
  });
  await renderPanel({ initialTab: 'active' });
  await act(async () => {
    container.querySelector('[aria-label="返回应用列表"]').click();
    await Promise.resolve();
  });
  await act(async () => {
    container.querySelector('.cloud-artifact-main').click();
    await Promise.resolve();
  });

  // Tools render only for a conversation-scoped viewer with a known agent.
  expect(container.querySelector('.cloud-artifacts-gateway-annotation-tools')).toBeNull();
  const modeButton = container.querySelector('[aria-label="批注应用"]');
  expect(container.querySelector('.cloud-artifacts-header summary[aria-label="更多操作"]')).not.toBeNull();
  expect(modeButton).not.toBeNull();
  expect(modeButton.classList.contains('cloud-artifacts-mobile-action')).toBe(false);
  expect(modeButton.textContent).toBe('批注');
  expect(modeButton.getAttribute('aria-pressed')).toBe('false');
  await act(async () => {
    modeButton.click();
  });
  // The panel does not flip to active until the host acknowledges.
  expect(modeButton.classList.contains('is-active')).toBe(false);
  expect(annotationModeRequests).toEqual(['select']);

  // Host state callback drives the rendered mode.
  const stateSetter = onGatewayAnnotationState.mock.calls.at(-1)?.[0];
  expect(stateSetter?.setMode).toBeTypeOf('function');
  await act(async () => {
    stateSetter.setMode('select');
  });
  expect(modeButton.getAttribute('aria-pressed')).toBe('true');

  await act(async () => {
    modeButton.click();
  });
  expect(annotationModeRequests).toEqual(['select', 'off']);

  // Host capability notes surface in the viewer note area.
  await act(async () => {
    stateSetter.setCapabilityNote('应用未加载标注 SDK 或未响应，请联系发布者接入 SDK');
  });
  expect(container.textContent).toContain('应用未加载标注 SDK 或未响应');
});

test('the application manager can grant friends access and switch the current app to open annotation', async () => {
  api.getArtifactAnnotationAccess = vi.fn(async () => ({
    allowed: true, can_manage: true, mode: 'approval', friends: [{ uid: 8, name: '成员甲', granted: false }],
  }));
  api.setArtifactAnnotationAccess = vi.fn(async (_app, _uid, granted) => ({ granted }));
  api.setArtifactAnnotationMode = vi.fn(async (_app, mode) => ({ mode }));
  try {
    await renderPanel({ initialTab: 'gateway', initialApp: promoGatewayApp });
    const settings = container.querySelector('[aria-label="批注权限"]');
    expect(settings).not.toBeNull();
    await act(async () => settings.click());
    const access = container.querySelector('.cloud-artifacts-annotation-access input');
    expect(access.checked).toBe(false);
    await act(async () => access.click());
    expect(api.setArtifactAnnotationAccess).toHaveBeenLastCalledWith(promoGatewayApp.id, 8, true);
    expect(access.checked).toBe(true);
    await act(async () => access.click());
    expect(api.setArtifactAnnotationAccess).toHaveBeenLastCalledWith(promoGatewayApp.id, 8, false);
    expect(access.checked).toBe(false);
    const [approval, open] = container.querySelectorAll('.cloud-artifacts-annotation-mode button');
    await act(async () => open.click());
    expect(api.setArtifactAnnotationMode).toHaveBeenLastCalledWith(promoGatewayApp.id, 'open');
    expect(open.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.cloud-artifacts-annotation-access input')).toBeNull();
    await act(async () => approval.click());
    expect(api.setArtifactAnnotationMode).toHaveBeenLastCalledWith(promoGatewayApp.id, 'approval');
    expect(container.querySelector('.cloud-artifacts-annotation-access input')).not.toBeNull();
  } finally {
    delete api.getArtifactAnnotationAccess;
    delete api.setArtifactAnnotationAccess;
    delete api.setArtifactAnnotationMode;
  }
});

test('an unapproved friend sees the owner authorization requirement and cannot enter annotation mode', async () => {
  api.getArtifactAnnotationAccess = vi.fn(async () => ({ allowed: false, can_manage: false }));
  try {
    await renderPanel({ initialTab: 'gateway', initialApp: promoGatewayApp });
    const annotation = container.querySelector('[aria-label="批注应用"]');
    expect(annotation).not.toBeNull();
    await act(async () => annotation.click());
    expect(annotation.getAttribute('aria-pressed')).toBe('false');
    expect(annotationModeRequests).toEqual([]);
    expect(container.querySelector('[aria-label="批注权限"]')).toBeNull();
    expect(container.textContent).toContain('批注需要应用授权。');
  } finally {
    delete api.getArtifactAnnotationAccess;
  }
});

test('gateway viewer frame change payload carries the annotation app identity', async () => {
  api.listArtifactApps.mockResolvedValueOnce({
    apps: [{
      id: 'saturday-demo',
      title: 'Saturday 演示应用',
      url: 'https://artifact.catsco.cc/saturday-demo/',
      status: 'ready',
      updated_at: '2026-09-17T08:36:11.972Z',
    }],
  });
  await renderPanel({ initialTab: 'active' });
  await act(async () => {
    container.querySelector('[aria-label="返回应用列表"]').click();
    await Promise.resolve();
  });
  await act(async () => {
    container.querySelector('.cloud-artifact-main').click();
    await Promise.resolve();
  });

  const loadedFrame = container.querySelector('.cloud-artifacts-gateway-frame');
  await act(async () => {
    Simulate.load(loadedFrame);
    await Promise.resolve();
  });
  const change = gatewayFrameChanges.at(-1);
  expect(change.framePresent).toBe(true);
  expect(change.annotationApp).toEqual({
    appId: 'saturday-demo',
    title: 'Saturday 演示应用',
  });
  expect(change.url).toBe('https://artifact.catsco.cc/saturday-demo/');
});

test('annotation tools stay hidden without a conversation or a resolvable agent', async () => {
  api.listArtifactApps.mockResolvedValueOnce({
    apps: [{
      id: 'saturday-demo',
      title: 'Saturday 演示应用',
      url: 'https://artifact.catsco.cc/saturday-demo/',
    }],
  });
  await renderPanel({ initialTab: 'active', topicId: '' });
  await act(async () => {
    container.querySelector('[aria-label="返回应用列表"]').click();
    await Promise.resolve();
  });
  await act(async () => {
    container.querySelector('.cloud-artifact-main').click();
    await Promise.resolve();
  });
  expect(container.querySelector('.cloud-artifacts-gateway-frame')).not.toBeNull();
  expect(container.querySelector('.cloud-artifacts-gateway-annotation-tools')).toBeNull();
});

});
