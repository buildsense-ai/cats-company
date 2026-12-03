import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAgentSkills: vi.fn(),
  listArtifactApps: vi.fn(),
}));

vi.mock('../api', () => ({
  api: mocks,
}));

import AgentProfileView from './agent-profile-view';

describe('AgentProfileView', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.getAgentSkills.mockResolvedValue({ skills: [] });
    mocks.listArtifactApps.mockResolvedValue({
      apps: [{ id: 'friend-app', title: '好友的看板', description: '共享订单' }],
    });
  });

  afterEach(() => {
    root.unmount();
    container.remove();
    vi.clearAllMocks();
  });

  const openAppsTab = async () => {
    await act(async () => {
      root.render(<AgentProfileView agent={{ uid: 43, display_name: '开发者' }} onBack={() => {}} onClose={() => {}} />);
    });
    const tab = [...container.querySelectorAll('[role="tab"]')]
      .find(node => node.textContent.includes('使用与协作'));
    expect(tab).toBeTruthy();
    await act(async () => { Simulate.click(tab); });
    await act(async () => {});
  };

  test('reads the profile Agent\'s applications instead of the viewer\'s catalogue', async () => {
    await openAppsTab();
    // Without the Agent window the platform answers with the caller's own
    // applications, so a friend's profile would list the viewer's artifacts.
    expect(mocks.listArtifactApps).toHaveBeenCalledWith(43, expect.objectContaining({ agentWindow: true }));
    expect(container.textContent).toContain('好友的看板');
  });
});
