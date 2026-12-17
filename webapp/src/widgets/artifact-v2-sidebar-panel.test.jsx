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
    requestArtifactLaunch: vi.fn(),
    revokeArtifactOpenBinding: vi.fn(),
    getArtifactAnnotationAccess: vi.fn(),
    getCloudArtifactTags: vi.fn(),
  },
}));

import { api } from '../api';
import { FeedbackProvider } from '../components/feedback-system';
import CloudArtifactsPanel from './cloud-artifacts-panel';

const sampleV2Apps = [
  {
    id: 'art_own',
    slug: 'my-todo',
    title: 'My Todo',
    visibility: 'private',
    url: 'https://my-todo.app.catsco.fun',
  },
  {
    id: 'art_friend',
    slug: 'bob-board',
    title: 'Bob Board',
    visibility: 'friends',
    url: 'https://bob-board.app.catsco.fun',
  },
  {
    id: 'art_pub',
    slug: 'pub-calc',
    title: 'Public Calc',
    visibility: 'public',
    url: 'https://pub-calc.app.catsco.fun',
  },
];

describe('CloudArtifactsPanel Artifact V2 sidebar bypass', () => {
  let container;
  let root;

  beforeEach(() => {
    api.getTopicFiles.mockReset().mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.listArtifactApps.mockReset().mockResolvedValue({ apps: [] });
    api.listArtifactV2Apps.mockReset().mockResolvedValue({
      apps: sampleV2Apps,
      app_domain: 'app.catsco.fun',
    });
    api.getArtifactV2GrantContext.mockReset().mockResolvedValue({
      session_injection: null,
      grant: null,
      sessions: [
        { topic_id: 'p2p_7_9', name: 'Saturday', is_group: false },
        { topic_id: 'p2p_7_10', name: 'XiaoBa', is_group: false },
      ],
    });
    api.putArtifactV2Grant.mockReset();
    api.patchArtifactV2Grant.mockReset();
    api.deleteArtifactV2Grant.mockReset();
    api.requestArtifactLaunch.mockReset();
    api.revokeArtifactOpenBinding.mockReset();
    api.getArtifactAnnotationAccess.mockReset();
    api.getCloudArtifacts.mockReset().mockResolvedValue({ artifacts: [] });
    api.getCloudArtifactTags.mockReset().mockResolvedValue({ tags: [] });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('hides the New Artifacts tab completely when artifactV2Enabled is false', async () => {
    const v2Sampler = { current: null };
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <CloudArtifactsPanel
            agentUid={9}
            topicId="p2p_7_9"
            initialTab="files"
            isActive
            onClose={vi.fn()}
            artifactV2Enabled={false}
            artifactV2SidebarSampler={v2Sampler}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    const tabs = [...container.querySelectorAll('[role="tab"]')].map((el) => el.textContent.trim());
    expect(tabs).not.toContain('New Artifacts');
    expect(api.listArtifactV2Apps).not.toHaveBeenCalled();
    expect(api.getArtifactV2GrantContext).not.toHaveBeenCalled();
    expect(v2Sampler.current).toBeNull();
  });

  it('lists visible V2 Artifacts, opens plain handoff iframe without legacy launch, and scopes sampler to active V2 iframe', async () => {
    const v2Sampler = { current: null };
    const gatewaySampler = { current: null };

    function Harness({ isActive = true, initialArtifactV2 = null, controlledTab }) {
      const [tab, setTab] = React.useState(controlledTab || 'files');
      const currentTab = controlledTab ?? tab;
      return (
        <FeedbackProvider>
          <CloudArtifactsPanel
            agentUid={9}
            topicId="p2p_7_9"
            tab={currentTab}
            onTabChange={setTab}
            isActive={isActive}
            onClose={vi.fn()}
            gatewaySidebarOpenSampler={gatewaySampler}
            artifactV2Enabled
            artifactV2AppDomain="app.catsco.fun"
            artifactV2SidebarSampler={v2Sampler}
            initialArtifactV2={initialArtifactV2}
          />
        </FeedbackProvider>
      );
    }

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();

    const v2TabBtn = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent.trim() === 'New Artifacts');
    expect(v2TabBtn).toBeTruthy();

    await act(async () => {
      v2TabBtn.click();
    });
    await flush();

    expect(api.listArtifactV2Apps).toHaveBeenCalledTimes(1);
    expect(api.getArtifactV2GrantContext).not.toHaveBeenCalled();
    expect(container.textContent).toContain('My Todo');
    expect(container.textContent).toContain('Bob Board');
    expect(container.textContent).toContain('Public Calc');
    // List view with no open iframe -> sampler must report null.
    expect(v2Sampler.current?.()).toBeNull();

    // Open "My Todo" from the list.
    const todoButton = [...container.querySelectorAll('button')].find((btn) => btn.textContent.includes('My Todo'));
    expect(todoButton).toBeTruthy();
    await act(async () => {
      todoButton.click();
    });
    await flush();

    const iframe = container.querySelector('iframe.cloud-artifacts-v2-frame');
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute('src')).toBe('/auth/artifact-handoff?redirect=https%3A%2F%2Fmy-todo.app.catsco.fun');
    // Legacy gateway launch and annotations must NEVER be invoked.
    expect(api.requestArtifactLaunch).not.toHaveBeenCalled();
    expect(api.getArtifactAnnotationAccess).not.toHaveBeenCalled();
    expect(gatewaySampler.current).toBeNull();
    expect(v2Sampler.current?.()).toBe('art_own');

    // Parking the panel (isActive=false) disables sampler reporting.
    await act(async () => {
      root.render(<Harness isActive={false} controlledTab="artifact_v2" />);
    });
    await flush();
    expect(v2Sampler.current?.() ?? null).toBeNull();

    // Re-activating restores sampler reporting.
    await act(async () => {
      root.render(<Harness isActive controlledTab="artifact_v2" />);
    });
    await flush();
    expect(v2Sampler.current?.()).toBe('art_own');

    // Clicking Back closes the iframe and clears the sampler.
    const backBtn = container.querySelector('button[aria-label="返回 New Artifacts 列表"], button[aria-label="Back to New Artifacts"]');
    expect(backBtn).toBeTruthy();
    await act(async () => {
      backBtn.click();
    });
    await flush();
    expect(container.querySelector('iframe.cloud-artifacts-v2-frame')).toBeNull();
    expect(v2Sampler.current?.()).toBeNull();
  });

  it('opens a clicked chat link directly via initialArtifactV2 in a plain handoff iframe', async () => {
    const v2Sampler = { current: null };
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
            artifactV2SidebarSampler={v2Sampler}
            initialArtifactV2={{
              id: 'art_link',
              slug: 'demo-app',
              title: 'Demo App',
              url: 'https://demo-app.app.catsco.fun/dashboard?v=2',
              openKey: 1,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    const iframe = container.querySelector('iframe.cloud-artifacts-v2-frame');
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute('src')).toBe('/auth/artifact-handoff?redirect=https%3A%2F%2Fdemo-app.app.catsco.fun%2Fdashboard%3Fv%3D2');
    expect(v2Sampler.current?.()).toBe('art_link');
    expect(api.requestArtifactLaunch).not.toHaveBeenCalled();
  });

  it('gates Open in new tab for V2 preview behind DetachSessionConfirm', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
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
              initialArtifactV2={{
                id: 'art_link',
                slug: 'demo-app',
                title: 'Demo App',
                url: 'https://demo-app.app.catsco.fun/dashboard?v=2',
                openKey: 1,
              }}
            />
          </FeedbackProvider>,
        );
      });
      await flush();

      // Must NOT render a bare <a target="_blank"> bypassing detach confirmation.
      expect(container.querySelector('a[aria-label="在新页面打开 Demo App"]')).toBeNull();
      const newTabBtn = container.querySelector('button[aria-label="在新页面打开 Demo App"]');
      expect(newTabBtn).toBeTruthy();

      // Clicking triggers confirmation dialog without opening immediately.
      await act(async () => {
        newTabBtn.click();
      });
      expect(openSpy).not.toHaveBeenCalled();
      const dialog = document.querySelector('[role="alertdialog"]');
      expect(dialog).toBeTruthy();
      expect(dialog.textContent).toContain('新页面打开，则不再绑定会话');

      // Cancelling dismisses dialog without opening.
      const cancelBtn = [...dialog.querySelectorAll('button')].find((btn) => btn.textContent.trim() === '取消');
      expect(cancelBtn).toBeTruthy();
      await act(async () => {
        cancelBtn.click();
      });
      expect(openSpy).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();

      // Re-opening and confirming opens the handoff URL in a new tab with noopener,noreferrer.
      await act(async () => {
        newTabBtn.click();
      });
      const confirmBtn = [...document.querySelectorAll('[role="alertdialog"] button')].find((btn) => btn.textContent.trim() === '仍然打开');
      expect(confirmBtn).toBeTruthy();
      await act(async () => {
        confirmBtn.click();
      });
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith(
        '/auth/artifact-handoff?redirect=https%3A%2F%2Fdemo-app.app.catsco.fun%2Fdashboard%3Fv%3D2',
        '_blank',
        'noopener,noreferrer',
      );
    } finally {
      openSpy.mockRestore();
    }
  });

  it('renders zero Grant header controls for display-only Artifacts and shows Ghost button outside iframe when session_injection is enabled', async () => {
    // 1. Display-only artifact: session_injection null, grant null -> zero trigger button.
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
            initialArtifactV2={{
              id: 'art_display',
              slug: 'display-only',
              title: 'Display Only',
              url: 'https://display-only.app.catsco.fun',
              openKey: 1,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    expect(api.getArtifactV2GrantContext).toHaveBeenCalledWith('art_display', expect.any(Object));
    expect(container.querySelector('.artifact-v2-grant-trigger')).toBeNull();
    expect(container.querySelector('.cloud-artifacts-header')?.textContent).not.toContain('未注入');

    // 2. Artifact with session_injection.enabled = true -> renders Ghost button in CatsCompany header (never inside iframe).
    api.getArtifactV2GrantContext.mockResolvedValueOnce({
      session_injection: {
        enabled: true,
        default_mode: 'follow_active',
        reason: '用于将待办同步到当前对话',
      },
      grant: null,
      sessions: [
        { topic_id: 'p2p_7_9', name: 'Saturday', is_group: false },
        { topic_id: 'p2p_7_10', name: 'XiaoBa', is_group: false },
      ],
    });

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
            initialArtifactV2={{
              id: 'art_injectable',
              slug: 'inject-app',
              title: 'Inject App',
              url: 'https://inject-app.app.catsco.fun',
              openKey: 2,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    const headerActions = container.querySelector('.cloud-artifacts-header-actions');
    const trigger = headerActions?.querySelector('.artifact-v2-grant-trigger');
    expect(trigger).toBeTruthy();
    expect(trigger.textContent.trim()).toBe('未注入');
    expect(container.querySelector('iframe.cloud-artifacts-v2-frame')?.contains(trigger)).toBe(false);
    // Must NEVER auto-grant before explicit user click.
    expect(api.putArtifactV2Grant).not.toHaveBeenCalled();
  });

  it('requires explicit opt-in via 允许注入当前对话, uses default_mode, and closes popover on Escape or outside click', async () => {
    api.getArtifactV2GrantContext.mockResolvedValue({
      session_injection: {
        enabled: true,
        default_mode: 'follow_active',
        reason: '提交表单后将消息注入当前对话',
      },
      grant: null,
      sessions: [
        { topic_id: 'p2p_7_9', name: 'Saturday', is_group: false },
        { topic_id: 'p2p_7_10', name: 'XiaoBa', is_group: false },
      ],
    });
    api.putArtifactV2Grant.mockResolvedValue({
      grant: {
        id: 'grant_1',
        artifact_id: 'art_optin',
        user_id: '7',
        target_session_id: 'p2p_7_9',
        harness_label: 'Saturday',
        mode: 'follow_active',
        status: 'active',
      },
    });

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
            initialArtifactV2={{
              id: 'art_optin',
              slug: 'optin-app',
              title: 'OptIn App',
              url: 'https://optin-app.app.catsco.fun',
              openKey: 1,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    expect(api.putArtifactV2Grant).not.toHaveBeenCalled();
    const trigger = container.querySelector('.artifact-v2-grant-trigger');
    expect(trigger?.textContent.trim()).toBe('未注入');

    // Open popover
    await act(async () => {
      trigger.click();
    });
    let popover = container.querySelector('[role="dialog"].artifact-v2-grant-popover');
    expect(popover).toBeTruthy();
    expect(popover.textContent).toContain('提交表单后将消息注入当前对话');

    // Escape closes popover
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"].artifact-v2-grant-popover')).toBeNull();

    // Reopen and outside click closes popover
    await act(async () => {
      trigger.click();
    });
    expect(container.querySelector('[role="dialog"].artifact-v2-grant-popover')).toBeTruthy();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"].artifact-v2-grant-popover')).toBeNull();

    // Reopen and click explicit primary opt-in button
    await act(async () => {
      trigger.click();
    });
    popover = container.querySelector('[role="dialog"].artifact-v2-grant-popover');
    const allowBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '允许注入当前对话');
    expect(allowBtn).toBeTruthy();
    expect(allowBtn.disabled).toBe(false);

    await act(async () => {
      allowBtn.click();
    });
    await flush();

    expect(api.putArtifactV2Grant).toHaveBeenCalledTimes(1);
    expect(api.putArtifactV2Grant).toHaveBeenCalledWith('art_optin', {
      topic_id: 'p2p_7_9',
      mode: 'follow_active',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('跟随当前');
  });

  it('disables 允许注入当前对话 with hint when current topicId is ineligible and allows picking an eligible Bot session fallback', async () => {
    api.getArtifactV2GrantContext.mockResolvedValue({
      session_injection: {
        enabled: true,
        reason: '需要选择助手对话接收消息',
      },
      grant: null,
      sessions: [
        { topic_id: 'p2p_7_9', name: 'Saturday', is_group: false },
        { topic_id: 'p2p_7_10', name: 'XiaoBa', is_group: false },
      ],
    });
    api.putArtifactV2Grant.mockResolvedValue({
      grant: {
        id: 'grant_2',
        artifact_id: 'art_fallback',
        user_id: '7',
        target_session_id: 'p2p_7_10',
        harness_label: 'XiaoBa',
        mode: 'pinned_session',
        status: 'active',
      },
    });

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <CloudArtifactsPanel
            agentUid={0}
            topicId="p2p_7_999"
            tab="artifact_v2"
            isActive
            onClose={vi.fn()}
            artifactV2Enabled
            artifactV2AppDomain="app.catsco.fun"
            initialArtifactV2={{
              id: 'art_fallback',
              slug: 'fallback-app',
              title: 'Fallback App',
              url: 'https://fallback-app.app.catsco.fun',
              openKey: 1,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    const trigger = container.querySelector('.artifact-v2-grant-trigger');
    await act(async () => {
      trigger.click();
    });

    const popover = container.querySelector('[role="dialog"].artifact-v2-grant-popover');
    expect(popover).toBeTruthy();
    const allowBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '允许注入当前对话');
    expect(allowBtn).toBeTruthy();
    expect(allowBtn.disabled).toBe(true);
    expect(popover.textContent).toContain('当前对话');

    const select = popover.querySelector('select');
    expect(select).toBeTruthy();
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      valueSetter.call(select, 'p2p_7_10');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const fallbackGrantBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '允许注入所选对话');
    expect(fallbackGrantBtn).toBeTruthy();
    await act(async () => {
      fallbackGrantBtn.click();
    });
    await flush();

    expect(api.putArtifactV2Grant).toHaveBeenCalledWith('art_fallback', {
      topic_id: 'p2p_7_10',
      mode: 'pinned_session',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('XiaoBa');
  });

  it('supports switching conversations, toggling follow_active vs pinned_session, pausing/resuming, and revoking an existing grant', async () => {
    api.getArtifactV2GrantContext.mockResolvedValue({
      session_injection: null,
      grant: {
        id: 'grant_existing',
        artifact_id: 'art_manage',
        user_id: '7',
        target_session_id: 'p2p_7_10',
        harness_label: 'XiaoBa',
        mode: 'pinned_session',
        status: 'active',
      },
      sessions: [
        { topic_id: 'p2p_7_9', name: 'Saturday', is_group: false },
        { topic_id: 'p2p_7_10', name: 'XiaoBa', is_group: false },
        { topic_id: 'grp_team', name: 'Team Group', is_group: true },
      ],
    });
    api.putArtifactV2Grant.mockImplementation(async (_appId, body) => ({
      grant: {
        id: 'grant_existing',
        artifact_id: 'art_manage',
        user_id: '7',
        target_session_id: body.topic_id,
        harness_label: body.topic_id === 'grp_team' ? 'Team Group' : body.topic_id === 'p2p_7_9' ? 'Saturday' : 'XiaoBa',
        mode: body.mode || 'pinned_session',
        status: 'active',
      },
    }));
    api.patchArtifactV2Grant.mockImplementation(async (_appId, grantId, body) => ({
      grant: {
        id: grantId,
        artifact_id: 'art_manage',
        user_id: '7',
        target_session_id: 'p2p_7_9',
        harness_label: 'Saturday',
        mode: body.mode || 'pinned_session',
        status: body.status || 'active',
      },
    }));
    api.deleteArtifactV2Grant.mockResolvedValue({ revoked: true });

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
            initialArtifactV2={{
              id: 'art_manage',
              slug: 'manage-app',
              title: 'Manage App',
              url: 'https://manage-app.app.catsco.fun',
              openKey: 1,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    // Even when session_injection is null, an existing grant shows the Ghost trigger with pinned session name.
    const trigger = container.querySelector('.artifact-v2-grant-trigger');
    expect(trigger?.textContent.trim()).toBe('XiaoBa');
    // Pinned grant must NEVER auto-rebind when opened in Saturday (p2p_7_9).
    expect(api.putArtifactV2Grant).not.toHaveBeenCalled();

    // Open popover
    await act(async () => {
      trigger.click();
    });
    let popover = container.querySelector('[role="dialog"].artifact-v2-grant-popover');
    expect(popover).toBeTruthy();

    // Quick "切换到当前对话" is visible because current topic (p2p_7_9) != bound topic (p2p_7_10).
    const switchCurrentBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '切换到当前对话');
    expect(switchCurrentBtn).toBeTruthy();

    // Dropdown in pinned_session mode lets user pick another Bot conversation (Team Group).
    const sessionSelect = popover.querySelector('select');
    expect(sessionSelect).toBeTruthy();
    expect(sessionSelect.value).toBe('p2p_7_10');
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      valueSetter.call(sessionSelect, 'grp_team');
      sessionSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(api.putArtifactV2Grant).toHaveBeenLastCalledWith('art_manage', {
      topic_id: 'grp_team',
      mode: 'pinned_session',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('Team Group');

    // Toggle to "跟随当前对话" while currently on p2p_7_9 (different from grp_team) -> binds to p2p_7_9 with follow_active via PUT.
    const followBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '跟随当前对话');
    expect(followBtn).toBeTruthy();
    await act(async () => {
      followBtn.click();
    });
    await flush();

    expect(api.putArtifactV2Grant).toHaveBeenLastCalledWith('art_manage', {
      topic_id: 'p2p_7_9',
      mode: 'follow_active',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('跟随当前');
    // Once bound to current conversation, quick switch button disappears and dropdown is hidden in follow_active mode.
    expect([...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '切换到当前对话')).toBeUndefined();
    expect(popover.querySelector('select')).toBeNull();

    // Switch back to "固定会话" -> PATCH mode = pinned_session.
    const pinnedBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '固定会话');
    expect(pinnedBtn).toBeTruthy();
    await act(async () => {
      pinnedBtn.click();
    });
    await flush();

    expect(api.patchArtifactV2Grant).toHaveBeenLastCalledWith('art_manage', 'grant_existing', {
      mode: 'pinned_session',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('Saturday');

    // Pause injection -> PATCH status = paused.
    const pauseBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '暂停注入');
    expect(pauseBtn).toBeTruthy();
    await act(async () => {
      pauseBtn.click();
    });
    await flush();

    expect(api.patchArtifactV2Grant).toHaveBeenLastCalledWith('art_manage', 'grant_existing', {
      status: 'paused',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('已暂停');

    // Resume injection -> PATCH status = active.
    const resumeBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '恢复注入');
    expect(resumeBtn).toBeTruthy();
    await act(async () => {
      resumeBtn.click();
    });
    await flush();

    expect(api.patchArtifactV2Grant).toHaveBeenLastCalledWith('art_manage', 'grant_existing', {
      status: 'active',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('Saturday');

    // Switching to follow_active when ALREADY bound to current topic (p2p_7_9) uses PATCH instead of PUT.
    const putCountBefore = api.putArtifactV2Grant.mock.calls.length;
    const followAgainBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '跟随当前对话');
    await act(async () => {
      followAgainBtn.click();
    });
    await flush();
    expect(api.putArtifactV2Grant).toHaveBeenCalledTimes(putCountBefore);
    expect(api.patchArtifactV2Grant).toHaveBeenLastCalledWith('art_manage', 'grant_existing', {
      mode: 'follow_active',
    });
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('跟随当前');

    // Revoke grant -> DELETE; since session_injection is null, trigger disappears completely.
    const revokeBtn = [...popover.querySelectorAll('button')].find((b) => b.textContent.trim() === '撤销授权');
    expect(revokeBtn).toBeTruthy();
    await act(async () => {
      revokeBtn.click();
    });
    await flush();

    expect(api.deleteArtifactV2Grant).toHaveBeenCalledWith('art_manage', 'grant_existing');
    expect(container.querySelector('.artifact-v2-grant-trigger')).toBeNull();
  });

  it('silently auto-rebinds ONCE when active follow_active grant opens in another eligible Bot conversation, and never when paused or parked', async () => {
    const sessions = [
      { topic_id: 'p2p_7_9', name: 'Saturday', is_group: false },
      { topic_id: 'p2p_7_10', name: 'XiaoBa', is_group: false },
    ];

    // 1. Paused + follow_active -> MUST NOT auto-rebind.
    api.getArtifactV2GrantContext.mockResolvedValueOnce({
      session_injection: { enabled: true, default_mode: 'follow_active' },
      grant: {
        id: 'grant_paused',
        artifact_id: 'art_paused',
        user_id: '7',
        target_session_id: 'p2p_7_9',
        harness_label: 'Saturday',
        mode: 'follow_active',
        status: 'paused',
      },
      sessions,
    });

    await act(async () => {
      root.render(
        <FeedbackProvider>
          <CloudArtifactsPanel
            agentUid={10}
            topicId="p2p_7_10"
            tab="artifact_v2"
            isActive
            onClose={vi.fn()}
            artifactV2Enabled
            artifactV2AppDomain="app.catsco.fun"
            initialArtifactV2={{
              id: 'art_paused',
              slug: 'paused-app',
              title: 'Paused App',
              url: 'https://paused-app.app.catsco.fun',
              openKey: 1,
            }}
          />
        </FeedbackProvider>,
      );
    });
    await flush();

    expect(api.putArtifactV2Grant).not.toHaveBeenCalled();
    expect(container.querySelector('.artifact-v2-grant-trigger')?.textContent.trim()).toBe('已暂停');

    // 2. Active + follow_active while parked (isActive=false) -> MUST NOT auto-rebind yet.
    api.getArtifactV2GrantContext.mockResolvedValueOnce({
      session_injection: { enabled: true, default_mode: 'follow_active' },
      grant: {
        id: 'grant_follow',
        artifact_id: 'art_follow',
        user_id: '7',
        target_session_id: 'p2p_7_9',
        harness_label: 'Saturday',
        mode: 'follow_active',
        status: 'active',
      },
      sessions,
    });
    api.putArtifactV2Grant.mockResolvedValueOnce({
      grant: {
        id: 'grant_follow',
        artifact_id: 'art_follow',
        user_id: '7',
        target_session_id: 'p2p_7_10',
        harness_label: 'XiaoBa',
        mode: 'follow_active',
        status: 'active',
      },
    });

    const renderFollow = (isActive) => (
      <FeedbackProvider>
        <CloudArtifactsPanel
          agentUid={10}
          topicId="p2p_7_10"
          tab="artifact_v2"
          isActive={isActive}
          onClose={vi.fn()}
          artifactV2Enabled
          artifactV2AppDomain="app.catsco.fun"
          initialArtifactV2={{
            id: 'art_follow',
            slug: 'follow-app',
            title: 'Follow App',
            url: 'https://follow-app.app.catsco.fun',
            openKey: 2,
          }}
        />
      </FeedbackProvider>
    );

    await act(async () => {
      root.render(renderFollow(false));
    });
    await flush();
    expect(api.getArtifactV2GrantContext).toHaveBeenCalledTimes(1);
    expect(api.putArtifactV2Grant).not.toHaveBeenCalled();

    // Activating the panel triggers silent auto-rebind to p2p_7_10 exactly once.
    await act(async () => {
      root.render(renderFollow(true));
    });
    await flush();

    expect(api.putArtifactV2Grant).toHaveBeenCalledTimes(1);
    expect(api.putArtifactV2Grant).toHaveBeenCalledWith('art_follow', {
      topic_id: 'p2p_7_10',
      mode: 'follow_active',
    });

    // Re-rendering active panel does NOT duplicate the PUT.
    await act(async () => {
      root.render(renderFollow(true));
    });
    await flush();
    expect(api.putArtifactV2Grant).toHaveBeenCalledTimes(1);

    // Trigger reflects follow_active and popover shows rebound target XiaoBa.
    const trigger = container.querySelector('.artifact-v2-grant-trigger');
    expect(trigger?.textContent.trim()).toBe('跟随当前');
    await act(async () => {
      trigger.click();
    });
    const popover = container.querySelector('[role="dialog"].artifact-v2-grant-popover');
    expect(popover?.textContent).toContain('XiaoBa');
  });
});
