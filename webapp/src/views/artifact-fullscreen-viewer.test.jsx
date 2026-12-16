import React, { act } from 'react';
import { artifactViewerReturnURL } from '../artifact-preview-coordinator';
import { createRoot } from 'react-dom/client';

const mocks = vi.hoisted(() => ({
  sessionReady: false,
  realPreview: false,
  wsHandler: null,
  getCloudArtifacts: vi.fn(),
  listArtifactApps: vi.fn(),
  requestArtifactLaunch: vi.fn(),
  createArtifactContextSnapshot: vi.fn(),
  invalidateArtifactContextSnapshot: vi.fn(),
  connectWS: vi.fn(),
  reconnectWS: vi.fn(),
  disconnectWS: vi.fn(),
  sendWSActiveTopic: vi.fn(),
  sendWSPageFocus: vi.fn(),
  sendWSPageVisibility: vi.fn(),
  setToken: vi.fn(),
  wsSendArtifactResultReceipt: vi.fn(),
  createArtifactTask: vi.fn(),
  getArtifactTask: vi.fn(),
  failArtifactTask: vi.fn(),
  sendMessage: vi.fn(),
  feedbackConfirm: vi.fn(),
  framePostMessage: vi.fn(),
  frameWindow: null,
  requestArtifactPageContext: vi.fn(),
  requestArtifactResultApply: vi.fn(),
  clearPersistedComposerDrafts: vi.fn(),
  runtimeResume: vi.fn(),
  runtimeSuspend: vi.fn(),
  runtimeDeactivate: vi.fn(),
  runtimeDispose: vi.fn(),
  runtimeBindingChange: null,
  runtimeBinding: null,
}));

vi.mock('../api', () => ({
  api: {
    getCloudArtifacts: mocks.getCloudArtifacts,
    listArtifactApps: mocks.listArtifactApps,
    requestArtifactLaunch: mocks.requestArtifactLaunch,
    createArtifactContextSnapshot: mocks.createArtifactContextSnapshot,
    invalidateArtifactContextSnapshot: mocks.invalidateArtifactContextSnapshot,
    createArtifactTask: mocks.createArtifactTask,
    getArtifactTask: mocks.getArtifactTask,
    failArtifactTask: mocks.failArtifactTask,
    sendMessage: mocks.sendMessage,
  },
  connectWS: mocks.connectWS,
  reconnectWS: mocks.reconnectWS,
  disconnectWS: mocks.disconnectWS,
  hasArtifactPreviewSession: () => mocks.sessionReady,
  sendWSActiveTopic: mocks.sendWSActiveTopic,
  sendWSPageFocus: mocks.sendWSPageFocus,
  sendWSPageVisibility: mocks.sendWSPageVisibility,
  setToken: mocks.setToken,
  wsSendArtifactResultReceipt: mocks.wsSendArtifactResultReceipt,
}));

vi.mock('../components/feedback-system', () => ({
  useFeedback: () => ({ confirm: mocks.feedbackConfirm }),
}));

vi.mock('../utils/composer-draft-storage', () => ({
  clearPersistedComposerDrafts: mocks.clearPersistedComposerDrafts,
}));

vi.mock('../artifact-runtime-host', () => ({
  createArtifactRuntimeHost: () => ({
    handleWindowMessage: vi.fn(),
    resume: mocks.runtimeResume,
    suspend: mocks.runtimeSuspend,
    deactivate: mocks.runtimeDeactivate,
    dispose: mocks.runtimeDispose,
  }),
}));

vi.mock('../artifact-context', async (importOriginal) => ({
  ...await importOriginal(),
  artifactContextRefFromSnapshot: (value) => (
    value?.contract_version === 'catsco.artifact-context-ref.v1'
      && /^acr_[A-Za-z0-9_-]{43}$/.test(String(value?.context_ref || ''))
      ? value.context_ref
      : ''
  ),
  artifactRefFromPreviewFile: (file, expectedAgentUID) => (
    file?.artifact_id && Number(file?.artifact_agent_uid) === Number(expectedAgentUID)
      ? {
          contract_version: 'catsco.artifact-ref.v1',
          id: file.artifact_id,
          displayed_version: Number(file.publish_version),
          currently_visible: true,
        }
      : null
  ),
  artifactURLForVersion: (url, version) => String(url || '')
    .replace(/\/(?:latest|v\d+)\/$/, `/v${Number(version)}/`),
  normalizeArtifactResultDelivery: (value) => value || null,
  requestArtifactPageContext: mocks.requestArtifactPageContext,
  requestArtifactResultApply: mocks.requestArtifactResultApply,
}));

vi.mock('../widgets/chat-message', () => ({
  createCloudArtifactPreviewFile: (artifact) => ({
    name: artifact.title || artifact.id,
    url: artifact.url,
    mime_type: 'text/html',
    artifact_id: artifact.id,
    publish_version: artifact.publish_version,
    artifact_agent_uid: Number(artifact.agent_uid),
  }),
  previewFileDescriptor: (file) => ({
    url: file?.url || '',
    isRemoteArtifact: Boolean(file?.artifact_id),
    isSameOriginRemoteArtifact: false,
  }),
}));

