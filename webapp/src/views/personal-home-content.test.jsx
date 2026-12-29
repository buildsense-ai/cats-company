import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { api } from '../api';
import { usePersonalHomeContent } from './personal-home-content';

vi.mock('../api', () => ({
  api: {
    getAgents: vi.fn(),
    getConversations: vi.fn(),
    getTopicFiles: vi.fn(),
    getCloudArtifacts: vi.fn(),
    listArtifactApps: vi.fn(),
    listArtifactV2Apps: vi.fn(),
  },
  resolveMediaURL: value => value,
}));

test('combines account publications, assistant publications and older uploads by the current user', async () => {
  api.getConversations.mockResolvedValue({ conversations: [] });
  api.getAgents.mockResolvedValue({ agents: [{ uid: 20, relation: 'owner' }, { uid: 30, relation: 'friend' }, { uid: 40, relation: 'friend' }] });
  api.listArtifactApps.mockImplementation(async agentUid => {
    if (agentUid === '40') throw new Error('catalog unavailable');
    const catalogs = {
      10: [{ id: 'direct', agent: '10' },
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
    expect(api.listArtifactApps).toHaveBeenCalledWith('30', expect.objectContaining({ agentCatalog: true }));
    expect(api.listArtifactApps.mock.calls.filter(([, options]) => !options.agentCatalog)).toHaveLength(1);
    expect(apps.items.map(item => item.id).sort()).toEqual([
      'app:direct', 'app:historical', 'app:user-created', 'upload:older',
    ]);
    expect(apps.items.find(item => item.id === 'app:historical').appId).toBe('historical');
    expect(apps.items.find(item => item.id === 'upload:older').url).toBe('https://apps.example/older/');
    expect(apps.shared.map(item => item.appId).sort()).toEqual([
      'other-user-owned-bot', 'other-user-shared-bot', 'unknown-shared-bot',
    ]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

test('loads the account once and reads additional files on demand, retaining the snapshot and retrying only failed topics', async () => {
  vi.clearAllMocks();
  api.getConversations.mockResolvedValue({ conversations: Array.from({ length: 36 }, (_, i) => ({ topic_id: 'topic' + i })) });
  api.getAgents.mockResolvedValue({ agents: Array.from({ length: 12 }, (_, i) => ({ uid: i + 100, relation: 'owner' })) });
  api.listArtifactApps.mockResolvedValue({ apps: Array.from({ length: 48 }, (_, i) => ({ id: 'app' + i, creator_uid: 70 })) });
  api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
  const page = topic => ({ files: [{ id: topic, name: topic }] });
  api.getTopicFiles.mockImplementation(async topic => page(topic));
  let result;
  function Probe() { result = usePersonalHomeContent(70); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Probe />));
    expect(api.listArtifactApps).toHaveBeenCalledTimes(1);
    expect(result.apps.items).toHaveLength(48);
    expect(result.files.items).toHaveLength(12);
    await act(async () => result.more());
    await act(async () => result.more());
    expect(result.files.items).toHaveLength(36);
    expect(api.getTopicFiles).toHaveBeenCalledTimes(36);
    expect(api.listArtifactApps).toHaveBeenCalledTimes(1);
    let finish;
    api.getTopicFiles.mockImplementation(async topic => {
      if (topic === 'topic33') throw Object.assign(new Error('busy'), { status: 503 });
      if (topic === 'topic0') return new Promise(resolve => { finish = resolve; });
      return page(topic);
    });
    await act(async () => result.refresh());
    expect(result.files.items).toHaveLength(36);
    await act(async () => finish(page('topic0')));
    expect(result.files.items).toHaveLength(36);
    expect(result.files.incomplete).toBe(true);
    api.getTopicFiles.mockClear().mockImplementation(async topic => page(topic));
    await act(async () => result.retry());
    expect(api.getTopicFiles.mock.calls.map(([topic]) => topic)).toEqual(['topic33']);
    expect(result.files.incomplete).toBe(false);
    expect(result.files.items).toHaveLength(36);
    expect(api.listArtifactApps).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

test('the pilot repository includes only owned, public V2 releases with a canonical link', async () => {
  api.getConversations.mockResolvedValue({ conversations: [] });
  api.getAgents.mockResolvedValue({ agents: [] });
  api.listArtifactApps.mockResolvedValue({ apps: [] });
  const release = { id:'art_demo', slug:'demo', url:'https://demo.app.catsco.fun:18443', owner_id:1598,
    visibility:'public', live_release_id:'live' };
  api.listArtifactV2Apps.mockResolvedValue({ apps: [release, { ...release, owner_id:1600, id:'other' },
    { ...release, id:'private', visibility:'private' }, { ...release, id:'missing', live_release_id:null },
    { ...release, id:'outside', url:'https://outside.test/' }] });
  function Vault() {
    const { apps } = usePersonalHomeContent(1598);
    return <output>{JSON.stringify(apps.items)}</output>;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Vault/>));
    expect(JSON.parse(host.textContent)).toEqual([expect.objectContaining({ id:'release:art_demo', source:'公开造物' })]);
  } finally { await act(async () => root.unmount()); }
});

test('Tide reads only owned uploads, retains artwork and finishes the creations tab independently of files', async () => {
  vi.clearAllMocks();
  api.getConversations.mockImplementation(() => new Promise(() => {}));
  api.getAgents.mockResolvedValue({ agents: [
    { uid: 20, relation: 'owner' }, { uid: 30, relation: 'friend' },
    { uid: 40, is_owner: false, relation: 'owner' }, { uid: 50, owner_id: 87, relation: 'owner' },
  ] });
  api.listArtifactApps.mockResolvedValue({ apps: [
    { id: 'one', creator_uid: 80, icon_url: '/poster.jpg' },
    { id: 'two', creator_uid: 80, icon_url: 'javascript:alert(1)' },
  ] });
  api.listArtifactV2Apps.mockResolvedValue({ apps: [{ id:'art_1', owner_id:80, live_release_id:'live',
    slug:'demo', visibility:'public', url:'https://demo.app.catsco.fun', thumbnail_url:'/live.jpg' }] });
  api.getCloudArtifacts.mockResolvedValue({ artifacts: [{ id:'old', uploader_uid:80,
    kind:'html', url:'https://apps.example/old/', cover_url:'/old.jpg' }] });
  let result;
  function Vault() { result = usePersonalHomeContent(80, true); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Vault/>));
    expect(api.getAgents).toHaveBeenCalledWith(expect.objectContaining({ relation: 'owner' }));
    expect(api.getCloudArtifacts).toHaveBeenCalledExactlyOnceWith('20', 'active', expect.anything());
    expect(api.listArtifactApps).toHaveBeenCalledOnce();
    expect(result.files.loading).toBe(true);
    expect(result.apps).toMatchObject({ loading:false, incomplete:false });
    const images = Object.fromEntries(result.apps.items.map(item => [item.id, item.thumbnail]));
    expect(images['app:one']).toMatch(/\/poster.jpg$/);
    expect(images['app:two']).toBe('');
    expect(images['release:art_1']).toMatch(/\/live.jpg$/);
    expect(images['upload:old']).toMatch(/\/old.jpg$/);
  } finally { await act(async () => root.unmount()); }
});

test('Tide bounds a stalled robot, shows successful results and can retry without reloading files', async () => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  api.getConversations.mockResolvedValue({ conversations: [] });
  api.getAgents.mockResolvedValue({ agents: [{ uid: 75, relation: 'owner' }] });
  api.listArtifactApps.mockResolvedValue({ apps: [{ id: 'available', creator_uid: 82 }] });
  api.listArtifactV2Apps.mockResolvedValue({ apps: [] });
  api.getCloudArtifacts.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue({ artifacts: [] });
  let result;
  function Vault() { result = usePersonalHomeContent(82, true); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Vault/>));
    expect(result.files.loading).toBe(false);
    expect(result.apps.items[0].id).toBe('app:available');
    await act(async () => vi.advanceTimersByTimeAsync(12001));
    expect(result.apps).toMatchObject({ loading: false, incomplete: true });
    expect(api.getCloudArtifacts.mock.calls[0][2].signal.aborted).toBe(true);
    expect(result.apps.items[0].id).toBe('app:available');
    await act(async () => result.retry());
    expect(result.apps).toMatchObject({ loading:false, incomplete:false });
    expect(api.getConversations).toHaveBeenCalledOnce();
    expect(api.getCloudArtifacts).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});
