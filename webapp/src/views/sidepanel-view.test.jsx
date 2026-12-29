import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../widgets/create-group', () => ({
  default: function MockCreateGroup({
    mode = 'create',
    initialName = '',
    lockedMemberIds = [],
    onCreate,
    onCreated,
  }) {
    const [error, setError] = React.useState('');
    return (
      <div
        data-testid="create-group-modal"
        data-mode={mode}
        data-initial-name={initialName}
        data-locked-members={lockedMemberIds.join(',')}
      >
        创建群聊弹窗
        {onCreate && (
          <button
            type="button"
            onClick={async () => {
              try {
                const created = await onCreate(initialName, [...lockedMemberIds, 8]);
                onCreated?.(created);
              } catch (createError) {
                setError(createError?.message || '创建失败');
              }
            }}
          >
            测试升级
          </button>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
    );
  },
}));

vi.mock('../widgets/add-friend', () => ({
  default: function MockAddFriend({ onClose, initialFocus }) {
    return (
      <div data-testid="add-friend-modal" data-initial-focus={initialFocus}>
        <button type="button" onClick={onClose}>关闭添加好友</button>
      </div>
    );
  },
}));

vi.mock('../widgets/friend-request', () => ({
  default: function MockFriendRequest() {
    return null;
  },
}));

vi.mock('../widgets/agent-store-modal', () => ({
  default: function MockAgentStoreModal({
    initialAgentId,
    initialCloudWorker,
    onClose,
    onOpenSkillHub,
  }) {
    return (
      <div
        data-testid="agent-store-modal"
        data-initial-agent-id={initialAgentId ?? ''}
        data-cloud-worker-uid={initialCloudWorker?.workerUid || ''}
        data-cloud-manager={Boolean(initialCloudWorker)}
        data-cloud-tenant-name={initialCloudWorker?.tenantName || ''}
      >
        <button type="button" onClick={() => onOpenSkillHub?.(initialAgentId)}>管理能力</button>
        <button type="button" onClick={onClose}>关闭助手管理</button>
      </div>
    );
  },
}));

vi.mock('../widgets/mobile-channel-bind-modal', () => ({
  default: function MockMobileChannelBindModal({ agentName, groupId, topicId, groupName, onClose }) {
    return (
      <div data-testid="mobile-channel-modal">
        <strong>移动端使用</strong>
        <span>{agentName}</span>
        <span>{groupName}</span>
        <span data-testid="mobile-channel-group-id">{groupId || ''}</span>
        <span data-testid="mobile-channel-topic-id">{topicId || ''}</span>
        <button type="button" onClick={onClose}>关闭移动端</button>
      </div>
    );
  },
}));

vi.mock('../api', () => ({
  getAuthRevision: () => 1,
  api: {
    getMessages: vi.fn(),
    getConversations: vi.fn(),
    forkConversation: vi.fn(),
    getConversationFork: vi.fn(),
    getFriends: vi.fn(),
    getGroups: vi.fn(),
    getPendingRequests: vi.fn(),
    getAgents: vi.fn(),
    getProjects: vi.fn(),
    createProject: vi.fn(),
    renameProject: vi.fn(),
    deleteProject: vi.fn(),
    assignProjectTopic: vi.fn(),
    removeProjectTopic: vi.fn(),
    openAgent: vi.fn(),
    acceptAgentFriend: vi.fn(),
    rejectAgentFriend: vi.fn(),
    acceptFriend: vi.fn(),
    rejectFriend: vi.fn(),
    removeFriend: vi.fn(),
    blockUser: vi.fn(),
    createGroup: vi.fn(),
    disbandGroup: vi.fn(),
    updateGroup: vi.fn(),
    updateConversationTitle: vi.fn(),
    setConversationNotificationsMuted: vi.fn(),
  },
  onWSMessage: vi.fn(() => vi.fn()),
  updateTopicSeq: vi.fn(),
}));

import ChatListView, { shouldAutoCollapseSidebarSection } from './sidepanel-view';
import { api, onWSMessage } from '../api';

const user = {
  uid: 7,
  username: 'bruce',
  display_name: '布鲁斯',
};

