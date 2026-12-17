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
});
