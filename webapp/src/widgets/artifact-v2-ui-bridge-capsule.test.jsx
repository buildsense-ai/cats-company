import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api', () => ({
  resolveMediaURL: vi.fn((url) => url),
  api: {
    getCloudArtifacts: vi.fn(),
    getAgentFiles: vi.fn(),
    getTopicFiles: vi.fn(),
    listArtifactApps: vi.fn(),
    listArtifactV2Apps: vi.fn(),
    getArtifactV2GrantContext: vi.fn(),
    putArtifactV2Grant: vi.fn(),
    patchArtifactV2Grant: vi.fn(),
    deleteArtifactV2Grant: vi.fn(),
    requestArtifactV2OpenBinding: vi.fn(),
    requestArtifactLaunch: vi.fn(),
    revokeArtifactOpenBinding: vi.fn(),
    getArtifactAnnotationAccess: vi.fn(),
    getCloudArtifactTags: vi.fn(),
  },
}));

import { api } from '../api';
import { FeedbackProvider } from '../components/feedback-system';
import {
  ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY,
  ARTIFACT_UI_BRIDGE_PROTOCOL,
  createArtifactV2UiBridgeHost,
} from '../utils/artifact-v2-ui-bridge';
import CloudArtifactsPanel from './cloud-artifacts-panel';

const sampleBinding = {
  contract_version: 'catsco.artifact-open-binding.v1',
  open_ref: 'aob_v2_capsule_test_open_ref_1234567890',
  topic_id: 'p2p_7_9',
  agent_uid: 9,
  app_id: 'art_oa',
  app_origin: 'https://oa-leave.app.catsco.fun',
  expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
};

const sampleApp = {
  id: 'art_oa',
  slug: 'oa-leave',
  title: 'OA Leave Approval',
  url: 'https://oa-leave.app.catsco.fun/',
  openKey: 1,
};