describe('ChatListView sidebar sections', () => {
  let container;
  let root;
  let onSelectTopic;
  let onStartAgentTask;
  let onOpenSearch;
  let wsHandler;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    // Most cases exercise a returning user's sidebar. Cold-start tests remove this baseline.
    localStorage.setItem('cc_task_status_dismissed_v1:7', JSON.stringify({ historyInitialized: true }));
    api.getConversations.mockResolvedValue({ conversations: [] });
    api.getConversationFork.mockRejectedValue(Object.assign(new Error('session_fork_not_found'), { status: 404 }));
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getGroups.mockResolvedValue({ groups: [] });
    api.getPendingRequests.mockResolvedValue({ requests: [] });
    api.updateConversationTitle.mockResolvedValue({ ok: true });
    api.getAgents.mockResolvedValue({
      agents: [
        {
          id: 42,
          uid: 42,
          username: 'dev-agent',
          display_name: 'Dev Agent',
          avatar_url: '/uploads/dev.png',
          topic_id: 'p2p_7_42',
          is_online: true,
          relation: 'owner',
          is_owner: true,
        },
      ],
    });
    api.getProjects.mockResolvedValue({ projects: [] });
    api.createProject.mockResolvedValue({ project: { id: 1, name: 'New Project', task_count: 0 } });
    api.renameProject.mockResolvedValue({ ok: true });
    api.deleteProject.mockResolvedValue({ ok: true });
    api.assignProjectTopic.mockResolvedValue({ ok: true });
    api.removeProjectTopic.mockResolvedValue({ ok: true });
    api.openAgent.mockResolvedValue({
      agent: {
        uid: 42,
        display_name: 'Dev Agent',
        avatar_url: '/uploads/dev.png',
        topic_id: 'p2p_7_42',
      },
      topic: 'p2p_7_42',
    });
    api.acceptAgentFriend.mockResolvedValue({ ok: true });
    api.rejectAgentFriend.mockResolvedValue({ ok: true });
    api.removeFriend.mockResolvedValue({ ok: true });
    api.blockUser.mockResolvedValue({ ok: true });
    api.createGroup.mockResolvedValue({
      group_id: 77,
      topic: 'grp_77',
      name: 'New Agent Task',
      kind: 'agent_task',
      is_agent_task: true,
      group: { id: 77, name: 'New Agent Task', kind: 'agent_task', is_agent_task: true },
    });
    api.updateGroup.mockResolvedValue({ ok: true });
    api.setConversationNotificationsMuted.mockResolvedValue({ notifications_muted: false });
    wsHandler = null;
    onWSMessage.mockImplementation((handler) => {
      wsHandler = handler;
      return vi.fn();
    });
    onSelectTopic = vi.fn();
    onStartAgentTask = vi.fn();
    onOpenSearch = vi.fn();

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
    vi.useRealTimers();
  });

  async function mount(props = {}) {
    await act(async () => {
      root.render(
        <ChatListView
          activeTopic={null}
          onSelectTopic={onSelectTopic}
          onStartAgentTask={onStartAgentTask}
          onOpenSearch={onOpenSearch}
          user={user}
          onlineUsers={{}}
          {...props}
        />
      );
      await Promise.resolve();
    });
  }

  async function remount(props = {}) {
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mount(props);
  }

  function clickSection(label) {
    const section = Array.from(container.querySelectorAll('.v3-chat-section span'))
      .find((node) => node.textContent.includes(label));
    expect(section).toBeTruthy();
    Simulate.click(section);
  }

  it('shows task loading until the initial request settles and keeps existing rows on refresh', async () => {
    let finish;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    expect(container.querySelector('[data-loading-kind="tasks"]')).not.toBeNull();
    expect(container.querySelector('.cc-conversation-loading [data-loading-kind="tasks"]')).not.toBeNull();
    expect(container.textContent).not.toContain('选择一个 Agent 开始新任务');
    await act(async () => { finish({ conversations: [] }); });
    expect(container.querySelector('[data-loading-kind="tasks"]')).toBeNull();
    expect(container.textContent).toContain('选择一个 Agent 开始新任务');
    let refresh;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { refresh = resolve; }));
    await act(async () => { window.dispatchEvent(new Event('cc:data-changed')); });
    expect(container.querySelector('[data-loading-kind="tasks"]')).toBeNull();
    await act(async () => { refresh({ conversations: [] }); });
  });

  it('ends initial task loading with retry when conversations fail', async () => {
    let fail;
    api.getConversations.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await mount();
    expect(container.querySelector('[data-loading-kind="tasks"]')).not.toBeNull();
    await act(async () => { fail(new Error('offline')); });
    expect(container.querySelector('[data-loading-kind="tasks"]')).toBeNull();
    expect(container.textContent).toContain('历史任务加载失败');
    expect(container.textContent).not.toContain('选择一个 Agent 开始新任务');
    await act(async () => { container.querySelector('.cc-conversation-load-error button').click(); });
    expect(container.querySelector('.cc-conversation-load-error')).toBeNull();
    expect(container.textContent).toContain('选择一个 Agent 开始新任务');
  });

  it('shows conversations without waiting for unrelated sidebar data', async () => {
    let finishAgents;
    api.getAgents.mockImplementationOnce(() => new Promise(resolve => { finishAgents = resolve; }));
    await mount();
    expect(container.querySelector('[data-loading-kind="tasks"]')).toBeNull();
    expect(container.textContent).toContain('选择一个 Agent 开始新任务');
    await act(async () => { finishAgents({ agents: [] }); });
  });

  it('keeps only tasks, contacts, and projects as top-level sections', async () => {
    await mount();

    const sectionLabels = Array.from(container.querySelectorAll('.cc-top-level-section > .cc-section-toggle'))
      .map((button) => button.textContent.trim());
    expect(sectionLabels).toEqual(['历史任务', '联系人', '项目']);
    expect(sectionLabels).not.toContain('协作');
    expect(sectionLabels).not.toContain('好友');
    expect(sectionLabels).not.toContain('群聊');
    expect(sectionLabels).not.toContain('Agent 助手');
    Array.from(container.querySelectorAll('.cc-top-level-section')).forEach((section) => {
      expect(section.classList.contains('cc-sidebar-section-row')).toBe(true);
      expect(section.dataset.expanded).toBe(
        section.querySelector('.cc-section-toggle').getAttribute('aria-expanded'),
      );
    });

    const [tasksToggle, contactsToggle] = container.querySelectorAll('.cc-top-level-section > .cc-section-toggle');
    expect(tasksToggle.querySelector('.lucide-message-square')).toBeNull();
    expect(contactsToggle.querySelector('.lucide-user-round')).toBeNull();
  });

  it('does not leave pointer-clicked section toggles focused', async () => {
    await mount();

    const tasksToggle = container.querySelector('.cc-conversation-section > .cc-section-toggle');
    const mouseDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse',
    });
    tasksToggle.dispatchEvent(mouseDown);

    expect(mouseDown.defaultPrevented).toBe(true);
  });

  it('keeps the sidebar mountable when browser storage is blocked', async () => {
    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage access is blocked', 'SecurityError');
      },
    });

    try {
      await mount();
      expect(container.querySelector('.cc-top-level-section')).toBeTruthy();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', originalStorageDescriptor);
    }
  });

  it('recognizes real sticky lanes and the reachable scroll end as auto-collapse boundaries', () => {
    expect(shouldAutoCollapseSidebarSection({
      scrollTop: 260,
      scrollHeight: 1130,
      clientHeight: 691,
      scrollViewportTop: 160,
      nextSectionTop: 199.5,
      nextSectionStickyTop: 39,
    })).toBe(true);

    expect(shouldAutoCollapseSidebarSection({
      scrollTop: 439,
      scrollHeight: 1130,
      clientHeight: 691,
      scrollViewportTop: 160,
      nextSectionTop: 264.7,
      nextSectionStickyTop: 39,
    })).toBe(true);

    expect(shouldAutoCollapseSidebarSection({
      scrollTop: 300,
      scrollHeight: 1130,
      clientHeight: 691,
      scrollViewportTop: 160,
      nextSectionTop: 264.7,
      nextSectionStickyTop: 39,
    })).toBe(false);
  });

  it('adds extra section spacing only after expanded section content', async () => {
    await mount();

    const contactsSection = container.querySelector('.cc-contacts-section');
    const projectsSection = container.querySelector('.cc-project-section');
    const tasksSection = container.querySelector('.cc-conversation-section');

    expect(projectsSection.classList.contains('cc-section-after-expanded-content')).toBe(true);
    expect(tasksSection.classList.contains('cc-section-after-expanded-content')).toBe(true);

    await act(async () => {
      Simulate.click(contactsSection.querySelector('.cc-section-toggle'));
    });
    expect(projectsSection.classList.contains('cc-section-after-expanded-content')).toBe(false);
    expect(tasksSection.classList.contains('cc-section-after-expanded-content')).toBe(true);

    await act(async () => {
      Simulate.click(projectsSection.querySelector('.cc-section-toggle'));
    });
    expect(tasksSection.classList.contains('cc-section-after-expanded-content')).toBe(false);
  });

  it('places a compact friend-request count immediately before contact actions', async () => {
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getPendingRequests.mockResolvedValue({
      requests: [{ id: 91, from_user_id: 8, display_name: 'Alice' }],
    });

    await mount();

    const section = container.querySelector('.cc-contacts-section');
    const toggle = section.querySelector('.cc-section-toggle');
    const badge = section.querySelector('.cc-section-request-badge');
    const moreButton = section.querySelector('.cc-contact-section-menu-trigger');

    expect(badge).toBeTruthy();
    expect(badge.textContent).toBe('1');
    expect(badge.parentElement).toBe(section);
    expect(toggle.contains(badge)).toBe(false);
    expect(badge.nextElementSibling).toBe(moreButton);
  });

  it('refreshes incoming friend requests immediately after a friend websocket event', async () => {
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getPendingRequests.mockResolvedValue({ requests: [] });

    await mount();
    expect(container.querySelector('.cc-section-request-badge')).toBeFalsy();

    api.getPendingRequests.mockResolvedValue({
      requests: [{ id: 92, from_user_id: 9, display_name: 'Realtime Friend' }],
    });
    await act(async () => {
      wsHandler({
        friend: {
          action: 'request',
          from: 9,
          to: 7,
          msg: 'Hello',
        },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-section-request-badge')?.textContent).toBe('1');
    expect(api.getFriends).toHaveBeenCalledTimes(2);
    expect(api.getPendingRequests).toHaveBeenCalledTimes(2);
    expect(api.getAgents).toHaveBeenCalledTimes(2);
  });

  it('runs one trailing friend sync when websocket events arrive during an active refresh', async () => {
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getPendingRequests.mockResolvedValue({ requests: [] });
    await mount();

    let resolveFirstFriends;
    api.getFriends.mockClear();
    api.getPendingRequests.mockClear();
    api.getAgents.mockClear();
    api.getFriends
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFirstFriends = resolve;
      }))
      .mockResolvedValue({ friends: [] });
    api.getPendingRequests
      .mockResolvedValueOnce({
        requests: [{ id: 94, from_user_id: 11, display_name: 'First Friend' }],
      })
      .mockResolvedValue({
        requests: [
          { id: 94, from_user_id: 11, display_name: 'First Friend' },
          { id: 95, from_user_id: 12, display_name: 'Second Friend' },
        ],
      });
    api.getAgents.mockResolvedValue({ agents: [] });

    await act(async () => {
      wsHandler({ friend: { action: 'request', from: 11, to: 7 } });
      wsHandler({ friend: { action: 'request', from: 12, to: 7 } });
      resolveFirstFriends({ friends: [] });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getFriends).toHaveBeenCalledTimes(2);
    expect(api.getPendingRequests).toHaveBeenCalledTimes(2);
    expect(api.getAgents).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.cc-section-request-badge')?.textContent).toBe('2');
  });

  it('recovers missed owned-Agent requests when the websocket reconnects', async () => {
    api.getPendingRequests.mockResolvedValue({ requests: [] });
    await mount();

    api.getPendingRequests.mockClear();
    api.getPendingRequests.mockImplementation((agentUID) => Promise.resolve({
      requests: agentUID === 42
        ? [{ id: 93, from_user_id: 10, display_name: 'Agent Friend' }]
        : [],
    }));

    await act(async () => {
      wsHandler({ _type: 'ws_open' });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getPendingRequests).toHaveBeenCalledWith();
    expect(api.getPendingRequests).toHaveBeenCalledWith(42);
    expect(container.querySelector('.cc-section-request-badge')?.textContent).toBe('1');
  });

  it('keeps all group work in tasks and people in contacts', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Review Agent Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-07-18T10:00:00Z',
        },
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Alice',
          is_group: false,
          is_bot: false,
          preview: '这段好友消息摘要不应显示',
          last_time: '2026-07-18T09:00:00Z',
        },
        {
          id: 'grp_9',
          group_id: 9,
          name: 'Design Team',
          is_group: true,
          last_time: '2026-07-18T08:00:00Z',
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    api.getGroups.mockResolvedValue({
      groups: [{ id: 9, name: 'Design Team', owner_id: 7 }],
    });

    await mount();

    const soloTask = container.querySelector('[data-task-kind="solo"]');
    expect(soloTask).toBeTruthy();
    expect(soloTask.textContent).toContain('Review Agent Task');
    expect(soloTask.querySelector('svg.lucide-zap')).toBeTruthy();
    expect(soloTask.querySelector('.cc-item-kind')).toBeFalsy();
    expect(soloTask.textContent).not.toContain('单人');

    const collaborationTask = container.querySelector('[data-task-kind="collaboration"]');
    expect(collaborationTask).toBeTruthy();
    expect(collaborationTask.textContent).toContain('Design Team');
    expect(collaborationTask.textContent).toContain('协作');
    expect(collaborationTask.querySelector('svg.lucide-zap')).toBeTruthy();

    expect(container.querySelector('[data-conversation-kind="direct"]')).toBeFalsy();
    expect(container.querySelector('[data-conversation-kind="group"]')).toBeFalsy();
    const friendContact = container.querySelector('[data-contact-kind="friend"]');
    expect(friendContact?.querySelector('svg.lucide-user-round')).toBeTruthy();
    expect(friendContact?.querySelector('.cc-item-kind')).toBeFalsy();
    expect(friendContact?.textContent).not.toContain('这段好友消息摘要不应显示');
    expect(friendContact?.textContent).not.toContain('@alice');
    expect(friendContact?.querySelector('.v3-chat-item-identity')).toBeNull();
    expect(container.querySelector('[data-contact-kind="group"]')).toBeFalsy();
    const agentContact = container.querySelector('[data-contact-kind="agent"]');
    expect(agentContact?.querySelector('svg.cc-agent-contact-icon')).toBeTruthy();
    expect(agentContact?.querySelector('.cc-item-kind')).toBeFalsy();
    expect(agentContact?.textContent).not.toContain('@dev-agent');
    expect(agentContact?.querySelector('.v3-chat-item-identity')).toBeNull();
  });

  it('uses the shared relative time rules across task and contact rows', async () => {
    const now = new Date(2026, 6, 21, 18, 30);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now.getTime());
    const localTimestamp = (day, hour = 12, minute = 0) => (
      new Date(2026, 6, day, hour, minute).toISOString()
    );
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Today Task',
          is_group: false,
          is_bot: true,
          last_time: localTimestamp(21, 9, 5),
        },
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Yesterday Friend',
          is_group: false,
          is_bot: false,
          last_time: localTimestamp(20),
        },
        {
          id: 'grp_9',
          group_id: 9,
          name: 'Two Days Group',
          is_group: true,
          member_count: 3,
          last_time: localTimestamp(19),
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'One Week Task',
          is_group: false,
          is_bot: true,
          last_time: localTimestamp(14),
        },
        {
          id: 'p2p_7_44',
          friend_id: 44,
          name: 'Older Task',
          is_group: false,
          is_bot: true,
          last_time: localTimestamp(13),
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'yesterday-friend', display_name: 'Yesterday Friend' }],
    });

    try {
      await mount();

      const rowFor = (name) => Array.from(container.querySelectorAll('.v3-chat-item'))
        .find((row) => row.textContent.includes(name));
      const timeFor = (name) => rowFor(name)?.querySelector('.cc-chat-row-time')?.textContent;

      expect(timeFor('Today Task')).toBe('09:05');
      expect(timeFor('Yesterday Friend')).toBe('昨天');
      expect(timeFor('Two Days Group')).toBe('两天前');
      expect(timeFor('One Week Task')).toBe('一周前');
      expect(timeFor('Older Task')).toBe('7月13日');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('shows only unassigned solo and collaboration tasks in the loose task list', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Loose Solo Task',
          is_group: false,
          is_bot: true,
          project_id: '0',
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Filed Solo Task',
          is_group: false,
          is_bot: true,
          project_id: '12',
          project_name: 'Website',
        },
        {
          id: 'grp_20',
          group_id: 20,
          name: 'Loose Collaboration Task',
          is_group: true,
          project_id: '0',
        },
        {
          id: 'grp_21',
          group_id: 21,
          name: 'Filed Collaboration Task',
          is_group: true,
          project_id: '12',
          project_name: 'Website',
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        { id: 20, name: 'Loose Collaboration Task', owner_id: 7 },
        { id: 21, name: 'Filed Collaboration Task', owner_id: 7 },
      ],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 2 }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const looseTasks = Array.from(container.querySelectorAll('.cc-conversation-item[data-task-kind]'));
    expect(looseTasks.map((row) => row.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('Loose Solo Task'),
      expect.stringContaining('Loose Collaboration Task'),
    ]));
    expect(looseTasks.some((row) => row.textContent.includes('Filed Solo Task'))).toBe(false);
    expect(looseTasks.some((row) => row.textContent.includes('Filed Collaboration Task'))).toBe(false);
    expect(looseTasks.map((row) => row.dataset.taskKind).sort()).toEqual(['collaboration', 'solo']);
    const projectRow = container.querySelector('.cc-project-row');
    expect(projectRow.classList.contains('cc-sidebar-item-row')).toBe(true);
    expect(projectRow.dataset.sidebarLevel).toBe('1');
    expect(projectRow.querySelector('.cc-sidebar-row-trailing')).toBeTruthy();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Website"]'));
    });

    const projectTasks = Array.from(container.querySelectorAll('.cc-project-task-item'));
    expect(projectTasks).toHaveLength(2);
    expect(projectTasks.map((row) => row.textContent).join('|')).toContain('Filed Solo Task');
    expect(projectTasks.map((row) => row.textContent).join('|')).toContain('Filed Collaboration Task');
    expect(projectTasks.map((row) => row.dataset.taskKind).sort()).toEqual(['collaboration', 'solo']);
    projectTasks.forEach((row) => {
      expect(row.classList.contains('cc-sidebar-item-row')).toBe(true);
      expect(row.dataset.sidebarLevel).toBe('2');
    });
  });

  it('keeps multiple project folders expanded independently', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Alpha Task',
          is_group: false,
          is_bot: true,
          project_id: 12,
          project_name: 'Alpha',
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Beta Task',
          is_group: false,
          is_bot: true,
          project_id: 13,
          project_name: 'Beta',
        },
      ],
    });
    api.getProjects.mockResolvedValue({
      projects: [
        { id: 12, name: 'Alpha', task_count: 1 },
        { id: 13, name: 'Beta', task_count: 1 },
      ],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Alpha"]'));
      Simulate.click(container.querySelector('[aria-label="打开项目 Beta"]'));
    });

    expect(container.querySelector('[aria-label="收起项目 Alpha"]').getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[aria-label="收起项目 Beta"]').getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Alpha Task');
    expect(container.textContent).toContain('Beta Task');

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="收起项目 Alpha"]'));
    });

    expect(container.querySelector('[aria-label="打开项目 Alpha"]').getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[aria-label="收起项目 Beta"]').getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).not.toContain('Alpha Task');
    expect(container.textContent).toContain('Beta Task');
  });

  it('allows a joined collaboration group to be assigned to a personal project', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'grp_77',
        group_id: 77,
        name: 'Member Collaboration',
        is_group: true,
        is_agent_task: true,
        has_bot: true,
        member_count: 3,
      }],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 77,
        name: 'Member Collaboration',
        owner_id: 99,
        kind: 'agent_task',
        is_agent_task: true,
        has_bot: true,
        member_count: 3,
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 0 }],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Member Collaboration 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="加入项目 Member Collaboration"]'));
    });
    const dialog = document.body.querySelector('[role="dialog"][aria-label="选择项目"]');
    expect(dialog).toBeTruthy();

    await act(async () => {
      Simulate.click(Array.from(dialog.querySelectorAll('.cc-new-task-agent'))
        .find((button) => button.textContent.includes('Website')));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'grp_77');
  });

  it('shows a friend without conversation history in contacts and opens a synthetic direct topic', async () => {
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const contact = container.querySelector('[data-contact-kind="friend"]');
    expect(contact).toBeTruthy();
    expect(contact.textContent).toContain('Alice');
    expect(container.querySelector('[data-conversation-kind="direct"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(contact);
    });

    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'p2p_7_8',
      name: 'Alice',
      friendId: 8,
      isGroup: false,
    }));
  });

  it('does not refetch or reorder conversations for streamed fragments', async () => {
    await mount();
    const fetches = api.getConversations.mock.calls.length;
    await act(async () => {
      for (let i = 0; i < 5; i += 1) {
        wsHandler({ data: { topic: 'p2p_7_99', from: 'usr99', type: 'stream_delta', content: `片段${i}`, metadata: { stream_id: 's1' } } });
      }
      wsHandler({ data: { topic: 'p2p_7_99', from: 'usr99', type: 'text', content: '片段', metadata: { stream_id: 's1', stream_event: 'delta' } } });
      wsHandler({ data: { topic: 'p2p_7_99', from: 'usr99', type: 'stream_cancel', content: '', metadata: { stream_id: 's1' } } });
    });
    await act(async () => { await Promise.resolve(); });
    expect(api.getConversations.mock.calls.length).toBe(fetches);
    await act(async () => {
      wsHandler({ data: { topic: 'p2p_7_99', from: 'usr99', type: 'text', content: '完整回复', seq: 12, metadata: { stream_id: 's1' } } });
    });
    expect(api.getConversations.mock.calls.length).toBeGreaterThan(fetches);
  });

  it.each(['typing', 'stream'])('shows live agent %s until the reply arrives without a task receipt', async kind => {
    const topic = 'grp_147';
    api.getConversations.mockResolvedValue({ conversations: [{
      id: topic, name: 'PPT', is_group: true, is_agent_task: true, agent_ids: [42],
    }] });
    await mount({ activeTopic: topic });
    const working = () => container.querySelector('[aria-label="任务进行中"]');
    await act(async () => wsHandler({ info: { topic, what: 'kp', from: 'usr88' } }));
    expect(working()).toBeNull();
    await act(async () => wsHandler(kind === 'typing'
      ? { info: { topic, what: 'kp', from: 'usr42' } }
      : { data: { topic, from: 'usr42', type: 'stream_delta', content: '正', metadata: { stream_id: 'reply' } } }));
    expect(working()).toBeTruthy();
    await act(async () => wsHandler({ data: { topic, from: 'usr42', seq: 20, type: 'text', content: '好了', metadata: { stream_id: 'reply' } } }));
    expect(working()).toBeNull();
    expect(container.querySelector('[aria-label="任务已完成"]')).toBeNull();
  });

  it('retires transient reply activity on cancellation or silence without marking a task complete', async () => {
    vi.useFakeTimers();
    const topic = 'p2p_7_42';
    api.getConversations.mockResolvedValue({ conversations: [{ id: topic, friend_id: 42, is_bot: true, name: 'PPT' }] });
    await mount();
    const delta = { topic, from: 'usr42', type: 'stream_delta', content: '好', metadata: { stream_id: 's1' } };
    await act(async () => {
      wsHandler({ data: delta });
      wsHandler({ data: { ...delta, type: 'stream_cancel' } });
    });
    expect(container.querySelector('[aria-label="任务进行中"]')).toBeNull();
    await act(async () => wsHandler({ info: { topic, what: 'kp', from: 'usr42' } }));
    expect(container.querySelector('[aria-label="任务进行中"]')).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(31_000));
    expect(container.querySelector('[aria-label="任务进行中"]')).toBeNull();
    expect(container.querySelector('[aria-label="任务已完成"]')).toBeNull();
  });

  it('shows unread friend dots while contacts are collapsed and clears them after opening the friend', async () => {
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice', topic_id: 'p2p_7_8' }],
    });
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_8',
        friend_id: 8,
        name: 'Alice',
        is_group: false,
        is_bot: false,
        last_time: '2026-07-20T07:30:00Z',
      }],
    });
    await mount();

    const contactsToggle = container.querySelector('.cc-contacts-section .cc-section-toggle');
    await act(async () => {
      Simulate.click(contactsToggle);
    });
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      wsHandler({ data: { topic: 'p2p_7_42', from: 'usr42', content: 'Agent reply', seq: 11 } });
    });
    expect(container.querySelector('.cc-section-unread-dot')).toBeFalsy();

    await act(async () => {
      wsHandler({ data: { topic: 'p2p_7_8', from: 'usr8', content: 'New message', seq: 12 } });
    });
    const sectionUnreadDot = container.querySelector('.cc-contacts-section .cc-section-unread-dot');
    const sectionChevron = container.querySelector('.cc-contacts-section .cc-section-toggle .lucide-chevron-right');
    expect(sectionUnreadDot).toBeTruthy();
    expect(sectionChevron.compareDocumentPosition(sectionUnreadDot) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(container.querySelector('[data-contact-kind="friend"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(contactsToggle);
    });
    expect(container.querySelector('.cc-contacts-section .cc-section-unread-dot')).toBeTruthy();
    const friend = container.querySelector('[data-contact-kind="friend"]');
    expect(friend.dataset.unread).toBe('true');
    expect(friend.querySelector('.cc-friend-unread-dot')).toBeTruthy();
    expect(friend.querySelector('.cc-chat-row-time')).toBeFalsy();

    await act(async () => {
      Simulate.click(friend);
    });
    expect(friend.dataset.unread).toBeUndefined();
    expect(friend.querySelector('.cc-friend-unread-dot')).toBeFalsy();
    expect(friend.querySelector('.cc-chat-row-time')).toBeTruthy();
    expect(container.querySelector('.cc-section-unread-dot')).toBeFalsy();
    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'p2p_7_8' }));
  });

  it('migrates legacy AI and collaboration collapsed keys to the unified sections', async () => {
    localStorage.setItem('cc_sidebar_collapsed_v1:7', JSON.stringify({
      ai: true,
      collaboration: true,
      projects: false,
    }));
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Legacy Agent Task',
        is_group: false,
        is_bot: true,
      }],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });

    await mount();

    const sectionToggles = Array.from(container.querySelectorAll('.cc-top-level-section > .cc-section-toggle'));
    const conversationsToggle = sectionToggles.find((button) => button.textContent.includes('任务'));
    const contactsToggle = sectionToggles.find((button) => button.textContent.includes('联系人'));
    const projectsToggle = sectionToggles.find((button) => button.textContent.includes('项目'));
    expect(conversationsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).not.toContain('Legacy Agent Task');
    expect(container.textContent).not.toContain('Alice');
  });

  it('starts an unsent Agent task draft from the assistant roster', async () => {
    await mount();

    expect(container.textContent).toContain('联系人');
    expect(container.textContent).toContain('Dev Agent');
    const agentItem = container.querySelector('[data-contact-kind="agent"]');
    expect(agentItem).toBeTruthy();
    expect(agentItem.querySelector('svg.cc-agent-contact-icon.online')).toBeTruthy();
    expect(agentItem.querySelector('.v3-status-dot')).toBeFalsy();
    expect(agentItem.querySelector('.cc-item-kind')).toBeFalsy();

    await act(async () => {
      Simulate.click(agentItem);
      await Promise.resolve();
    });

    expect(onStartAgentTask).toHaveBeenCalledWith(expect.objectContaining({
      uid: 42,
      display_name: 'Dev Agent',
    }));
    expect(api.openAgent).not.toHaveBeenCalled();
    expect(api.createGroup).not.toHaveBeenCalled();
    expect(onSelectTopic).not.toHaveBeenCalled();
  });

  it('starts a fresh draft even when the Agent already has an existing task', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: '前端迁移复盘',
          is_group: false,
          is_bot: true,
        },
      ],
    });

    await mount({ activeTopic: 'p2p_7_42' });

    const agentItem = container.querySelector('.cc-agent-roster-item');
    expect(agentItem).toBeTruthy();
    expect(agentItem.classList.contains('active')).toBe(false);
    expect(container.querySelector('.cc-history-item.active')).toBeTruthy();

    await act(async () => {
      Simulate.click(agentItem);
      await Promise.resolve();
    });

    expect(onStartAgentTask).toHaveBeenCalledWith(expect.objectContaining({ uid: 42 }));
    expect(api.openAgent).not.toHaveBeenCalled();
    expect(onSelectTopic).not.toHaveBeenCalled();
  });

  it('opens mobile binding from an assistant row without opening the conversation', async () => {
    await mount();

    const actionButton = container.querySelector('[aria-label="Dev Agent 任务操作"]');
    expect(actionButton).toBeTruthy();
    expect(container.querySelector('[aria-label="Dev Agent 移动端使用"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(actionButton);
    });

    const actionMenu = document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]');
    const mobileButton = Array.from(actionMenu.querySelectorAll('[role="menuitem"]'))
      .find((item) => item.textContent.includes('移动端使用'));
    expect(mobileButton).toBeTruthy();
    expect(actionMenu.textContent).not.toContain('移除助手');

    await act(async () => {
      Simulate.click(mobileButton);
      await Promise.resolve();
    });

    expect(api.openAgent).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="mobile-channel-modal"]')).toBeFalsy();
    expect(document.body.querySelector('[data-testid="mobile-channel-modal"]')?.textContent).toContain('移动端使用');
    expect(document.body.querySelector('[data-testid="mobile-channel-modal"]')?.textContent).toContain('Dev Agent');
  });

  it('opens the selected owned assistant directly in its management panel', async () => {
    await mount();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Dev Agent 任务操作"]'));
    });

    const actionMenu = document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]');
    const manageButton = Array.from(actionMenu.querySelectorAll('[role="menuitem"]'))
      .find((item) => item.textContent.includes('管理 Agent'));
    expect(manageButton).toBeTruthy();

    await act(async () => {
      Simulate.click(manageButton);
    });

    const modal = document.body.querySelector('[data-testid="agent-store-modal"]');
    expect(modal).toBeTruthy();
    expect(modal.dataset.initialAgentId).toBe('42');
    expect(onStartAgentTask).not.toHaveBeenCalled();
  });

  it('opens a requested cloud worker directly without opening assistant details', async () => {
    await mount();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('cc:open-cloud-worker-manager', {
        detail: { workerUid: 202, tenantName: 'tenant-worker-b' },
      }));
      await Promise.resolve();
    });

    const modal = document.body.querySelector('[data-testid="agent-store-modal"]');
    expect(modal).toBeTruthy();
    expect(modal.dataset.initialAgentId).toBe('');
    expect(modal.dataset.cloudWorkerUid).toBe('202');
    expect(modal.dataset.cloudTenantName).toBe('tenant-worker-b');
  });

  it('opens all cloud workers when requested from the account dialog', async () => {
    await mount();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('cc:open-cloud-worker-manager', { detail: { showAll: true } }));
    });
    const modal = document.body.querySelector('[data-testid="agent-store-modal"]');
    expect(modal.dataset.cloudManager).toBe('true');
    expect(modal.dataset.cloudWorkerUid).toBe('');
    expect(modal.dataset.cloudTenantName).toBe('');
  });

  it('forwards the managed assistant to SkillHub and closes assistant management', async () => {
    const onOpenSkillHub = vi.fn();
    await mount({ onOpenSkillHub });

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Dev Agent 任务操作"]'));
    });
    const actionMenu = document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]');
    await act(async () => {
      Simulate.click(Array.from(actionMenu.querySelectorAll('[role="menuitem"]'))
        .find((item) => item.textContent.includes('管理 Agent')));
    });
    await act(async () => {
      Simulate.click(Array.from(document.body.querySelectorAll('[data-testid="agent-store-modal"] button'))
        .find((button) => button.textContent.includes('管理能力')));
    });

    expect(onOpenSkillHub).toHaveBeenCalledWith(42, undefined);
    expect(document.body.querySelector('[data-testid="agent-store-modal"]')).toBeNull();
  });

  it('portals the assistant task menu, supports arrow keys, and restores focus on Escape', async () => {
    await mount();

    const trigger = container.querySelector('[aria-label="Dev Agent 任务操作"]');
    trigger.getBoundingClientRect = () => ({
      bottom: 784,
      height: 32,
      left: 280,
      right: 312,
      top: 752,
      width: 32,
      x: 280,
      y: 752,
      toJSON: () => ({}),
    });
    trigger.focus();

    await act(async () => Simulate.click(trigger));

    const menu = document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]');
    expect(menu).not.toBeNull();
    expect(menu.parentElement).toBe(document.body);
    expect(menu.style.position).toBe('fixed');
    expect(menu.dataset.placement).toBe('top');
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    expect(document.activeElement).toBe(items[0]);

    await act(async () => Simulate.keyDown(items[0], { key: 'ArrowDown' }));
    expect(document.activeElement).toBe(items[1]);
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 20)));
    expect(document.activeElement).toBe(items[1]);

    await act(async () => Simulate.keyDown(items[1], { key: 'Escape' }));
    expect(document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => Simulate.click(trigger));
    let reopenedMenu = document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]');
    await act(async () => Simulate.keyDown(reopenedMenu.querySelector('[role="menuitem"]'), { key: 'Tab' }));
    expect(document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => Simulate.click(trigger));
    reopenedMenu = document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]');
    await act(async () => Simulate.keyDown(
      reopenedMenu.querySelector('[role="menuitem"]'),
      { key: 'Tab', shiftKey: true },
    ));
    expect(document.body.querySelector('[role="menu"][aria-label="Dev Agent 任务操作"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('opens mobile binding from a group row without opening the group conversation', async () => {
    api.getGroups.mockResolvedValue({
      groups: [
        {
          id: 88,
          name: 'Virtual Team',
          topic_id: 'grp_88',
          owner_id: 7,
        },
      ],
    });

    await mount();

    const moreButton = container.querySelector('[aria-label="Virtual Team 更多操作"]');
    expect(moreButton).toBeTruthy();
    await act(async () => {
      Simulate.click(moreButton);
    });
    const mobileButton = document.querySelector('[aria-label="Virtual Team 手机扫码"]');
    expect(mobileButton).toBeTruthy();

    await act(async () => {
      Simulate.click(mobileButton);
      await Promise.resolve();
    });

    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="mobile-channel-modal"]')).toBeFalsy();
    expect(document.body.querySelector('[data-testid="mobile-channel-modal"]')?.textContent).toContain('移动端使用');
    expect(document.body.querySelector('[data-testid="mobile-channel-modal"]')?.textContent).toContain('Virtual Team');
    expect(document.body.querySelector('[data-testid="mobile-channel-group-id"]').textContent).toBe('88');
    expect(document.body.querySelector('[data-testid="mobile-channel-topic-id"]').textContent).toBe('grp_88');
  });

  it('uses task controls on a group row and keeps group actions in its task menu', async () => {
    api.getGroups.mockResolvedValue({
      groups: [{ id: 88, name: 'Virtual Team', topic_id: 'grp_88', owner_id: 7 }],
    });
    api.disbandGroup.mockResolvedValue({ ok: true });
    const onManageGroup = vi.fn();
    window.confirm = vi.fn(() => true);

    await mount({ onManageGroup });

    const row = Array.from(container.querySelectorAll('.v3-chat-item'))
      .find((node) => node.textContent.includes('Virtual Team'));
    expect(row.querySelectorAll('.cc-chat-row-actions button')).toHaveLength(2);
    expect(row.querySelector('[aria-label="置顶任务 Virtual Team"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="Virtual Team 更多操作"]'));
    });
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="修改任务名称 Virtual Team"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="加入项目 Virtual Team"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Virtual Team 手机扫码"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Virtual Team 协作管理"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="删除任务 Virtual Team"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="Virtual Team 协作管理"]'));
    });
    expect(onManageGroup).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'grp_88',
      groupId: 88,
      name: 'Virtual Team',
      isGroup: true,
    }));
    expect(onSelectTopic).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="Virtual Team 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="删除任务 Virtual Team"]'));
      await Promise.resolve();
    });
    expect(api.disbandGroup).toHaveBeenCalledWith(88);
  });

  it('omits conversation copying and provenance from the task menu', async () => {
    api.getConversations.mockResolvedValue({ conversations: [{
      id: 'grp_88', group_id: 88, name: 'Shared Cloud Task', is_group: true,
      is_agent_task: true, has_bot: true, member_count: 2, agent_ids: [42],
    }] });
    api.getAgents.mockResolvedValue({ agents: [{ uid: 42, relation: 'friend', is_online: true }] });
    api.getConversationFork.mockResolvedValue({ source_topic_id: 'grp_77', target_topic_id: 'grp_88', state: 'ready' });
    await mount();
    await act(async () => Simulate.click(document.querySelector('[aria-label="Shared Cloud Task 更多操作"]')));
    const menu = document.querySelector('[aria-label="Shared Cloud Task 任务操作"]');
    expect(menu).toBeTruthy();
    expect(menu.textContent).not.toContain('复制为新会话');
    expect(menu.textContent).not.toContain('复制自');
    expect(menu.querySelector('[aria-label="修改任务名称 Shared Cloud Task"]')).toBeTruthy();
    expect(menu.querySelector('[aria-label="加入项目 Shared Cloud Task"]')).toBeTruthy();
    expect(api.getConversationFork).not.toHaveBeenCalled();
  });

  it('does not offer sidebar copying for a multi-participant task', async () => {
    api.getConversations.mockResolvedValue({ conversations: [{
      id: 'grp_88', group_id: 88, name: 'Team Task', is_group: true,
      is_agent_task: true, has_bot: true, member_count: 3, agent_ids: [42],
    }] });
    await mount();
    await act(async () => Simulate.click(document.querySelector('[aria-label="Team Task 更多操作"]')));
    expect(document.querySelector('[aria-label="复制为新会话 Team Task"]')).toBeNull();
  });

  it('keeps the task being read in place on sidebar reopen and marks unsent content independently', async () => {
    const topic = 'p2p_7_42';
    api.getConversations.mockResolvedValue({ conversations: [{
      id: topic, friend_id: 42, name: 'Review Task', is_group: false, is_bot: true,
    }] });
    const unsentTopics = new Set([topic]);
    await mount({ unsentTopics });
    const list = container.querySelector('.v3-chat-list');
    const row = list.querySelector('[data-history-topic]');
    expect(row.querySelector('.cc-task-unsent').textContent).toBe('未发送');
    list.scrollTop = 215;
    row.getBoundingClientRect = () => ({ top: -15, bottom: 25 });
    await mount({ compact: true, unsentTopics });
    expect(container.querySelector('.v3-chat-list')).toBeNull();
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      if (this.dataset.historyTopic === topic) return { top: 240, bottom: 280 };
      return originalRect.call(this);
    });
    try {
      await mount({ unsentTopics: new Set() });
      expect(container.querySelector('.v3-chat-list').scrollTop).toBe(255);
      expect(container.querySelector('.cc-task-unsent')).toBeNull();
    } finally { rect.mockRestore(); }
  });

  it('keeps the end of history even when removing the toolbar temporarily clamps scrollTop', async () => {
    await mount();
    const list = container.querySelector('.v3-chat-list');
    Object.defineProperties(list, { clientHeight: { value: 608 }, scrollHeight: { value: 2954 } });
    list.scrollTop = 2489;
    await act(async () => list.dispatchEvent(new Event('scroll')));
    list.scrollTop = 2346;
    await mount({ compact: true });
    await mount();
    expect(container.querySelector('.v3-chat-list').scrollTop).toBe(2489);
  });

  it('reuses unchanged group data on task switches while keeping compact history ordered by recency', async () => {
    const groupName = vi.fn(() => 'Earlier task');
    api.getGroups.mockResolvedValue({ groups: [{
      id: 77, get name() { return groupName(); }, is_agent_task: true, created_at: '2026-06-01T08:00:00Z',
    }] });
    api.getConversations.mockResolvedValue({ conversations: [{
      id: 'p2p_7_42', friend_id: 42, name: 'Later task', is_bot: true, last_time: '2026-06-02T08:00:00Z',
    }] });
    await mount();
    expect(groupName).toHaveBeenCalled();
    groupName.mockClear();
    await act(async () => Simulate.click(container.querySelector('[aria-label="置顶任务 Earlier task"]')));
    await mount({ activeTopic: 'grp_77' });
    const first = container.querySelector('.v3-chat-list > .cc-history-item');
    expect(first.getAttribute('data-history-topic')).toBe('grp_77');
    expect(first.querySelector('[aria-current="page"]')).toBeTruthy();
    expect(first.querySelector('[aria-label="取消置顶任务 Earlier task"]')).toBeTruthy();

    await mount({ compact: true, activeTopic: 'p2p_7_42' });
    await act(async () => Simulate.focus(container.querySelector('[aria-label="历史任务"]')));
    expect(document.querySelector('.cc-compact-history-item').getAttribute('aria-label')).toBe('打开任务：Later task');
    expect(groupName).not.toHaveBeenCalled();
  });

  it('keeps history tasks compact and exposes pin beside the three-dot menu', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Review Task',
        preview: 'This preview should not be rendered in history.',
        is_group: false,
        is_bot: true,
        last_time: '2026-06-08T08:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          state: 'running',
          updated_at: '2026-06-08T08:00:01Z',
        },
      }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });
    const onOpenMobileLink = vi.fn();
    const onDeleteHistoryTask = vi.fn().mockResolvedValue({ ok: true });
    window.confirm = vi.fn(() => true);

    await mount({ activeTopic: 'p2p_7_42', onOpenMobileLink, onDeleteHistoryTask });

    const row = container.querySelector('.cc-history-item');
    expect(row.querySelector('.cc-chat-row-preview')).toBeNull();
    expect(row.querySelectorAll('.cc-chat-row-actions button')).toHaveLength(2);
    expect(row.querySelector('[aria-label="置顶任务 Review Task"]')).toBeTruthy();
    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    expect(document.querySelector('[role="menu"] [aria-label="置顶任务 Review Task"]')).toBeNull();
    expect(document.querySelector('[aria-label="修改任务名称 Review Task"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="加入项目 Review Task"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="静音此会话 Review Task"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Review Task 手机扫码"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Review Task 协作管理"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="删除任务 Review Task"]')).toBeTruthy();
    expect(document.querySelector('[role="menu"]').textContent).not.toContain('0');

    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="加入项目 Review Task"]'));
    });
    expect(document.body.textContent).toContain('将“Review Task”加入项目');
    expect(document.body.textContent).toContain('暂无可用项目');
    await act(async () => {
      Simulate.click(document.body.querySelector('[aria-label="关闭加入项目"]'));
    });

    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="Review Task 手机扫码"]'));
    });
    expect(onOpenMobileLink).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'p2p_7_42',
      friendId: 42,
      isBot: true,
    }));
    expect(onSelectTopic).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="删除任务 Review Task"]'));
      await Promise.resolve();
    });
    expect(onDeleteHistoryTask).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'p2p_7_42' }));
    expect(onSelectTopic).toHaveBeenCalledWith(null);
  });

  it('upgrades a legacy single-Agent task after collaboration members are selected', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Review Task',
        is_group: false,
        is_bot: true,
        project_id: 5,
        project_name: 'Release',
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 5, name: 'Release', task_count: 1 }],
    });
    api.createGroup.mockResolvedValue({
      group_id: 91,
      topic: 'grp_91',
      name: 'Review Task',
      has_bot: true,
      member_count: 3,
      group: {
        id: 91,
        name: 'Review Task',
        owner_id: 7,
        has_bot: true,
        member_count: 3,
        agent_ids: [42],
      },
    });
    api.disbandGroup.mockResolvedValue({ ok: true });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Release"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="Review Task 协作管理"]'));
    });

    const upgradeDialog = document.body.querySelector('[data-testid="create-group-modal"]');
    expect(upgradeDialog?.dataset.mode).toBe('task_upgrade');
    expect(upgradeDialog?.dataset.initialName).toBe('Review Task');
    expect(upgradeDialog?.dataset.lockedMembers).toBe('42');

    await act(async () => {
      Simulate.click(upgradeDialog.querySelector('button'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.createGroup).toHaveBeenCalledWith('Review Task', [42, 8]);
    expect(api.assignProjectTopic).toHaveBeenCalledWith(5, 'grp_91');
    expect(api.removeProjectTopic).toHaveBeenCalledWith('p2p_7_42');
    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'grp_91',
      groupId: 91,
      isGroup: true,
      memberCount: 3,
    }));
    expect(JSON.parse(localStorage.getItem('cc_hidden_history_v1:7'))).toContain('p2p_7_42');
  });

  it('keeps the original task when collaboration members are only partially created', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Review Task',
        is_group: false,
        is_bot: true,
        project_id: 5,
        project_name: 'Release',
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 5, name: 'Release', task_count: 1 }],
    });
    api.createGroup.mockResolvedValue({
      group_id: 91,
      topic: 'grp_91',
      name: 'Review Task',
      group: {
        id: 91,
        name: 'Review Task',
        owner_id: 7,
        member_count: 2,
        agent_ids: [42],
      },
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Release"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="Review Task 协作管理"]'));
    });
    const upgradeDialog = document.body.querySelector('[data-testid="create-group-modal"]');
    await act(async () => {
      Simulate.click(upgradeDialog.querySelector('button'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(upgradeDialog.querySelector('[role="alert"]')?.textContent).toContain('部分协作成员添加失败');
    expect(api.disbandGroup).toHaveBeenCalledWith(91);
    expect(api.assignProjectTopic).not.toHaveBeenCalled();
    expect(api.removeProjectTopic).not.toHaveBeenCalled();
    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(localStorage.getItem('cc_hidden_history_v1:7')).toBeNull();
  });

  it('rolls back the new collaboration task when project migration fails', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Review Task',
        is_group: false,
        is_bot: true,
        project_id: 5,
        project_name: 'Release',
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 5, name: 'Release', task_count: 1 }],
    });
    api.createGroup.mockResolvedValue({
      group_id: 91,
      topic: 'grp_91',
      name: 'Review Task',
      group: {
        id: 91,
        name: 'Review Task',
        owner_id: 7,
        member_count: 3,
        agent_ids: [42],
      },
    });
    api.removeProjectTopic
      .mockRejectedValueOnce(new Error('migration failed'))
      .mockResolvedValueOnce({ ok: true });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Release"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="Review Task 协作管理"]'));
    });
    const upgradeDialog = document.body.querySelector('[data-testid="create-group-modal"]');
    await act(async () => {
      Simulate.click(upgradeDialog.querySelector('button'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.assignProjectTopic).toHaveBeenCalledWith(5, 'grp_91');
    expect(api.removeProjectTopic.mock.calls).toEqual([
      ['p2p_7_42'],
      ['grp_91'],
    ]);
    expect(api.disbandGroup).toHaveBeenCalledWith(91);
    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(localStorage.getItem('cc_hidden_history_v1:7')).toBeNull();
  });

  it.each(['outside the sidebar', 'another task row'])('discards an unsaved task rename when clicking %s', async (destination) => {
    api.getConversations.mockResolvedValue({
      conversations: [
        { id: 'p2p_7_42', friend_id: 42, name: 'Review Task', is_group: false, is_bot: true },
        { id: 'p2p_7_43', friend_id: 43, name: 'Other Task', is_group: false, is_bot: true },
      ],
    });
    api.getAgents.mockResolvedValue({ agents: [] });
    await mount({ activeTopic: 'p2p_7_42' });
    const openRename = async () => {
      await act(async () => {
        Simulate.click(container.querySelector('[aria-label="Review Task 更多操作"]'));
      });
      await act(async () => {
        Simulate.click(document.querySelector('[aria-label="修改任务名称 Review Task"]'));
      });
    };
    await openRename();
    const input = container.querySelector('input[aria-label="修改任务名称 Review Task"]');
    await act(async () => {
      Simulate.change(input, { target: { value: 'Unsaved title' } });
    });
    const row = input.closest('.cc-sidebar-item-row');
    for (const target of [input, row, row.querySelector('[aria-label="保存任务名称 Review Task"]')]) {
      await act(async () => {
        target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      });
      expect(container.querySelector('.cc-history-rename-form')).not.toBeNull();
    }
    const outside = document.createElement('button');
    outside.addEventListener('pointerdown', (event) => event.stopPropagation());
    document.body.appendChild(outside);
    try {
      const target = destination === 'outside the sidebar'
        ? outside
        : container.querySelector('[aria-label="打开 Other Task"]');
      await act(async () => {
        target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        target.click();
      });
      expect(container.querySelector('.cc-history-rename-form')).toBeNull();
      expect(api.updateConversationTitle).not.toHaveBeenCalled();
      expect(api.updateGroup).not.toHaveBeenCalled();
      if (destination === 'another task row') {
        expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'p2p_7_43' }));
      }
      await openRename();
      expect(container.querySelector('input[aria-label="修改任务名称 Review Task"]').value).toBe('Review Task');
    } finally {
      outside.remove();
    }
  });

  it('renames a history task from the three-dot menu and updates the active title', async () => {
    let taskName = 'Review Task';
    api.getConversations.mockImplementation(() => Promise.resolve({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: taskName,
        is_group: false,
        is_bot: true,
      }],
    }));
    api.getAgents.mockResolvedValue({ agents: [] });
    api.updateConversationTitle.mockImplementation(async (_topicId, nextName) => {
      taskName = nextName;
      return { ok: true, name: nextName };
    });

    await mount({ activeTopic: 'p2p_7_42' });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Review Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="修改任务名称 Review Task"]'));
    });

    const input = document.querySelector('input[aria-label="修改任务名称 Review Task"]');
    await act(async () => {
      Simulate.change(input, { target: { value: 'Release checklist' } });
    });
    await act(async () => {
      Simulate.submit(container.querySelector('.cc-history-rename-form'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateConversationTitle).toHaveBeenCalledWith('p2p_7_42', 'Release checklist');
    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'p2p_7_42',
      name: 'Release checklist',
    }));
    expect(container.textContent).toContain('Release checklist');
  });

  it('keeps a locally hidden legacy task hidden when starting a fresh Agent draft', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Local History Task',
        is_group: false,
        is_bot: true,
      }],
    });
    window.confirm = vi.fn(() => true);

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Local History Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="从列表移除 Local History Task"]'));
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain('Local History Task');
    expect(JSON.parse(localStorage.getItem('cc_hidden_history_v1:7'))).toEqual(['p2p_7_42']);
    expect(api.removeFriend).not.toHaveBeenCalled();

    await remount({ compact: true });
    expect(container.textContent).not.toContain('Local History Task');

    await remount();
    await act(async () => {
      Simulate.click(container.querySelector('.cc-agent-roster-item'));
      await Promise.resolve();
    });

    expect(onStartAgentTask).toHaveBeenCalledWith(expect.objectContaining({ uid: 42 }));
    expect(api.openAgent).not.toHaveBeenCalled();
    expect(api.createGroup).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Local History Task');
    expect(JSON.parse(localStorage.getItem('cc_hidden_history_v1:7'))).toEqual(['p2p_7_42']);
  });

  it('keeps agent tasks visible and does not offer local removal without a recovery entry', async () => {
    localStorage.setItem('cc_hidden_history_v1:7', JSON.stringify(['grp_77']));
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'grp_77',
        group_id: 77,
        name: 'Release Review Task',
        is_group: true,
        has_bot: true,
        is_agent_task: true,
      }],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 77,
        name: 'Release Review Task',
        owner_id: 7,
        kind: 'agent_task',
        is_agent_task: true,
        has_bot: true,
      }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    expect(container.textContent).toContain('Release Review Task');
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Release Review Task 更多操作"]'));
    });
    expect(document.querySelector('[aria-label="从列表移除 Release Review Task"]')).toBeNull();
  });

  it('only organizes unassigned tasks with one matching project after confirmation', async () => {
    window.confirm = vi.fn(() => true);
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: 'Website' }, { id: 13, name: 'Docs' }] });
    api.getConversations.mockResolvedValue({
      conversations: ['Website review', 'Docs Website', 'Website assigned'].map((name, i) => ({
        id: 'p2p_7_' + (42 + i), friend_id: 42 + i, name, is_bot: true, is_group: false,
        project_id: i === 2 ? 13 : 0,
      })),
    });
    await mount({ tide: true });
    await act(async () => {
      Simulate.click(container.querySelector('.tide-organize'));
      await vi.dynamicImportSettled();
    });
    const review = document.querySelector('.tide-review');
    expect(review.querySelectorAll('select')).toHaveLength(2);
    expect(api.assignProjectTopic).not.toHaveBeenCalled();
    await act(async () => Simulate.click(review.querySelector('footer button:last-child')));
    expect(api.assignProjectTopic).toHaveBeenCalledTimes(1);
    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_42');
  });

  it('removes an agent task from both history sources and restores it from the Tide bin', async () => {
    api.getGroups.mockResolvedValue({groups:[{id:77,name:'Draft',is_agent_task:true}]});
    api.getConversations.mockResolvedValue({conversations:[]});
    await mount({tide:true});
    const dataTransfer = { setData:vi.fn() };
    const row = () => container.querySelector('[data-history-topic="grp_77"]');
    await act(async () => Simulate.dragStart(row(), {dataTransfer}));
    await act(async () => Simulate.drop(container.querySelector('.tide-recent'), {dataTransfer}));
    expect(row()).toBeNull();
    await act(async () => Simulate.click(container.querySelector('.tide-recent > button')));
    await act(async () => Simulate.click(container.querySelector('.tide-recent div button')));
    expect(row()).toBeTruthy();
  });

  it('moves a Tide task into a project and back without duplicating it', async () => {
    let assigned = false;
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: 'Website' }] });
    api.getConversations.mockImplementation(async () => ({
      conversations: [{
        id: 'p2p_7_42', friend_id: 42, name: 'One task', is_bot: true, is_group: false,
        project_id: assigned ? 12 : 0,
      }],
    }));
    api.assignProjectTopic.mockImplementation(async () => { assigned = true; });
    api.removeProjectTopic.mockImplementation(async () => { assigned = false; });
    await mount({ tide: true });
    const move = async (target) => {
      const dataTransfer = { setData: vi.fn() };
      const tasks = container.querySelectorAll('.cc-history-item');
      expect(tasks).toHaveLength(1);
      await act(async () => Simulate.dragStart(tasks[0], { dataTransfer }));
      await act(async () => Simulate.drop(container.querySelector(target), { dataTransfer }));
    };
    await move('.cc-project-row');
    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_42');
    expect(container.querySelector('.cc-project-task-item')).toBeTruthy();
    await move('.cc-conversation-section');
    expect(api.removeProjectTopic).toHaveBeenCalledWith('p2p_7_42');
    expect(container.querySelector('.cc-project-task-item')).toBeNull();
    expect(container.querySelectorAll('.cc-history-item')).toHaveLength(1);
    await move('.tide-recent');
    expect(container.querySelectorAll('.cc-history-item')).toHaveLength(0);
    await act(async () => Simulate.click(container.querySelector('.tide-recent > button')));
    await act(async () => Simulate.click(container.querySelector('.tide-recent div button')));
    expect(container.querySelectorAll('.cc-history-item')).toHaveLength(1);
  });

  it('assigns a history task to an existing project from the row menu', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Project Task',
        is_group: false,
        is_bot: true,
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website Launch', task_count: 0 }],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Project Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="加入项目 Project Task"]'));
    });

    const dialog = document.body.querySelector('[aria-label="选择项目"]');
    expect(dialog).toBeTruthy();
    await act(async () => {
      Simulate.click(dialog.querySelector('.cc-new-task-agent'));
      await Promise.resolve();
    });

    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_42');
  });

  it('expands a project and opens its assigned history task', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Project Task',
        is_group: false,
        is_bot: true,
        project_id: 12,
        project_name: 'Website Launch',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-1',
          state: 'running',
          summary: '正在整理资料',
          updated_at: '2026-07-17T03:00:00Z',
        },
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website Launch', task_count: 1 }],
    });
    const onSelectTopic = vi.fn();

    await mount({ onSelectTopic });
    expect(container.querySelector('.cc-history-item')).toBeFalsy();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Website Launch"]'));
    });

    const task = container.querySelector('[aria-label="打开项目任务 Project Task"]');
    expect(task).toBeTruthy();
    expect(task.querySelector('.cc-task-row-status.running')).toBeTruthy();
    expect(task.querySelector('[aria-label="任务进行中"]')).toBeTruthy();
    await act(async () => {
      Simulate.click(task);
    });

    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'p2p_7_42', name: 'Project Task' }));
  });

  function mockProjectTasks(count, projectName = 'Xiaoba') {
    api.getConversations.mockResolvedValue({
      conversations: Array.from({ length: count }, (_, index) => ({
        id: `p2p_7_${42 + index}`,
        friend_id: 42 + index,
        name: `${projectName} Task ${index + 1}`,
        is_group: false,
        is_bot: true,
        project_id: 12,
        project_name: projectName,
      })),
    });
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: projectName, task_count: count }] });
  }

  it('previews five project tasks and reveals the rest from the muted row', async () => {
    mockProjectTasks(8);

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Xiaoba"]'));
    });

    expect(container.querySelectorAll('.cc-project-task-item')).toHaveLength(5);
    const reveal = container.querySelector('.cc-project-task-more');
    expect(reveal).toBeTruthy();
    expect(reveal.textContent).toBe('展开显示');
    expect(reveal.getAttribute('aria-label')).toBe('展开显示 Xiaoba 的其余 3 个任务');

    await act(async () => {
      Simulate.click(reveal);
    });

    expect(container.querySelectorAll('.cc-project-task-item')).toHaveLength(8);
    expect(container.querySelector('.cc-project-task-more')).toBeFalsy();
    const taskNames = Array.from(container.querySelectorAll('.cc-project-task-item'))
      .map((row) => row.textContent);
    expect(taskNames.join('|')).toContain('Xiaoba Task 8');
  });

  it('keeps the revealed project tasks until the folder is collapsed and reopened', async () => {
    mockProjectTasks(7);

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Xiaoba"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('.cc-project-task-more'));
    });
    expect(container.querySelectorAll('.cc-project-task-item')).toHaveLength(7);

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="收起项目 Xiaoba"]'));
    });
    expect(container.querySelectorAll('.cc-project-task-item')).toHaveLength(0);

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Xiaoba"]'));
    });
    expect(container.querySelectorAll('.cc-project-task-item')).toHaveLength(5);
    expect(container.querySelector('.cc-project-task-more')).toBeTruthy();
  });

  it('keeps the reveal state of each project folder independent', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        ...Array.from({ length: 8 }, (_, index) => ({
          id: `p2p_7_${42 + index}`,
          friend_id: 42 + index,
          name: `Alpha Task ${index + 1}`,
          is_group: false,
          is_bot: true,
          project_id: 12,
          project_name: 'Alpha',
        })),
        ...Array.from({ length: 8 }, (_, index) => ({
          id: `p2p_7_${62 + index}`,
          friend_id: 62 + index,
          name: `Beta Task ${index + 1}`,
          is_group: false,
          is_bot: true,
          project_id: 13,
          project_name: 'Beta',
        })),
      ],
    });
    api.getProjects.mockResolvedValue({
      projects: [
        { id: 12, name: 'Alpha', task_count: 8 },
        { id: 13, name: 'Beta', task_count: 8 },
      ],
    });

    const rowsFor = (prefix) => Array.from(container.querySelectorAll('.cc-project-task-item'))
      .filter((row) => row.textContent.includes(`${prefix} Task`));

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Alpha"]'));
      Simulate.click(container.querySelector('[aria-label="打开项目 Beta"]'));
    });

    expect(rowsFor('Alpha')).toHaveLength(5);
    expect(rowsFor('Beta')).toHaveLength(5);
    expect(container.querySelectorAll('.cc-project-task-more')).toHaveLength(2);

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="展开显示 Alpha 的其余 3 个任务"]'));
    });
    expect(rowsFor('Alpha')).toHaveLength(8);
    expect(rowsFor('Beta')).toHaveLength(5);
    expect(container.querySelector('[aria-label="展开显示 Beta 的其余 3 个任务"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="收起项目 Beta"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Beta"]'));
    });

    expect(rowsFor('Alpha')).toHaveLength(8);
    expect(rowsFor('Beta')).toHaveLength(5);
    expect(container.querySelector('[aria-label="展开显示 Beta 的其余 3 个任务"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="展开显示 Alpha 的其余 3 个任务"]')).toBeFalsy();
  });

  it('does not add the reveal row when a project holds at most five tasks', async () => {
    mockProjectTasks(5);

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Xiaoba"]'));
    });

    expect(container.querySelectorAll('.cc-project-task-item')).toHaveLength(5);
    expect(container.querySelector('.cc-project-task-more')).toBeFalsy();
  });

  it('replaces a task time with a running spinner for active and background tasks', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Running Task',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-active',
          state: 'running',
          updated_at: '2026-07-20T04:00:05Z',
        },
      }],
    });

    await mount({ activeTopic: 'p2p_7_42' });

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector('.cc-task-row-status.running')).toBeTruthy();
    expect(task.querySelector('.cc-chat-row-time')).toBeFalsy();
    expect(task.querySelector('.cc-chat-row-actions')).toBeTruthy();
  });

  it('refreshes task status when a suspended PWA returns to the foreground', async () => {
    api.getConversations
      .mockResolvedValueOnce({
        conversations: [{
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'PWA Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-08-11T04:00:00Z',
        }],
      })
      .mockResolvedValueOnce({
        conversations: [{
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'PWA Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-08-11T04:00:00Z',
          task_status: {
            topic_id: 'p2p_7_42',
            run_id: 'run-pwa-resume',
            state: 'running',
            updated_at: '2026-08-11T04:00:05Z',
          },
        }],
      });

    await mount();

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector('.cc-task-row-status.running')).toBeFalsy();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getConversations).toHaveBeenCalledTimes(2);
    expect(task.querySelector('.cc-task-row-status.running')).toBeTruthy();
  });

  it('keeps historical completions quiet on first login, across account switches and on refresh', async () => {
    localStorage.removeItem('cc_task_status_dismissed_v1:7');
    const task = (id, run) => ({
      id, name: id, is_group: true, is_agent_task: true,
      task_status: { topic_id: id, source_uid: 42, run_id: run, state: 'completed' },
    });
    const history = [task('grp_one', 'old'), task('grp_two', 'old')];
    api.getConversations.mockResolvedValue({ conversations: history });
    await mount();
    const dots = () => container.querySelectorAll('.cc-task-row-status.completed').length;
    expect(dots()).toBe(0);
    // The first account gets a completion while signed out.
    await mount({ user: { ...user, uid: 8 } });
    expect(dots()).toBe(0);
    api.getConversations.mockResolvedValue({ conversations: [task('grp_one', 'new'), history[1]] });
    await mount();
    expect(dots()).toBe(1);
    await remount();
    expect(dots()).toBe(1);
    await act(async () => Simulate.click(container.querySelector('.cc-task-row-status.completed').closest('.cc-history-item')));
    await remount();
    expect(dots()).toBe(0);
  });

  it('does not initialize history from a late response after switching away', async () => {
    localStorage.removeItem('cc_task_status_dismissed_v1:7');
    let finishFirstAccount;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { finishFirstAccount = resolve; }));
    await mount();
    await mount({ user: { ...user, uid: 8 } });
    await act(async () => finishFirstAccount({ conversations: [{
      id: 'grp_old', name: 'Previous account', is_group: true, is_agent_task: true,
      task_status: { state: 'completed', run_id: 'old' },
    }] }));
    expect(container.textContent).not.toContain('Previous account');
    expect(localStorage.getItem('cc_task_status_dismissed_v1:7')).toBeNull();
    expect(JSON.parse(localStorage.getItem('cc_task_status_dismissed_v1:8'))).not.toHaveProperty('grp_old');
  });

  it('keeps a live completion that arrives during the initial history request unread after refresh', async () => {
    localStorage.removeItem('cc_task_status_dismissed_v1:7');
    const status = { topic_id: 'grp_live', state: 'completed', run_id: 'live' };
    const response = { conversations: [{
      id: status.topic_id, name: 'Just finished', is_group: true, is_agent_task: true, task_status: status,
    }] };
    let finish;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    await act(async () => wsHandler({ task_status: status }));
    await act(async () => finish(response));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    api.getConversations.mockResolvedValue(response);
    await remount();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
  });

  it('confirms a live completion once before leaving an unread dot', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Background Task',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-transition',
          state: 'running',
          updated_at: '2026-07-20T04:00:05Z',
        },
      }],
    });

    await mount();

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector('.cc-task-row-status.running')).toBeTruthy();
    expect(wsHandler).toBeTypeOf('function');

    const actions = container.querySelector('.cc-history-section-actions');
    expect(actions.lastElementChild.matches('.cc-live-task-trigger')).toBe(true);
    expect(actions.querySelector('[aria-label="新建任务"]')).toBeNull();
    expect(container.querySelector('.cc-sidebar-new-task-entry')).toBeTruthy();

    vi.useFakeTimers();
    await act(async () => {
      wsHandler({
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-transition',
          state: 'completed',
          updated_at: '2026-07-20T04:01:00Z',
        },
      });
      await Promise.resolve();
    });

    expect(task.querySelector('.cc-task-row-status.running')).toBeFalsy();
    expect(actions.querySelector('.cc-live-task-trigger')).toBeNull();
    expect(actions.querySelector('.cc-history-select-trigger')).toBeTruthy();
    expect(task.querySelector('.cc-task-confirmed')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(task.querySelector('.cc-task-confirmed')).toBeNull();
    expect(task.querySelector('.cc-task-row-status.completed .cc-task-status-dot--completed')).toBeTruthy();
    expect(task.querySelector('.cc-chat-row-time')).toBeFalsy();
  });

  it.each([false, true])('replaces a premature completion with newer live tool activity (compact=%s)', async (compact) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T04:00:04Z'));
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Continuing task', is_bot: true, latest_seq: 10,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'step-run', state: 'completed', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    const report = vi.fn();
    await mount({ compact, onCompletedCount: report });
    if (compact) await act(async () => Simulate.click(container.querySelector('[aria-label="历史任务"]')));
    expect(report).toHaveBeenLastCalledWith([expect.objectContaining({ id: task.id })], []);
    expect(document.querySelector('[aria-label="任务已完成"]')).toBeTruthy();
    await act(async () => wsHandler({ data: {
      topic: task.id, from: 'usr42', seq: 11, type: 'tool_use',
      content: { name: 'exec', input: {} }, metadata: { run_id: 'continuing-run' }, created_at: '2026-07-20T04:00:01Z',
    } }));
    const spinner = document.querySelector('[aria-label="任务进行中"] svg');
    expect(spinner).toBeTruthy();
    expect(report).toHaveBeenLastCalledWith([], [expect.any(Number)]);
    expect(document.querySelector('[aria-label="任务已完成"]')).toBeNull();
    await act(async () => wsHandler({ data: {
      topic: task.id, from: 'usr42', seq: 12, type: 'tool_result', content: 'step result',
      metadata: { run_id: 'continuing-run' }, created_at: '2026-07-20T04:00:01.500Z',
    } }));
    expect(document.querySelector('[aria-label="任务进行中"] svg')).toBe(spinner);
    // Neither an unchanged snapshot nor a late receipt for the old run ends
    // the new, directly observed execution.
    await act(async () => window.dispatchEvent(new Event('focus')));
    await act(async () => wsHandler({ task_status: { ...task.task_status, updated_at: '2026-07-20T04:00:02Z' } }));
    expect(document.querySelector('[aria-label="任务进行中"] svg')).toBe(spinner);
    await act(async () => wsHandler({ task_status: {
      ...task.task_status, run_id: 'continuing-run', updated_at: '2026-07-20T04:00:03Z',
    } }));
    expect(document.querySelector('[aria-label="任务进行中"]')).toBeNull();
    expect(report).toHaveBeenLastCalledWith([expect.objectContaining({ id: task.id })], []);
    expect(document.querySelector('[aria-label="任务已完成"]')).toBeTruthy();
  });

  it.each(['tool_use', 'thinking', 'process', 'json content', 'json blocks'])('recognizes newer %s steps after completion for the same run', async (kind) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T04:00:04Z'));
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Continued steps', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'same-run', state: 'completed', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    await act(async () => wsHandler({ data: {
      topic: task.id, from: 'usr42', seq: 11, created_at: '2026-07-20T04:00:01Z',
      type: 'text', content: kind === 'json content' ? JSON.stringify({ type: 'tool_use', input: {} }) : 'working',
      content_blocks: kind === 'process' ? [{ type: 'assistant_text' }] : kind === 'json blocks' ? JSON.stringify([{ type: 'tool_use' }]) : kind === 'json content' ? undefined : [{ type: kind }],
      metadata: { run_id: 'same-run' },
    } }));
    expect(container.querySelector('.cc-task-row-status.running svg')).toBeTruthy();
    await act(async () => wsHandler({ task_status: { ...task.task_status, updated_at: '2026-07-20T04:00:02Z' } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
  });

  it.each(['old sequence', 'old timestamp', 'reply', 'human', 'missing timestamp', 'late final tool result'])('does not restart completed tasks for %s messages', async (kind) => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Finished task', is_bot: true, latest_seq: 10,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'finished', state: 'completed', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    await act(async () => wsHandler({ data: {
      topic: task.id, from: kind === 'human' ? 'usr7' : 'usr42', seq: kind === 'old sequence' ? 10 : 11,
      type: kind === 'reply' ? 'text' : kind === 'late final tool result' ? 'tool_result' : 'tool_use', content: 'done', metadata: { run_id: 'finished' },
      ...(kind !== 'missing timestamp' ? { created_at: kind === 'old timestamp' ? '2026-07-20T03:59:59Z' : '2026-07-20T04:00:01Z' } : {}),
    } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
  });

  it('settles continued work from its source receipt when the aggregate switches to another run', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T04:00:04Z'));
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Multiple runs', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'a', state: 'completed', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    await act(async () => wsHandler({ data: {
      topic: task.id, from: 'usr42', seq: 11, type: 'thinking', content: 'working', metadata: { run_id: 'a' }, created_at: '2026-07-20T04:00:01Z',
    } }));
    await act(async () => wsHandler({
      task_status: { ...task.task_status, run_id: 'b', state: 'running', updated_at: '2026-07-20T04:00:02Z' },
      task_status_source: { ...task.task_status, updated_at: '2026-07-20T04:00:02Z' },
    }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeTruthy();
    await act(async () => wsHandler({ task_status: { ...task.task_status, run_id: 'b', updated_at: '2026-07-20T04:00:03Z' } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
  });

  it('preserves live steps against an earlier-requested snapshot and rejects repeated step sequences', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T04:00:04Z'));
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Live step race', is_bot: true, latest_seq: 10,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'a', state: 'completed', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    let finish;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => window.dispatchEvent(new Event('focus')));
    const step = { topic: task.id, from: 'usr42', seq_id: 11, type: 'tool_use', metadata: { run_id: 'a' }, created_at: '2026-07-20T04:00:01Z' };
    await act(async () => wsHandler({ data: step }));
    await act(async () => finish({ conversations: [{ ...task, task_status: { ...task.task_status, updated_at: '2026-07-20T04:00:02Z' } }] }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeTruthy();
    await act(async () => wsHandler({ task_status: { ...task.task_status, updated_at: '2026-07-20T04:00:03Z' } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    // An older replay must not lower the remembered sequence watermark.
    await act(async () => wsHandler({ data: { ...step, seq_id: 9 } }));
    await act(async () => wsHandler({ data: { ...step, created_at: '2026-07-20T04:00:04Z' } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
  });

  it('shows an unread completion dot for a completed background task and restores time after opening it', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Completed Task',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-complete',
          state: 'completed',
          updated_at: '2026-07-20T04:01:00Z',
        },
      }],
    });

    await mount();

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector('.cc-task-row-status.completed .cc-task-status-dot--completed')).toBeTruthy();
    expect(task.querySelector('.cc-chat-row-time')).toBeFalsy();

    await act(async () => {
      Simulate.click(task);
      await Promise.resolve();
    });

    expect(task.querySelector('.cc-task-row-status.completed')).toBeFalsy();
    expect(task.querySelector('.cc-chat-row-time')).toBeTruthy();
  });

  it('keeps a viewed completion read after login and REST/WebSocket metadata changes', async () => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Read completion', is_bot: true,
      last_time: '2026-07-20T04:00:00Z',
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'read-run', state: 'running', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    await act(async () => wsHandler({ task_status: {
      ...task.task_status, state: 'completed', updated_at: '2026-07-20T04:01:00.123456Z', summary: 'Done',
    } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    await act(async () => Simulate.click(container.querySelector('.cc-history-item')));
    task.task_status = { ...task.task_status, state: 'completed', updated_at: '2026-07-20T04:01:00.123Z', summary: '任务已完成' };
    await remount();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
    // A genuinely new run must still notify, as must a different Agent's run.
    await act(async () => wsHandler({ task_status: { ...task.task_status, run_id: 'next-run', updated_at: '2026-07-20T04:02:00Z' } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    await act(async () => Simulate.click(container.querySelector('.cc-history-item')));
    await act(async () => wsHandler({ task_status: { ...task.task_status, source_uid: 43, run_id: 'next-run', updated_at: '2026-07-20T04:03:00Z' } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    await remount({ user: { ...user, uid: 8 } });
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
  });

  it('keeps completion unread while another workspace tool is visible', async () => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Background completion', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'background-run', state: 'running', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount({ activeTopic: task.id });
    // The shell passes no visible topic while the user browses another tool.
    await mount({ activeTopic: null });
    await act(async () => wsHandler({ task_status: { ...task.task_status, state: 'completed', updated_at: '2026-07-20T04:01:00Z' } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('cc_task_status_dismissed_v1:7') || '{}')[task.id]).toBeUndefined();
    await mount({ activeTopic: task.id });
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
    expect(JSON.parse(localStorage.getItem('cc_task_status_dismissed_v1:7'))[task.id]).toBeTruthy();
  });

  it.each(['initial', 'realtime'])('does not mark a selected task read in a hidden tab (%s)', async (arrival) => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const status = { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'hidden-run', state: 'completed', updated_at: '2026-07-20T04:01:00Z' };
      const task = { id: status.topic_id, friend_id: 42, name: 'Hidden task', is_bot: true, task_status: arrival === 'initial' ? status : null };
      api.getConversations.mockResolvedValue({ conversations: [task] });
      await mount({ activeTopic: task.id });
      if (arrival === 'realtime') await act(async () => wsHandler({ task_status: status }));
      expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
      expect(JSON.parse(localStorage.getItem('cc_task_status_dismissed_v1:7') || '{}')[task.id]).toBeUndefined();
      api.getConversations.mockResolvedValue({ conversations: [{ ...task, task_status: status }] });
      visibility.mockReturnValue('visible');
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
      expect(JSON.parse(localStorage.getItem('cc_task_status_dismissed_v1:7'))[task.id]).toBeTruthy();
    } finally {
      visibility.mockRestore();
    }
  });

  it('honours existing read receipts and synchronizes dismissals from another tab', async () => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Legacy read task', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'legacy-run', state: 'completed', updated_at: '2026-07-20T04:01:00Z' },
    };
    localStorage.setItem('cc_task_status_dismissed_v1:7', JSON.stringify({
      p2p_7_42: 'completed|legacy-run|2026-07-20T04:01:00.123456Z|Done|',
    }));
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
    await act(async () => wsHandler({ task_status: { ...task.task_status, run_id: 'new-run', updated_at: '2026-07-20T04:02:00Z' } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    await act(async () => {
      localStorage.setItem('cc_task_status_dismissed_v1:7', JSON.stringify({ p2p_7_42: JSON.stringify(['completed', '42', 'new-run']) }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'cc_task_status_dismissed_v1:7' }));
    });
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
  });

  it.each([false, true])('keeps the spinner through running/waiting transitions (compact=%s)', async (compact) => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Waiting Task', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'waiting-run', state: 'running', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount({ compact });
    if (compact) await act(async () => Simulate.click(container.querySelector('[aria-label="历史任务"]')));
    const spinner = document.querySelector('[aria-label="任务进行中"] svg');
    expect(spinner).toBeTruthy();
    await act(async () => wsHandler({ task_status: { ...task.task_status, state: 'waiting', updated_at: '2026-07-20T04:01:00Z' } }));
    expect(document.querySelector('[aria-label="任务等待中"] svg')).toBe(spinner);
    await act(async () => wsHandler({ task_status: { ...task.task_status, updated_at: '2026-07-20T04:02:00Z' } }));
    expect(document.querySelector('[aria-label="任务进行中"] svg')).toBe(spinner);
  });

  it.each(['completed', null])('does not let an in-flight refresh replace a live spinner with %s', async (state) => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Refresh race', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'previous-run', state: 'completed', updated_at: '2026-07-20T04:00:00Z' },
    };
    api.getConversations.mockResolvedValueOnce({ conversations: [task] });
    await mount();
    let finishRefresh;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => wsHandler({ task_status: { ...task.task_status, run_id: 'current-run', state: 'running', updated_at: '2026-07-20T04:02:00Z' } }));
    await act(async () => finishRefresh({ conversations: [{ ...task, task_status: state ? task.task_status : null }] }));
    expect(container.querySelector('.cc-task-row-status.running svg')).toBeTruthy();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
    // A later authoritative terminal result should still replace the spinner.
    api.getConversations.mockResolvedValueOnce({ conversations: [{ ...task, task_status: {
      ...task.task_status, run_id: 'current-run', updated_at: '2026-07-20T04:03:00Z',
    } }] });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
    // Replayed active updates for the same finished run must not resurrect it.
    await act(async () => wsHandler({ task_status: { ...task.task_status, run_id: 'current-run', state: 'running', updated_at: '2026-07-20T04:04:00Z' } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
  });

  it('allows a fresh REST completion after rejecting an older realtime event', async () => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Old realtime event', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'ordered-run', state: 'running', updated_at: '2026-07-20T04:02:00Z' },
    };
    api.getConversations.mockResolvedValueOnce({ conversations: [task] });
    await mount();
    let finishRefresh;
    api.getConversations.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    await act(async () => window.dispatchEvent(new Event('focus')));
    await act(async () => wsHandler({ task_status: { ...task.task_status, updated_at: '2026-07-20T04:01:00Z' } }));
    await act(async () => finishRefresh({ conversations: [{ ...task, task_status: { ...task.task_status, state: 'completed', updated_at: '2026-07-20T04:03:00Z' } }] }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
  });

  it.each([false, true])('keeps current work when a later refresh returns an older completed run (compact=%s)', async (compact) => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Still working', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'active-run', state: 'running', updated_at: '2026-07-20T04:02:00Z' },
    };
    api.getConversations.mockResolvedValueOnce({ conversations: [task] });
    await mount({ compact });
    if (compact) await act(async () => Simulate.click(container.querySelector('[aria-label="历史任务"]')));
    const spinner = document.querySelector('[aria-label="任务进行中"] svg');
    api.getConversations.mockResolvedValueOnce({ conversations: [{ ...task, task_status: {
      ...task.task_status, run_id: 'previous-run', state: 'completed', updated_at: '2026-07-20T04:01:00Z',
    } }] });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(document.querySelector('[aria-label="任务进行中"] svg')).toBe(spinner);
    expect(document.querySelector('[aria-label="任务已完成"]')).toBeNull();
    await act(async () => wsHandler({ task_status: {
      ...task.task_status, state: 'completed', updated_at: '2026-07-20T04:03:00Z',
    } }));
    expect(document.querySelector('[aria-label="任务进行中"]')).toBeNull();
    expect(document.querySelector('[aria-label="任务已完成"]')).toBeTruthy();
  });

  it.each(['websocket', 'refresh'])('rejects an older completion within the same millisecond from %s', async (source) => {
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Precise status', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'new-run', state: 'running', updated_at: '2026-07-20T04:02:00.123456Z' },
    };
    api.getConversations.mockResolvedValueOnce({ conversations: [task] });
    await mount();
    const oldStatus = { ...task.task_status, run_id: 'old-run', state: 'completed', updated_at: '2026-07-20T04:02:00.123455Z' };
    if (source === 'websocket') {
      await act(async () => wsHandler({ task_status: oldStatus }));
    } else {
      api.getConversations.mockResolvedValueOnce({ conversations: [{ ...task, task_status: oldStatus }] });
      await act(async () => window.dispatchEvent(new Event('focus')));
    }
    expect(container.querySelector('.cc-task-row-status.running svg')).toBeTruthy();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
    await act(async () => wsHandler({ task_status: {
      ...task.task_status, state: 'completed', updated_at: '2026-07-20T04:02:00.123457Z',
    } }));
    expect(container.querySelector('.cc-task-row-status.completed')).toBeTruthy();
  });

  it('restores time without a completion dot when the completed task is already active', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Visible Completed Task',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-visible',
          state: 'completed',
          updated_at: '2026-07-20T04:01:00Z',
        },
      }],
    });

    await mount({ activeTopic: 'p2p_7_42' });

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector('.cc-task-row-status.completed')).toBeFalsy();
    expect(task.querySelector('.cc-chat-row-time')).toBeTruthy();
  });

  it('shows a red unread dot for a failed task', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Failed Task',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: 'run-failed',
          state: 'failed',
          error: 'Execution failed',
          updated_at: '2026-07-20T04:01:00Z',
        },
      }],
    });

    await mount();

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector('.cc-task-row-status.failed .cc-task-status-dot--failed')).toBeTruthy();
    expect(task.querySelector('.cc-task-completed-dot')).toBeFalsy();
    expect(task.querySelector('.cc-chat-row-time')).toBeFalsy();
  });

  it.each([
    ['cancelled', '任务已中止'],
    ['stale', '任务已自动中止'],
  ])('shows a yellow interruption dot for a %s task', async (state, label) => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Interrupted Task',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        task_status: {
          topic_id: 'p2p_7_42',
          run_id: `run-${state}`,
          state,
          updated_at: '2026-07-20T04:01:00Z',
        },
      }],
    });

    await mount();

    const task = container.querySelector('.cc-history-item');
    expect(task.querySelector(`.cc-task-row-status.${state} .cc-task-status-dot--${state}`)).toBeTruthy();
    expect(task.querySelector(`.cc-task-row-status.${state}`).getAttribute('aria-label')).toBe(label);
    expect(task.querySelector('.cc-chat-row-time')).toBeFalsy();

    await act(async () => {
      Simulate.click(task);
      await Promise.resolve();
    });

    expect(task.querySelector(`.cc-task-row-status.${state}`)).toBeFalsy();
    expect(task.querySelector('.cc-chat-row-time')).toBeTruthy();
  });

  it('opens an assigned task menu and removes the task from its project', async () => {
    let assigned = true;
    api.getConversations.mockImplementation(() => Promise.resolve({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Project Task',
        preview: 'This project task preview should not render.',
        is_group: false,
        is_bot: true,
        last_time: '2026-07-20T04:00:00Z',
        project_id: assigned ? 12 : 0,
        project_name: assigned ? 'Website Launch' : '',
      }],
    }));
    api.getProjects.mockImplementation(() => Promise.resolve({
      projects: [{ id: 12, name: 'Website Launch', task_count: assigned ? 1 : 0 }],
    }));
    api.removeProjectTopic.mockImplementation(async () => {
      assigned = false;
      return { ok: true };
    });
    const onDeleteHistoryTask = vi.fn().mockResolvedValue({ ok: true });

    await mount({ onDeleteHistoryTask });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Website Launch"]'));
    });

    const task = container.querySelector('.cc-project-task-item');
    expect(task).toBeTruthy();
    expect(task.querySelector('.cc-chat-row-preview')).toBeNull();
    expect(task.classList.contains('cc-history-item')).toBe(true);
    expect(task.querySelector('.lucide-zap')).toBeTruthy();
    expect(task.querySelector('.cc-task-agent-icon.online')).toBeTruthy();
    expect(task.querySelectorAll('.cc-chat-row-actions button')).toHaveLength(2);
    expect(task.querySelector('[aria-label="置顶任务 Project Task"]')).toBeTruthy();
    expect(task.querySelector('.cc-chat-row-time')).toBeTruthy();
    await act(async () => {
      Simulate.click(task.querySelector('[aria-label="Project Task 更多操作"]'));
    });

    expect(document.querySelector('[aria-label="修改任务名称 Project Task"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="移动到项目 Project Task"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="移出当前项目 Project Task"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Project Task 手机扫码"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="删除任务 Project Task"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="移出当前项目 Project Task"]'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.removeProjectTopic).toHaveBeenCalledWith('p2p_7_42');
    expect(container.querySelector('.cc-project-task-item')).toBeNull();
    expect(container.querySelector('.cc-history-item')).toBeTruthy();
  });

  it('keeps pinned project tasks above newer tasks and restores the project order', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Old Project Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-02T08:00:00Z',
          project_id: 12,
          project_name: 'Website Launch',
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'New Project Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-08T08:00:00Z',
          project_id: 12,
          project_name: 'Website Launch',
        },
      ],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website Launch', task_count: 2 }],
    });

    const projectTaskNames = () => Array.from(container.querySelectorAll('.cc-project-task-item'))
      .map((row) => row.querySelector('.v3-chat-item-label')?.textContent);
    const openProject = async () => {
      await act(async () => {
        Simulate.click(container.querySelector('.cc-project-item'));
      });
    };

    await mount();
    await openProject();

    expect(projectTaskNames()).toEqual(['New Project Task', 'Old Project Task']);
    const oldTaskRow = Array.from(container.querySelectorAll('.cc-project-task-item'))
      .find((row) => row.textContent.includes('Old Project Task'));

    await act(async () => {
      Simulate.click(oldTaskRow.querySelector('.v3-history-pin-trigger'));
      await Promise.resolve();
    });

    expect(projectTaskNames()).toEqual(['Old Project Task', 'New Project Task']);
    expect(JSON.parse(localStorage.getItem('cc_pinned_history_v1:7'))).toEqual(['p2p_7_42']);

    await remount();
    await openProject();

    expect(projectTaskNames()).toEqual(['Old Project Task', 'New Project Task']);
  });

  it('renames an assigned agent task group through updateGroup', async () => {
    let taskName = 'Agent Project Task';
    api.getConversations.mockImplementation(() => Promise.resolve({
      conversations: [{
        id: 'grp_77',
        group_id: 77,
        name: taskName,
        avatar_url: '/uploads/agent-task.png',
        is_group: true,
        is_bot: false,
        kind: 'agent_task',
        is_agent_task: true,
        project_id: 12,
        project_name: 'Website Launch',
      }],
    }));
    api.updateGroup.mockImplementation(async (_groupId, nextName) => {
      taskName = nextName;
      return { ok: true };
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website Launch', task_count: 1 }],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Website Launch"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Agent Project Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="修改任务名称 Agent Project Task"]'));
    });

    const input = document.querySelector('input[aria-label="修改任务名称 Agent Project Task"]');
    await act(async () => {
      Simulate.change(input, { target: { value: 'Renamed Agent Task' } });
    });
    await act(async () => {
      Simulate.submit(container.querySelector('.cc-project-task-item .cc-history-rename-form'));
      await Promise.resolve();
    });

    expect(api.updateGroup).toHaveBeenCalledWith(77, 'Renamed Agent Task', '/uploads/agent-task.png');
    expect(api.updateConversationTitle).not.toHaveBeenCalled();
    expect(container.querySelector('.cc-project-task-item').textContent).toContain('Renamed Agent Task');
  });

  it('does not keep showing an expired running task status', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Expired Task',
        preview: '最后一条消息',
        is_group: false,
        is_bot: true,
        task_status: {
          topic_id: 'p2p_7_42',
          state: 'running',
          summary: '不应继续显示',
          updated_at: '2020-01-01T00:00:00Z',
          expires_at: '2020-01-01T06:00:00Z',
        },
      }],
    });

    await mount();

    const task = container.querySelector('.cc-history-item');
    expect(task.textContent).toContain('Expired Task');
    expect(task.querySelector('.cc-chat-row-preview')).toBeNull();
    expect(task.textContent).not.toContain('进行中');
    expect(task.textContent).not.toContain('不应继续显示');
  });

  it('rechecks expiry after the status changes and accepts a renewed running lease', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T04:00:00Z'));
    const task = {
      id: 'p2p_7_42', friend_id: 42, name: 'Lease task', is_bot: true,
      task_status: { topic_id: 'p2p_7_42', source_uid: 42, run_id: 'lease-run', state: 'running', updated_at: '2026-07-20T04:00:00Z', expires_at: '2026-07-20T04:00:01Z' },
    };
    api.getConversations.mockResolvedValue({ conversations: [task] });
    await mount();
    expect(container.querySelector('.cc-task-row-status.running')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => wsHandler({ task_status: {
      ...task.task_status, updated_at: '2026-07-20T04:00:02Z', expires_at: '2026-07-20T04:00:01.500Z',
    } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    await act(async () => wsHandler({ task_status: {
      ...task.task_status, updated_at: '2026-07-20T04:00:02.100Z', expires_at: '2026-07-20T04:00:05Z',
    } }));
    expect(container.querySelector('.cc-task-row-status.running')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(container.querySelector('.cc-task-row-status.running')).toBeNull();
    expect(container.querySelector('.cc-task-row-status.completed')).toBeNull();
  });

  it('does not reopen a stale history popover when toggling the sidebar twice', async () => {
    await mount({ compact: true });
    await act(async () => {
      Simulate.focus(container.querySelector('[aria-label="历史任务"]'));
    });
    expect(document.body.querySelector('.cc-compact-history-panel')).toBeTruthy();

    // Render into the same root, as when pressing Ctrl+B twice.
    await mount({ compact: false });
    await mount({ compact: true });
    expect(document.body.querySelector('.cc-compact-history-panel')).toBeNull();
    expect(container.querySelector('[aria-label="历史任务"]').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens global search from the compact sidebar search icon', async () => {
    await mount({ compact: true });

    const trigger = container.querySelector('[aria-label="打开全局搜索"]');
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toBe('');
    expect(trigger.querySelector('kbd')).toBeNull();

    await act(async () => {
      Simulate.click(trigger);
    });

    expect(onOpenSearch).toHaveBeenCalledTimes(1);
  });

  it('creates a project and immediately assigns the selected history task', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Fresh Project Task',
        is_group: false,
        is_bot: true,
      }],
    });
    api.assignProjectTopic.mockRejectedValueOnce(new Error('503'));
    api.createProject.mockResolvedValue({ project: { id: 18, name: 'New Workspace', task_count: 0 } });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Fresh Project Task 更多操作"]'));
    });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="加入项目 Fresh Project Task"]'));
    });
    await act(async () => {
      Simulate.click(document.body.querySelector('[aria-label="选择项目"] .oc-btn-primary'));
    });

    const createDialog = document.body.querySelector('[role="dialog"][aria-label="新建项目"]');
    const input = createDialog.querySelector('[aria-label="项目名称"]');
    await act(async () => {
      Simulate.change(input, { target: { value: 'New Workspace' } });
    });
    await act(async () => {
      Simulate.click(createDialog.querySelector('.oc-btn-primary'));
      await Promise.resolve();
    });

    expect(createDialog.textContent).toContain('项目已创建');
    await act(async () => {
      Simulate.keyDown(input, { key: 'Enter', isComposing: true });
    });
    expect(api.assignProjectTopic).toHaveBeenCalledTimes(1);
    await act(async () => {
      Simulate.keyDown(input, { key: 'Enter' });
      Simulate.click(createDialog.querySelector('.oc-btn-primary'));
    });
    expect(api.assignProjectTopic.mock.calls).toEqual([[18, 'p2p_7_42'], [18, 'p2p_7_42']]);
    expect(api.createProject).toHaveBeenCalledTimes(1);
    expect(api.createProject).toHaveBeenCalledWith('New Workspace');
    expect(api.assignProjectTopic).toHaveBeenCalledWith(18, 'p2p_7_42');
  });

  it('starts a new task with the selected project context from the project menu', async () => {
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 0 }],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Website 项目操作"]'));
    });
    const createTaskItem = Array.from(container.querySelectorAll('.cc-project-action-menu [role="menuitem"]'))
      .find((button) => button.textContent.includes('新建任务'));
    await act(async () => {
      Simulate.click(createTaskItem);
    });

    const dialog = document.body.querySelector('[role="dialog"][aria-label="在Website中新建任务"]');
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('在“Website”中新建任务');
    await act(async () => {
      Simulate.click(dialog.querySelector('.cc-new-task-agent'));
    });

    expect(onStartAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 42 }),
      { projectId: 12, projectName: 'Website' },
    );
  });

  it('multi-selects unassigned tasks and adds them to a project in one action', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Loose Task',
          is_group: false,
          is_bot: true,
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Second Loose Task',
          is_group: false,
          is_bot: true,
        },
        {
          id: 'grp_77',
          group_id: 77,
          name: 'Assigned Task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          project_id: 12,
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 77,
        name: 'Assigned Task',
        kind: 'agent_task',
        is_agent_task: true,
        has_bot: true,
        project_id: 12,
      }],
    });
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 1 }],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Website 项目操作"]'));
    });
    const addTaskItem = Array.from(container.querySelectorAll('.cc-project-action-menu [role="menuitem"]'))
      .find((button) => button.textContent.includes('添加已有任务'));
    await act(async () => {
      Simulate.click(addTaskItem);
    });

    const dialog = document.body.querySelector('[role="dialog"][aria-label="添加已有任务"]');
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Loose Task');
    expect(dialog.textContent).toContain('Second Loose Task');
    expect(dialog.textContent).not.toContain('Assigned Task');
    const taskOptions = Array.from(dialog.querySelectorAll('.cc-project-task-option'));
    const looseTask = taskOptions.find((button) => button.textContent.includes('Loose Task')
      && !button.textContent.includes('Second Loose Task'));
    const secondLooseTask = taskOptions.find((button) => button.textContent.includes('Second Loose Task'));
    await act(async () => {
      Simulate.click(looseTask);
      Simulate.click(secondLooseTask);
    });

    expect(looseTask.getAttribute('aria-pressed')).toBe('true');
    expect(secondLooseTask.getAttribute('aria-pressed')).toBe('true');
    expect(api.assignProjectTopic).not.toHaveBeenCalled();
    expect(dialog.querySelector('.cc-project-picker-actions .oc-btn-primary').textContent).toContain('2');

    await act(async () => {
      Simulate.click(dialog.querySelector('.cc-project-picker-actions .oc-btn-primary'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.assignProjectTopic).toHaveBeenCalledTimes(2);
    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_42');
    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_43');
  });

  it('renames and deletes a project from its row action menu', async () => {
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 0 }],
    });
    window.confirm = vi.fn(() => true);

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Website 项目操作"]'));
    });
    const renameItem = Array.from(container.querySelectorAll('.cc-project-action-menu [role="menuitem"]'))
      .find((button) => button.textContent.includes('更改项目名称'));
    await act(async () => {
      Simulate.click(renameItem);
    });

    const renameDialog = document.body.querySelector('[role="dialog"][aria-label="更改项目名称"]');
    expect(renameDialog).not.toBeNull();
    await act(async () => {
      Simulate.change(renameDialog.querySelector('[aria-label="新的项目名称"]'), { target: { value: 'Website Refresh' } });
    });
    await act(async () => {
      Simulate.click(renameDialog.querySelector('.oc-btn-primary'));
      await Promise.resolve();
    });
    expect(api.renameProject).toHaveBeenCalledWith(12, 'Website Refresh');

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Website 项目操作"]'));
    });
    const deleteItem = Array.from(container.querySelectorAll('.cc-project-action-menu [role="menuitem"]'))
      .find((button) => button.textContent.includes('删除项目'));
    await act(async () => {
      Simulate.click(deleteItem);
      await Promise.resolve();
    });
    expect(window.confirm).toHaveBeenCalled();
    expect(api.deleteProject).toHaveBeenCalledWith(12);
  });

  it('restores a locally hidden task when another entry point activates it again', async () => {
    localStorage.setItem('cc_hidden_history_v1:7', JSON.stringify(['p2p_7_42']));
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Reopened Agent Task',
        is_group: false,
        is_bot: true,
      }],
    });

    await mount({ activeTopic: 'p2p_7_42' });

    expect(container.textContent).toContain('Reopened Agent Task');
    expect(JSON.parse(localStorage.getItem('cc_hidden_history_v1:7'))).toEqual([]);
  });

  it('closes row menus on Escape and outside click', async () => {
    api.getGroups.mockResolvedValue({
      groups: [{ id: 88, name: 'Virtual Team', topic_id: 'grp_88', owner_id: 7 }],
    });
    await mount({ onManageGroup: vi.fn() });

    const trigger = container.querySelector('[aria-label="Virtual Team 更多操作"]');
    await act(async () => {
      Simulate.click(trigger);
    });
    expect(document.querySelector('.cc-chat-action-menu')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('.cc-chat-action-menu')).toBeFalsy();

    await act(async () => {
      Simulate.click(trigger);
    });
    expect(document.querySelector('.cc-chat-action-menu')).toBeTruthy();
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(document.querySelector('.cc-chat-action-menu')).toBeFalsy();
  });

  it.each([620, 480])('keeps all project task actions reachable in a %ipx-high viewport', async (height) => {
    const viewportHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    api.getConversations.mockResolvedValue({ conversations: [{
      id: 'p2p_7_42', friend_id: 42, name: 'Project Task', is_bot: true,
      project_id: 12, project_name: 'Website',
    }] });
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: 'Website', task_count: 1 }] });
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      if (this.classList.contains('cc-chat-action-menu')) {
        return { top: 0, bottom: 332, height: 332, left: 0, right: 184, width: 184 };
      }
      return originalRect.call(this);
    });
    try {
      await mount();
      await act(async () => Simulate.click(container.querySelector('[aria-label="打开项目 Website"]')));
      const trigger = container.querySelector('.cc-project-task-item .v3-history-menu-trigger');
      trigger.getBoundingClientRect = () => ({ top: 278, bottom: 302, height: 24, left: 246, right: 270, width: 24 });
      await act(async () => Simulate.click(trigger));
      const menu = document.querySelector('.cc-sidebar-floating-menu');
      const items = menu.querySelectorAll('[role="menuitem"]');
      expect(items).toHaveLength(7);
      expect(menu.parentElement).toBe(document.body);
      expect(container.querySelector('.cc-chat-action-menu')).toBeNull();
      expect(menu.style.position).toBe('fixed');
      expect(menu.style.overflowY).toBe('auto');
      expect(menu.dataset.placement).toBe(height === 620 ? 'bottom' : 'top');
      const renderedHeight = Math.min(332, parseFloat(menu.style.maxHeight));
      expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8);
      expect(parseFloat(menu.style.top) + renderedHeight).toBeLessThanOrEqual(height - 8);
      await act(async () => Simulate.keyDown(items[0], { key: 'End' }));
      expect(document.activeElement).toBe(items[6]);
      await act(async () => Simulate.keyDown(items[6], { key: 'Escape' }));
      expect(document.querySelector('.cc-sidebar-floating-menu')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      rectSpy.mockRestore();
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewportHeight });
    }
  });

  it('portals a task menu and flips within the viewport rather than the sidebar clip', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Bottom Task',
        is_group: false,
        is_bot: true,
      }],
    });
    await mount();

    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    let triggerTop = window.innerHeight - 50;
    const makeRect = (top, bottom, height = bottom - top) => ({
      top,
      bottom,
      height,
      left: 0,
      right: 320,
      width: 320,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this.classList.contains('v3-chat-list')) return makeRect(0, 500);
      if (this.classList.contains('cc-chat-action-menu')) return makeRect(0, 170, 170);
      if (this.classList.contains('v3-history-menu-trigger')) return makeRect(triggerTop, triggerTop + 28);
      return makeRect(0, 0);
    });

    try {
      const trigger = container.querySelector('.v3-history-menu-trigger');
      await act(async () => {
        Simulate.click(trigger);
      });
      const menu = document.querySelector('.cc-chat-action-menu');
      expect(menu.parentElement).toBe(document.body);
      expect(menu.dataset.placement).toBe('top');
      expect(parseFloat(menu.style.top) + 170).toBeLessThan(window.innerHeight);

      triggerTop = window.innerHeight + 500;
      await act(async () => window.dispatchEvent(new Event('scroll')));
      expect(parseFloat(menu.style.top) + 170).toBeLessThan(window.innerHeight);
      expect(parseFloat(menu.style.maxHeight)).toBeLessThan(window.innerHeight);

      await act(async () => {
        Simulate.click(trigger);
      });
      triggerTop = 100;
      await act(async () => {
        Simulate.click(trigger);
      });
      expect(document.querySelector('.cc-chat-action-menu').dataset.placement).toBe('bottom');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('removes friend agents from the unified assistant task menu', async () => {
    api.getAgents.mockResolvedValue({
      agents: [
        {
          id: 43,
          uid: 43,
          username: 'shared-agent',
          display_name: '共享助手',
          topic_id: 'p2p_7_43',
          relation: 'friend',
          is_owner: false,
        },
      ],
    });
    window.confirm = vi.fn(() => true);

    await mount();

    const actionButton = container.querySelector('[aria-label="共享助手 任务操作"]');
    expect(actionButton).toBeTruthy();
    expect(container.querySelector('[aria-label="移除 共享助手"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(actionButton);
    });

    const actionMenu = document.body.querySelector('[role="menu"][aria-label="共享助手 任务操作"]');
    const menuItems = Array.from(actionMenu.querySelectorAll('[role="menuitem"]'));
    const mobileButton = menuItems.find((item) => item.textContent.includes('移动端使用'));
    const removeButton = menuItems.find((item) => item.textContent.includes('移除助手'));
    expect(mobileButton).toBeTruthy();
    expect(removeButton).toBeTruthy();
    expect(actionMenu.textContent).not.toContain('管理 Agent');

    await act(async () => {
      Simulate.click(removeButton);
      await Promise.resolve();
    });

    expect(api.openAgent).not.toHaveBeenCalled();
    expect(api.removeFriend).toHaveBeenCalledWith(43);
  });

  it('surfaces owned agent friend requests in the assistant section', async () => {
    api.getAgents.mockResolvedValue({
      agents: [
        {
          id: 42,
          uid: 42,
          username: 'dev-agent',
          display_name: 'Dev Agent',
          topic_id: 'p2p_7_42',
          relation: 'owner',
          is_owner: true,
        },
        {
          id: 43,
          uid: 43,
          username: 'shared-agent',
          display_name: '共享助手',
          topic_id: 'p2p_7_43',
          relation: 'friend',
          is_owner: false,
        },
      ],
    });
    api.getPendingRequests.mockImplementation((agentUid = '') => {
      if (String(agentUid) === '42') {
        return Promise.resolve({
          requests: [
            { id: 9, from_user_id: 88, from_username: 'alice', display_name: 'Alice' },
            { id: 10, from_user_id: 89, from_username: 'alice2', display_name: 'Alice' },
          ],
        });
      }
      return Promise.resolve({ requests: [] });
    });

    await mount();

    expect(api.getPendingRequests).toHaveBeenCalledWith(42);
    expect(api.getPendingRequests).not.toHaveBeenCalledWith(43);
    expect(container.textContent).toContain('新的助手好友申请');
    expect(container.textContent).toContain('Alice');
    expect(container.textContent).toContain('申请添加 Dev Agent');

    const rejectButton = container.querySelector('[aria-label="拒绝助手好友申请，UID 88"]');
    await act(async () => {
      Simulate.click(rejectButton);
      await Promise.resolve();
    });

    expect(api.rejectAgentFriend).toHaveBeenCalledWith(42, 88);

    api.rejectAgentFriend.mockClear();

    expect(container.textContent).not.toContain('UID 88');
    const acceptButton = container.querySelector('[aria-label="通过助手好友申请，UID 89"]');
    await act(async () => {
      Simulate.click(acceptButton);
      await Promise.resolve();
    });

    expect(api.acceptAgentFriend).toHaveBeenCalledWith(42, 89);
  });

  it('merges group metadata before classifying a multi-participant Agent task', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_9',
          group_id: 9,
          name: 'Bot Room',
          is_group: true,
          last_time: '2026-06-04T08:00:00Z',
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 9,
        name: 'Bot Room',
        owner_id: 7,
        kind: 'agent_task',
        is_agent_task: true,
        has_bot: true,
        member_count: 3,
        created_at: '2026-06-04T08:00:00Z',
      }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const collaborationTask = container.querySelector('[data-task-kind="collaboration"]');
    expect(collaborationTask).toBeTruthy();
    expect(collaborationTask.textContent).toContain('Bot Room');
    expect(collaborationTask.textContent).toContain('协作');
    expect(collaborationTask.querySelector('svg.lucide-zap')).toBeTruthy();
    expect(container.querySelector('[data-contact-kind="group"]')).toBeFalsy();
  });

  it('renders a one-person and one-Agent task without a collaboration label', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'grp_77',
        group_id: 77,
        name: 'Release Review Task',
        is_group: true,
        has_bot: true,
        is_agent_task: true,
        member_count: 2,
        last_time: '2026-06-04T09:00:00Z',
      }],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 77,
        name: 'Release Review Task',
        owner_id: 7,
        kind: 'agent_task',
        is_agent_task: true,
        has_bot: true,
        member_count: 2,
        created_at: '2026-06-04T09:00:00Z',
      }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const historyRow = container.querySelector('.cc-history-item');
    expect(historyRow?.textContent).toContain('Release Review Task');
    expect(historyRow?.getAttribute('data-task-kind')).toBe('solo');
    expect(historyRow?.querySelector('svg.lucide-zap')).toBeTruthy();
    expect(historyRow?.querySelector('.cc-item-kind')).toBeFalsy();
    const groupRows = Array.from(container.querySelectorAll('.v3-chat-item'))
      .filter((row) => !row.classList.contains('cc-history-item'));
    expect(groupRows.some((row) => row.textContent.includes('Release Review Task'))).toBe(false);
  });

  it('opens the new-task page directly when an inline Agent selector is available', async () => {
    const onNewTask = vi.fn();
    await mount({ onNewTask });
    await act(async () => {
      Simulate.click(container.querySelector('.cc-sidebar-new-task-entry'));
    });
    expect(onNewTask).toHaveBeenCalledWith({ projectId: 0, projectName: '' });
    expect(document.body.querySelector('.cc-new-task-dialog')).toBeNull();
    expect(api.createGroup).not.toHaveBeenCalled();
    expect(onStartAgentTask).not.toHaveBeenCalled();
  });

  it('passes the project to the new-task page without opening a picker dialog', async () => {
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: 'Website', task_count: 0 }] });
    const onNewTask = vi.fn();
    await mount({ onNewTask });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Website 项目操作"]'));
    });
    const item = Array.from(container.querySelectorAll('.cc-project-action-menu [role="menuitem"]'))
      .find((button) => button.textContent.includes('新建任务'));
    await act(async () => Simulate.click(item));
    expect(onNewTask).toHaveBeenCalledWith({ projectId: 12, projectName: 'Website' });
    expect(document.body.querySelector('.cc-new-task-dialog')).toBeNull();
    expect(api.createGroup).not.toHaveBeenCalled();
  });

  it('selects an Agent for a new task without creating anything before the first message', async () => {
    await mount();

    await act(async () => {
      Simulate.click(container.querySelector('.cc-sidebar-primary'));
    });
    await act(async () => {
      Simulate.click(document.body.querySelector('.cc-new-task-agent'));
      await Promise.resolve();
    });

    expect(onStartAgentTask).toHaveBeenCalledWith(expect.objectContaining({
      uid: 42,
      display_name: 'Dev Agent',
    }));
    expect(api.createGroup).not.toHaveBeenCalled();
    expect(api.openAgent).not.toHaveBeenCalled();
    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(document.body.querySelector('.cc-new-task-dialog')).toBeFalsy();
  });

  it('opens the existing new-task picker when the mobile header requests it', async () => {
    await mount({ newTaskRequest: 0 });
    expect(document.body.querySelector('.cc-new-task-dialog')).toBeFalsy();

    await mount({ newTaskRequest: 1 });
    expect(document.body.querySelector('.cc-new-task-dialog')).toBeTruthy();
    expect(document.body.querySelector('.cc-new-task-dialog')?.textContent).toContain('选择 AI 助手开始任务');
  });

  it('does not duplicate global search inside the expanded sidebar tools', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_8',
        friend_id: 8,
        name: 'Alice',
        is_group: false,
        is_bot: false,
      }],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();
    await act(async () => clickSection('联系人'));

    expect(container.querySelector('[aria-label="打开全局搜索"]')).toBeFalsy();
    expect(onOpenSearch).not.toHaveBeenCalled();
    expect(container.querySelector('.cc-contacts-section .cc-section-toggle').getAttribute('aria-expanded')).toBe('false');
  });

  it('temporarily collapses contacts when downward scrolling reaches the projects header', async () => {
    vi.useFakeTimers();
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const contactsSection = container.querySelector('.cc-contacts-section');
    const projectsSection = container.querySelector('.cc-project-section');
    const tasksSection = container.querySelector('.cc-conversation-section');
    const contactsToggle = contactsSection.querySelector('.cc-section-toggle');
    const projectsToggle = projectsSection.querySelector('.cc-section-toggle');
    projectsSection.style.top = '39px';
    tasksSection.style.top = '77px';
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-contact-kind="agent"]')).toBeTruthy();
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => (
        contactsToggle.getAttribute('aria-expanded') === 'true' ? 700 : 560
      ),
    });
    Object.defineProperty(contactsSection, 'offsetTop', {
      configurable: true,
      get: () => list.scrollTop,
    });
    const contactAction = container.querySelector('.cc-agent-menu-trigger');
    contactAction.focus();
    expect(document.activeElement).toBe(contactAction);

    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const makeRect = (top, bottom) => ({
      top,
      bottom,
      height: bottom - top,
      left: 0,
      right: 260,
      width: 260,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this === list) return makeRect(0, 500);
      if (this === contactsSection) return makeRect(0, 36);
      if (this === projectsSection) return makeRect(40, 76);
      if (this === tasksSection) return makeRect(200, 236);
      return makeRect(0, 0);
    });

    try {
      list.scrollTop = 180;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });

      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(420);
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('[data-contact-kind="agent"]')).toBeFalsy();
      expect(list.scrollTop).toBe(40);
      expect(document.activeElement).toBe(contactsToggle);
      expect(localStorage.getItem('cc_sidebar_collapsed_v1:7')).toBeNull();

      list.scrollTop = 24;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('[data-contact-kind="agent"]')).toBeFalsy();

      list.scrollTop = 220;
      await act(async () => {
        Simulate.click(contactsToggle);
        await Promise.resolve();
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('[data-contact-kind="agent"]')).toBeTruthy();
      expect(list.scrollTop).toBe(184);
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(localStorage.getItem('cc_sidebar_collapsed_v1:7')).toBeNull();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('collapses sticky sections at the real reachable scroll end without requiring header overlap', async () => {
    vi.useFakeTimers();
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const contactsSection = container.querySelector('.cc-contacts-section');
    const projectsSection = container.querySelector('.cc-project-section');
    const tasksSection = container.querySelector('.cc-conversation-section');
    const contactsToggle = contactsSection.querySelector('.cc-section-toggle');
    const projectsToggle = projectsSection.querySelector('.cc-section-toggle');
    projectsSection.style.top = '39px';
    tasksSection.style.top = '77px';
    Object.defineProperty(list, 'clientHeight', {
      configurable: true,
      value: 691,
    });
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => {
        const contactsHeight = contactsToggle.getAttribute('aria-expanded') === 'true' ? 140 : 0;
        const projectsHeight = projectsToggle.getAttribute('aria-expanded') === 'true' ? 100 : 0;
        return 890 + contactsHeight + projectsHeight;
      },
    });

    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const makeRect = (top, bottom) => ({
      top,
      bottom,
      height: bottom - top,
      left: 0,
      right: 260,
      width: 260,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this === list) return makeRect(160, 851);
      if (this === contactsSection) return makeRect(162, 198);
      if (this === projectsSection) return makeRect(264.7, 300.7);
      if (this === tasksSection) return makeRect(500, 536);
      return makeRect(0, 0);
    });

    try {
      list.scrollTop = 439;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });

      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(420);
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(list.scrollTop).toBe(299);

      await act(async () => {
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: -80 }));
        await Promise.resolve();
      });
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');

      await act(async () => {
        list.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 80 }));
        await Promise.resolve();
      });
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');

      await act(async () => {
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: 80 }));
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(420);
      });
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(list.scrollTop).toBe(199);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('clears temporary scroll collapse state when compact mode changes', async () => {
    vi.useFakeTimers();
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const contactsSection = container.querySelector('.cc-contacts-section');
    const projectsSection = container.querySelector('.cc-project-section');
    const tasksSection = container.querySelector('.cc-conversation-section');
    const contactsToggle = contactsSection.querySelector('.cc-section-toggle');
    projectsSection.style.top = '39px';
    tasksSection.style.top = '77px';
    Object.defineProperty(list, 'clientHeight', {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      value: 700,
    });
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const makeRect = (top, bottom) => ({
      top,
      bottom,
      height: bottom - top,
      left: 0,
      right: 260,
      width: 260,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this === list) return makeRect(0, 500);
      if (this === contactsSection) return makeRect(0, 36);
      if (this === projectsSection) return makeRect(40, 76);
      if (this === tasksSection) return makeRect(200, 236);
      return makeRect(0, 0);
    });

    try {
      list.scrollTop = 180;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(420);
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');

      await mount({ compact: true });
      expect(container.querySelector('.v3-chat-list')).toBeFalsy();

      await mount({ compact: false });
      const restoredContactsToggle = container.querySelector('.cc-contacts-section .cc-section-toggle');
      expect(restoredContactsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('[data-contact-kind="agent"]')).toBeTruthy();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('does not force an unmeasured sidebar to the top when reopening sections', async () => {
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 0 }],
    });
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const contactsToggle = container.querySelector('.cc-contacts-section .cc-section-toggle');
    const projectsToggle = container.querySelector('.cc-project-section .cc-section-toggle');

    await act(async () => {
      Simulate.click(contactsToggle);
    });
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');

    list.scrollTop = 220;
    await act(async () => {
      Simulate.click(contactsToggle);
      await Promise.resolve();
    });
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-contact-kind="agent"]')).toBeTruthy();
    expect(list.scrollTop).toBe(220);

    await act(async () => {
      Simulate.click(projectsToggle);
    });
    expect(projectsToggle.getAttribute('aria-expanded')).toBe('false');

    list.scrollTop = 220;
    await act(async () => {
      Simulate.click(projectsToggle);
      await Promise.resolve();
    });
    expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.cc-project-row')).toBeTruthy();
    expect(list.scrollTop).toBe(220);
    expect(JSON.parse(localStorage.getItem('cc_sidebar_collapsed_v1:7'))).toEqual({
      conversations: false,
      contacts: false,
      projects: false,
    });
  });

  it('does not auto-collapse contacts while scrolling upward at the sticky boundary', async () => {
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const contactsSection = container.querySelector('.cc-contacts-section');
    const projectsSection = container.querySelector('.cc-project-section');
    const contactsToggle = contactsSection.querySelector('.cc-section-toggle');
    let projectsTop = 120;
    projectsSection.style.top = '39px';
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const makeRect = (top, bottom) => ({
      top,
      bottom,
      height: bottom - top,
      left: 0,
      right: 260,
      width: 260,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this === list) return makeRect(0, 500);
      if (this === contactsSection) return makeRect(0, 36);
      if (this === projectsSection) return makeRect(projectsTop, projectsTop + 36);
      return makeRect(220, 256);
    });

    try {
      list.scrollTop = 100;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });
      projectsTop = 40;
      list.scrollTop = 60;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });

      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('[data-contact-kind="agent"]')).toBeTruthy();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('keeps contacts open at the bottom when it is the only expanded section', async () => {
    vi.useFakeTimers();
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const conversationsToggle = container.querySelector('.cc-conversation-section .cc-section-toggle');
    const contactsToggle = container.querySelector('.cc-contacts-section .cc-section-toggle');
    const projectsToggle = container.querySelector('.cc-project-section .cc-section-toggle');
    await act(async () => {
      Simulate.click(conversationsToggle);
      Simulate.click(projectsToggle);
    });
    expect(conversationsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(projectsToggle.getAttribute('aria-expanded')).toBe('false');

    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 900 });
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const makeRect = (top, bottom) => ({
      top, bottom, height: bottom - top, left: 0, right: 260, width: 260, x: 0, y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this === list) return makeRect(0, 500);
      if (this === container.querySelector('.cc-contacts-section')) return makeRect(0, 36);
      if (this === container.querySelector('.cc-project-section')) return makeRect(40, 76);
      if (this === container.querySelector('.cc-conversation-section')) return makeRect(80, 116);
      return makeRect(0, 0);
    });

    try {
      list.scrollTop = 400;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }));
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('temporarily collapses projects after contacts while preserving real focused-row scrolling', async () => {
    vi.useFakeTimers();
    api.getProjects.mockResolvedValue({
      projects: [{ id: 12, name: 'Website', task_count: 0 }],
    });
    await mount();

    const list = container.querySelector('.v3-chat-list');
    const contactsSection = container.querySelector('.cc-contacts-section');
    const projectsSection = container.querySelector('.cc-project-section');
    const tasksSection = container.querySelector('.cc-conversation-section');
    const contactsToggle = contactsSection.querySelector('.cc-section-toggle');
    const projectsToggle = projectsSection.querySelector('.cc-section-toggle');
    projectsSection.style.top = '39px';
    tasksSection.style.top = '77px';
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => {
        const contactsHeight = contactsToggle.getAttribute('aria-expanded') === 'true' ? 140 : 0;
        const projectsHeight = projectsToggle.getAttribute('aria-expanded') === 'true' ? 100 : 0;
        return 500 + contactsHeight + projectsHeight;
      },
    });
    expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.cc-project-row')).toBeTruthy();

    let projectsTop = 40;
    let tasksTop = 200;
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const makeRect = (top, bottom) => ({
      top,
      bottom,
      height: bottom - top,
      left: 0,
      right: 260,
      width: 260,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.getBoundingClientRect = vi.fn(function getBoundingClientRect() {
      if (this === list) return makeRect(0, 500);
      if (this === contactsSection) return makeRect(0, 36);
      if (this === projectsSection) return makeRect(projectsTop, projectsTop + 36);
      if (this === tasksSection) return makeRect(tasksTop, tasksTop + 36);
      return makeRect(0, 0);
    });

    try {
      list.scrollTop = 180;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });

      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(420);
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(list.scrollTop).toBe(40);
      expect(localStorage.getItem('cc_sidebar_collapsed_v1:7')).toBeNull();

      const projectOpenButton = container.querySelector('.cc-project-item');
      await act(async () => {
        Simulate.click(projectOpenButton);
      });
      projectOpenButton.focus();
      expect(document.activeElement).toBe(projectOpenButton);

      projectsTop = 38;
      tasksTop = 78;
      list.scrollTop = 160;
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });

      expect(contactsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(420);
      });
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('.cc-project-row')).toBeFalsy();
      expect(list.scrollTop).toBe(60);
      expect(document.activeElement).toBe(projectsToggle);
      expect(localStorage.getItem('cc_sidebar_collapsed_v1:7')).toBeNull();

      list.scrollTop = 0;
      await act(async () => {
        // Two wheel events can arrive before React commits the first reveal.
        // The second event must still advance from projects to contacts.
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: -80 }));
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: -80 }));
        await Promise.resolve();
      });
      expect(contactsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('.cc-project-row')).toBeTruthy();
      expect(list.scrollTop).toBe(0);
      expect(localStorage.getItem('cc_sidebar_collapsed_v1:7')).toBeNull();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  it('restores collapsed sections after remounting the sidebar', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Alice',
          is_group: false,
          is_bot: false,
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    expect(container.textContent).toContain('Alice');
    await act(async () => {
      clickSection('联系人');
    });
    expect(container.textContent).not.toContain('Alice');
    expect(localStorage.getItem('cc_sidebar_collapsed_v1:7')).toContain('"contacts":true');

    await remount();

    expect(container.textContent).toContain('任务');
    expect(container.textContent).not.toContain('Alice');
  });

  it('keeps the contacts section title text-only', async () => {
    await mount();

    const contactsToggle = Array.from(container.querySelectorAll('.cc-section-toggle'))
      .find((button) => button.textContent.includes('联系人'));
    expect(contactsToggle).toBeTruthy();
    expect(contactsToggle.querySelector('svg.lucide-user-round')).toBeFalsy();
    expect(contactsToggle.querySelector('svg.lucide-message-square')).toBeFalsy();
  });

  it('portals the new-task dialog outside the sidebar container', async () => {
    await mount();

    await act(async () => {
      Simulate.click(container.querySelector('.cc-sidebar-primary'));
    });

    expect(container.querySelector('.cc-new-task-dialog')).toBeFalsy();
    expect(document.body.querySelector('.cc-new-task-dialog')).toBeTruthy();
  });

  it('places additional sidebar tools directly after new task', async () => {
    await mount({
      additionalSidebarTools: (
        <>
          <button type="button" className="cc-sidebar-primary cc-sidebar-skillhub-entry">
            SkillHub
          </button>
        </>
      ),
    });

    const toolLabels = Array.from(container.querySelectorAll('.cc-sidebar-tools > button'))
      .map((button) => button.textContent.trim());
    expect(toolLabels).toEqual(['新建任务', 'SkillHub']);
  });

  it('shows the four compact navigation tools and recent Agent tasks in a history menu', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Recent assistant',
          is_group: false,
          is_bot: true,
          last_time: '2026-07-16T08:00:00Z',
        },
      ],
    });

    await mount({
      compact: true,
      additionalSidebarTools: <button type="button" aria-label="打开 SkillHub">SkillHub</button>,
    });

    expect(container.querySelector('[aria-label="新建任务"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="打开全局搜索"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="打开 SkillHub"]')).toBeTruthy();
    const historyButton = container.querySelector('[aria-label="历史任务"]');
    expect(historyButton).toBeTruthy();
    expect(container.querySelector('.cc-sidebar-tools')).toBeFalsy();

    await act(async () => {
      Simulate.focus(historyButton);
    });
    expect(document.body.querySelector('.cc-compact-history-panel')?.textContent).toContain('Recent assistant');
    const recentButton = document.body.querySelector('[aria-label="打开任务：Recent assistant"]');
    expect(recentButton).toBeTruthy();

    const recentLabel = recentButton.querySelector('.cc-compact-history-label');
    Object.defineProperty(recentLabel, 'scrollWidth', { configurable: true, value: 260 });
    Object.defineProperty(recentLabel, 'clientWidth', { configurable: true, value: 120 });
    await act(async () => {
      Simulate.mouseEnter(recentButton);
    });
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('Recent assistant');
    expect(recentButton.getAttribute('aria-describedby')).toBe('cc-compact-history-tooltip');

    await act(async () => {
      Simulate.mouseLeave(recentButton);
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(recentButton);
    });

    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'p2p_7_42',
      name: 'Recent assistant',
    }));

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="新建任务"]'));
    });

    expect(document.body.querySelector('.cc-new-task-dialog')).toBeTruthy();
  });

  it('shows project and unassigned tasks together in compact mode by global recency', async () => {
    localStorage.setItem('cc_pinned_history_v1:7', JSON.stringify(['p2p_7_43']));
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Newest project task',
          is_group: false,
          is_bot: true,
          project_id: 12,
          project_name: 'Website',
          last_time: '2026-07-20T08:03:00Z',
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Pinned older task',
          is_group: false,
          is_bot: true,
          last_time: '2026-07-20T08:01:00Z',
        },
        {
          id: 'p2p_7_44',
          friend_id: 44,
          name: 'Middle unassigned task',
          is_group: false,
          is_bot: true,
          last_time: '2026-07-20T08:02:00Z',
        },
      ],
    });

    await mount({ compact: true });

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="历史任务"]'));
    });
    const compactTasks = Array.from(document.body.querySelectorAll('.cc-compact-history-item'));
    expect(compactTasks.map((button) => button.getAttribute('aria-label'))).toEqual([
      '打开任务：Newest project task',
      '打开任务：Middle unassigned task',
      '打开任务：Pinned older task',
    ]);
  });

  it('shows task states on compact avatars and dismisses a terminal state when opened', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_101',
          name: 'Running task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:04:00Z',
          task_status: { state: 'running', updated_at: '2026-07-20T08:04:00Z' },
        },
        {
          id: 'grp_102',
          name: 'Completed task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:03:00Z',
          task_status: { state: 'completed', updated_at: '2026-07-20T08:03:00Z' },
        },
        {
          id: 'grp_103',
          name: 'Failed task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:02:00Z',
          task_status: { state: 'failed', updated_at: '2026-07-20T08:02:00Z' },
        },
        {
          id: 'grp_104',
          name: 'Stopped task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:01:00Z',
          task_status: { state: 'stale', updated_at: '2026-07-20T08:01:00Z' },
        },
      ],
    });

    await mount({ compact: true });

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="历史任务"]'));
    });
    const buttonFor = (name) => Array.from(document.body.querySelectorAll('.cc-compact-history-item'))
      .find((button) => button.getAttribute('aria-label')?.endsWith(name));
    const runningButton = buttonFor('Running task');
    const completedButton = buttonFor('Completed task');
    const failedButton = buttonFor('Failed task');
    const stoppedButton = buttonFor('Stopped task');
    expect(runningButton).toBeTruthy();
    expect(completedButton).toBeTruthy();
    expect(failedButton).toBeTruthy();
    expect(stoppedButton).toBeTruthy();

    await act(async () => {
      Simulate.click(completedButton);
      await Promise.resolve();
    });
    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({ name: 'Completed task' }));
  });

  it('exposes task status labels in compact history entries', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_running',
          name: 'Running history task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:04:00Z',
          task_status: { state: 'running', updated_at: '2026-07-20T08:04:00Z' },
        },
        {
          id: 'grp_completed',
          name: 'Completed history task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:03:00Z',
          task_status: { state: 'completed', updated_at: '2026-07-20T08:03:00Z' },
        },
        {
          id: 'grp_failed',
          name: 'Failed history task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:02:00Z',
          task_status: { state: 'failed', updated_at: '2026-07-20T08:02:00Z' },
        },
        {
          id: 'grp_stale',
          name: 'Stale history task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:01:00Z',
          task_status: { state: 'stale', updated_at: '2026-07-20T08:01:00Z' },
        },
        {
          id: 'grp_cancelled',
          name: 'Cancelled history task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          last_time: '2026-07-20T08:00:00Z',
          task_status: { state: 'cancelled', updated_at: '2026-07-20T08:00:00Z' },
        },
      ],
    });

    await mount({ compact: true });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="历史任务"]'));
    });

    const statusFor = (name) => Array.from(document.body.querySelectorAll('.cc-compact-history-item'))
      .find((button) => button.getAttribute('aria-label')?.endsWith(name))
      ?.querySelector('[role="status"]');
    expect(statusFor('Running history task')?.getAttribute('aria-label')).toBe('任务进行中');
    expect(statusFor('Completed history task')?.getAttribute('aria-label')).toBe('任务已完成');
    expect(statusFor('Failed history task')?.getAttribute('aria-label')).toBe('任务执行失败');
    expect(statusFor('Stale history task')?.getAttribute('aria-label')).toBe('任务已自动中止');
    expect(statusFor('Cancelled history task')?.getAttribute('aria-label')).toBe('任务已中止');
    expect(statusFor('Cancelled history task')?.className).toContain('cancelled');
  });

  it('opens existing assistant dialogs from the redundant settings entries', async () => {
    await mount();
    await act(async () => window.dispatchEvent(new Event('cc:open-agent-manager')));
    expect(document.querySelector('[data-testid="agent-store-modal"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="agent-store-modal"]').dataset.initialAgentId).toBe('');
    await act(async () => window.dispatchEvent(new CustomEvent('cc:open-agent-manager', {
      detail: { agentId: '42' },
    })));
    expect(document.querySelector('[data-testid="agent-store-modal"]').dataset.initialAgentId).toBe('42');
    await act(async () => window.dispatchEvent(new Event('cc:open-add-assistant')));
    expect(document.querySelector('[data-testid="agent-store-modal"]')).toBeNull();
    expect(document.querySelector('[data-testid="add-friend-modal"]').dataset.initialFocus).toBe('invite');
  });

  it('collects contact creation actions in one accessible menu and closes it appropriately', async () => {
    await mount();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="联系人更多操作"]'));
    });

    let menu = document.querySelector('[role="menu"][aria-label="联系人操作"]');
    expect(menu).toBeTruthy();
    expect(container.querySelector('[aria-label="联系人更多操作"]').getAttribute('aria-expanded')).toBe('true');
    const menuItems = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    expect(menuItems.map((item) => item.textContent.trim())).toEqual(['添加好友/助手', '创建群组', 'Agent 助手']);
    expect(menuItems[0].querySelector('.lucide-user-plus')).toBeTruthy();
    expect(menuItems[1].querySelector('.lucide-users')).toBeTruthy();
    expect(menuItems[2].querySelector('.lucide-assistant-badge')).toBeTruthy();

    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(document.querySelector('[role="menu"][aria-label="联系人操作"]')).toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="联系人更多操作"]'));
    });
    menu = document.querySelector('[role="menu"][aria-label="联系人操作"]');
    await act(async () => {
      Simulate.click(Array.from(menu.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent.includes('添加好友')));
    });
    expect(document.querySelector('[role="menu"][aria-label="联系人操作"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="add-friend-modal"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(document.body.querySelector('[data-testid="add-friend-modal"] button'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="联系人更多操作"]'));
    });
    menu = document.querySelector('[role="menu"][aria-label="联系人操作"]');
    await act(async () => {
      Simulate.click(Array.from(menu.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent.includes('Agent 助手')));
    });
    expect(document.querySelector('[role="menu"][aria-label="联系人操作"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="agent-store-modal"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(Array.from(document.body.querySelectorAll('[data-testid="agent-store-modal"] button'))
        .find((button) => button.textContent.includes('关闭助手管理')));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="联系人更多操作"]'));
    });
    menu = document.querySelector('[role="menu"][aria-label="联系人操作"]');
    await act(async () => {
      Simulate.click(Array.from(menu.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent.includes('创建群组')));
    });
    expect(container.querySelector('[data-testid="create-group-modal"]')).toBeFalsy();
    expect(document.body.querySelector('[data-testid="create-group-modal"]')).toBeTruthy();
    expect(document.querySelector('[role="menu"][aria-label="联系人操作"]')).toBeNull();
  });

  it('removes an ordinary friend from the friend row menu', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Alice',
          is_group: false,
          is_bot: false,
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    window.confirm = vi.fn(() => true);

    await mount({ activeTopic: 'p2p_7_8' });

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Alice 联系人操作"]'));
    });
    const removeButton = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent.includes('删除好友'));
    expect(removeButton).toBeTruthy();

    await act(async () => {
      Simulate.click(removeButton);
      await Promise.resolve();
    });

    expect(api.removeFriend).toHaveBeenCalledWith(8);
    expect(onSelectTopic).toHaveBeenCalledWith(null);
  });

  it('uses native sibling buttons for opening tasks, friends and groups without nested controls', async () => {
    api.getConversations.mockResolvedValue({ conversations: [{ id: 'p2p_7_42', friend_id: 42, name: 'Keyboard Task', is_bot: true }] });
    api.getFriends.mockResolvedValue({ friends: [{ id: 8, username: 'alice', display_name: 'Alice' }] });
    api.getGroups.mockResolvedValue({ groups: [{ id: 88, name: 'Keyboard Group', topic_id: 'grp_88', owner_id: 7 }] });
    await mount({ activeTopic: 'p2p_7_42' });
    for (const name of ['Keyboard Task', 'Alice', 'Keyboard Group']) {
      const primary = container.querySelector(`button.cc-sidebar-row-main[aria-label="打开 ${name}"]`);
      expect(primary).not.toBeNull();
      expect(primary.tabIndex).toBe(0);
      expect(primary.querySelector('button, input, a')).toBeNull();
      expect(primary.closest('.cc-sidebar-item-row').querySelector('.cc-chat-row-actions')).not.toBeNull();
      primary.focus();
      expect(document.activeElement).toBe(primary);
      await act(async () => primary.click());
    }
    expect(container.querySelector('[aria-label="打开 Keyboard Task"]').getAttribute('aria-current')).toBe('page');
    expect(onSelectTopic).toHaveBeenCalledTimes(3);
  });

  it('portals a friend menu at the viewport edge and restores keyboard focus', async () => {
    api.getFriends.mockResolvedValue({ friends: [{ id: 8, username: 'alice', display_name: 'Alice' }] });
    await mount();
    const trigger = container.querySelector('[aria-label="Alice 联系人操作"]');
    trigger.getBoundingClientRect = () => ({ top: window.innerHeight - 40, bottom: window.innerHeight - 8, left: 260, right: 292, width: 32, height: 32 });
    await act(async () => Simulate.click(trigger));
    const menu = document.querySelector('.cc-sidebar-floating-menu[aria-label="Alice 操作"]');
    expect(menu.parentElement).toBe(document.body);
    expect(menu.dataset.placement).toBe('top');
    expect(menu.style.position).toBe('fixed');
    const items = menu.querySelectorAll('[role="menuitem"]');
    expect(document.activeElement).toBe(items[0]);
    await act(async () => Simulate.keyDown(items[0], { key: 'End' }));
    expect(document.activeElement).toBe(items[items.length - 1]);
    await act(async () => Simulate.keyDown(items[items.length - 1], { key: 'Escape' }));
    expect(document.querySelector('.cc-sidebar-floating-menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onSelectTopic).not.toHaveBeenCalled();
  });

  it('waits for visible menu positioning before initial focus and does not steal it on reposition', async () => {
    const originalFocus = HTMLElement.prototype.focus;
    const hiddenFocusAttempts = [];
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function browserLikeFocus(options) {
      if (this.closest('.cc-sidebar-floating-menu')?.style.visibility === 'hidden') {
        hiddenFocusAttempts.push(this);
        return;
      }
      originalFocus.call(this, options);
    });
    api.getFriends.mockResolvedValue({ friends: [{ id: 8, username: 'alice', display_name: 'Alice' }] });
    await mount();
    const trigger = container.querySelector('[aria-label="Alice 联系人操作"]');
    trigger.focus();
    await act(async () => Simulate.click(trigger));
    const menu = document.querySelector('.cc-sidebar-floating-menu[aria-label="Alice 操作"]');
    const items = menu.querySelectorAll('[role="menuitem"]');
    expect(hiddenFocusAttempts).toHaveLength(0);
    expect(menu.style.visibility).toBe('visible');
    expect(document.activeElement).toBe(items[0]);
    await act(async () => Simulate.keyDown(items[0], { key: 'End' }));
    expect(document.activeElement).toBe(items[items.length - 1]);
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(document.activeElement).toBe(items[items.length - 1]);
  });

  it('blocks an ordinary friend from the friend row menu', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_9',
          friend_id: 9,
          name: 'Bob',
          is_group: false,
          is_bot: false,
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 9, username: 'bob', display_name: 'Bob' }],
    });
    window.confirm = vi.fn(() => true);

    await mount();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Bob 联系人操作"]'));
    });
    const blockButton = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent.includes('拉黑好友'));
    expect(blockButton).toBeTruthy();

    await act(async () => {
      Simulate.click(blockButton);
      await Promise.resolve();
    });

    expect(api.blockUser).toHaveBeenCalledWith(9);
  });

  it('keeps a human-only group in tasks with collaboration styling and group actions', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_9',
          group_id: 9,
          name: '查云端log',
          is_group: true,
          latest_seq: 88,
        },
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Dev Agent',
          is_group: false,
          is_bot: true,
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        {
          id: 9,
          name: '查云端log',
          owner_id: 7,
          member_count: 2,
        },
      ],
    });

    const onManageGroup = vi.fn();
    await mount({ onManageGroup });

    const sections = Array.from(container.querySelectorAll('.cc-top-level-section > .cc-section-toggle'))
      .map((node) => node.textContent.trim());
    expect(sections).toEqual(['历史任务', '联系人', '项目']);

    const groupItem = container.querySelector('[data-task-kind="collaboration"]');
    expect(groupItem).toBeTruthy();
    expect(groupItem.textContent).toContain('查云端log');
    expect(groupItem.textContent).toContain('协作');
    expect(groupItem.querySelector('svg.lucide-zap')).toBeTruthy();
    expect(groupItem.querySelector('.cc-item-kind')?.textContent).toBe('协作');
    expect(container.querySelector('[data-contact-kind="group"]')).toBeFalsy();
    expect(container.querySelector('[data-conversation-kind="group"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(groupItem);
      await Promise.resolve();
    });

    expect(onSelectTopic).toHaveBeenCalledWith(expect.objectContaining({
      topicId: 'grp_9',
      name: '查云端log',
      isGroup: true,
      groupId: 9,
      avatar_url: undefined,
      hasBot: false,
      isAgentTask: false,
      memberCount: 2,
    }));

    await act(async () => {
      Simulate.click(groupItem.querySelector('[aria-label="查云端log 更多操作"]'));
    });
    expect(document.querySelector('[aria-label="查云端log 协作管理"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="删除任务 查云端log"]')).toBeTruthy();
  });

  it('orders group and Agent tasks together while ordering people independently', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Old Agent',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-04T08:00:00Z',
          latest_seq: 999,
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'New Agent',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-06T08:00:00Z',
          latest_seq: 10,
        },
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Old Friend',
          is_group: false,
          is_bot: false,
          last_time: '2026-06-03T08:00:00Z',
          latest_seq: 50,
        },
        {
          id: 'p2p_7_9',
          friend_id: 9,
          name: 'New Friend',
          is_group: false,
          is_bot: false,
          last_time: '2026-06-05T08:00:00Z',
          latest_seq: 1,
        },
        {
          id: 'grp_20',
          group_id: 20,
          name: 'Old Group',
          is_group: true,
          last_time: '2026-06-02T08:00:00Z',
          latest_seq: 1000,
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        {
          id: 20,
          name: 'Old Group',
          owner_id: 7,
          created_at: '2026-06-02T08:00:00Z',
        },
        {
          id: 21,
          name: 'New Empty Group',
          owner_id: 7,
          created_at: '2026-06-07T08:00:00Z',
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [
        { id: 8, username: 'old-friend', display_name: 'Old Friend' },
        { id: 9, username: 'new-friend', display_name: 'New Friend' },
      ],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const taskText = Array.from(container.querySelectorAll('[data-conversation-kind="agent"]'))
      .map((row) => row.textContent)
      .join('|');
    const expectedTaskOrder = ['New Empty Group', 'New Agent', 'Old Agent', 'Old Group'];
    expectedTaskOrder.slice(1).forEach((name, index) => {
      expect(taskText.indexOf(expectedTaskOrder[index])).toBeLessThan(taskText.indexOf(name));
    });

    const contactText = Array.from(container.querySelectorAll('.cc-contact-item'))
      .map((row) => row.textContent)
      .join('|');
    const expectedContactOrder = ['New Friend', 'Old Friend'];
    expectedContactOrder.slice(1).forEach((name, index) => {
      expect(contactText.indexOf(expectedContactOrder[index])).toBeLessThan(contactText.indexOf(name));
    });
  });

  it('keeps human contacts above agents and distinguishes contact kinds with leading icons', async () => {
    api.getFriends.mockResolvedValue({
      friends: [
        { id: 8, username: 'zoe', display_name: 'Zoe Friend' },
        { id: 9, username: 'alice', display_name: 'Alice Friend' },
      ],
    });
    api.getAgents.mockResolvedValue({
      agents: [
        { id: 42, uid: 42, username: 'alpha-agent', display_name: 'Alpha Agent', relation: 'owner', is_owner: true },
        { id: 43, uid: 43, username: 'beta-agent', display_name: 'Beta Agent', relation: 'friend' },
      ],
    });

    await mount();

    const contactRows = Array.from(container.querySelectorAll('.cc-contact-item'));
    expect(contactRows.map((row) => row.getAttribute('data-contact-kind'))).toEqual([
      'friend',
      'friend',
      'agent',
      'agent',
    ]);
    contactRows.forEach((row) => {
      expect(row.classList.contains('cc-sidebar-item-row')).toBe(true);
      expect(row.dataset.sidebarLevel).toBe('1');
      expect(row.querySelector('.cc-item-kind')).toBeFalsy();
      expect(row.querySelector('.cc-sidebar-row-trailing')).toBeTruthy();
    });
    contactRows.filter((row) => row.dataset.contactKind === 'friend').forEach((row) => {
      expect(row.querySelector('svg.cc-friend-contact-icon')).toBeTruthy();
      expect(row.querySelector('.v3-status-dot')).toBeFalsy();
    });
    contactRows.filter((row) => row.dataset.contactKind === 'agent').forEach((row) => {
      expect(row.querySelector('.cc-agent-row-trailing > .cc-sidebar-row-actions.v3-agent-row-actions')).toBeTruthy();
    });
  });

  it('does not render an Agent as a friend when the friends payload omits its bot marker', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Virtual Catsco',
          is_group: false,
          is_bot: false,
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [
        { id: 8, username: 'alice', display_name: 'Alice' },
        { id: 43, username: 'virtual-catsco', display_name: 'Virtual Catsco' },
        { id: 44, username: 'saturday', display_name: 'Saturday', is_bot: true },
      ],
    });
    api.getAgents.mockResolvedValue({
      agents: [
        { id: 43, uid: 43, username: 'virtual-catsco', display_name: 'Virtual Catsco', relation: 'friend' },
        { id: 44, uid: 44, username: 'saturday', display_name: 'Saturday', relation: 'friend' },
      ],
    });

    await mount();

    const contactRows = Array.from(container.querySelectorAll('.cc-contact-item'));
    expect(contactRows.map((row) => row.getAttribute('data-contact-kind'))).toEqual([
      'friend',
      'agent',
      'agent',
    ]);
    expect(contactRows.filter((row) => row.textContent.includes('Virtual Catsco'))).toHaveLength(1);
    expect(contactRows.filter((row) => row.textContent.includes('Saturday'))).toHaveLength(1);
    expect(contactRows.find((row) => row.textContent.includes('Virtual Catsco'))?.dataset.contactKind).toBe('agent');
    expect(contactRows.find((row) => row.textContent.includes('Saturday'))?.dataset.contactKind).toBe('agent');
  });

  it('keeps pinned group chats above newer group activity and persists the choice', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_20',
          group_id: 20,
          name: 'Old Group',
          is_group: true,
          last_time: '2026-06-02T08:00:00Z',
          latest_seq: 1,
        },
        {
          id: 'grp_21',
          group_id: 21,
          name: 'Busy Group',
          is_group: true,
          last_time: '2026-06-08T08:00:00Z',
          latest_seq: 20,
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        { id: 20, name: 'Old Group', owner_id: 7, created_at: '2026-06-02T08:00:00Z' },
        { id: 21, name: 'Busy Group', owner_id: 7, created_at: '2026-06-08T08:00:00Z' },
      ],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    expect(container.textContent.indexOf('Busy Group')).toBeLessThan(container.textContent.indexOf('Old Group'));

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="Old Group 更多操作"]'));
    });
    const pinOldGroup = container.querySelector('button[aria-label="置顶任务 Old Group"]');
    expect(pinOldGroup).toBeTruthy();
    await act(async () => {
      Simulate.click(pinOldGroup);
      await Promise.resolve();
    });

    expect(container.textContent.indexOf('Old Group')).toBeLessThan(container.textContent.indexOf('Busy Group'));

    await remount();

    expect(container.textContent.indexOf('Old Group')).toBeLessThan(container.textContent.indexOf('Busy Group'));
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="Old Group 更多操作"]'));
    });
    expect(container.querySelector('button[aria-label="取消置顶任务 Old Group"]')).toBeTruthy();
  });

  it('keeps pinned history tasks above newer tasks and persists the choice independently', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Old Agent Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-02T08:00:00Z',
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Busy Agent Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-08T08:00:00Z',
        },
      ],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    expect(container.textContent.indexOf('Busy Agent Task')).toBeLessThan(container.textContent.indexOf('Old Agent Task'));
    const pinOldTask = container.querySelector('button[aria-label="置顶任务 Old Agent Task"]');
    expect(pinOldTask).toBeTruthy();

    await act(async () => {
      Simulate.click(pinOldTask);
      await Promise.resolve();
    });

    expect(onSelectTopic).not.toHaveBeenCalled();
    expect(container.textContent.indexOf('Old Agent Task')).toBeLessThan(container.textContent.indexOf('Busy Agent Task'));
    expect(JSON.parse(localStorage.getItem('cc_pinned_history_v1:7'))).toEqual(['p2p_7_42']);
    expect(localStorage.getItem('cc_pinned_groups_v1:7')).toBeNull();

    await remount();

    expect(container.textContent.indexOf('Old Agent Task')).toBeLessThan(container.textContent.indexOf('Busy Agent Task'));
    expect(container.querySelector('button[aria-label="取消置顶任务 Old Agent Task"]')).toBeTruthy();
  });

  it('groups row times and controls in shared trailing and actions containers', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Agent Task',
          is_group: false,
          is_bot: true,
          last_time: '2026-06-08T08:00:00Z',
        },
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Alice',
          is_group: false,
          is_bot: false,
          last_time: '2026-06-07T08:00:00Z',
        },
        {
          id: 'grp_20',
          group_id: 20,
          name: 'Team Room',
          is_group: true,
          last_time: '2026-06-06T08:00:00Z',
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [{ id: 20, name: 'Team Room', owner_id: 7, created_at: '2026-06-06T08:00:00Z' }],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const historyRow = container.querySelector('.cc-history-item');
    const friendRow = container.querySelector('.v3-friend-chat-item');
    const groupRow = Array.from(container.querySelectorAll('.v3-chat-item'))
      .find((row) => row.textContent.includes('Team Room'));

    [historyRow, friendRow, groupRow].forEach((row) => {
      expect(row).toBeTruthy();
      expect(row.classList.contains('cc-sidebar-item-row')).toBe(true);
      expect(row.dataset.sidebarLevel).toBe('1');
      const trailing = row.querySelector('.cc-chat-row-trailing');
      expect(trailing).toBeTruthy();
      expect(trailing.classList.contains('cc-sidebar-row-trailing')).toBe(true);
      expect(trailing.querySelector('.cc-chat-row-time')).toBeTruthy();
      expect(trailing.querySelector('.cc-sidebar-row-actions')).toBeTruthy();
    });

    expect(historyRow.querySelector('.cc-chat-row-actions .v3-history-menu-trigger')).toBeTruthy();
    expect(friendRow.querySelector('.cc-chat-row-actions .v3-friend-menu-trigger')).toBeTruthy();
    expect(groupRow.querySelector('.cc-chat-row-actions .v3-history-menu-trigger')).toBeTruthy();

    await act(async () => {
      Simulate.click(friendRow.querySelector('.v3-friend-menu-trigger'));
    });
    const friendMenu = document.querySelector('.cc-sidebar-floating-menu');
    expect(friendMenu).toBeTruthy();
    expect(friendRow.querySelector('.cc-chat-row-trailing').contains(friendMenu)).toBe(false);
  });

  it('falls back to created_at when direct conversations have no last_time', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Older Agent',
          is_group: false,
          is_bot: true,
          created_at: '2026-06-04T08:00:00Z',
          latest_seq: 999,
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Newer Agent',
          is_group: false,
          is_bot: true,
          created_at: '2026-06-06T08:00:00Z',
          latest_seq: 1,
        },
      ],
    });
    api.getGroups.mockResolvedValue({ groups: [] });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const text = container.textContent;
    expect(text.indexOf('Newer Agent')).toBeLessThan(text.indexOf('Older Agent'));
  });

  it('falls back to latest_seq when timestamps are equal', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_8',
          friend_id: 8,
          name: 'Higher Seq Friend',
          is_group: false,
          is_bot: false,
          last_time: '2026-06-05T08:00:00Z',
          latest_seq: 20,
        },
        {
          id: 'p2p_7_9',
          friend_id: 9,
          name: 'Lower Seq Friend',
          is_group: false,
          is_bot: false,
          last_time: '2026-06-05T08:00:00Z',
          latest_seq: 10,
        },
      ],
    });
    api.getFriends.mockResolvedValue({
      friends: [
        { id: 8, username: 'higher-seq', display_name: 'Higher Seq Friend' },
        { id: 9, username: 'lower-seq', display_name: 'Lower Seq Friend' },
      ],
    });
    api.getGroups.mockResolvedValue({ groups: [] });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const text = container.textContent;
    expect(text.indexOf('Higher Seq Friend')).toBeLessThan(text.indexOf('Lower Seq Friend'));
  });

  it('preserves group metadata time when conversation payload has no usable timestamp', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_20',
          group_id: 20,
          name: 'Older Group',
          is_group: true,
          latest_seq: 999,
          last_time: 'not-a-date',
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        {
          id: 20,
          name: 'Older Group',
          owner_id: 7,
          created_at: '2026-06-02T08:00:00Z',
        },
        {
          id: 21,
          name: 'Newer Empty Group',
          owner_id: 7,
          created_at: '2026-06-07T08:00:00Z',
        },
      ],
    });
    api.getAgents.mockResolvedValue({ agents: [] });

    await mount();

    const text = container.textContent;
    expect(text.indexOf('Newer Empty Group')).toBeLessThan(text.indexOf('Older Group'));
  });

  it('lets live offline status override stale agent API online state', async () => {
    await mount({ onlineUsers: { 42: false } });

    const agentItem = Array.from(container.querySelectorAll('.v3-chat-item'))
      .find((node) => node.textContent.includes('Dev Agent'));
    expect(agentItem).toBeTruthy();
    expect(agentItem.querySelector('svg.cc-agent-contact-icon.offline')).toBeTruthy();
    expect(agentItem.querySelector('.v3-status-dot')).toBeFalsy();
  });

  it('uses live Agent presence for a direct task icon', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_42',
        friend_id: 42,
        name: 'Live Agent Task',
        is_group: false,
        is_bot: true,
        is_online: true,
        last_time: '2026-07-20T04:00:00Z',
      }],
    });

    await mount({ onlineUsers: { 42: false } });

    let taskIcon = container.querySelector('[data-task-kind="solo"] .cc-task-agent-icon');
    expect(taskIcon?.classList.contains('offline')).toBe(true);
    expect(taskIcon?.getAttribute('title')).toBe('Agent 离线');

    await mount({ onlineUsers: { 42: true } });

    taskIcon = container.querySelector('[data-task-kind="solo"] .cc-task-agent-icon');
    expect(taskIcon?.classList.contains('online')).toBe(true);
    expect(taskIcon?.getAttribute('title')).toBe('Agent 在线');
  });

  it('keeps group Agent identities while merging metadata and uses any-online semantics', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'grp_80',
          group_id: 80,
          name: 'Multi Agent Review',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          member_count: 3,
          last_time: '2026-07-20T04:00:00Z',
        },
        {
          id: 'grp_81',
          group_id: 81,
          name: 'Human Planning',
          is_group: true,
          member_count: 3,
          last_time: '2026-07-20T03:00:00Z',
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        {
          id: 80,
          name: 'Multi Agent Review',
          owner_id: 7,
          kind: 'agent_task',
          has_bot: true,
          member_count: 3,
          agent_ids: [42, 43],
        },
        {
          id: 81,
          name: 'Human Planning',
          owner_id: 7,
          member_count: 3,
        },
      ],
    });
    api.getAgents.mockResolvedValue({
      agents: [
        { id: 42, uid: 42, display_name: 'Dev Agent', is_online: false },
        { id: 43, uid: 43, display_name: 'Review Agent', is_online: false },
        { id: 99, uid: 99, display_name: 'Unrelated Agent', is_online: true },
      ],
    });

    await mount({ onlineUsers: { 42: false, 43: true, 99: true } });

    const taskRows = Array.from(container.querySelectorAll('[data-task-kind="collaboration"]'));
    const agentTask = taskRows.find((row) => row.textContent.includes('Multi Agent Review'));
    const humanTask = taskRows.find((row) => row.textContent.includes('Human Planning'));
    expect(agentTask?.querySelector('.cc-task-agent-icon.online')?.getAttribute('title')).toBe('1/2 个 Agent 在线');
    expect(humanTask?.querySelector('.cc-task-agent-icon.offline')?.getAttribute('title')).toBe('未关联 Agent');

    await mount({ onlineUsers: { 42: false, 43: false, 99: true } });

    const offlineAgentTask = Array.from(container.querySelectorAll('[data-task-kind="collaboration"]'))
      .find((row) => row.textContent.includes('Multi Agent Review'));
    expect(offlineAgentTask?.querySelector('.cc-task-agent-icon.offline')?.getAttribute('title')).toBe('0/2 个 Agent 在线');
  });

  it('enters task selection mode without opening conversations and can select tasks across the sidebar', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Inbox Task',
          is_group: false,
          is_bot: true,
        },
        {
          id: 'grp_77',
          group_id: 77,
          name: 'Project Task',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
          project_id: 12,
          project_name: 'Website Launch',
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 77,
        name: 'Project Task',
        owner_id: 7,
        kind: 'agent_task',
        has_bot: true,
      }],
    });
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: 'Website Launch', task_count: 1 }] });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择历史任务"]'));
    });

    expect(container.querySelector('.cc-history-batch-exit-actions [aria-label="确认选择任务"]')).toBeTruthy();
    expect(container.querySelector('.cc-history-batch-exit-actions [aria-label="取消批量选择"]')).toBeTruthy();
    const inboxTask = container.querySelector('[aria-label="选择任务 Inbox Task"]');
    expect(inboxTask).toBeTruthy();
    expect(inboxTask.getAttribute('role')).toBe('checkbox');
    expect(inboxTask.getAttribute('tabindex')).toBe('0');
    expect(onSelectTopic).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click(inboxTask);
    });

    expect(container.querySelector('[aria-label="取消选择任务 Inbox Task"]')?.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('.cc-history-batch-summary')?.textContent).toContain('已选 1 项');

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="批量项目操作"]'));
    });
    expect(document.querySelector('[role="menu"][aria-label="批量项目操作"]')).toBeTruthy();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[role="menu"][aria-label="批量项目操作"]')).toBeFalsy();
    expect(container.querySelector('.cc-history-batch-exit-actions [aria-label="确认选择任务"]')).toBeTruthy();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Website Launch"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择任务 Project Task"]'));
    });

    expect(container.querySelector('.cc-history-batch-summary')?.textContent).toContain('已选 2 项');
    expect(onSelectTopic).not.toHaveBeenCalled();
  });

  it('uses the visible sidebar order for Shift range selection', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Recent project task',
          is_group: false,
          is_bot: true,
          project_id: 13,
          project_name: 'Beta',
          last_time: '2026-07-20T08:03:00Z',
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Middle history task',
          is_group: false,
          is_bot: true,
          last_time: '2026-07-20T08:02:00Z',
        },
        {
          id: 'p2p_7_44',
          friend_id: 44,
          name: 'Older project task',
          is_group: false,
          is_bot: true,
          project_id: 12,
          project_name: 'Alpha',
          last_time: '2026-07-20T08:01:00Z',
        },
      ],
    });
    api.getProjects.mockResolvedValue({
      projects: [
        { id: 12, name: 'Alpha', task_count: 1 },
        { id: 13, name: 'Beta', task_count: 1 },
      ],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择历史任务"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Alpha"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="打开项目 Beta"]'));
    });

    const alphaTask = container.querySelector('[aria-label="选择任务 Older project task"]');
    const betaTask = container.querySelector('[aria-label="选择任务 Recent project task"]');
    expect(alphaTask).toBeTruthy();
    expect(betaTask).toBeTruthy();

    await act(async () => {
      Simulate.click(alphaTask);
      Simulate.click(betaTask, { shiftKey: true });
    });

    const selectedRows = Array.from(container.querySelectorAll('.cc-history-item[data-selected="true"]'))
      .map((row) => row.textContent);
    expect(selectedRows.join('|')).toContain('Older project task');
    expect(selectedRows.join('|')).toContain('Recent project task');
    expect(selectedRows.join('|')).not.toContain('Middle history task');
    expect(container.querySelector('.cc-history-batch-summary')?.textContent).toContain('已选 2 项');
  });

  it('drags a Tide selection to a project without enabling drag on unselected rows', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [42, 43, 44].map(id => ({
        id: 'p2p_7_' + id, friend_id: id, name: 'Task ' + id, is_group: false, is_bot: true,
      })),
    });
    api.getProjects.mockResolvedValue({ projects: [{ id: 12, name: 'Website' }] });
    await mount({ tide: true });
    expect(container.querySelector('.cc-contacts-section')).toBeNull();
    await act(async () => Simulate.click(container.querySelector('[aria-label="选择历史任务"]')));
    const rows = container.querySelectorAll('.cc-history-item');
    for (const row of [rows[0], rows[1]]) await act(async () => Simulate.click(row));
    expect(rows[2].draggable).toBe(false);
    const dataTransfer = { setData: vi.fn() };
    await act(async () => Simulate.dragStart(rows[0], { dataTransfer }));
    await act(async () => Simulate.drop(container.querySelector('.cc-project-row'), { dataTransfer }));
    expect(api.assignProjectTopic).toHaveBeenCalledTimes(2);
    expect(api.assignProjectTopic.mock.calls.map(args => args[0])).toEqual([12, 12]);
  });

  it('moves selected tasks to a project and keeps only failed selections for retry', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Inbox Task',
          is_group: false,
          is_bot: true,
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Previous Project Task',
          is_group: false,
          is_bot: true,
          project_id: 5,
          project_name: 'Previous Project',
        },
      ],
    });
    api.getProjects.mockResolvedValue({
      projects: [
        { id: 5, name: 'Previous Project', task_count: 1 },
        { id: 12, name: 'Website Launch', task_count: 0 },
      ],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择历史任务"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="全选任务"]'));
    });

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="批量项目操作"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[role="menuitem"]'));
    });

    const dialog = document.body.querySelector('[aria-label="批量选择项目"]');
    expect(dialog).toBeTruthy();
    const websiteLaunch = Array.from(dialog.querySelectorAll('button'))
      .find((button) => button.textContent.includes('Website Launch'));
    await act(async () => {
      Simulate.click(websiteLaunch);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_42');
    expect(api.assignProjectTopic).toHaveBeenCalledWith(12, 'p2p_7_43');
    expect(container.querySelector('.cc-history-batch-summary')?.textContent).toContain('选择任务');
  });

  it('offers explicit mute and unmute counts for a mixed task selection', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Muted Task',
          is_group: false,
          is_bot: true,
          notifications_muted: true,
        },
        {
          id: 'p2p_7_43',
          friend_id: 43,
          name: 'Loud Task',
          is_group: false,
          is_bot: true,
          notifications_muted: false,
        },
      ],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择历史任务"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="全选任务"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="批量通知操作"]'));
    });

    expect(container.textContent).toContain('静音（1）');
    expect(container.textContent).toContain('取消静音（1）');

    const mute = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((button) => button.textContent.includes('静音（1）'));
    await act(async () => {
      Simulate.click(mute);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.setConversationNotificationsMuted).toHaveBeenCalledWith('p2p_7_43', true);
    expect(api.setConversationNotificationsMuted).not.toHaveBeenCalledWith('p2p_7_42', true);
    expect(container.querySelector('.cc-history-batch-summary')?.textContent).toContain('已选 1 项');
  });

  it('reuses existing delete semantics for a mixed selected task set', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [
        {
          id: 'p2p_7_42',
          friend_id: 42,
          name: 'Local Task',
          is_group: false,
          is_bot: true,
        },
        {
          id: 'grp_77',
          group_id: 77,
          name: 'Owned Collaboration',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
        },
        {
          id: 'grp_78',
          group_id: 78,
          name: 'Shared Collaboration',
          is_group: true,
          has_bot: true,
          is_agent_task: true,
        },
      ],
    });
    api.getGroups.mockResolvedValue({
      groups: [
        { id: 77, name: 'Owned Collaboration', owner_id: 7, kind: 'agent_task', has_bot: true },
        { id: 78, name: 'Shared Collaboration', owner_id: 8, kind: 'agent_task', has_bot: true },
      ],
    });
    window.confirm = vi.fn(() => true);

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择历史任务"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="全选任务"]'));
    });

    expect(container.querySelector('[aria-label="删除 2 个可处理任务"]')).toBeTruthy();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="删除 2 个可处理任务"]'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.disbandGroup).toHaveBeenCalledWith(77);
    expect(api.disbandGroup).not.toHaveBeenCalledWith(78);
    expect(JSON.parse(localStorage.getItem('cc_hidden_history_v1:7'))).toEqual(['p2p_7_42']);
    expect(container.querySelector('.cc-history-batch-summary')?.textContent).toContain('已选 1 项');
  });

  it('explains why deletion is unavailable for unauthorized collaboration tasks', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'grp_78',
        group_id: 78,
        name: 'Shared Collaboration',
        is_group: true,
        has_bot: true,
        is_agent_task: true,
      }],
    });
    api.getGroups.mockResolvedValue({
      groups: [{
        id: 78,
        name: 'Shared Collaboration',
        owner_id: 8,
        kind: 'agent_task',
        has_bot: true,
      }],
    });

    await mount();
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择历史任务"]'));
    });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="选择任务 Shared Collaboration"]'));
    });

    const deleteButton = container.querySelector('.cc-history-batch-action.danger');
    expect(deleteButton.disabled).toBe(true);
    expect(container.querySelector('#cc-history-batch-permission-note')?.textContent)
      .toContain('1 个协作任务没有删除权限');
    expect(deleteButton.getAttribute('aria-describedby')).toBe('cc-history-batch-permission-note');
  });

  it('uses the server-returned mute state for a contact conversation', async () => {
    api.getConversations.mockResolvedValue({
      conversations: [{
        id: 'p2p_7_8',
        friend_id: 8,
        name: 'Alice',
        is_group: false,
        notifications_muted: false,
      }],
    });
    api.getFriends.mockResolvedValue({
      friends: [{ id: 8, username: 'alice', display_name: 'Alice' }],
    });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.setConversationNotificationsMuted.mockResolvedValue({
      topic_id: 'p2p_7_8',
      notifications_muted: false,
    });

    await mount();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Alice 联系人操作"]'));
    });
    const muteAction = document.querySelector('[aria-label="静音此会话 Alice"]');
    expect(muteAction).toBeTruthy();

    await act(async () => {
      Simulate.click(muteAction);
      await Promise.resolve();
    });

    expect(api.setConversationNotificationsMuted).toHaveBeenCalledWith('p2p_7_8', true);
    expect(container.querySelector('[aria-label="Alice 已静音"]')).toBeFalsy();

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="Alice 联系人操作"]'));
    });
    expect(document.querySelector('[aria-label="静音此会话 Alice"]')).toBeTruthy();
  });
});