vi.mock('../widgets/controlled-artifact-preview', async (importOriginal) => {
  const { default: RealControlledArtifactPreview } = await importOriginal();
  function MockControlledArtifactPreview({ file, onBindingChange }) {
    const binding = React.useMemo(() => ({
      frame: { contentWindow: mocks.frameWindow },
      artifactId: file.artifact_id,
      agentUid: file.artifact_agent_uid,
      url: file.url,
      signal: new AbortController().signal,
    }), [file]);
    React.useEffect(() => {
      mocks.runtimeBindingChange = onBindingChange;
      mocks.runtimeBinding = binding;
      onBindingChange?.(binding);
      return () => {
        if (mocks.runtimeBindingChange === onBindingChange) mocks.runtimeBindingChange = null;
        if (mocks.runtimeBinding === binding) mocks.runtimeBinding = null;
        onBindingChange?.(null);
      };
    }, [binding, onBindingChange]);
    return <iframe title="mock-artifact" data-url={file.url} />;
  }
  return {
    default: (props) => mocks.realPreview
      ? <RealControlledArtifactPreview {...props} />
      : <MockControlledArtifactPreview {...props} />,
  };
});

import ArtifactFullscreenViewer from './artifact-fullscreen-viewer';
import { createArtifactPreviewMessage } from '../artifact-preview-coordinator';

const channels = [];

class MockBroadcastChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.posted = [];
    this.closed = false;
    channels.push(this);
  }

  postMessage(message) {
    this.posted.push(message);
  }

  receive(message) {
    this.onmessage?.({ data: message });
  }

  close() {
    this.closed = true;
  }
}

const identity = {
  topicId: 'p2p_1_440',
  agentUid: 440,
  artifactId: 'risk-register',
  displayedVersion: 2,
};

const location = {
  pathname: '/artifact-viewer',
  search: '?topic=p2p_1_440&agent=440&artifact=risk-register&version=2&handoff=handoff_12345678',
};

async function flushPromises(count = 8) {
  for (let index = 0; index < count; index += 1) await Promise.resolve();
}

function dispatchArtifactFrameMessage(data) {
  const event = new Event('message');
  Object.defineProperties(event, {
    source: { value: mocks.frameWindow },
    origin: { value: 'https://artifacts.example.test' },
    data: { value: data },
  });
  window.dispatchEvent(event);
}

async function acceptLatestViewer(channel = channels[0]) {
  const ready = channel?.posted.filter((message) => message.type === 'viewer_ready').at(-1);
  if (!ready) throw new Error('Viewer has not announced readiness');
  await act(async () => {
    channel.receive(createArtifactPreviewMessage('viewer_accepted', identity, {
      viewer_id: ready.viewer_id,
      handoff_id: ready.handoff_id,
      context_ref: ready.context_ref,
    }));
    await flushPromises();
  });
  return ready;
}

