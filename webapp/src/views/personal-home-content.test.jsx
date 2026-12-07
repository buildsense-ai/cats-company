import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { api } from '../api';
import { usePersonalHomeContent } from './personal-home-content';

vi.mock('../api', () => ({
  api: {
    getAgents: vi.fn(),
    getConversations: vi.fn(),
    getCloudArtifacts: vi.fn(),
    listArtifactApps: vi.fn(),
  },
  resolveMediaURL: value => value,
}));

test('combines account publications, assistant publications and older uploads by the current user', async () => {
  api.getConversations.mockResolvedValue({ conversations: [] });
  api.getAgents.mockResolvedValue({ agents: [{ uid: 20 }, { uid: 30 }, { uid: 40 }] });
  api.listArtifactApps.mockImplementation(async agentUid => {
    if (agentUid === '40') throw new Error('catalog unavailable');
    const catalogs = {
      10: [{ id: 'direct', agent: '10' }],
      20: [
        { id: 'historical', agent: '20', creator_uid: '0', can_manage: true, url: 'https://apps.example/historical/' },
        { id: 'other-user-owned-bot', agent: '20', creator_uid: 99, can_manage: true },
      ],
      30: [
        { id: 'user-created', agent: '30', creator_uid: 10, can_manage: false },
        { id: 'other-user-shared-bot', agent: '30', creator_uid: 99, can_manage: false },
        { id: 'unknown-shared-bot', agent: '30', can_manage: false },
      ],
    };
    return { apps: catalogs[agentUid ?? 10] };
  });
  api.getCloudArtifacts.mockImplementation(async agentUid => ({
    artifacts: agentUid === '40' ? [
      { id: 'older', kind: 'html', uploader_uid: 10, url: 'https://apps.example/older/' },
      { id: 'duplicate', kind: 'html', uploaded_by_me: true, url: 'https://apps.example/historical/' },
      { id: 'other-user-upload', kind: 'mini_app', uploader_uid: 99, url: 'https://apps.example/other/' },
    ] : [],
  }));

  function WorkbenchApps() {
    const { apps } = usePersonalHomeContent(10);
    return <output>{JSON.stringify(apps)}</output>;
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => { root.render(<WorkbenchApps />); });
    const apps = JSON.parse(container.textContent);
    expect(apps).toMatchObject({ loading: false, incomplete: true });
    expect(apps.items.map(item => item.id).sort()).toEqual([
      'app:direct', 'app:historical', 'app:user-created', 'upload:older',
    ]);
    expect(apps.items.find(item => item.id === 'app:historical').appId).toBe('historical');
    expect(apps.items.find(item => item.id === 'upload:older').url).toBe('https://apps.example/older/');
  } finally {
    await act(async () => { root.unmount(); });
  }
});
