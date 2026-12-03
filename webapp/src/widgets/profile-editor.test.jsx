import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../api', () => ({
  api: {
    updateMe: vi.fn(),
    uploadFile: vi.fn(),
    getUserReferrals: vi.fn(),
    createUserReferralCode: vi.fn(),
    claimUserReferralOnboarding: vi.fn(),
  },
}));

import ProfileEditor from './profile-editor';
import { api } from '../api';

describe('ProfileEditor settings', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    localStorage.clear();
  });

  async function renderEditor(props = {}) {
    await act(async () => {
      root.render(
        <ProfileEditor
          user={{ uid: 7, username: 'bruce', display_name: 'Bruce' }}
          theme="light"
          onClose={vi.fn()}
          onSaved={vi.fn()}
          {...props}
        />,
      );
    });
  }

  const findButton = (text, scope = container) => [...scope.querySelectorAll('button')]
    .find((button) => button.textContent === text);

  it('starts at the heading and keeps both Tab directions inside the dialog', async () => {
    await renderEditor();
    const heading = container.querySelector('#profile-editor-dialog-title');
    const close = container.querySelector('.oc-profile-editor-close');
    const save = container.querySelector('.oc-profile-editor-actions .oc-btn-primary');
    expect(document.activeElement).toBe(heading);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(close);
    heading.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(save);
  });

  it('shows four explicit themes and selects an available theme', async () => {
    const onThemeChange = vi.fn();
    await renderEditor({ onThemeChange });

    const picker = container.querySelector('[role="radiogroup"][aria-label="界面主题"]');
    expect(picker).toBeTruthy();
    expect(picker.querySelectorAll('[role="radio"]')).toHaveLength(4);
    expect(container.querySelector('[aria-label="浅色主题"]').getAttribute('aria-checked')).toBe('true');

    await act(async () => Simulate.click(container.querySelector('[aria-label="深色主题"]')));
    expect(onThemeChange).toHaveBeenCalledWith('dark');
  });

  it('makes display preferences immediate while leaving profile edits unsaved on close', async () => {
    const onClose = vi.fn();
    const onThemeChange = vi.fn();
    await renderEditor({ onClose, onThemeChange });
    expect(container.textContent).toContain('资料需保存，外观与使用偏好即时生效');
    await act(async () => {
      Simulate.change(container.querySelector('#profile-display-name'), { target: { value: 'New name' } });
      Simulate.click(container.querySelector('[aria-label="显示 AI 思考过程"]'));
      Simulate.click(container.querySelector('[aria-label="深色主题"]'));
    });
    expect(localStorage.getItem('cc_show_thinking')).toBe('false');
    expect(container.querySelector('[role="switch"][aria-label="显示 AI 思考过程"]').getAttribute('aria-checked')).toBe('false');
    expect(onThemeChange).toHaveBeenCalledWith('dark');
    await act(async () => Simulate.click(container.querySelector('.oc-profile-editor-actions .oc-btn-default')));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.updateMe).not.toHaveBeenCalled();
    expect(localStorage.getItem('cc_show_thinking')).toBe('false');
  });

  it('saves only personal details and retains immediate preferences on a profile save error', async () => {
    const onClose = vi.fn();
    api.updateMe.mockRejectedValueOnce(new Error('网络暂不可用'));
    await renderEditor({ onClose });
    await act(async () => Simulate.click(container.querySelector('[aria-label="显示 AI 思考过程"]')));
    const save = container.querySelector('.oc-profile-editor-actions .oc-btn-primary');
    expect(save.textContent).toBe('保存资料');
    await act(async () => Simulate.click(save));
    expect(api.updateMe).toHaveBeenCalledWith('Bruce', '');
    expect(onClose).not.toHaveBeenCalled();
    expect(container.textContent).toContain('网络暂不可用');
    expect(localStorage.getItem('cc_show_thinking')).toBe('false');
  });

  it('explains storage failure beside the immediate preference', async () => {
    const failedStorage = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    try {
      await renderEditor();
      await act(async () => Simulate.click(container.querySelector('[aria-label="显示 AI 思考过程"]')));
      expect(container.querySelector('[role="switch"][aria-label="显示 AI 思考过程"]').getAttribute('aria-checked')).toBe('true');
      expect(container.querySelector('[role="alert"]').textContent).toContain('无法保存偏好');
    } finally {
      failedStorage.mockRestore();
    }
  });

  it('renders the mobile-native profile hierarchy without removing desktop controls', async () => {
    await renderEditor({ onThemeChange: vi.fn(), onOpenRelay: vi.fn() });

    expect(container.querySelector('.oc-profile-editor-overlay')).toBeTruthy();
    expect(container.querySelector('.oc-profile-avatar-wrap')).toBeTruthy();
    expect(container.querySelector('.oc-profile-mobile-name')?.textContent).toBe('Bruce');
    expect(container.querySelector('.oc-profile-details-section')).toBeTruthy();
    expect(container.querySelector('.oc-profile-account-section')).toBeTruthy();
    expect(container.querySelector('.oc-profile-behavior-section')).toBeTruthy();
    expect(container.querySelector('[aria-label="选择头像"]')).toBeTruthy();
    expect(container.querySelector('.oc-profile-avatar-desktop-action')).toBeTruthy();
  });

  it('uses a grouped mobile settings home while preserving access to existing destinations', async () => {
    const onOpenFeedback = vi.fn();
    const onLogout = vi.fn();
    await renderEditor({
      onThemeChange: vi.fn(),
      onOpenRelay: vi.fn(),
      onOpenFeedback,
      onOpenDownload: vi.fn(),
      onOpenDesktopConnect: vi.fn(),
      onLogout,
    });

    const dialog = container.querySelector('.oc-profile-editor-modal');
    expect(dialog?.dataset.mobilePane).toBe('home');
    expect(container.querySelector('.oc-profile-mobile-home')?.textContent).toContain('账户');
    expect(container.querySelector('.oc-profile-mobile-home')?.textContent).toContain('应用');
    expect(container.querySelector('.oc-profile-mobile-home')?.textContent).toContain('连接与支持');

    const personalProfile = Array.from(container.querySelectorAll('.oc-profile-mobile-home button'))
      .find((button) => button.textContent.includes('个人资料'));
    await act(async () => Simulate.click(personalProfile));
    expect(dialog?.dataset.mobilePane).toBe('profile');

    const back = container.querySelector('[aria-label="返回设置"]');
    await act(async () => Simulate.click(back));
    expect(dialog?.dataset.mobilePane).toBe('home');

    const feedback = Array.from(container.querySelectorAll('.oc-profile-mobile-home button'))
      .find((button) => button.textContent.includes('意见反馈'));
    await act(async () => Simulate.click(feedback));
    expect(onOpenFeedback).toHaveBeenCalledTimes(1);
  });

  it('creates one-time codes on desktop and shares only an unused code on the app origin', async () => {
    const used = { code: 'USED-123', redeemed: true, reward_credits: 1600 };
    const unused = { code: 'FRIEND+123', redeemed: false };
    api.getUserReferrals.mockResolvedValueOnce({ limit: 2, codes: [used] });
    api.createUserReferralCode.mockResolvedValueOnce({ limit: 2, codes: [used, unused] });
    const writeText = vi.fn().mockResolvedValueOnce().mockRejectedValueOnce(new Error('clipboard denied'));
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await renderEditor({ onOpenRelay: vi.fn() });
      expect(api.getUserReferrals).not.toHaveBeenCalled();
      const accountSection = container.querySelector('.oc-profile-account-section');
      const referralSection = container.querySelector('.oc-profile-mobile-pane-referrals');
      expect(referralSection.parentElement).toBe(accountSection.parentElement);
      expect(accountSection.textContent).toContain('开发者工具');
      const entry = referralSection.querySelector('button[aria-controls="profile-referrals"]');
      const panel = referralSection.querySelector('#profile-referrals');
      const title = referralSection.querySelector(`#${entry.getAttribute('aria-labelledby')}`);
      expect(title.textContent).toBe('邀请好友');
      expect(entry.textContent).toBe('分享一次性邀请码或注册链接。');
      expect(panel.textContent).toBe('');
      await act(async () => entry.click());
      expect(entry.getAttribute('aria-expanded')).toBe('true');
      expect(panel.textContent).toContain('已生成 1 / 2 个邀请码');
      const create = findButton('生成邀请码');
      await act(async () => create.click());
      expect(api.createUserReferralCode).toHaveBeenCalledOnce();
      expect(create.disabled).toBe(true);
      const [usedRow, unusedRow] = container.querySelectorAll('.oc-referrals-codes li');
      expect(usedRow.textContent).toContain('已使用 · 已获得 1,600 积分');
      expect(unusedRow.querySelector('code').textContent).toBe('FRIEND+123');
      expect(findButton('复制链接', usedRow).disabled).toBe(true);
      const copy = findButton('复制链接', unusedRow);
      await act(async () => copy.click());
      const expectedLink = `${window.location.origin}/?referral=FRIEND%2B123`;
      expect(writeText).toHaveBeenCalledExactlyOnceWith(expectedLink);
      expect(container.querySelector('[role="status"]').textContent).toContain('邀请链接已复制');
      await act(async () => copy.click());
      expect(unusedRow.querySelector('input[readonly]').value).toBe(expectedLink);
      expect(container.querySelector('[role="alert"]').textContent).toContain('请手动复制链接');
      await act(async () => entry.click());
      expect(entry.getAttribute('aria-expanded')).toBe('false');
      expect(panel.textContent).toBe('');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete navigator.clipboard;
    }
  });

  it('uses the mobile referrals pane and claims credits once the saved profile is eligible', async () => {
    const trial = { expires_at: '2099-09-20T08:30:00Z', onboarding_claimed: false };
    api.getUserReferrals
      .mockResolvedValueOnce({ limit: 5, codes: [], trial: { ...trial, onboarding_eligible: false } })
      .mockResolvedValueOnce({ limit: 5, codes: [], trial: { ...trial, onboarding_eligible: true } });
    api.claimUserReferralOnboarding.mockResolvedValueOnce({
      limit: 5, codes: [], trial: { ...trial, onboarding_claimed: true, onboarding_eligible: false },
    });
    api.updateMe.mockResolvedValueOnce({ uid: 7, display_name: 'Bruce' });
    await renderEditor();
    const home = container.querySelector('.oc-profile-mobile-home');
    const dialog = container.querySelector('[role="dialog"]');
    await act(async () => findButton('邀请好友', home).click());
    expect(dialog.dataset.mobilePane).toBe('referrals');
    expect(container.querySelector('.oc-profile-mobile-page-header strong').textContent).toBe('邀请好友');
    expect(container.textContent).toContain('保存个人资料后可领取 400 积分');
    expect(findButton('领取 400 积分')).toBeUndefined();
    await act(async () => container.querySelector('[aria-label="返回设置"]').click());
    expect(dialog.dataset.mobilePane).toBe('home');
    await act(async () => findButton('个人资料', home).click());
    await act(async () => findButton('保存资料').click());
    expect(api.updateMe).toHaveBeenCalledOnce();
    await act(async () => container.querySelector('[aria-label="返回设置"]').click());
    await act(async () => findButton('邀请好友', home).click());
    await act(async () => findButton('领取 400 积分').click());
    expect(api.claimUserReferralOnboarding).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="status"]').textContent).toBe('已领取 400 积分。');
    expect(findButton('领取 400 积分')).toBeUndefined();
  });

  it.each([
    ['生成邀请码', 'createUserReferralCode', '已达到邀请码生成上限'],
    ['领取 400 积分', 'claimUserReferralOnboarding', '当前无法领取邀请积分'],
  ])('reports a conflict when attempting %s and reloads referral state', async (action, method, message) => {
    const trial = { expires_at: '2099-09-20T08:30:00Z', onboarding_claimed: false, onboarding_eligible: true };
    api.getUserReferrals.mockRejectedValueOnce(new Error('网络暂不可用'))
      .mockResolvedValueOnce({ limit: 1, codes: [], trial })
      .mockResolvedValueOnce({
        limit: 1,
        codes: [{ code: 'ALREADY-CREATED', redeemed: false }],
        trial: { ...trial, onboarding_eligible: false },
      });
    api[method].mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    await renderEditor();
    await act(async () => container.querySelector('.oc-referrals-entry button').click());
    expect(container.querySelector('[role="alert"]').textContent).toContain('网络暂不可用');
    await act(async () => findButton('重试').click());
    await act(async () => findButton(action).click());
    expect(container.querySelector('[role="alert"]').textContent).toContain(message);
    expect(api.getUserReferrals).toHaveBeenCalledTimes(3);
    expect(findButton('生成邀请码').disabled).toBe(true);
    expect(findButton('领取 400 积分')).toBeUndefined();
  });

  it('opens the onboarding guide from mobile settings and closes settings first', async () => {
    const onOpenOnboardingGuide = vi.fn();
    const onClose = vi.fn();
    await renderEditor({ onOpenOnboardingGuide, onClose });
    const guide = [...container.querySelectorAll('.oc-profile-mobile-home button')].find(button => button.textContent.includes('新手指引'));
    expect(guide).toBeTruthy();
    await act(async () => Simulate.click(guide));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenOnboardingGuide).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onOpenOnboardingGuide.mock.invocationCallOrder[0]);
  });

  it('opens the feature guide separately below the onboarding guide', async () => {
    const onOpenOnboardingGuide = vi.fn();
    const onOpenFeatureGuide = vi.fn();
    const onClose = vi.fn();
    await renderEditor({ onOpenOnboardingGuide, onOpenFeatureGuide, onClose });
    const featureGuide = [...container.querySelectorAll('.oc-profile-mobile-home button')]
      .find(button => button.textContent === '功能引导');
    expect(featureGuide.previousElementSibling.textContent).toBe('新手指引');
    await act(async () => Simulate.click(featureGuide));
    expect(onOpenOnboardingGuide).not.toHaveBeenCalled();
    expect(onOpenFeatureGuide).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onOpenFeatureGuide.mock.invocationCallOrder[0]);
  });

  it('opens password verification instead of selecting a locked liquid theme', async () => {
    const onThemeChange = vi.fn();
    const onUnlockLiquidTheme = vi.fn().mockResolvedValue({ ok: true });
    await renderEditor({ onThemeChange, onUnlockLiquidTheme });

    await act(async () => Simulate.click(container.querySelector('[aria-label="液态浅色主题，需要密码"]')));
    expect(onThemeChange).not.toHaveBeenCalled();
    const passwordInput = container.querySelector('[aria-label="液态主题密码"]');
    expect(passwordInput).toBeTruthy();
    expect(passwordInput.getAttribute('type')).toBe('password');

    await act(async () => {
      Simulate.change(passwordInput, { target: { value: 'test-password' } });
    });
    await act(async () => {
      Simulate.submit(container.querySelector('.oc-liquid-unlock'));
      await Promise.resolve();
    });
    expect(onUnlockLiquidTheme).toHaveBeenCalledWith('test-password', 'liquid');
  });

  it('unlocks directly into the selected green liquid variant', async () => {
    const onUnlockLiquidTheme = vi.fn().mockResolvedValue({ ok: true });
    await renderEditor({ onThemeChange: vi.fn(), onUnlockLiquidTheme });

    await act(async () => Simulate.click(
      container.querySelector('[aria-label="液态绿色主题，需要密码"]'),
    ));
    const passwordInput = container.querySelector('[aria-label="液态主题密码"]');
    await act(async () => {
      Simulate.change(passwordInput, { target: { value: 'test-password' } });
    });
    await act(async () => {
      Simulate.submit(container.querySelector('.oc-liquid-unlock'));
      await Promise.resolve();
    });

    expect(onUnlockLiquidTheme).toHaveBeenCalledWith('test-password', 'liquid-green');
  });

  it('allows an entitled account to select the liquid theme directly', async () => {
    const onThemeChange = vi.fn();
    await renderEditor({
      theme: 'dark',
      onThemeChange,
      liquidThemeAccess: { loading: false, unlocked: true },
    });

    const liquid = container.querySelector('[aria-label="液态浅色主题"]');
    expect(liquid).toBeTruthy();
    await act(async () => Simulate.click(liquid));
    expect(onThemeChange).toHaveBeenCalledWith('liquid');

    const greenLiquid = container.querySelector('[aria-label="液态绿色主题"]');
    expect(greenLiquid).toBeTruthy();
    await act(async () => Simulate.click(greenLiquid));
    expect(onThemeChange).toHaveBeenCalledWith('liquid-green');
  });
});