describe('ArtifactFullscreenViewer', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    channels.length = 0;
    mocks.sessionReady = false;
    mocks.realPreview = false;
    mocks.wsHandler = null;
    mocks.runtimeBindingChange = null;
    mocks.runtimeBinding = null;
    mocks.frameWindow = { postMessage: mocks.framePostMessage };
    mocks.feedbackConfirm.mockResolvedValue(true);
    mocks.failArtifactTask.mockResolvedValue({ ok: true });
    mocks.sendMessage.mockResolvedValue({ ok: true });
    mocks.getCloudArtifacts.mockResolvedValue({
      artifacts: [{
        id: 'risk-register',
        title: '项目风险台账',
        url: 'https://artifacts.example.test/by-agent/440/risk-register/latest/',
        publish_version: 3,
        agent_uid: 440,
      }],
    });
    mocks.listArtifactApps.mockResolvedValue({ apps: [{ id: 'risk-register', url: 'https://artifacts.example.test/risk-register/' }] });
    mocks.requestArtifactLaunch.mockResolvedValue({ launch_url: 'https://artifacts.example.test/_launch/fresh-code?next=/risk-register/' });
    mocks.createArtifactContextSnapshot.mockResolvedValue({
      contract_version: 'catsco.artifact-context-ref.v1',
      context_ref: `acr_${'a'.repeat(43)}`,
    });
    mocks.invalidateArtifactContextSnapshot.mockResolvedValue({ ok: true });
    mocks.requestArtifactPageContext.mockResolvedValue({
      contract_version: 'catsco.artifact-page-context.v1',
      observed_at: '2026-08-26T08:00:00Z',
      semantic_context: { view: 'risk-register' },
    });
    mocks.requestArtifactResultApply.mockResolvedValue({
      contract_version: 'catsco.artifact-result-receipt.v1',
      result_id: `arr_${'r'.repeat(43)}`,
      status: 'applied',
    });
    mocks.clearPersistedComposerDrafts.mockClear();
    mocks.connectWS.mockImplementation((handler) => {
      mocks.wsHandler = handler;
      return true;
    });
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([true, false])('uses the real iframe download policy for gateway mode=%s', async (gateway) => {
    mocks.realPreview = true;
    const target = gateway
      ? { ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }
      : location;
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={target} />);
      await flushPromises(20);
    });
    const frame = container.querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame.src).toContain(gateway ? '/_launch/fresh-code' : '/risk-register/v2/');
    expect(frame.getAttribute('sandbox').split(' ').includes('allow-downloads')).toBe(gateway);
  });

  it('hosts gateway tasks without an opener or sidebar coordination and resolves the latest version', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const gatewayLocation = { ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' };
    const taskId = `atk_${'g'.repeat(43)}`;
    mocks.createArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-ref.v1', task_id: taskId, task_ref: `atr_${'h'.repeat(43)}`,
      status: 'submitted', delivery_status: 'pending', visible_message: '来自「项目风险台账」：生成交付物', expires_at: '2026-10-07T12:00:00Z',
    });
    mocks.getArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-status.v1', task_id: taskId, status: 'running', delivery_status: 'delivered', expires_at: '2026-10-07T12:00:00Z',
    });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={gatewayLocation} />);
      await flushPromises(20);
    });
    expect(mocks.requestArtifactLaunch).toHaveBeenCalledWith({ app: 'risk-register', topic_id: 'p2p_1_440' });
    expect(container.querySelector('iframe')?.dataset.url).toContain('/_launch/fresh-code');
    expect(mocks.framePostMessage).not.toHaveBeenCalledWith({ type: 'catsco.artifact.host.connect.v1' }, expect.anything());
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises(20);
    });
    expect(channels).toHaveLength(0);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(mocks.framePostMessage).toHaveBeenCalledWith({ type: 'catsco.artifact.host.connect.v1' }, 'https://artifacts.example.test');
    await act(async () => {
      dispatchArtifactFrameMessage({
        type: 'catsco.artifact.task.request.v1', request_id: 'gateway-independent-task',
        intent_id: 'works.batch.create.v1', payload: { types: ['新闻通稿'] },
      });
      await vi.waitFor(() => expect(mocks.createArtifactTask).toHaveBeenCalled());
      await flushPromises(20);
    });
    expect(mocks.createArtifactTask).toHaveBeenCalledWith(expect.objectContaining({
      topic_id: 'p2p_1_440',
      artifact_ref: expect.objectContaining({ id: 'risk-register', displayed_version: 3 }),
      intent_id: 'works.batch.create.v1',
    }), { timeoutMs: 5000 });
    expect(mocks.sendMessage).toHaveBeenCalled();
    expect(mocks.framePostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'catsco.artifact.task.accepted.v1', request_id: 'gateway-independent-task',
    }), 'https://artifacts.example.test');

    const frame = container.querySelector('iframe');
    await act(async () => {
      mocks.sessionReady = false;
      mocks.wsHandler({ _type: 'ws_close' });
      await flushPromises();
    });
    expect(mocks.runtimeSuspend).toHaveBeenCalled();
    expect(container.querySelector('[role="status"]').textContent).toContain('正在重连');
    expect(frame.closest('[inert]')).not.toBeNull();
    expect(container.querySelector('iframe')).toBe(frame);
    mocks.framePostMessage.mockClear();
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises(20);
    });
    expect(channels).toHaveLength(0);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('iframe')).toBe(frame);
    expect(frame.closest('[inert]')).toBeNull();
    expect(mocks.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(mocks.framePostMessage).toHaveBeenCalledWith({ type: 'catsco.artifact.host.connect.v1' }, 'https://artifacts.example.test');
  });

  it('keeps gateway-only apps browsable without granting a task host', async () => {
    mocks.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });
    expect(container.querySelector('iframe')?.src).toContain('/_launch/fresh-code');
    expect(container.querySelector('iframe').getAttribute('sandbox').split(' ')).toContain('allow-downloads');
    // A gateway-only app opens straight into the frame, with no browse-only
    // notice above it.
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(mocks.connectWS).not.toHaveBeenCalled();
    expect(mocks.createArtifactTask).not.toHaveBeenCalled();
  });

  it('accepts a launch on another domain the gateway serves the application on', async () => {
    // The gateway publishes each application on every domain it serves, and the
    // launch follows the domain the caller is signed in to. Accepting only the
    // address the application was listed under rejected a .cn launch as a foreign
    // origin — the reported "only .cc opens" symptom.
    mocks.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    mocks.listArtifactApps.mockResolvedValue({
      apps: [{
        id: 'risk-register',
        url: 'https://artifact.catsco.cc/risk-register/',
        urls: ['https://artifact.catsco.cc/risk-register/', 'https://artifact.catsco.cn/risk-register/'],
      }],
    });
    mocks.requestArtifactLaunch.mockResolvedValue({
      launch_url: 'https://artifact.catsco.cn/_launch/fresh-code?next=/risk-register/',
    });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });
    expect(container.querySelector('iframe')?.src).toContain('https://artifact.catsco.cn/_launch/fresh-code');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('still rejects a launch on a domain the gateway does not serve the application on', async () => {
    // Widening the accepted set must not widen it to anything: an unrelated
    // origin is still a foreign origin.
    mocks.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    mocks.listArtifactApps.mockResolvedValue({
      apps: [{
        id: 'risk-register',
        url: 'https://artifact.catsco.cc/risk-register/',
        urls: ['https://artifact.catsco.cc/risk-register/', 'https://artifact.catsco.cn/risk-register/'],
      }],
    });
    mocks.requestArtifactLaunch.mockResolvedValue({
      launch_url: 'https://artifact.catsco.io/_launch/fresh-code?next=/risk-register/',
    });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('keeps accepting the listed address when the gateway sends no address list', async () => {
    // Older gateway payloads carry only `url`; the check must not depend on the
    // list being present.
    mocks.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    mocks.listArtifactApps.mockResolvedValue({
      apps: [{ id: 'risk-register', url: 'https://artifact.catsco.cc/risk-register/' }],
    });
    mocks.requestArtifactLaunch.mockResolvedValue({
      launch_url: 'https://artifact.catsco.cc/_launch/fresh-code?next=/risk-register/',
    });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });
    expect(container.querySelector('iframe')?.src).toContain('https://artifact.catsco.cc/_launch/fresh-code');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([true, false])('offers login with a validated same-origin return for anonymous users (public=%s)', async visible => {
    mocks.listArtifactApps.mockRejectedValueOnce(Object.assign(new Error('login'), { status: 401 }));
    const apps = visible ? [{ id: 'risk-register', url: 'https://artifact.catsco.cc/risk-register/' }] : [];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ apps }) }));
    const search = '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register';
    await act(async () => root.render(<ArtifactFullscreenViewer location={{ ...location, search: search + '&code=secret' }} />));
    const login = container.querySelector('a[href*="viewer_return"]');
    expect(login).toBeTruthy();
    expect(artifactViewerReturnURL(login.search)).toBe(window.location.origin + '/artifact-viewer' + search);
    expect(mocks.connectWS).not.toHaveBeenCalled();
  });

  it('retries the exact legacy version on 503 and offers a return when the connection stalls', async () => {
    vi.useFakeTimers();
    try {
      mocks.realPreview = true;
      mocks.getCloudArtifacts.mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 503 }));
      await act(async () => root.render(<ArtifactFullscreenViewer location={location} />));
      expect(container.querySelector('a[href="/?view=apps"]')).toBeTruthy();
      await act(async () => container.querySelector('[role="alert"] button').click());
      expect(container.querySelector('iframe').src).toContain('/risk-register/v2/');
      await act(async () => vi.advanceTimersByTimeAsync(8001));
      expect(container.textContent).toContain('暂时无法建立应用连接');
      expect(container.querySelector('a[href="/?view=apps"]')).toBeTruthy();
      expect(mocks.getCloudArtifacts).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to the guest view when the platform refuses a shared link', async () => {
    // A recipient of a shared link is not in the sharer's conversation, so the
    // authenticated path answers 403. The viewer must still show the
    // application, read-only, instead of an error.
    const refusal = Object.assign(new Error('forbidden'), { status: 403 });
    mocks.listArtifactApps.mockRejectedValue(refusal);
    const catalog = { apps: [{ id: 'risk-register', title: '项目风险台账', url: 'https://artifact.catsco.cc/risk-register/' }] };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => catalog });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('iframe')?.src).toBe('https://artifact.catsco.cc/risk-register/');
    expect(container.textContent).toContain('访客');
    // A guest gets no session: no task host, no runtime, no conversation.
    expect(mocks.connectWS).not.toHaveBeenCalled();
    expect(mocks.createArtifactTask).not.toHaveBeenCalled();
  });

  it('falls back to the guest view when an owner-scoped list lacks a shared public application', async () => {
    // Dropping ?agent= turned "the platform refuses a stranger" into "the
    // platform returns the caller's own list", which silently lacks somebody
    // else's application. That is not a refusal of the application's public
    // address, so the shared-link guest view must still open.
    mocks.listArtifactApps.mockResolvedValue({ apps: [] });
    mocks.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    const catalog = { apps: [{ id: 'risk-register', title: '项目风险台账', url: 'https://artifact.catsco.cc/risk-register/' }] };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => catalog });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('iframe')?.src).toBe('https://artifact.catsco.cc/risk-register/');
    expect(container.textContent).toContain('访客');
    expect(container.textContent).not.toContain('登录');
    expect(container.querySelector('a').getAttribute('href')).toBe('/?view=apps');
    expect(mocks.requestArtifactLaunch).not.toHaveBeenCalled();
  });

  it('gives up on a gateway that never answers the guest catalogue', async () => {
    // The guest fallback is a network request too: an upstream that accepts the
    // connection and then hangs must end in an error, not in "正在连接应用…"
    // forever.
    vi.useFakeTimers();
    mocks.listArtifactApps.mockRejectedValue(Object.assign(new Error('forbidden'), { status: 403 }));
    const fetchMock = vi.fn((url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }, { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // One bound per catalogue domain, then the viewer reports the final refusal.
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    vi.useRealTimers();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('私有');
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(1);
  });

  it('still fails closed when the platform refuses and the application is not public', async () => {
    // A private application is absent from the gateway's public catalogue, so a
    // refusal has no guest view to fall back to. The viewer must say so (not a
    // white screen), ask each catalogue domain at most once, and not retry the
    // refused authenticated path.
    const refusal = Object.assign(new Error('forbidden'), { status: 403 });
    mocks.listArtifactApps.mockRejectedValue(refusal);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ apps: [] }) });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('私有');
    expect(container.querySelector('iframe')).toBeNull();
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(1);
    expect(mocks.requestArtifactLaunch).not.toHaveBeenCalled();
    const catalogueURLs = fetchMock.mock.calls.map(([url]) => url);
    expect(new Set(catalogueURLs).size).toBe(catalogueURLs.length);
  });

  it.each(['wrong-agent', 'no-version', 'missing-app', 'untrusted-launch'])('fails closed for invalid gateway metadata: %s', async (problem) => {
    if (problem === 'wrong-agent' || problem === 'no-version') mocks.getCloudArtifacts.mockResolvedValue({ artifacts: [{
      id: 'risk-register', agent_uid: problem === 'wrong-agent' ? 441 : 440, publish_version: problem === 'no-version' ? 0 : 3,
    }] });
    if (problem === 'missing-app') {
      mocks.listArtifactApps.mockResolvedValue({ apps: [] });
      // The public catalogue has no entry either, so the guest fallback is
      // exhausted and the viewer must fail closed.
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ apps: [] }) }));
    }
    if (problem === 'untrusted-launch') mocks.requestArtifactLaunch.mockResolvedValue({ launch_url: 'https://untrusted.test/_launch/x' });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={{ ...location, search: '?mode=gateway&topic=p2p_1_440&agent=440&artifact=risk-register' }} />);
      await flushPromises(20);
    });
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(mocks.connectWS).not.toHaveBeenCalled();
    expect(mocks.createArtifactTask).not.toHaveBeenCalled();
  });

  it('loads exact vN but activates only after the coordinator accepts ownership', async () => {
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });

    expect(container.querySelector('iframe[data-url]')?.getAttribute('data-url')).toBe(
      'https://artifacts.example.test/by-agent/440/risk-register/v2/',
    );
    expect(channels[0].posted.some((message) => message.type === 'viewer_ready')).toBe(false);
    expect(mocks.sendWSActiveTopic).toHaveBeenCalledWith('p2p_1_440');

    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });

    const ready = channels[0].posted.find((message) => message.type === 'viewer_ready');
    expect(ready).toMatchObject({
      topic_id: 'p2p_1_440',
      agent_uid: 440,
      artifact_id: 'risk-register',
      displayed_version: 2,
      handoff_id: 'handoff_12345678',
      context_ref: `acr_${'a'.repeat(43)}`,
    });
    expect(mocks.createArtifactContextSnapshot).toHaveBeenCalledWith({
      topic_id: 'p2p_1_440',
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: 'risk-register',
        displayed_version: 2,
        currently_visible: true,
      },
      page_context: expect.objectContaining({
        contract_version: 'catsco.artifact-page-context.v1',
      }),
    }, { timeoutMs: 3000 });
    expect(mocks.framePostMessage).not.toHaveBeenCalledWith(
      { type: 'catsco.artifact.host.connect.v1' },
      'https://artifacts.example.test',
    );

    expect(container.textContent).toContain('正在打开应用');
    await acceptLatestViewer();

    expect(mocks.framePostMessage).toHaveBeenCalledWith(
      { type: 'catsco.artifact.host.connect.v1' },
      'https://artifacts.example.test',
    );
  });

  it('covers the open frame and clears drafts if authentication expires during reconnect', async () => {
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler({ ctrl: { params: { artifact_preview_session: {} } } });
    });
    await acceptLatestViewer();
    await act(async () => {
      mocks.sessionReady = false;
      mocks.wsHandler({ _type: 'ws_close' });
    });

    await act(async () => {
      mocks.wsHandler?.({ _type: 'ws_auth_expired' });
      await flushPromises();
    });

    expect(mocks.setToken).toHaveBeenCalledWith(null);
    expect(mocks.clearPersistedComposerDrafts).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alert"]').textContent).toContain('请先登录');
  });

  it('resumes Runtime when the fullscreen iframe binding is recreated', async () => {
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    await acceptLatestViewer();

    const resumesBeforeBindingReset = mocks.runtimeResume.mock.calls.length;
    await act(async () => {
      const bindingChange = mocks.runtimeBindingChange;
      const binding = mocks.runtimeBinding;
      bindingChange?.(null);
      bindingChange?.(binding);
      await flushPromises();
    });

    expect(mocks.runtimeDeactivate).toHaveBeenCalled();
    expect(mocks.runtimeResume.mock.calls.length).toBeGreaterThan(resumesBeforeBindingReset);
  });

  it('keeps an unaccepted duplicate inert and releases it when ownership is rejected', async () => {
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    const channel = channels[0];
    const ready = channel.posted.find((message) => message.type === 'viewer_ready');

    await act(async () => {
      dispatchArtifactFrameMessage({
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-duplicate-1',
        intent_id: 'risks.compare.v1',
        payload: { risk_ids: ['risk-1'] },
      });
      mocks.wsHandler?.({
        artifact_result: {
          contextRef: `acr_${'a'.repeat(43)}`,
          topicId: identity.topicId,
          agentUid: identity.agentUid,
          artifactId: identity.artifactId,
          displayedVersion: identity.displayedVersion,
        },
      });
      await flushPromises();
    });
    expect(mocks.feedbackConfirm).not.toHaveBeenCalled();
    expect(mocks.createArtifactTask).not.toHaveBeenCalled();
    expect(mocks.requestArtifactResultApply).not.toHaveBeenCalled();

    await act(async () => {
      channel.receive(createArtifactPreviewMessage('viewer_rejected', identity, {
        viewer_id: ready.viewer_id,
        handoff_id: 'handoff_12345678',
        error: 'viewer_already_active',
      }));
      await flushPromises();
    });
    expect(container.textContent).toContain('应用已经回到对话侧边栏');
    expect(mocks.disconnectWS).toHaveBeenCalled();
  });

  it('runs the V4.1 task loop and writes the task result back from the fullscreen viewer', async () => {
    const taskId = `atk_${'t'.repeat(43)}`;
    const taskRef = `atr_${'q'.repeat(43)}`;
    const resultId = `arr_${'r'.repeat(43)}`;
    mocks.createArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-ref.v1',
      task_id: taskId,
      task_ref: taskRef,
      status: 'submitted',
      delivery_status: 'pending',
      visible_message: '来自「项目风险台账」：比较所选方案',
      expires_at: '2026-08-26T12:00:00Z',
    });
    mocks.getArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-status.v1',
      task_id: taskId,
      status: 'running',
      delivery_status: 'delivered',
      run_id: 'run-fullscreen-1',
      updated_at: '2026-08-26T08:00:01Z',
      expires_at: '2026-08-26T12:00:00Z',
    });

    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    await acceptLatestViewer();
    expect(mocks.framePostMessage).toHaveBeenCalledWith(
      { type: 'catsco.artifact.host.connect.v1' },
      'https://artifacts.example.test',
    );

    await act(async () => {
      dispatchArtifactFrameMessage({
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-fullscreen-1',
        intent_id: 'risks.compare.v1',
        payload: { risk_ids: ['risk-1', 'risk-2'] },
      });
      await vi.waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
      await flushPromises();
    });

    expect(mocks.feedbackConfirm).toHaveBeenCalledWith(expect.objectContaining({
      confirmLabel: '确认发送',
    }));
    expect(mocks.createArtifactTask).toHaveBeenCalledWith({
      topic_id: 'p2p_1_440',
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: 'risk-register',
        displayed_version: 2,
        currently_visible: true,
      },
      intent_id: 'risks.compare.v1',
      payload: { risk_ids: ['risk-1', 'risk-2'] },
      page_context: expect.objectContaining({
        semantic_context: { view: 'risk-register' },
      }),
    }, { timeoutMs: 5000 });
    expect(mocks.sendMessage).toHaveBeenCalledWith('p2p_1_440', {
      type: 'text',
      content: '来自「项目风险台账」：比较所选方案',
      client_msg_id: `artifact-task:${taskId}`,
      metadata: { artifact_task_ref: taskRef },
    });
    expect(mocks.framePostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'catsco.artifact.task.accepted.v1',
      request_id: 'task-request-fullscreen-1',
      task: expect.objectContaining({ task_id: taskId }),
    }), 'https://artifacts.example.test');

    await act(async () => {
      mocks.sessionReady = false;
      mocks.wsHandler?.({ _type: 'ws_close', attempt: 1, retryInMs: 1000 });
      await flushPromises();
    });
    expect(container.querySelector('[role="status"]').textContent).toContain('正在重连');
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    await vi.waitFor(() => {
      expect(mocks.createArtifactContextSnapshot).toHaveBeenCalledTimes(2);
    });
    expect(channels[0].posted.filter((message) => message.type === 'viewer_ready')).toHaveLength(2);
    await acceptLatestViewer();
    expect(mocks.failArtifactTask).not.toHaveBeenCalled();

    const delivery = {
      type: 'request',
      taskId,
      writebackRef: `awr_${'w'.repeat(43)}`,
      topicId: 'p2p_1_440',
      agentUid: 440,
      artifactId: 'risk-register',
      displayedVersion: 2,
      sinkId: 'risks.compare-result.v1',
      resultId,
      originNodeId: 'node-440',
      payload: { recommendation: '方案 A' },
    };
    await act(async () => {
      mocks.wsHandler?.({ artifact_result: delivery });
      await flushPromises();
    });
    expect(mocks.requestArtifactResultApply).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: 'risk-register', agentUid: 440 }),
      delivery,
    );
    expect(mocks.wsSendArtifactResultReceipt).toHaveBeenCalledWith(expect.objectContaining({
      task_id: taskId,
      result_id: resultId,
      receipt: expect.objectContaining({ status: 'applied' }),
    }));
  });

  it('keeps an ambiguously delivered task attached instead of dropping its result route', async () => {
    const taskId = `atk_${'u'.repeat(43)}`;
    mocks.createArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-ref.v1',
      task_id: taskId,
      task_ref: `atr_${'v'.repeat(43)}`,
      status: 'submitted',
      delivery_status: 'pending',
      visible_message: '来自「项目风险台账」：生成缓解方案',
      expires_at: '2026-08-26T12:00:00Z',
    });
    mocks.sendMessage.mockRejectedValue(new TypeError('connection closed'));
    mocks.getArtifactTask.mockRejectedValue(new TypeError('status unavailable'));
    mocks.failArtifactTask.mockRejectedValue(Object.assign(
      new Error('cancel outcome unknown'),
      { status: 503 },
    ));

    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    await acceptLatestViewer();
    await act(async () => {
      dispatchArtifactFrameMessage({
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-ambiguous-1',
        intent_id: 'risks.mitigate.v1',
        payload: { risk_ids: ['risk-3'] },
      });
      await vi.waitFor(() => {
        expect(mocks.failArtifactTask).toHaveBeenCalledWith(taskId, { timeoutMs: 5000 });
      });
      await flushPromises();
    });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.framePostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'catsco.artifact.task.accepted.v1',
      task: expect.objectContaining({ task_id: taskId, delivery_status: 'pending' }),
    }), 'https://artifacts.example.test');
    expect(mocks.framePostMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'catsco.artifact.task.rejected.v1',
      request_id: 'task-request-ambiguous-1',
    }), 'https://artifacts.example.test');
  });

  it('creates fresh context on request, applies V3.2 results, and releases ownership to the sidebar', async () => {
    mocks.createArtifactContextSnapshot
      .mockResolvedValueOnce({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'a'.repeat(43)}`,
      })
      .mockResolvedValueOnce({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'b'.repeat(43)}`,
      });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    const channel = channels[0];
    const ready = channel.posted.find((message) => message.type === 'viewer_ready');
    await acceptLatestViewer(channel);

    await act(async () => {
      channel.receive(createArtifactPreviewMessage('request_current_preview', identity, {
        viewer_id: 'viewer_wrongpage1',
        handoff_id: 'handoff_12345678',
        request_id: 'discover_wrong123',
      }));
      channel.receive(createArtifactPreviewMessage('request_current_preview', identity, {
        viewer_id: ready.viewer_id,
        handoff_id: 'handoff_12345678',
        request_id: 'discover_12345678',
      }));
      await flushPromises();
    });
    expect(channel.posted.some((message) => (
      message.type === 'current_preview' && message.request_id === 'discover_wrong123'
    ))).toBe(false);
    expect(channel.posted.find((message) => (
      message.type === 'current_preview' && message.request_id === 'discover_12345678'
    ))).toMatchObject({
      viewer_id: ready.viewer_id,
      handoff_id: 'handoff_12345678',
      context_ref: `acr_${'a'.repeat(43)}`,
    });

    await act(async () => {
      channel.receive(createArtifactPreviewMessage('context_request', identity, {
        viewer_id: ready.viewer_id,
        handoff_id: 'handoff_12345678',
        request_id: 'request_12345678',
      }));
      await flushPromises();
    });
    expect(channel.posted.find((message) => (
      message.type === 'context_response' && message.request_id === 'request_12345678'
    ))).toMatchObject({
      viewer_id: ready.viewer_id,
      context_ref: `acr_${'b'.repeat(43)}`,
    });

    const delivery = {
      contextRef: `acr_${'b'.repeat(43)}`,
      writebackRef: `awr_${'w'.repeat(43)}`,
      topicId: 'p2p_1_440',
      agentUid: 440,
      artifactId: 'risk-register',
      displayedVersion: 2,
      resultId: `arr_${'r'.repeat(43)}`,
      originNodeId: 'node-440',
    };
    await act(async () => {
      mocks.wsHandler?.({ artifact_result: delivery });
      await flushPromises();
    });
    expect(mocks.requestArtifactResultApply).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: 'risk-register', agentUid: 440 }),
      delivery,
    );
    expect(mocks.wsSendArtifactResultReceipt).toHaveBeenCalledWith(expect.objectContaining({
      context_ref: `acr_${'b'.repeat(43)}`,
      result_id: `arr_${'r'.repeat(43)}`,
      receipt: expect.objectContaining({ status: 'applied' }),
    }));

    await act(async () => {
      channel.receive(createArtifactPreviewMessage('sidebar_claimed', identity, {
        viewer_id: ready.viewer_id,
        handoff_id: 'handoff_stale123',
      }));
      channel.receive(createArtifactPreviewMessage('sidebar_claimed', identity, {
        viewer_id: 'viewer_stale123',
        handoff_id: 'handoff_12345678',
      }));
      await flushPromises();
    });
    expect(container.textContent).not.toContain('应用已经回到对话侧边栏');

    await act(async () => {
      channel.receive(createArtifactPreviewMessage('sidebar_claimed', identity, {
        handoff_id: 'handoff_12345678',
      }));
      await flushPromises();
    });
    expect(container.textContent).toContain('应用已经回到对话侧边栏');
    expect(mocks.disconnectWS).toHaveBeenCalled();
    expect(channel.posted.some((message) => message.type === 'viewer_released')).toBe(true);
  });

  it('keeps the same frame visible while withdrawing stale ownership and revalidating the snapshot', async () => {
    mocks.createArtifactContextSnapshot
      .mockResolvedValueOnce({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'a'.repeat(43)}`,
      })
      .mockResolvedValueOnce({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'c'.repeat(43)}`,
      });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    const channel = channels[0];
    expect(channel.posted.filter((message) => message.type === 'viewer_ready')).toHaveLength(1);
    await acceptLatestViewer(channel);
    const frame = container.querySelector('iframe');
    frame.focus();
    expect(document.activeElement).toBe(frame);

    await act(async () => {
      mocks.sessionReady = false;
      mocks.wsHandler?.({ _type: 'ws_close', attempt: 1, retryInMs: 1000 });
      await flushPromises();
    });
    expect(channel.posted.some((message) => (
      message.type === 'viewer_closed' && message.error === 'connection_lost'
    ))).toBe(true);
    expect(container.querySelector('.artifact-fullscreen-viewer-state')).toBeNull();
    expect(frame.closest('[inert]')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('main'));
    await act(async () => mocks.wsHandler({ _type: 'ws_connecting', attempt: 1 }));
    expect(container.querySelector('.artifact-fullscreen-viewer-state')).toBeNull();
    expect(container.querySelector('iframe')).toBe(frame);
    expect(mocks.invalidateArtifactContextSnapshot).toHaveBeenCalledWith(
      `acr_${'a'.repeat(43)}`,
      { timeoutMs: 3000 },
    );

    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    const readyMessages = channel.posted.filter((message) => message.type === 'viewer_ready');
    expect(readyMessages).toHaveLength(2);
    expect(readyMessages[1]).toMatchObject({
      handoff_id: 'handoff_12345678',
      context_ref: `acr_${'c'.repeat(43)}`,
    });
    expect(frame.closest('[inert]')).not.toBeNull();
    expect(mocks.runtimeResume).toHaveBeenCalledTimes(1);
    await acceptLatestViewer(channel);
    expect(mocks.runtimeResume).toHaveBeenCalledTimes(2);
    expect(frame.closest('[inert]')).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('iframe')).toBe(frame);
    expect(mocks.getCloudArtifacts).toHaveBeenCalledTimes(1);
  });

  it('requires a fresh snapshot after another reconnect while waiting for the sidebar', async () => {
    await act(async () => root.render(<ArtifactFullscreenViewer location={location} />));
    const channel = channels[0];
    const connect = () => {
      mocks.sessionReady = true;
      mocks.wsHandler({ ctrl: { params: { artifact_preview_session: {} } } });
    };
    const reconnect = () => {
      mocks.sessionReady = false;
      mocks.wsHandler({ _type: 'ws_close' });
      connect();
    };
    await act(async () => connect());
    await acceptLatestViewer(channel);
    mocks.createArtifactContextSnapshot.mockResolvedValueOnce({
      contract_version: 'catsco.artifact-context-ref.v1',
      context_ref: `acr_${'b'.repeat(43)}`,
    });
    await act(async () => reconnect());
    const stale = channel.posted.filter(message => message.type === 'viewer_ready').at(-1);
    await act(async () => reconnect());
    const attempts = channel.posted.filter(message => message.type === 'viewer_ready');
    expect(attempts).toHaveLength(3);
    expect(attempts[2].context_ref).not.toBe(stale.context_ref);
    await act(async () => channel.receive(createArtifactPreviewMessage('viewer_accepted', identity, {
      viewer_id: stale.viewer_id,
      handoff_id: stale.handoff_id,
      context_ref: stale.context_ref,
    })));
    expect(container.querySelector('iframe').closest('[inert]')).not.toBeNull();
    await acceptLatestViewer(channel);
    expect(container.querySelector('iframe').closest('[inert]')).toBeNull();
  });

  it('keeps recovery available for prolonged disconnects and gates a different app on its own handshake', async () => {
    vi.useFakeTimers();
    try {
      await act(async () => root.render(<ArtifactFullscreenViewer location={location} />));
      await act(async () => {
        mocks.sessionReady = true;
        mocks.wsHandler({ ctrl: { params: { artifact_preview_session: {} } } });
      });
      await acceptLatestViewer();
      await act(async () => {
        mocks.sessionReady = false;
        mocks.wsHandler({ _type: 'ws_close' });
      });
      await act(async () => vi.advanceTimersByTimeAsync(7999));
      expect(container.querySelector('[role="status"]').textContent).toContain('正在重连');
      expect(container.querySelector('.artifact-fullscreen-viewer-state')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(2));
      expect(container.textContent).toContain('暂时无法建立应用连接');
      expect(container.querySelector('[role="status"] button')).toBeTruthy();

      mocks.getCloudArtifacts.mockResolvedValueOnce({ artifacts: [{
        id: 'budget', title: '预算', agent_uid: 440, publish_version: 2,
        url: 'https://artifacts.example.test/by-agent/440/budget/latest/',
      }] });
      const next = { ...location, search: location.search.replace('risk-register', 'budget') };
      await act(async () => root.render(<ArtifactFullscreenViewer location={next} />));
      expect(container.querySelector('iframe').dataset.url).toContain('/budget/v2/');
      expect(container.textContent).toContain('正在打开应用');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rebuilds its preview session and snapshot after returning from BFCache', async () => {
    mocks.createArtifactContextSnapshot
      .mockResolvedValueOnce({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'a'.repeat(43)}`,
      })
      .mockResolvedValueOnce({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'d'.repeat(43)}`,
      });
    await act(async () => {
      root.render(<ArtifactFullscreenViewer location={location} />);
      await flushPromises();
    });
    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    const channel = channels[0];
    expect(channel.posted.filter((message) => message.type === 'viewer_ready')).toHaveLength(1);
    await acceptLatestViewer(channel);

    const pageHide = new Event('pagehide');
    Object.defineProperty(pageHide, 'persisted', { value: true });
    await act(async () => {
      window.dispatchEvent(pageHide);
      await flushPromises();
    });
    expect(channel.posted.some((message) => (
      message.type === 'viewer_closed' && message.error === 'bfcache'
    ))).toBe(true);
    expect(mocks.invalidateArtifactContextSnapshot).toHaveBeenCalledWith(
      `acr_${'a'.repeat(43)}`,
      { timeoutMs: 3000 },
    );

    const pageShow = new Event('pageshow');
    Object.defineProperty(pageShow, 'persisted', { value: true });
    await act(async () => {
      window.dispatchEvent(pageShow);
      await flushPromises();
    });
    expect(mocks.reconnectWS).toHaveBeenCalledWith(expect.any(Function));
    expect(container.textContent).toContain('正在打开应用');
    expect(channel.posted.filter((message) => message.type === 'viewer_hello')).toHaveLength(2);
    expect(channel.posted.filter((message) => message.type === 'viewer_ready')).toHaveLength(1);

    await act(async () => {
      mocks.sessionReady = true;
      mocks.wsHandler?.({ ctrl: { params: { artifact_preview_session: {} } } });
      await flushPromises();
    });
    const readyMessages = channel.posted.filter((message) => message.type === 'viewer_ready');
    expect(readyMessages).toHaveLength(2);
    expect(readyMessages[1]).toMatchObject({
      handoff_id: 'handoff_12345678',
      context_ref: `acr_${'d'.repeat(43)}`,
    });
    await acceptLatestViewer(channel);
  });
});
