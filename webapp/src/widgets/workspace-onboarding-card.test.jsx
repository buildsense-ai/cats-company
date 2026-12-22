import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../api', () => ({
  api: {
    redeemBotInviteCode: vi.fn(),
    getUserReferrals: vi.fn(),
    getModelCreditAccount: vi.fn(),
    redeemRelayInvite: vi.fn(),
  },
}));

import { api } from '../api';
import WorkspaceOnboardingCard, {
  workspaceOnboardingStorageKey,
} from './workspace-onboarding-card';

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

function buttonWithText(text) {
  return [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === text);
}

describe('WorkspaceOnboardingCard', () => {
  let container;
  let root;
  let showModal;
  let close;

  beforeEach(() => {
    api.redeemRelayInvite.mockReset().mockResolvedValue({ ok: true });
    localStorage.clear();
    showModal = HTMLDialogElement.prototype.showModal;
    close = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function showModalForTest() {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function closeForTest() {
      this.removeAttribute('open');
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
    vi.clearAllMocks();
  });

  async function mount(props = {}) {
    await act(async () => {
      root.render(<WorkspaceOnboardingCard userId={42} visible {...props} />);
      await flushPromises();
    });
  }

  it('checks invited trial status, retries without another redemption and opens the tour', async () => {
    const onDismiss = vi.fn();
    localStorage.setItem(workspaceOnboardingStorageKey(42), 'referred');
    api.getUserReferrals.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ trial: { expires_at: new Date(Date.now() + 900_000).toISOString() } });
    api.getModelCreditAccount.mockResolvedValueOnce({ spendable_units: 321_000_000 });
    await mount({ onDismiss });
    expect(buttonWithText('兑换套餐邀请码')).toBeUndefined();
    await act(async () => buttonWithText('重新查询').click());
    expect(document.body.textContent).toContain('好友邀请入门版已生效');
    expect(document.body.textContent).toContain('入门版套餐至');
    expect(document.body.textContent).toContain('321 积分');
    expect(buttonWithText('查看套餐')).toBeUndefined();
    await act(async () => buttonWithText('开始功能引导').click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(api.redeemRelayInvite).not.toHaveBeenCalled();
  });

  it('shows for an eligible new account and remembers dismissal', async () => {
    await mount();

    expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull();

    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="稍后设置助手"]'));
    });

    expect(localStorage.getItem(workspaceOnboardingStorageKey(42))).toBe('dismissed');
    expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  });

  it('does not render when the workspace says onboarding is ineligible', async () => {
    await mount({ visible: false });

    expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  });

  it('acknowledges an invite redeemed during signup and continues from the workspace', async () => {
    const onDismiss = vi.fn();
    localStorage.setItem(workspaceOnboardingStorageKey(42), 'invite-redeemed');
    await mount({ onDismiss });

    expect(document.querySelector('#workspace-onboarding-title').textContent).toBe('套餐邀请码已兑换');
    expect(buttonWithText('兑换套餐邀请码')).toBeUndefined();
    await act(async () => Simulate.click(buttonWithText('继续')));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(workspaceOnboardingStorageKey(42))).toBe('dismissed');
  });

  it('redeems the package invite and refreshes workspace data', async () => {
    const onDataChanged = vi.fn();
    window.addEventListener('cc:data-changed', onDataChanged);
    await mount();

    await act(async () => {
      Simulate.click(buttonWithText('兑换套餐邀请码'));
    });
    const input = document.querySelector('#workspace-onboarding-invite');
    await act(async () => {
      Simulate.change(input, { target: { value: '  plan-123  ' } });
    });
    await act(async () => {
      Simulate.submit(input.closest('form'));
      await flushPromises();
    });

    expect(api.redeemRelayInvite).toHaveBeenCalledExactlyOnceWith('plan-123');
    expect(api.redeemBotInviteCode).not.toHaveBeenCalled();
    expect(onDataChanged).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(workspaceOnboardingStorageKey(42))).toBe('invite-redeemed');
    expect(document.querySelector('#workspace-invite-title').textContent).toBe('兑换成功');

    await act(async () => {
      Simulate.click(buttonWithText('完成'));
    });

    expect(localStorage.getItem(workspaceOnboardingStorageKey(42))).toBe('dismissed');
    expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
    window.removeEventListener('cc:data-changed', onDataChanged);
  });

  it('hands off to plan selection after closing the onboarding dialog', async () => {
    const onDismiss = vi.fn();
    const onChoosePlan = vi.fn(() => {
      expect(document.querySelector('dialog[open]')).toBeNull();
    });
    await mount({ onChoosePlan, onDismiss });

    expect(document.querySelector('#workspace-plans-title').textContent).toBe('获取专属助手');
    expect(buttonWithText('下载桌面端')).toBeUndefined();

    await act(async () => {
      Simulate.click(buttonWithText('查看套餐'));
    });

    expect(onChoosePlan).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(workspaceOnboardingStorageKey(42))).toBe('dismissed');
    expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  });

  it('explains plan selection without exposing the previous local activation instructions', async () => {
    await mount();
    await act(async () => Simulate.click(buttonWithText('套餐说明')));
    const help = document.querySelector('#workspace-assistant-help');
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(1);
    expect(document.querySelector('.cc-workspace-onboarding-card[aria-labelledby="workspace-onboarding-title"][open]')).toBeNull();
    expect(help.textContent).toContain('个人、团队与企业方案');
    expect(help.textContent).not.toContain('激活系统自动分配的本地助手');
    await act(async () => Simulate.click(buttonWithText('返回引导')));
    expect(document.querySelector('#workspace-assistant-help')).toBeNull();
    expect(document.querySelector('.cc-workspace-onboarding-card[open]')).not.toBeNull();
  });

  it('keeps the native onboarding dialog out of the top layer while another modal is open', async () => {
    await mount({ secondaryModalOpen: true });
    expect(document.querySelector('.cc-workspace-onboarding-card[open]')).toBeNull();
    await mount({ secondaryModalOpen: false });
    expect(document.querySelector('.cc-workspace-onboarding-card[open]')).not.toBeNull();
  });

  it('surfaces an invalid invite error without dismissing the onboarding', async () => {
    api.redeemRelayInvite.mockRejectedValueOnce(new Error('invite code could not be redeemed'));
    await mount();

    await act(async () => {
      Simulate.click(buttonWithText('兑换套餐邀请码'));
    });
    const input = document.querySelector('#workspace-onboarding-invite');
    await act(async () => {
      Simulate.change(input, { target: { value: 'bad-code' } });
    });
    await act(async () => {
      Simulate.submit(input.closest('form'));
      await flushPromises();
    });

    expect(document.querySelector('[role="alert"]').textContent).toBe('无法兑换这个套餐邀请码，请核对后重试。');
    expect(input.value).toBe('bad-code');
    expect(localStorage.getItem(workspaceOnboardingStorageKey(42))).toBeNull();
    expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull();
  });
});