describe('Artifact V2 UI Bridge floating operation capsule & sidebar lifecycle', () => {
  let container;
  let root;

  beforeEach(() => {
    localStorage.clear();
    api.getTopicFiles.mockReset().mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.listArtifactApps.mockReset().mockResolvedValue({ apps: [] });
    api.listArtifactV2Apps.mockReset().mockResolvedValue({ apps: [sampleApp], app_domain: 'app.catsco.fun' });
    api.getArtifactV2GrantContext.mockReset().mockResolvedValue({ session_injection: null, grant: null, sessions: [] });
    api.requestArtifactV2OpenBinding.mockReset().mockResolvedValue(sampleBinding);
    api.revokeArtifactOpenBinding.mockReset().mockResolvedValue({ ok: true });
    api.getCloudArtifacts.mockReset().mockResolvedValue({ artifacts: [] });
    api.getCloudArtifactTags.mockReset().mockResolvedValue({ tags: [] });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
  });

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function createBridgeHarness() {
    const wsSent = [];
    const iframePosted = [];
    const messageListeners = new Set();
    const windowRef = {
      addEventListener(type, fn) {
        if (type === 'message') messageListeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'message') messageListeners.delete(fn);
      },
    };
    const host = createArtifactV2UiBridgeHost({
      sendWS: (payload) => wsSent.push(payload),
      windowRef,
      connectRetryMs: 10_000,
      maxConnectAttempts: 1,
    });
    const attachIframeSpy = () => {
      const iframe = container.querySelector('iframe.cloud-artifacts-v2-frame');
      expect(iframe).toBeTruthy();
      const postMessage = vi.fn((msg, targetOrigin) => {
        iframePosted.push({ msg, targetOrigin });
      });
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: { postMessage },
      });
      return { iframe, contentWindow: iframe.contentWindow, postMessage };
    };
    const emitFromIframe = (data, contentWindow, origin = sampleBinding.app_origin) => {
      for (const fn of [...messageListeners]) {
        fn({ origin, source: contentWindow, data });
      }
    };
    return { host, wsSent, iframePosted, attachIframeSpy, emitFromIframe };
  }

  it('shows floating capsule with Bot display name during active calls, supports grace window, motion toggle, and takeover', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = createBridgeHarness();
    const hostRef = { current: h.host };

    // Defer open-binding until we patch iframe.contentWindow.postMessage cleanly
    let resolveBinding;
    api.requestArtifactV2OpenBinding.mockImplementationOnce(
      () => new Promise((resolve) => { resolveBinding = resolve; }),
    );

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <CloudArtifactsPanel
            agentUid={9}
            topicId="p2p_7_9"
            tab="artifact_v2"
            isActive
            onClose={vi.fn()}
            artifactV2Enabled
            artifactV2AppDomain="app.catsco.fun"
            artifactV2UiBridgeHostRef={hostRef}
            botDisplayName="Saturday"
            initialArtifactV2={sampleApp}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    const { contentWindow } = h.attachIframeSpy();
    expect(api.requestArtifactV2OpenBinding).toHaveBeenCalledWith(
      'art_oa',
      'p2p_7_9',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // Resolve binding -> host activates and sends bridge.connect
    await act(async () => {
      resolveBinding(sampleBinding);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(h.iframePosted).toHaveLength(1);
    const { nonce } = h.iframePosted[0].msg;

    // Complete handshake
    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.ready',
        nonce,
        title: 'OA Leave Approval',
        url: 'https://oa-leave.app.catsco.fun/',
        capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
      }, contentWindow);
    });
    expect(h.wsSent[0].type).toBe('tools_sync');

    // Idle -> capsule must NOT be rendered
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();

    // Inbound WS tool_call -> capsule appears with Bot display name
    await act(async () => {
      h.host.handleServerMessage({
        type: 'tool_call',
        bridge_id: 'awm_oa_1',
        app_id: 'art_oa',
        topic_id: 'p2p_7_9',
        call_id: 'call-1',
        name: 'ui.snapshot',
        arguments: {},
      });
    });
    const capsule = container.querySelector('.cloud-artifacts-v2-viewer .artifact-v2-ui-bridge-capsule');
    expect(capsule).toBeTruthy();
    expect(capsule.textContent).toContain('Saturday 正在操作');
    expect(capsule.textContent).not.toContain('小八');

    // Motion mode toggle defaults to smooth (dim, aria-pressed=false)
    const motionBtn = capsule.querySelector('.artifact-v2-ui-bridge-motion-btn');
    expect(motionBtn).toBeTruthy();
    expect(motionBtn.getAttribute('aria-pressed')).toBe('false');
    expect(motionBtn.getAttribute('title')).toBe('丝滑可观测 · 点击切换极速');

    // Clicking ⚡ switches to fast, persists to localStorage, and pushes bridge.config
    await act(async () => {
      motionBtn.click();
    });
    expect(motionBtn.getAttribute('aria-pressed')).toBe('true');
    expect(motionBtn.getAttribute('title')).toBe('极速执行 · 点击切换丝滑');
    expect(localStorage.getItem(ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY)).toBe('fast');
    expect(h.iframePosted.at(-1).msg).toEqual({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.config',
      nonce,
      motion_mode: 'fast',
      actor_label: 'Saturday',
    });

    // Step completes -> capsule stays visible for 1.5s grace window then hides
    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.result',
        nonce,
        call_id: 'call-1',
        ok: true,
        data: { elements: [] },
      }, contentWindow);
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();

    // New call starts -> clicking 点击接管 sends bridge.abort, hides immediately, and shows feedback toast
    await act(async () => {
      h.host.handleServerMessage({
        type: 'tool_call',
        bridge_id: 'awm_oa_1',
        app_id: 'art_oa',
        topic_id: 'p2p_7_9',
        call_id: 'call-2',
        name: 'ui.act',
        arguments: { action: 'click', ref: 'e1' },
      });
    });
    const takeoverBtn = container.querySelector('.artifact-v2-ui-bridge-takeover-btn');
    expect(takeoverBtn).toBeTruthy();
    expect(takeoverBtn.textContent).toContain('点击接管');

    await act(async () => {
      takeoverBtn.click();
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();
    expect(h.iframePosted.at(-1).msg).toEqual({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.abort',
      nonce,
      reason: 'user_takeover',
    });
    expect(document.body.textContent).toContain('已接管页面控制权');

    await act(async () => {
      h.host.dispose();
    });
  });

  it('falls back to 智能体正在操作 when botDisplayName is empty, hides on iframe user_takeover, and detaches on parking', async () => {
    const h = createBridgeHarness();
    const hostRef = { current: h.host };

    let resolveBinding;
    api.requestArtifactV2OpenBinding.mockImplementationOnce(
      () => new Promise((resolve) => { resolveBinding = resolve; }),
    );

    const renderPanel = (isActive = true) => (
      <FeedbackProvider>
        <CloudArtifactsPanel
          agentUid={9}
          topicId="p2p_7_9"
          tab="artifact_v2"
          isActive={isActive}
          onClose={vi.fn()}
          artifactV2Enabled
          artifactV2AppDomain="app.catsco.fun"
          artifactV2UiBridgeHostRef={isActive ? hostRef : undefined}
          botDisplayName=""
          initialArtifactV2={sampleApp}
        />
      </FeedbackProvider>
    );

    await act(async () => {
      root.render(renderPanel(true));
    });
    await flush();

    const { contentWindow } = h.attachIframeSpy();
    await act(async () => {
      resolveBinding(sampleBinding);
      await Promise.resolve();
      await Promise.resolve();
    });
    const { nonce } = h.iframePosted[0].msg;
    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.ready',
        nonce,
        title: 'OA Leave Approval',
        url: 'https://oa-leave.app.catsco.fun/',
        capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
      }, contentWindow);
    });

    await act(async () => {
      h.host.handleServerMessage({
        type: 'tool_call',
        bridge_id: 'awm_oa_2',
        app_id: 'art_oa',
        topic_id: 'p2p_7_9',
        call_id: 'call-fallback',
        name: 'ui.snapshot',
      });
    });

    const capsule = container.querySelector('.artifact-v2-ui-bridge-capsule');
    expect(capsule).toBeTruthy();
    expect(capsule.textContent).toContain('智能体正在操作');
    expect(capsule.textContent).not.toContain('小八');

    // Iframe signals human click takeover -> capsule clears immediately
    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.state_changed',
        nonce,
        event: 'user_takeover',
      }, contentWindow);
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();

    // Parking the panel (isActive=false) immediately sends WS detach and revokes open_ref
    await act(async () => {
      root.render(renderPanel(false));
    });
    await flush();

    expect(h.wsSent.at(-1)).toMatchObject({
      type: 'detach',
      open_ref: sampleBinding.open_ref,
    });
    expect(api.revokeArtifactOpenBinding).toHaveBeenCalledWith(sampleBinding.open_ref);

    await act(async () => {
      h.host.dispose();
    });
  });

  it('hides floating capsule immediately after mid-action bridge.announce navigation and after call_failed', async () => {
    const h = createBridgeHarness();
    const hostRef = { current: h.host };

    let resolveBinding;
    api.requestArtifactV2OpenBinding.mockImplementationOnce(
      () => new Promise((resolve) => { resolveBinding = resolve; }),
    );

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <CloudArtifactsPanel
            agentUid={9}
            topicId="p2p_7_9"
            tab="artifact_v2"
            isActive
            onClose={vi.fn()}
            artifactV2Enabled
            artifactV2AppDomain="app.catsco.fun"
            artifactV2UiBridgeHostRef={hostRef}
            botDisplayName="Saturday"
            initialArtifactV2={sampleApp}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    const { contentWindow, postMessage } = h.attachIframeSpy();
    await act(async () => {
      resolveBinding(sampleBinding);
      await Promise.resolve();
      await Promise.resolve();
    });
    const { nonce } = h.iframePosted[0].msg;
    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.ready',
        nonce,
        title: 'OA Leave Approval',
        url: 'https://oa-leave.app.catsco.fun/',
        capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
      }, contentWindow);
    });

    // 1. Mid-action full-page navigation (bridge.announce) must hide capsule immediately
    await act(async () => {
      h.host.handleServerMessage({
        type: 'tool_call',
        bridge_id: 'awm_oa_nav',
        app_id: 'art_oa',
        topic_id: 'p2p_7_9',
        call_id: 'call-nav',
        name: 'ui.act',
        arguments: { action: 'click', ref: 'e2' },
      });
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeTruthy();

    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.announce',
        title: 'OA Leave Detail',
        url: 'https://oa-leave.app.catsco.fun/detail',
      }, contentWindow);
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();

    // Complete handshake after navigation
    const nextNonce = h.iframePosted.at(-1).msg.nonce;
    await act(async () => {
      h.emitFromIframe({
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.ready',
        nonce: nextNonce,
        title: 'OA Leave Detail',
        url: 'https://oa-leave.app.catsco.fun/detail',
        capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
      }, contentWindow);
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();

    // 2. call_failed when iframe postMessage throws must NOT leave capsule stuck visible
    postMessage.mockImplementationOnce(() => {
      throw new Error('detached frame');
    });
    await act(async () => {
      h.host.handleServerMessage({
        type: 'tool_call',
        bridge_id: 'awm_oa_fail',
        app_id: 'art_oa',
        topic_id: 'p2p_7_9',
        call_id: 'call-fail',
        name: 'ui.snapshot',
        arguments: {},
      });
    });
    expect(container.querySelector('.artifact-v2-ui-bridge-capsule')).toBeNull();

    await act(async () => {
      h.host.dispose();
    });
  });
});
