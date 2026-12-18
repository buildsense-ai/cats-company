import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api', () => ({
  api: {
    getUserReferrals: vi.fn().mockResolvedValue({}),
    getRelayConfig: vi.fn(),
    getRelayKey: vi.fn(),
    getRelayCommercial: vi.fn(),
    getModelCreditAccount: vi.fn(),
    getModelCreditLedger: vi.fn(),
    getCommercialCatalog: vi.fn(),
    getCommercialOrders: vi.fn(),
    createCommercialOrder: vi.fn(),
    createCreditTopupOrder: vi.fn(),
    cancelCommercialOrder: vi.fn(),
    confirmCommercialTestPayment: vi.fn(),
    claimCommercialTrial: vi.fn(),
    getRelayUsage: vi.fn(),
    createRelaySession: vi.fn(),
    createRelayKey: vi.fn(),
    rotateRelayKey: vi.fn(),
    revealRelayKey: vi.fn(),
    revokeRelayKey: vi.fn(),
    redeemRelayInvite: vi.fn(),
  },
}));

import RelayAccessModal from './relay-access-modal';
import { api } from '../api';
import EnterpriseTeam from './plans/enterprise-team';
import CatsCoPlansModal from './plans/catsco-plans-modal';
import { personalPlanOffers, planPresentationOverrides, resolvePlanOffers, salePlansForOffers, teamPlanOffer } from './plans/plan-offers';
import { creditPlanOffers } from './plans/credit-plan-offers';
import { enterpriseContactUrl } from './plans/enterprise-contact';
import EnterpriseServices from './plans/enterprise-services';

// Keep regression coverage for existing Token contracts and their live order
// paths independently of the new credit-only chooser presentation.
function LegacyPlansModal(props) {
  return <RelayAccessModal {...props} showFreePlan={false} planOffers={personalPlanOffers}
    personalPlanExcludedSlugs={[teamPlanOffer.slug]} planPresentationOverrides={planPresentationOverrides}
    teamPlanContent={({ onSelectPlan, catalogPlans, catalogEnabled }) => <EnterpriseTeam onSelectPlan={onSelectPlan} plan={resolvePlanOffers([teamPlanOffer], catalogPlans, catalogEnabled)[0]} />}
    enterprisePlanContent={<EnterpriseServices />} />;
}

describe('RelayAccessModal commercial rollout', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.clear();
    api.getRelayConfig.mockResolvedValue({
      base_url: 'https://relay.catsco.cc',
      default_model: 'MiniMax-M3',
      self_service_enabled: false,
      endpoints: [
        { protocol: 'Anthropic-compatible', base_url: 'https://relay.catsco.cc/anthropic' },
        { protocol: 'OpenAI-compatible', base_url: 'https://relay.catsco.cc/v1' },
      ],
    });
    api.getRelayKey.mockResolvedValue({ key: null });
    // The endpoint answers for every account. A backend-disabled identity is a
    // legacy account: it keeps the old quota card plus an explicit explanation.
    api.getModelCreditAccount.mockResolvedValue({ enabled: false, allowed: false, monthly_units: 0, gift_units: 0, paid_units: 0, debt_units: 0, units_per_credit: 1_000_000 });
    api.getModelCreditLedger.mockResolvedValue({ events: [] });
    api.getRelayUsage.mockResolvedValue({
      configured: true,
      summary: {
        source: 'relay',
        model: 'MiniMax-M3',
        quota_configured: true,
        percent: 25,
        remaining_percent: 75,
        status: 'normal',
        reset_duration: '1M',
        last_reset: '2026-06-08T03:29:30Z',
      },
    });
    api.getRelayCommercial.mockResolvedValue({
      enabled: false,
      note: '套餐和邀请码仍在内部测试。',
      summary: {
        uid: 38,
        models: ['MiniMax-M3', 'deepseek-v4-flash', 'gpt-5.6-luna'],
        entitlements: [],
        plans: [],
      },
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    window.confirm = vi.fn(() => true);
    window.open = vi.fn(() => null);
    api.getCommercialCatalog.mockResolvedValue({ enabled: false, plans: [], channels: [], trial_available: false });
    api.getCommercialOrders.mockResolvedValue({ orders: [] });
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
  });

  test('uses the topup endpoint with an exact amount and preserves the request on timeout', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, plans: [], channels: [{ id: 'alipay_page', label: '支付宝' }],
      credit_topup: { enabled: true, min_amount_fen: 100, max_amount_fen: 1000000, credits_per_cny: 100, presets_fen: [1000, 5000] } });
    api.createCreditTopupOrder.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'REQUEST_TIMEOUT' }))
      .mockResolvedValueOnce({ order: { order_no: 'topup-a', kind: 'credit_topup', amount_fen: 5000, plan_name: '充值 5,000 点', status: 'pending', channel: 'alipay_page' } });
    await renderModal();
    const press = async label => act(async () => { [...container.querySelectorAll('button')].find(button => button.textContent === label).click(); });
    await press('支付宝充值');
    expect(container.querySelector('[aria-label="确认充值点数"]').textContent).toContain('不附带机器');
    await press('确认并前往支付宝');
    const first = api.createCreditTopupOrder.mock.calls[0];
    expect(first[0]).toBe(5000);
    await press('确认并前往支付宝');
    expect(api.createCreditTopupOrder.mock.calls[1][1]).toBe(first[1]);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
    expect(container.textContent).toContain('topup-a');
  });

  test('晴间滑动金额只更新点数，邀请码仅出现在邀请页', async () => {
    api.getRelayCommercial.mockResolvedValue({enabled:true,summary:{entitlements:[],plans:[]}});
    api.getCommercialCatalog.mockResolvedValue({enabled:true,plans:[],channels:[{id:'alipay_page'}],
      credit_topup:{enabled:true,min_amount_fen:100,max_amount_fen:1000000,credits_per_cny:100,presets_fen:[1000,5000]}});
    await renderModal({tide:true});
    const slider = container.querySelector('input[type=range]');
    const move = async value => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,String(value));
      slider.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await move(100);
    expect(container.querySelector('.credit-topup-total strong').textContent).toBe('1,000 点');
    await move(300);
    expect(container.querySelector('.credit-topup-amount input').value).toBe('10000');
    expect(api.createCreditTopupOrder).not.toHaveBeenCalled();
    expect(container.querySelector('.relay-access-redeem-disclosure')).toBeNull();
    await act(async()=>container.querySelector('[data-id="invite"]').click());
    expect(container.querySelector('.q-invite #relay-access-invite-code')).toBeTruthy();
  });

  async function renderModal(input = {}) {
    const props = typeof input === 'function'
      ? { onClose: input }
      : { onClose: vi.fn(), ...input };
    await act(async () => {
      root.render(<RelayAccessModal {...props} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    return props.onClose;
  }

  function findButton(label) {
    return [...container.querySelectorAll('button')].find(button => button.textContent.includes(label));
  }

  it('opens cloud management separately from the model plan chooser', async () => {
    const onClose = await renderModal();
    const onOpenCloud = vi.fn();
    window.addEventListener('cc:open-cloud-worker-manager', onOpenCloud, { once: true });
    try {
      await act(async () => { findButton('机器配置升配').click(); });
      expect(onClose).toHaveBeenCalledOnce();
      expect(onOpenCloud).toHaveBeenCalledWith(expect.objectContaining({ detail: { showAll: true } }));
      expect(container.querySelector('[aria-label="升级套餐"]')).toBeNull();
    } finally {
      window.removeEventListener('cc:open-cloud-worker-manager', onOpenCloud);
    }
  });

  it.each([
    ['app.catsco.cn', '', 'www.catsco.cn'],
    ['app.catsco.cc', '', 'www.catsco.cc'],
    ['test.invalid', 'https://public.example', 'public.example'],
    ['test.invalid', 'bad', 'www.catsco.cn'],
  ])('routes %s enterprise enquiries to the public origin', (host, override, expected) => {
    expect(enterpriseContactUrl(host, override)).toBe('https://' + expected + '/contact?topic=enterprise&service=business-start&source=pricing');
  });

  it('queries orders independently of slow config and retries a failed order list', async () => {
    api.getRelayConfig.mockReturnValueOnce(new Promise(() => {}));
    api.getCommercialOrders.mockRejectedValueOnce(new Error('offline'));
    await renderModal();
    await act(async () => container.querySelector('#relay-access-orders-tab').click());
    expect(container.textContent).not.toContain('暂无订单记录');
    await clickButton('重新读取订单');
    expect(api.getCommercialOrders).toHaveBeenCalledTimes(2);
    expect(api.getRelayConfig).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('暂无订单记录');
  });

  it('disables checkout without a payment channel and consumes the initial plan only once', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [], plans: [{ ...personalPlanOffers[1], id: 82 }] });
    await renderModal({ initialPlanSlug: 'personal' });
    expect(findButton('确认购买').disabled).toBe(true);
    expect(container.textContent).toContain('暂无可用支付通道');
    await clickButton('返回');
    expect(container.querySelector('.relay-access-purchase-confirm')).toBeNull();
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('does not reopen a pricing link after Escape, but accepts a new explicit selection', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: [{ ...personalPlanOffers[1], id: 82 }] });
    await renderIntegratedPlans({ initialPlanSlug: personalPlanOffers[1].slug });
    const purchase = container.querySelector('.relay-access-purchase-confirm');
    await act(async () => purchase.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(container.querySelector('.relay-access-purchase-confirm')).toBeNull();
    await openPlanChooser();
    await clickButton('获取 CatsCo 个人版');
    expect(findButton('确认购买').disabled).toBe(false);
  });

  it('keeps polling paid topups and distinguishes credit from plan fulfillment', async () => {
    vi.useFakeTimers();
    try {
      const paid = { order_no: 'topup', kind: 'credit_topup', plan_name: '充值 5000 点', status: 'paid', amount_fen: 5000 };
      api.getCommercialOrders.mockResolvedValueOnce({ orders: [paid] })
        .mockResolvedValueOnce({ order: paid }).mockResolvedValueOnce({ order: { ...paid, status: 'fulfilled' } });
      await renderModal();
      expect(container.textContent).toContain('充值点数正在到账');
      await act(async () => vi.advanceTimersByTimeAsync(2600));
      expect(container.textContent).toContain('充值点数已入账');
      expect(container.textContent).not.toContain('套餐已生效');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the orders tab usable while entitlements and orders load independently', async () => {
    let finishCommercial;
    let finishOrders;
    api.getRelayCommercial.mockReturnValue(new Promise(resolve => { finishCommercial = resolve; }));
    api.getCommercialOrders.mockReturnValue(new Promise(resolve => { finishOrders = resolve; }));
    await renderModal();
    expect(container.querySelector('.relay-access-body').getAttribute('aria-busy')).toBe('true');
    expect(container.textContent).toContain('正在读取套餐与权益');
    expect(container.textContent).not.toContain('内部测试');
    expect(container.textContent).not.toContain('未开放');
    expect(container.querySelector('.relay-access-billing-tabs')).not.toBeNull();
    await act(async () => {
      finishCommercial({ enabled: true, enforce_enabled: true, summary: { entitlements: [{ id: 1, plan_name: '示例套餐', state: 'active' }] } });
      await Promise.resolve();
    });
    expect(container.querySelector('.relay-access-billing-tabs')).not.toBeNull();
    await act(async () => {
      finishOrders({ orders: [{ order_no: 'LOADING-TEST', plan_name: '示例套餐', status: 'fulfilled', amount_fen: 5900 }] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.relay-access-body').getAttribute('aria-busy')).toBe('false');
    expect(container.textContent).toContain('示例套餐');
    expect(container.querySelector('#relay-access-orders-tab span').textContent).toBe('1');
    expect(container.textContent).not.toContain('内部测试');
  });

  it('distinguishes a failed entitlement read from the service being disabled', async () => {
    api.getRelayCommercial.mockRejectedValue(new Error('offline'));
    await renderModal();
    expect(container.textContent).toContain('套餐权益读取失败');
    expect(container.textContent).not.toContain('内部测试');
    expect(container.textContent).not.toContain('未开放');
  });

  it('opens the existing plan chooser directly for the onboarding entry without creating an order', async () => {
    const plans = [
      { id: 890, slug: 'catsco-basic', name: '基础版', price_fen: 5900, duration_days: 30, plan_tier: 1 },
      { id: 891, slug: 'catsco-standard', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2 },
      { id: 892, slug: 'catsco-advanced', name: '专业版', price_fen: 15900, duration_days: 30, plan_tier: 3 },
    ];
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, plans, channels: [{ id: 'alipay_page', label: '支付宝支付' }] });
    await act(async () => {
      root.render(<CatsCoPlansModal onClose={vi.fn()} initialPlanChooserOpen />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const chooser = container.querySelector('#relay-access-plan-chooser');
    expect(chooser).not.toBeNull();
    expect([...chooser.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['个人', '团队', '企业']);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
    await act(async () => chooser.querySelector('[aria-label="关闭升级套餐"]').click());
    expect(container.querySelector('#relay-access-plan-chooser')).toBeNull();
    expect(findButton('升级套餐')).not.toBeUndefined();
    await openPlanChooser();
    expect(container.querySelector('#relay-access-plan-chooser')).not.toBeNull();
  });

  it('preselects the authenticated plan carried from the public pricing page', async () => {
    // `personal` is a legacy link alias; it now resolves by rung (2), not by
    // slug, so the ¥99 package answers it even though its slug changed.
    const plan = {
      id: 921,
      slug: 'catsco-standard',
      name: 'CatsCo 个人版',
      price_fen: 9900,
      currency: 'CNY',
      sale_state: 'public',
      duration_days: 30,
      plan_tier: 2,
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'alipay_page', label: '支付宝支付' }],
      plans: [plan],
    });

    await renderModal({ initialPlanSlug: 'personal' });

    expect(container.textContent).toContain('确认购买');
    expect(container.textContent).toContain(plan.name);
    expect(container.querySelector('.relay-access-purchase-confirm')?.textContent).toContain('普通机器到期后通常保留 7 天');
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  async function clickButton(label) {
    const button = findButton(label);
    expect(button).not.toBeUndefined();
    await act(async () => {
      button.click();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function openPlanChooser() {
    await clickButton('升级套餐');
    expect(container.querySelector('[role="dialog"][aria-label="升级套餐"]')).not.toBeNull();
  }

  async function renderIntegratedPlans(props = {}) {
    await act(async () => {
      root.render(<LegacyPlansModal onClose={vi.fn()} {...props} />);
    });
  }

  it('migrates the credit chooser without submitting a legacy product at the new price', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: personalPlanOffers.map((plan, index) => ({ ...plan, id: 800 + index })) });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} initialPlanChooserOpen />); });
    const chooser = container.querySelector('#relay-access-personal-plan-panel');
    expect([...chooser.querySelectorAll('.relay-access-plan-price > strong')].map(el => el.textContent)).toEqual(['39', '79', '159']);
    expect([...chooser.querySelectorAll('.relay-access-plan-original-price')].map(el => el.textContent)).toEqual(['149', '389']);
    expect([...chooser.querySelectorAll('.relay-access-plan-highlights dd')].map(el => el.textContent)).toEqual(['4,000credit', '无优惠', '16,000credit', '无优惠', '40,000credit', '9 折']);
    expect(chooser.textContent).toContain('月额度为入门版的 4 倍');
    expect(chooser.textContent).toContain('月额度为入门版的 10 倍');
    expect(chooser.querySelectorAll('.relay-access-plan-name')[2].textContent).toBe('专业版');
    expect(container.textContent).toContain('1 元对应 100 credit');
    expect(container.textContent).toContain('模型调用按实际用量及套餐费率扣费。');
    expect(chooser.textContent).not.toMatch(/平台服务费|× 2/);
    expect(container.textContent).not.toMatch(/立即充值|余额充值入口/);
    expect(chooser.textContent).toContain('支持 DeepSeek Flash');
    expect(chooser.textContent).toContain('支持全部已开通套餐计费的模型');
    expect(chooser.textContent).not.toMatch(/token|成本价|scaled credit/i);
    expect(chooser.querySelectorAll('.relay-access-plan-currency')).toHaveLength(0);
    expect(chooser.querySelectorAll('.lucide-percent')).toHaveLength(0);
    expect(chooser.querySelectorAll('.lucide-badge-percent')).toHaveLength(3);
    expect(chooser.querySelectorAll('.recommended')).toHaveLength(1);
    expect(chooser.querySelectorAll('.relay-access-plan-footnote')).toHaveLength(0);
    await act(async () => chooser.querySelectorAll('button')[1].click());
    expect(container.querySelector('.relay-access-purchase-confirm')).toBeNull();
    expect(findButton('暂未开放购买').disabled).toBe(true);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
    expect(creditPlanOffers.every(plan => !personalPlanOffers.some(old => old.slug === plan.slug))).toBe(true);
  });

  it('shows the actual catalogue allowance in the card and checkout when the price matches an older offer', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: [
      { ...creditPlanOffers[1], id: 901, model_credit_units: 12_000_000_000 },
    ] });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} initialPlanChooserOpen />); });
    const card = container.querySelectorAll('#relay-access-personal-plan-panel article')[1];
    expect(card.textContent).toContain('12,000');
    expect(card.textContent).not.toContain('16,000');
    expect(card.querySelector('del')).toBeNull();
    await act(async () => card.querySelector('button').click());
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('12,000 credit');
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('shows approved monthly credit and discounts from a matching live catalogue', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: creditPlanOffers.map((plan, index) => ({ ...plan, id: 900 + index, model_credit_units: plan.monthlyCredits * 1_000_000 })) });
    api.getModelCreditAccount.mockResolvedValue({
      enabled: true, allowed: true, monthly_units: 3_999_123_456, gift_units: 20_000_000, paid_units: 7_000_000, debt_units: 0, units_per_credit: 1_000_000,
      monthly_period_starts_at: '2026-11-01T12:00:00Z',
      monthly_period_ends_at: '2026-12-01T12:00:00Z',
      subscription_expires_at: '2026-12-01T12:00:00Z',
      next_refresh_at: '2026-12-01T12:00:00Z',
    });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} initialPlanChooserOpen />); });
    const chooser = container.querySelector('#relay-access-personal-plan-panel');
    expect([...chooser.querySelectorAll('.relay-access-plan-highlights dd')].map(el => el.textContent)).toEqual(['4,000credit', '无优惠', '16,000credit', '无优惠', '40,000credit', '9 折']);
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('4,026.12 credit');
    // 四个桶各自列出来，用户才知道扣的是哪一笔。
    expect(balance.textContent).toContain('月额度 3,999.12 credit · 邀请赠送 20 credit · 付费余额 7 credit · 欠款 0 credit');
    expect(balance.textContent).toContain('credit 账户：已启用');
    expect(balance.textContent).toContain('当期可用：是');
    // 没有独立余额充值商品/入口时只说明，不给假按钮。
    expect(balance.textContent).toContain('独立充值以支付页开放状态为准');
    expect(balance.textContent).not.toContain('充值余额入口');
    expect(balance.textContent).toContain('月额度按订阅生效日锚定的自然月刷新，有效期内未用额度结转到下一期；提前续费不会提前补额。');
    // 后端没报冻结额度时，余额区不能凭空多出一行「冻结」。
    expect(balance.textContent).not.toContain('冻结月额度');
    // 周期行只翻译后端字段：当前窗口、订阅截止、下一次确定刷新。
    expect(balance.textContent).toContain('本期 2026-11-01 至 2026-12-01');
    expect(balance.textContent).toContain('订阅截止 2026-12-01');
    expect(balance.textContent).toContain('下次刷新 2026-12-01');
    expect(balance.textContent).not.toContain('本期结束后需续费');
    expect(balance.textContent).not.toContain('充值余额');
    expect(container.querySelector('.relay-credit-balance')).toBeNull();
    expect(creditPlanOffers.map(plan => plan.plan_tier)).toEqual([1, 2, 3]);
  });

  it('renders a frozen monthly balance only when the backend reports one and keeps it out of the spendable total', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: creditPlanOffers.map((plan, index) => ({ ...plan, id: 900 + index, model_credit_units: plan.monthlyCredits * 1_000_000 })) });
    api.getModelCreditAccount.mockResolvedValue({
      enabled: true, allowed: false, monthly_units: 0, frozen_monthly_units: 1_500_000_000,
      gift_units: 0, paid_units: 0, debt_units: 0, spendable_units: 0, units_per_credit: 1_000_000,
    });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.querySelector('.relay-access-current-quota-reading strong').textContent).toBe('0 credit');
    // 冻结额度单独一行，只承诺续费解锁，不宣称可用。
    expect(balance.textContent).toContain('冻结月额度 1,500 credit · 续费后解锁，冻结期间不计入可用额度');
    const bucketLine = [...balance.querySelectorAll('.relay-access-current-quota-note')]
      .map(node => node.textContent)
      .find(text => text.startsWith('月额度 '));
    expect(bucketLine).toBe('月额度 0 credit · 邀请赠送 0 credit · 付费余额 0 credit · 欠款 0 credit');
    expect(bucketLine).not.toContain('1,500');
  });

  it('asks for a renewal instead of inventing the next period when the backend sends no next refresh', async () => {
    api.getModelCreditAccount.mockResolvedValue({
      enabled: true, allowed: true, monthly_units: 1_000_000, gift_units: 0, paid_units: 0, debt_units: 0, units_per_credit: 1_000_000,
      monthly_period_starts_at: '2026-11-01T12:00:00Z',
      monthly_period_ends_at: '2026-12-01T12:00:00Z',
      subscription_expires_at: '2026-12-01T12:00:00Z',
    });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('本期 2026-11-01 至 2026-12-01');
    expect(balance.textContent).toContain('订阅截止 2026-12-01');
    expect(balance.textContent).toContain('本期结束后需续费才会有下一期额度');
    // 没有 next_refresh_at 就不显示一个自己算出来的刷新日期。
    expect(balance.textContent).not.toContain('下次刷新');
  });

  it('keeps the old quota and explains it when the backend says the account is not credit-enabled', async () => {
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('25%');
    expect(balance.textContent).toContain('当前使用旧套餐额度，尚未启用 credit 账户');
    expect(balance.textContent).not.toContain('可用 credit');
    // 身份不看商品，只看后端：每个账号都会读一次 credit 接口。
    expect(api.getModelCreditAccount).toHaveBeenCalled();
  });

  it('keeps an unavailable credit balance visible without claiming the plan expired', async () => {
    api.getModelCreditAccount.mockResolvedValue({ enabled: true, allowed: false, monthly_units: 0, gift_units: 12_000_000, paid_units: 5_000_000, debt_units: 0, units_per_credit: 1_000_000 });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('credit 余额（当前模型权限不可用）');
    expect(balance.textContent).toContain('17 credit');
    expect(balance.textContent).toContain('credit 账户：已启用');
    expect(balance.textContent).toContain('当期可用：否（当前模型权限不可用）');
    // allowed=false 不等于套餐到期：只提示核对有效期与权限状态，不承诺续费自动恢复。
    expect(balance.textContent).toContain('请检查套餐有效期及权限状态');
    expect(balance.textContent).not.toMatch(/套餐已到期|套餐到期|续费后恢复|自动恢复|会恢复可用/);
    // 后端没给周期字段时不编周期，也不催一个不存在的续费日期。
    expect(balance.textContent).not.toContain('本期');
    expect(balance.textContent).not.toMatch(/订阅截止|下次刷新/);
    expect(balance.textContent).not.toContain('25%');
  });

  it('keeps legacy usage visible when the credit lookup fails', async () => {
    api.getModelCreditAccount.mockRejectedValue(new Error('offline'));
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('25%');
    expect(balance.textContent).not.toContain('可用 credit');
  });

  it('keeps a depleted credit subscription in the original quota card and reports read errors', async () => {
    api.getModelCreditAccount.mockResolvedValue({ enabled: true, allowed: true, monthly_units: 0, gift_units: 0, paid_units: 0, debt_units: 0, units_per_credit: 1_000_000 });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('0 credit');
    expect(container.querySelector('.relay-credit-balance')).toBeNull();
    api.getModelCreditAccount.mockRejectedValue(new Error('offline'));
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    expect(container.querySelector('.relay-access-current-quota').textContent).toContain('credit 余额读取失败');
  });

  it.each(['gift depleted', 'subscription expired'])('keeps a known credit account visible at zero balance: %s', async () => {
    api.getModelCreditAccount.mockResolvedValue({ enabled: true, allowed: true, monthly_units: 0, gift_units: 0, paid_units: 0, debt_units: 0, units_per_credit: 1_000_000 });
    await act(async () => { root.render(<CatsCoPlansModal onClose={vi.fn()} />); });
    const balance = container.querySelector('.relay-access-current-quota');
    expect(balance.textContent).toContain('可用 credit');
    expect(balance.textContent).toContain('0 credit');
    expect(balance.textContent).not.toContain('25%');
    expect(container.querySelector('.relay-credit-balance')).toBeNull();
  });

  it('keeps the live catalogue purchasable when no draft offer matches', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'alipay_page' }], plans: [
      { id: 891, slug: 'catsco-standard', name: '个人版', price_fen: 9900, currency: 'CNY', duration_days: 30, plan_tier: 2 },
      { id: 892, slug: 'catsco-advanced', name: '专业版', price_fen: 15900, currency: 'CNY', duration_days: 30, plan_tier: 3 },
    ] });
    api.createCommercialOrder.mockResolvedValue({ order: null });
    await renderIntegratedPlans();
    await openPlanChooser();
    const prices = [...container.querySelectorAll('.relay-access-plan-price > strong')].map(el => el.textContent);
    // The ¥59 draft has no catalogue row, so it stays visible as an unbuyable
    // card; the two live packages keep their catalogue ids and prices.
    expect(prices).toEqual(['59', '99', '159']);
    expect(container.textContent).not.toContain('免费版');
    // Presentation copy is keyed by slug, so a listed plan keeps its card copy
    // even when no draft offer matched. What must never leak is the internal
    // quota budget, which is stripped from the public catalogue server-side.
    expect(container.textContent).not.toContain('model_budgets');
    await clickButton('获取 CatsCo 个人版');
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('¥99');
    await clickButton('确认并前往支付宝');
    expect(api.createCommercialOrder).toHaveBeenCalledWith(891, 'alipay_page', expect.any(String), expect.any(Object));
    await clickButton('返回');
    await clickButton('企业');
    expect(container.textContent).toContain('Business Start · 企业落地服务');
    expect(container.querySelector('.enterprise-team')).toBeNull();
    await clickButton('团队');
    expect(container.querySelector('.relay-access-purchase-confirm')).toBeNull();
    expect(findButton('暂未开放购买').disabled).toBe(true);
    expect(api.getRelayCommercial).toHaveBeenCalled();
    expect(api.getCommercialOrders).toHaveBeenCalled();
  });

  it('uses the server plan ID for checkout only when the approved offer matches', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: [
      { id: 918, slug: 'catsco-standard', name: '个人版', price_fen: 9900, currency: 'CNY', duration_days: 30, plan_tier: 2 },
    ] });
    api.createCommercialOrder.mockResolvedValue({ order: null });
    await renderIntegratedPlans();
    await openPlanChooser();
    await clickButton('获取 CatsCo 个人版');
    await clickButton('确认购买');
    expect(api.createCommercialOrder).toHaveBeenCalledWith(918, 'test', expect.any(String), expect.objectContaining({ timeoutMs: 40_000 }));
  });

  it('uses the same live-catalogue fallback for direct plan links', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: [
      { id: 918, slug: 'catsco-standard', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2 },
    ] });
    await renderIntegratedPlans({ initialPlanSlug: 'personal' });
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('¥99');
    expect(findButton('确认购买').disabled).toBe(false);
  });

  it('preserves legacy and allowlisted offers during a partial catalogue rollout', () => {
    // The catalogue has listed the ¥59 package (same slug and price, new id) but
    // still sells the retired ¥399 line; the ¥99/¥159 drafts are not live yet.
    const listed = { ...personalPlanOffers[0], id: 90 };
    const retired = { id: 21, slug: 'catsco-personal', name: '老个人版', price_fen: 39900, duration_days: 30 };
    const internal = { id: 185, slug: 'internal-test', price_fen: 500 };
    const plans = salePlansForOffers(personalPlanOffers, [listed, retired, internal]);
    // Drafts that never went live stay visible but unbuyable, and nothing the
    // catalogue still sells is allowed to disappear behind them.
    expect(plans.map(plan => plan.id)).toEqual([90, -99, -159, 21, 185]);
    expect(plans[0].catalogUnavailable).toBeUndefined();
    expect(plans[1].catalogUnavailable).toBe(true);
    expect(plans[3]).toMatchObject({ price_fen: 39900, useCatalogPresentation: true });
    expect(plans[4].useCatalogPresentation).toBe(true);
    expect(salePlansForOffers(personalPlanOffers, [retired], false)[0].catalogUnavailable).toBe(true);
  });

  it.each(['catsco-basic', 'catsco-standard'])('keeps %s customers on live-price renewal and upgrade paths', async slug => {
    const plans = personalPlanOffers.map((plan, index) => ({ ...plan, id: 90 + index }));
    const activePlan = plans.find(plan => plan.slug === slug);
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans });
    api.getRelayCommercial.mockResolvedValue({ enabled: true, summary: { entitlements: [
      { plan_id: activePlan.id, plan_slug: slug, state: 'active' },
    ] } });
    api.createCommercialOrder.mockResolvedValue({ order: null });
    await renderIntegratedPlans();
    await openPlanChooser();
    const rows = [...container.querySelectorAll('.relay-access-plan-row')];
    for (let index = 0; index < plans.indexOf(activePlan); index++) {
      expect(rows[index].querySelector('button').textContent).toContain('已包含');
      expect(rows[index].querySelector('button').disabled).toBe(true);
    }
    expect(rows[plans.indexOf(activePlan)].querySelector('button').textContent).toContain('续费');
    expect(rows[plans.indexOf(activePlan)].querySelector('button').disabled).toBe(false);
    expect(rows[plans.length - 1].querySelector('button').textContent).toContain('升级至专业版');
    await clickButton('续费');
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain(`¥${activePlan.price_fen / 100}`);
    await clickButton('确认购买');
    expect(api.createCommercialOrder).toHaveBeenCalledWith(activePlan.id, 'test', expect.any(String), expect.any(Object));
  });

  it('keeps unmatched draft offers blocked when there is no server catalogue', async () => {
    await renderIntegratedPlans();
    await openPlanChooser();
    // Layout stays identical to the approved preview even before sales open.
    expect([...container.querySelectorAll('.relay-access-plan-price > strong')].map(el => el.textContent)).toEqual(['59', '99', '159']);
    expect(container.querySelector('.relay-access-plan-list-chooser.current-catalog')).not.toBeNull();
    expect(container.querySelectorAll('.relay-access-plan-highlights')).toHaveLength(0);
    expect(container.textContent).not.toContain('Token');
    expect(findButton('暂未开放购买').disabled).toBe(true);
    await clickButton('暂未开放购买');
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('keeps the complete live catalogue split into personal, team and enterprise categories', async () => {
    const plans = [...personalPlanOffers, teamPlanOffer].map((plan, index) => ({ ...plan, id: 890 + index }));
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans });
    api.createCommercialOrder.mockResolvedValue({ order: null });
    await renderIntegratedPlans();
    await openPlanChooser();
    const personal = container.querySelector('#relay-access-personal-plan-panel');
    expect(personal.querySelectorAll('.relay-access-plan-row')).toHaveLength(3);
    expect(personal.querySelectorAll('.relay-access-plan-highlights')).toHaveLength(0);
    expect(personal.textContent).not.toContain('Token');
    expect(personal.textContent).not.toContain('团队版');
    expect([...container.querySelectorAll('[aria-label="选择方案类型"] [role="tab"]')].map(tab => tab.textContent.trim())).toEqual(['个人', '团队', '企业']);
    await clickButton('企业');
    expect(container.querySelector('.enterprise-team')).toBeNull();
    expect(container.querySelector('.enterprise-reference-relief')).not.toBeNull();
    await clickButton('团队');
    expect(container.querySelectorAll('.enterprise-team')).toHaveLength(1);
    expect(container.textContent).toContain('最多 10 人');
    expect(container.textContent).toContain('8 核 CPU · 16 GB 内存');
    expect(container.querySelector('.enterprise-reference')).toBeNull();
    await clickButton('获取 CatsCo 团队版');
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('¥599');
    await clickButton('确认购买');
    expect(api.createCommercialOrder).toHaveBeenCalledWith(893, 'test', expect.any(String), expect.any(Object));
  });

  it('retains the approved presentation when the catalogue is gated or has no tier metadata', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: false, channels: [], plans: personalPlanOffers.map((plan, index) => ({ ...plan, id: 890 + index, plan_tier: undefined })) });
    await renderIntegratedPlans();
    await openPlanChooser();
    expect(container.querySelectorAll('.relay-access-plan-highlights')).toHaveLength(0);
    expect(container.textContent).not.toContain('Token');
    expect(findButton('暂未开放购买').disabled).toBe(true);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('supports keyboard navigation across all three plan categories', async () => {
    await renderIntegratedPlans();
    await openPlanChooser();
    const personal = container.querySelector('#relay-access-personal-plan-tab');
    personal.focus();
    const press = async key => act(async () => {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    const expectSelected = audience => {
      const selected = container.querySelector(`#relay-access-${audience}-plan-tab`);
      expect(document.activeElement).toBe(selected);
      expect(selected.getAttribute('aria-selected')).toBe('true');
      expect(selected.tabIndex).toBe(0);
      expect(container.querySelector(`#relay-access-${audience}-plan-panel`).getAttribute('aria-labelledby')).toBe(selected.id);
      expect(container.querySelectorAll('[aria-label="选择方案类型"] [aria-selected="true"]')).toHaveLength(1);
    };
    await press('ArrowRight');
    expectSelected('team');
    expect(container.querySelector('.enterprise-team')).not.toBeNull();
    expect(container.querySelector('.enterprise-reference')).toBeNull();
    await press('ArrowRight');
    expectSelected('enterprise');
    expect(container.querySelector('.enterprise-team')).toBeNull();
    expect(container.querySelector('.enterprise-reference')).not.toBeNull();
    await press('ArrowRight');
    expectSelected('personal');
    await press('End');
    expectSelected('enterprise');
    await press('Home');
    expectSelected('personal');
    await press('ArrowLeft');
    expectSelected('enterprise');
  });

  it('keeps personal drafts visible when only the team product is on sale', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: [{ ...teamPlanOffer, id: 893 }] });
    await renderIntegratedPlans();
    await openPlanChooser();
    expect([...container.querySelectorAll('.relay-access-plan-price > strong')].map(el => el.textContent)).toEqual(['59', '99', '159']);
    expect(container.querySelector('#relay-access-personal-plan-panel').textContent).not.toContain('团队版');
    expect(findButton('暂未开放购买').disabled).toBe(true);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it.each(['catsco-basic', 'catsco-standard', 'catsco-advanced'])('preserves renewal and blocks included lower tiers for %s', async slug => {
    const plans = personalPlanOffers.map((plan, index) => ({ ...plan, id: 90 + index }));
    const activePlan = plans.find(plan => plan.slug === slug);
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans });
    api.getRelayCommercial.mockResolvedValue({ enabled: true, summary: { entitlements: [
      { plan_id: activePlan.id, plan_slug: slug, state: 'active' },
    ] } });
    api.createCommercialOrder.mockResolvedValue({ order: null });
    await renderIntegratedPlans();
    await openPlanChooser();
    const rows = [...container.querySelectorAll('.relay-access-plan-row')];
    for (let index = 0; index < plans.indexOf(activePlan); index++) {
      expect(rows[index].querySelector('button').textContent).toContain('已包含');
      expect(rows[index].querySelector('button').disabled).toBe(true);
    }
    expect(rows[plans.indexOf(activePlan)].querySelector('button').textContent).toContain('续费');
    await clickButton('续费');
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('续费后从当前套餐到期日顺延');
    await clickButton('确认购买');
    expect(api.createCommercialOrder).toHaveBeenCalledWith(activePlan.id, 'test', expect.any(String), expect.any(Object));
  });

  it('does not allow a direct basic-plan link to downgrade an active personal account', async () => {
    const plans = personalPlanOffers.map((plan, index) => ({ ...plan, id: 90 + index }));
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans });
    api.getRelayCommercial.mockResolvedValue({ enabled: true, summary: { entitlements: [
      { plan_id: 91, plan_slug: 'catsco-standard', state: 'active' },
    ] } });
    await renderIntegratedPlans({ initialPlanSlug: 'catsco-basic' });
    expect(container.querySelector('.relay-access-purchase-confirm')).toBeNull();
    expect(container.querySelector('.relay-access-plan-row button').disabled).toBe(true);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('uses the provided team price and billing period on the card and in confirmation', async () => {
    const plan = { ...teamPlanOffer, price_fen: 69900, duration_days: 60 };
    await renderModal({ planOffers: personalPlanOffers, teamPlanContent: ({ onSelectPlan }) => <EnterpriseTeam plan={plan} onSelectPlan={onSelectPlan} /> });
    await openPlanChooser();
    await clickButton('团队');
    expect(container.querySelector('.enterprise-team-price').textContent).toBe('¥699/ 60天');
    await clickButton('获取 CatsCo 团队版');
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('¥699，每期 60 天');
  });

  it('moves focus into the chooser, traps Tab, and returns focus on close or purchase', async () => {
    api.getCommercialCatalog.mockResolvedValue({ enabled: true, channels: [{ id: 'test' }], plans: personalPlanOffers.map((plan, index) => ({ ...plan, id: 800 + index })) });
    await renderIntegratedPlans();
    const opener = findButton('升级套餐');
    opener.focus();
    await openPlanChooser();
    const close = container.querySelector('[aria-label="关闭升级套餐"]');
    expect(document.activeElement).toBe(close);
    await act(async () => close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })));
    expect(document.activeElement.textContent).toContain('获取 CatsCo 专业版');
    await act(async () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
    expect(document.activeElement).toBe(close);
    await act(async () => close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.activeElement).toBe(opener);
    await openPlanChooser();
    await clickButton('获取 CatsCo 个人版');
    expect(document.activeElement.textContent).toBe('返回');
    await clickButton('返回');
    expect(document.activeElement).toBe(container.querySelector('[aria-label="关闭升级套餐"]'));
  });

  it('requires an enabled server offer with matching currency, duration and a real ID', () => {
    const offer = personalPlanOffers[1];
    const serverPlan = { ...offer, id: 918 };
    for (const changed of [{ currency: 'USD' }, { duration_days: 365 }, { id: -21 }]) {
      expect(resolvePlanOffers([offer], [{ ...serverPlan, ...changed }])[0].catalogUnavailable).toBe(true);
    }
    expect(resolvePlanOffers([offer], [serverPlan], false)[0].catalogUnavailable).toBe(true);
    expect(resolvePlanOffers([offer], [serverPlan])[0].id).toBe(918);
  });

  async function openDeveloperAccess() {
    const disclosure = container.querySelector('.relay-access-connect-disclosure');
    expect(disclosure).not.toBeNull();
    await act(async () => {
      disclosure.querySelector('summary').click();
      await Promise.resolve();
    });
    expect(disclosure.open).toBe(true);
  }

  async function openQuickConfig() {
    const disclosure = container.querySelector('.relay-access-snippet-disclosure');
    expect(disclosure).not.toBeNull();
    await act(async () => {
      disclosure.querySelector('summary').click();
      await Promise.resolve();
    });
    expect(disclosure.open).toBe(true);
  }

  async function openInviteRedemption() {
    const disclosure = container.querySelector('.relay-access-redeem-disclosure');
    expect(disclosure).not.toBeNull();
    await act(async () => {
      disclosure.querySelector('summary').click();
      await Promise.resolve();
    });
    expect(disclosure.open).toBe(true);
  }

  it('creates, displays, and copies a relay key', async () => {
    api.getRelayConfig.mockResolvedValue({
      base_url: 'https://relay.catsco.cc',
      default_model: 'MiniMax-M3',
      self_service_enabled: true,
      endpoints: [],
    });
    api.createRelayKey.mockResolvedValue({
      key: { id: 'key-1', name: 'CatsCo relay key', state: 'active', hint: '...1111' },
      plain_key: 'sk-bf-created-secret',
    });

    await renderModal();
    await clickButton('生成我的 Key');

    expect(api.createRelayKey).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('CatsCo API Key');
    expect(container.textContent).not.toContain('CatsCo relay key');
    expect(container.textContent).toContain('sk-bf-created-secret');
    await clickButton('复制 Key');
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('sk-bf-created-secret');
  });

  it('reveals, rotates, and revokes an existing relay key', async () => {
    api.getRelayConfig.mockResolvedValue({
      base_url: 'https://relay.catsco.cc',
      default_model: 'MiniMax-M3',
      self_service_enabled: true,
      endpoints: [],
    });
    api.getRelayKey.mockResolvedValue({
      key: { id: 'key-1', name: 'CatsCo relay key', state: 'active', hint: '...1111' },
    });
    api.revealRelayKey.mockResolvedValue({
      key: { id: 'key-1', name: 'CatsCo relay key', state: 'active', hint: '...1111' },
      plain_key: 'sk-bf-revealed-secret',
    });
    api.rotateRelayKey.mockResolvedValue({
      key: { id: 'key-2', name: 'CatsCo relay key', state: 'active', hint: '...2222' },
      plain_key: 'sk-bf-rotated-secret',
    });
    api.revokeRelayKey.mockResolvedValue({});

    await renderModal();
    const keyActionButtons = [...container.querySelectorAll('.relay-access-key-actions button')];
    expect(keyActionButtons).toHaveLength(3);
    expect(keyActionButtons.every((button) => !button.classList.contains('danger'))).toBe(true);
    await clickButton('显示并复制');
    expect(api.revealRelayKey).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('sk-bf-revealed-secret');
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('sk-bf-revealed-secret');

    await clickButton('重新生成');
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(api.rotateRelayKey).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('sk-bf-rotated-secret');

    await clickButton('撤销');
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(api.revokeRelayKey).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('还没有 API Key');
    expect(container.textContent).not.toContain('sk-bf-rotated-secret');
  });

  it('shows the key first and keeps developer access and quick config independently collapsed', async () => {
    await renderModal();

    expect(container.textContent).toContain('套餐概览');
    expect(container.querySelector('.relay-access-key-disclosure')?.open).toBe(true);
    expect(container.querySelector('.relay-access-connect-disclosure')?.open).toBe(false);
    expect(container.querySelector('.relay-access-snippet-disclosure')?.open).toBe(false);
    const disclosureLabels = [...container.querySelectorAll('.relay-access-tool-disclosure-label')];
    expect(disclosureLabels).toHaveLength(3);
    expect(disclosureLabels.every((label) => label.textContent === '')).toBe(true);
    expect(disclosureLabels.every((label) => label.querySelector('svg'))).toBe(true);
    await openDeveloperAccess();
    expect(container.querySelector('.relay-access-connect-disclosure')?.open).toBe(true);
    expect(container.querySelector('.relay-access-snippet-disclosure')?.open).toBe(false);
    await openQuickConfig();
    expect(container.querySelector('.relay-access-connect-disclosure')?.open).toBe(true);
    expect(container.querySelector('.relay-access-snippet-disclosure')?.open).toBe(true);
    const snippetCode = container.querySelector('.relay-access-snippet-code');
    expect(snippetCode?.children[0]?.tagName).toBe('PRE');
    expect(snippetCode?.children[1]?.classList.contains('relay-access-snippet-copy-button')).toBe(true);
  });

  it('exposes dialog semantics and closes the main view with Escape', async () => {
    const onClose = vi.fn();
    await renderModal(onClose);

    const dialog = container.querySelector('[role="dialog"][aria-labelledby="relay-access-dialog-title"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps invite redemption hidden while commercial rollout is disabled', async () => {
    await renderModal();

    expect(container.textContent).toContain('套餐概览');
    expect(container.textContent).toContain('未开放');
    expect(container.textContent).toContain('当前额度和 API Key 不受影响');
    expect(container.textContent).toContain('套餐和邀请码仍在内部测试');
    expect(container.querySelector('.relay-access-invite-form')).toBeNull();
  });

  it('shows invite redemption and shared-pool benefits without exposing model entitlements', async () => {
    api.getRelayUsage.mockImplementation(({ model } = {}) => Promise.resolve({
      configured: true,
      summary: {
        source: 'relay',
        model: model || 'MiniMax-M3',
        quota_configured: true,
        percent: model === 'deepseek-v4-flash' ? 12.5 : 25,
        remaining_percent: model === 'deepseek-v4-flash' ? 87.5 : 75,
        status: 'normal',
        reset_duration: '1M',
        last_reset: '2026-06-08T03:29:30Z',
      },
    }));
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: {
        uid: 38,
        models: ['MiniMax-M3', 'deepseek-v4-flash', 'gpt-5.6-luna'],
        entitlements: [
          {
            state: 'active',
            plan_name: '教师试用包',
            source: 'invite',
            starts_at: '2026-06-29T00:00:00Z',
            expires_at: '2026-07-29T00:00:00Z',
          },
          { state: 'expired', plan_name: '旧套餐' },
        ],
      },
    });

    await renderModal();

    const expectedResetTime = new Date('2026-07-08T03:29:30Z').toLocaleString('zh-CN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    expect(container.textContent).toContain('当前有效');
    expect(container.textContent).toContain('购买记录不会自动改变已有模型额度');
    expect(container.textContent).toContain('教师试用包 · 7月29日 到期');
    expect(container.querySelector('.relay-access-commerce-grid')).toBeNull();
    expect(container.textContent).not.toContain('本周期总用量');
    expect(container.textContent).not.toContain('套餐最近到期');
    expect(container.textContent).toContain('下次');
    expect(container.textContent).toContain(`下次重置时间：${expectedResetTime}`);
    expect(container.textContent).toContain('当前权益');
    expect(container.textContent).not.toContain('2 个模型额度可用');
    expect(container.textContent).not.toContain('gpt-5.6-luna');
    expect(container.textContent).toContain('教师试用包');
    expect(container.textContent).toContain('兑换邀请码');
    const entitlementsPanel = container.querySelector('#relay-access-entitlements-panel');
    expect(entitlementsPanel?.textContent).not.toContain('MiniMax-M3');
    expect(entitlementsPanel?.textContent).not.toContain('deepseek-v4-flash');
    expect(container.textContent).toContain('剩余 75%');
    expect(container.textContent).toContain('所有模型共享总额度，按模型倍率扣减，数据可能延迟。');
    expect(container.textContent).not.toContain('所有套餐内模型共用总额度，并按各自倍率扣减；数据可能延迟几分钟。');
    expect(container.querySelector('.relay-access-current-quota-meta')).toBeNull();
    expect(container.querySelector('.relay-access-current-quota-cycle')?.textContent).toContain(`下次重置时间：${expectedResetTime}`);
    expect(container.querySelector('.relay-access-current-quota-cycle')?.textContent).not.toContain('每月重置');
    expect(api.getRelayUsage).toHaveBeenCalledWith({ scope: 'total' });
    expect(api.getRelayUsage.mock.calls.every(([options]) => options?.scope === 'total' && !options?.model)).toBe(true);
    expect(container.textContent).not.toContain('CNY');
    expect(container.textContent).not.toContain('¥');
    expect(container.textContent).not.toContain('￥');
    expect(container.textContent).not.toContain('禁用套餐');
    expect(container.querySelector('.relay-access-invite-form')).not.toBeNull();
    expect(container.querySelector('.relay-access-redeem-disclosure')?.open).toBe(false);
    const progress = container.querySelector('[role="progressbar"][aria-label="套餐总用量"]');
    expect(progress?.getAttribute('aria-valuenow')).toBe('25');
    expect(progress?.getAttribute('aria-valuetext')).toBe('已用 25%');
    expect(container.querySelector('.relay-access-current-quota-reading strong')?.textContent).toBe('已用 25%');
    expect(container.querySelector('.relay-access-current-quota-reading em')?.textContent).toBe('剩余 75%');
    const entitlementsTab = container.querySelector('#relay-access-entitlements-tab');
    const ordersTab = container.querySelector('#relay-access-orders-tab');
    expect(entitlementsTab?.getAttribute('aria-controls')).toBe('relay-access-entitlements-panel');
    await act(async () => {
      entitlementsTab.focus();
      entitlementsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await Promise.resolve();
    });
    expect(ordersTab?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(ordersTab);
    expect(container.querySelector('#relay-access-orders-panel')).not.toBeNull();
    expect(container.querySelector('.relay-access-order-summary')).toBeNull();
    expect(container.querySelector('.relay-access-order-filters')).toBeNull();
    expect(container.textContent).toContain('暂无订单记录');
    expect(container.textContent).toContain('购买套餐后，订单会显示在这里。');
  });

  it('describes a package without an expiry date as permanently valid', async () => {
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: {
        uid: 38,
        models: [],
        entitlements: [{
          state: 'active',
          plan_name: '内部保留套餐',
          source: 'manual',
          starts_at: '2026-07-27T00:00:00Z',
          expires_at: null,
        }],
      },
    });

    await renderModal();

    const packageRow = container.querySelector('.relay-access-package-row');
    expect(packageRow?.textContent).toContain('长期有效');
    expect(packageRow?.textContent).not.toContain('长期有效 到期');
  });

  it('turns an invite into its bound package instead of a separate invite product', async () => {
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: { uid: 38, models: [], entitlements: [], plans: [] },
    });
    api.redeemRelayInvite.mockResolvedValue({
      summary: {
        uid: 38,
        models: ['gpt-5.6-terra', 'gpt-5.6-sol'],
        entitlements: [{
          id: 12,
          plan_id: 2,
          plan_name: '个人版',
          source: 'invite',
          state: 'active',
          starts_at: '2026-08-12T00:00:00Z',
          expires_at: '2026-09-11T00:00:00Z',
        }],
      },
    });

    await renderModal();
    await openInviteRedemption();
    const input = container.querySelector('#relay-access-invite-code');
    expect(input).not.toBeNull();
    expect(input.getAttribute('name')).toBe('invite_code');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('aria-describedby')).toBe('relay-access-invite-help');
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      valueSetter.call(input, 'PERSONAL-2026');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      input.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.redeemRelayInvite).toHaveBeenCalledWith('PERSONAL-2026');
    expect(container.textContent).toContain('个人版');
    expect(container.textContent).toContain('兑换邀请码');
    expect(container.textContent).not.toContain('邀请码套餐');
  });

  it('labels enforced commercial usage as one shared package pool', async () => {
    api.getRelayUsage.mockResolvedValue({
      configured: true,
      summary: {
        source: 'relay', model: '套餐总额度', quota_configured: true,
        percent: 16.5, remaining_percent: 83.5, status: 'normal', reset_duration: '1M',
      },
    });
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      enforce_enabled: true,
      summary: {
        uid: 38,
        models: ['MiniMax-M2.7', 'MiniMax-M3', 'deepseek-v4-flash', 'gpt-5.6-terra', 'gpt-5.6-sol'],
        entitlements: [{ state: 'active', plan_name: '专业版', expires_at: '2026-09-13T07:32:08Z' }],
      },
    });

    await renderModal();

    expect(api.getRelayUsage).toHaveBeenCalledWith({ scope: 'total' });
    expect(container.textContent).toContain('套餐总额度');
    expect(container.textContent).toContain('专业版 · 9月13日 到期');
    expect(container.textContent).not.toContain('本周期总用量');
    expect(container.textContent).not.toContain('套餐内模型共用同一额度池');
  });

  it('shows explicit no-package state for enabled users without active entitlements', async () => {
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: {
        uid: 38,
        models: [],
        entitlements: [],
        plans: [],
      },
    });

    await renderModal();

    expect(container.textContent).toContain('尚未开通套餐');
    expect(container.textContent).not.toContain('暂无有效期');
    expect(container.textContent).toContain('当前没有有效套餐');
  });

  it('keeps the package total independent from a custom startup model', async () => {
    api.getRelayUsage.mockResolvedValue({
      configured: true,
      summary: {
        source: 'relay',
        model: '套餐总额度',
        quota_configured: true,
        percent: 30,
        remaining_percent: 70,
        status: 'normal',
      },
    });

    await renderModal();

    expect(container.textContent).toContain('套餐总额度');
    expect(container.textContent).toContain('剩余 70%');
  });

  it('shows explicit over-limit warning for the total package quota', async () => {
    api.getRelayUsage.mockResolvedValue({
      configured: true,
      summary: {
        source: 'relay',
        model: 'MiniMax-M3',
        quota_configured: true,
        percent: 149.1,
        remaining_percent: 0,
        status: 'over_limit',
        reset_duration: '1M',
        last_reset: '2026-06-08T03:29:30Z',
      },
    });

    await renderModal();

    expect(container.textContent).toContain('套餐额度已超额');
    expect(container.textContent).toContain('剩余 0%');
    expect(container.textContent).toContain('已用 100%+');
    expect(container.textContent).not.toContain('CNY');
    expect(container.textContent).toContain('请等待额度重置或联系管理员');
  });

  it('does not present zero relay limit as a real remaining quota', async () => {
    api.getRelayUsage.mockResolvedValue({
      configured: true,
      summary: {
        source: 'relay',
        model: 'MiniMax-M3',
        quota_configured: false,
        percent: 0,
        remaining_percent: 0,
        status: 'normal',
      },
    });

    await renderModal();

    expect(container.textContent).toContain('总额度待同步');
    expect(container.textContent).toContain('等待套餐额度同步');
  });

  it('shows gray purchase plans and the configured payment channel', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: true,
      trial_available: true,
      channels: [{ id: 'test', label: '灰度测试支付', test_mode: true }],
      plans: [{
        id: 9,
        slug: 'gray-plan',
        name: '灰度标准包',
        description: '用于内部支付冒烟',
        price_fen: 2990,
        currency: 'CNY',
        sale_state: 'test',
        duration_days: 30,
        model_budgets: { 'MiniMax-M3': 500 },
      }],
    });

    await renderModal();

    expect(container.querySelector('.relay-access-storefront')).toBeNull();
    await openPlanChooser();
    expect(container.textContent).toContain('选择适合你的套餐');
    expect(container.textContent).toContain('灰度标准包');
    expect(container.textContent).toContain('¥29.9');
    expect(container.textContent).not.toContain('灰度测试支付');
    expect(container.textContent).not.toContain('领取体验包');
  });

  it('renders the current Free, Basic and Standard catalog without exposing internal quota values', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: true,
      trial_available: false,
      channels: [],
      plans: [
        {
          id: 90,
          slug: 'catsco-basic',
          name: '基础版',
          description: '适合提炼资料重点、起草邮件和文案。',
          price_fen: 5900,
          duration_days: 30,
          plan_tier: 1,
          model_budgets: { 'MiniMax-M2.7': 1750, 'MiniMax-M3': 1750, 'deepseek-v4-flash': 1750, 'gpt-5.6-terra': 1750, 'gpt-5.6-sol': 1750, 'gpt-5.6-luna': 1750 },
        },
        {
          id: 91,
          slug: 'catsco-standard',
          name: '个人版',
          description: '适合每天整理文件、汇总数据和待办。',
          price_fen: 9900,
          duration_days: 30,
          plan_tier: 2,
          model_budgets: { 'MiniMax-M2.7': 5250, 'MiniMax-M3': 5250, 'deepseek-v4-flash': 5250, 'gpt-5.6-terra': 5250, 'gpt-5.6-sol': 5250, 'gpt-5.6-luna': 5250 },
        },
      ],
    });

    await renderModal();
    await openPlanChooser();

    expect(container.textContent).toContain('选择适合你的套餐');
    expect(container.textContent).toContain('免费版');
    expect(container.textContent).toContain('基础版');
    expect(container.textContent).toContain('个人版');
    expect(container.textContent).toContain('¥0');
    expect(container.textContent).toContain('¥59');
    expect(container.textContent).toContain('¥99');
    expect(container.textContent).not.toContain('200000000');
    expect(container.textContent).not.toContain('10500');
    expect(container.textContent).not.toContain('31500');
    expect(container.textContent).not.toContain('gpt-5.6-luna');
    expect(container.querySelectorAll('.relay-access-plan-row')).toHaveLength(3);
    expect(Array.from(container.querySelectorAll('.relay-access-plan-row button')).every((button) => button.disabled)).toBe(true);
  });

  it('previews three paid plans with matching purchase amounts and nested rights', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'preview', label: '预览' }],
      plans: [
        { id: -59, slug: 'preview-basic', name: '基础版', price_fen: 5900, duration_days: 30, plan_tier: 1 },
        { id: 21, slug: 'catsco-personal', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2 },
        { id: 22, slug: 'catsco-pro', name: '专业版', price_fen: 15900, duration_days: 30, plan_tier: 3 },
      ],
    });
    await renderModal({ showFreePlan: false, planPresentationOverrides: {
      'preview-basic': {
        kicker: 'CATSCO BASIC', actionLabel: '获取 CatsCo 基础版', highlights: [{ kind: 'capacity', label: 'Token 额度', value: '5 亿', unit: 'Token' }], featuresLabel: false,
        features: [
          { label: 'Office 文件处理', details: ['文档阅读与写作', '表格整理与数据汇总'] },
          '查看任务过程与交付结果',
        ],
      },
      'catsco-personal': { features: [{ label: '基础版中的全部权益，以及：', emphasis: true }, 'Agent 后台任务，持续执行'] },
      'catsco-pro': { recommended: false, features: ['Agent 多任务并行'] },
    } });
    await openPlanChooser();
    const cards = [...container.querySelectorAll('.relay-access-plan-row')];
    expect(cards).toHaveLength(3);
    expect(cards.map(card => card.querySelector('.relay-access-plan-price > strong').textContent)).toEqual(['59', '99', '159']);
    expect(container.querySelector('del')).toBeNull();
    expect(container.querySelector('.relay-access-plan-badge')).toBeNull();
    expect(container.textContent).not.toContain('免费版');
    expect(cards[0].querySelector('dl dt').textContent).toBe('Token 额度');
    expect(cards[0].querySelector('dl dd').textContent).toBe('5 亿Token');
    expect(cards[0].querySelector('.relay-access-plan-includes')).toBeNull();
    expect(Array.from(cards[0].querySelectorAll('.relay-access-plan-feature-details > li')).map(item => item.textContent)).toEqual(['文档阅读与写作', '表格整理与数据汇总']);
    expect(cards[0].querySelector('.relay-access-plan-features > li:last-child').textContent).toBe('查看任务过程与交付结果');
    expect(cards[1].querySelector('.relay-access-plan-feature-inherited').textContent).toBe('基础版中的全部权益，以及：');
    expect(cards[2].querySelector('.relay-access-plan-includes').textContent).toBe('包含');
    for (const [name, price] of [['基础版', '¥59'], ['个人版', '¥99'], ['专业版', '¥159']]) {
      await clickButton(name === '基础版' ? '获取 CatsCo 基础版' : `选择${name}`);
      expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain(price);
      await clickButton('返回');
    }
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('opens the team preview purchase at 599 and returns to the team tab', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'preview', label: '预览' }],
      plans: [{ id: 21, slug: 'catsco-personal', name: '个人版', price_fen: 9900, duration_days: 30 }],
    });
    await renderModal({ teamPlanContent: ({ onSelectPlan }) => <EnterpriseTeam onSelectPlan={onSelectPlan} /> });
    await openPlanChooser();
    await clickButton('团队');
    expect(container.querySelector('.enterprise-team').textContent).toContain('最多 10 人');
    expect(container.querySelector('.enterprise-team').textContent).toContain('最高 30 亿 Token');
    expect(container.querySelector('.enterprise-team').textContent).toContain('8 核 CPU · 16 GB 内存');
    await clickButton('获取 CatsCo 团队版');
    expect(container.querySelector('#relay-access-plan-chooser')).toBeNull();
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('¥599');
    await clickButton('返回');
    expect(container.querySelector('#relay-access-team-plan-tab').getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.enterprise-team')).not.toBeNull();
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('uses an enterprise preview override without changing personal plan selection', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'preview', label: '预览' }],
      plans: [{ id: 918, slug: 'catsco-standard', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2 }],
    });
    await renderModal({ enterprisePlanContent: <section aria-label="企业布局预览">定制企业服务内容</section> });
    await openPlanChooser();
    await clickButton('企业');
    expect(container.querySelector('[aria-label="企业布局预览"]')?.textContent).toBe('定制企业服务内容');
    expect(container.querySelector('.relay-access-enterprise-card')).toBeNull();
    await clickButton('个人');
    await clickButton('选择个人版');
    expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain('¥99');
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('opens purchase confirmation directly from each plan and returns to the chooser', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'preview', label: '预览' }],
      plans: [
        { id: -59, slug: 'preview-basic', name: '基础版', price_fen: 5900, duration_days: 30, plan_tier: 1 },
        { id: 21, slug: 'catsco-personal', name: '个人版', price_fen: 39900, duration_days: 30 },
        { id: 22, slug: 'catsco-pro', name: '专业版', price_fen: 79900, duration_days: 30 },
      ],
    });
    await renderModal({ showFreePlan: false });
    await openPlanChooser();
    expect(container.querySelector('.relay-access-plan-row.recommended')).not.toBeNull();
    expect(container.querySelector('.is-selected')).toBeNull();
    expect(container.querySelector('.relay-access-plan-selection-footer')).toBeNull();
    expect(container.textContent).not.toContain('下一步');
    for (const [name, price] of [['基础版', '¥59'], ['个人版', '¥399'], ['专业版', '¥799']]) {
      await clickButton(`选择${name}`);
      expect(container.querySelector('#relay-access-plan-chooser')).toBeNull();
      expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain(price);
      expect(container.querySelector('.relay-access-purchase-confirm').textContent).toContain(name);
      await clickButton('返回');
      expect(container.querySelector('.relay-access-purchase-confirm')).toBeNull();
      expect(container.querySelector('#relay-access-plan-chooser')).not.toBeNull();
      expect(container.querySelector('.relay-access-plan-selection-footer')).toBeNull();
    }
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('keeps an allowlisted gray plan visible alongside the official catalog', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: false,
      trial_available: false,
      channels: [{ id: 'alipay_page', label: '支付宝支付', test_mode: false }],
      plans: [
        {
          id: 90,
          slug: 'catsco-basic',
          name: '基础版',
          price_fen: 5900,
          duration_days: 30,
          plan_tier: 1,
          model_budgets: { 'MiniMax-M2.7': 1750 },
        },
        {
          id: 91,
          slug: 'catsco-standard',
          name: '个人版',
          price_fen: 9900,
          duration_days: 30,
          plan_tier: 2,
          model_budgets: { 'MiniMax-M2.7': 5250 },
        },
        {
          id: 184,
          slug: 'uid38-internal-5cny-20260822',
          name: 'UID38 内测 ¥5',
          description: '仅供 UID 38 验证支付链路。',
          price_fen: 500,
          sale_state: 'test',
          duration_days: 1,
          model_budgets: { 'MiniMax-M2.7': 0.05 },
        },
      ],
    });

    await renderModal();
    await openPlanChooser();

    expect(container.textContent).toContain('UID38 内测 ¥5');
    expect(container.textContent).toContain('内测套餐');
    expect(container.textContent).toContain('¥5');
    expect(container.querySelectorAll('.relay-access-plan-row')).toHaveLength(4);
  });

  it('offers renewal for the top plan and blocks lower-tier purchases', async () => {
    const plans = [
      { id: 891, slug: 'catsco-standard', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2, model_budgets: { 'gpt-5.6-terra': 100 } },
      { id: 892, slug: 'catsco-advanced', name: '专业版', price_fen: 15900, duration_days: 30, plan_tier: 3, model_budgets: { 'gpt-5.6-terra': 300 } },
    ];
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'alipay_page', label: '支付宝支付' }],
      plans,
    });
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: {
        uid: 38,
        models: ['gpt-5.6-terra'],
        entitlements: [{
          plan_id: 892, plan_name: '专业版', source: 'invite', state: 'active',
          starts_at: '2026-08-14T00:00:00Z', expires_at: '2026-09-13T00:00:00Z',
        }],
      },
    });

    await renderModal();
    await openPlanChooser();

    const rows = Array.from(container.querySelectorAll('.relay-access-plan-row'));
    const personalButton = rows.find(row => row.textContent.includes('个人版'))?.querySelector('button');
    const proButton = rows.find(row => row.textContent.includes('专业版'))?.querySelector('button');
    expect(personalButton?.textContent).toContain('已包含');
    expect(proButton?.textContent).toContain('续费');
    expect(personalButton?.disabled).toBe(true);
    expect(proButton?.disabled).toBe(false);
    expect(api.createCommercialOrder).not.toHaveBeenCalled();

    await clickButton('续费');
    const confirm = container.querySelector('.relay-access-purchase-confirm');
    expect(confirm?.textContent).toContain('续费后从当前套餐到期日顺延 30 天');
    // 机器恢复取决于它自己的状态，不能无条件承诺「续费就自动恢复」。
    expect(confirm?.textContent).toContain('云托管员工是否恢复取决于它自己的状态');
    expect(confirm?.textContent).toContain('仍在数据保留期内的到期暂停机器，续费后可以恢复运行');
    expect(confirm?.textContent).toContain('已释放或已删除的实例无法恢复');
    expect(confirm?.textContent).toContain('人工暂停的机器不会因续费自动恢复');
    expect(confirm?.textContent).not.toContain('到期保留期的云托管员工会自动恢复');
  });

  it('offers Basic users an immediate Standard upgrade with explicit reset timing', async () => {
    const plans = [
      { id: 890, slug: 'catsco-basic', name: '基础版', price_fen: 5900, duration_days: 30, plan_tier: 1, model_budgets: { 'gpt-5.6-terra': 100 } },
      { id: 891, slug: 'catsco-standard', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2, model_budgets: { 'gpt-5.6-terra': 300 } },
    ];
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'alipay_page', label: '支付宝支付' }],
      plans,
    });
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: {
        uid: 38,
        models: ['gpt-5.6-terra'],
        entitlements: [{
          plan_id: 890, plan_slug: 'catsco-basic', plan_name: '基础版', source: 'order', state: 'active',
          starts_at: '2026-08-14T00:00:00Z', expires_at: '2026-09-13T00:00:00Z',
        }],
      },
    });

    await renderModal();
    await openPlanChooser();

    const rows = Array.from(container.querySelectorAll('.relay-access-plan-row'));
    const basicButton = rows.find(row => row.textContent.includes('基础版'))?.querySelector('button');
    const standardButton = rows.find(row => row.textContent.includes('个人版'))?.querySelector('button');
    expect(basicButton?.textContent).toContain('续费');
    expect(basicButton?.disabled).toBe(false);
    expect(standardButton?.textContent).toContain('升级至个人版');
    expect(standardButton?.disabled).toBe(false);

    await clickButton('升级至个人版');
    expect(container.querySelector('.relay-access-purchase-confirm')?.textContent).toContain('支付成功后立即切换，旧套餐剩余时间不顺延；新套餐从支付时刻重新计算 30 天，额度按新套餐重置。');
    expect(api.createCommercialOrder).not.toHaveBeenCalled();
  });

  it('opens the wide plan chooser from the quota card and keeps the purchase flow connected', async () => {
    const plans = [
      { id: 890, slug: 'catsco-basic', name: '基础版', price_fen: 5900, duration_days: 30, plan_tier: 1, model_budgets: { 'gpt-5.6-terra': 100 } },
      { id: 891, slug: 'catsco-standard', name: '个人版', price_fen: 9900, duration_days: 30, plan_tier: 2, model_budgets: { 'gpt-5.6-terra': 200 } },
      { id: 892, slug: 'catsco-advanced', name: '专业版', price_fen: 15900, duration_days: 30, plan_tier: 3, model_budgets: { 'gpt-5.6-terra': 300 } },
    ];
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      channels: [{ id: 'alipay_page', label: '支付宝支付' }],
      plans,
    });
    api.getRelayCommercial.mockResolvedValue({
      enabled: true,
      summary: {
        uid: 38,
        models: ['gpt-5.6-terra'],
        entitlements: [{
          plan_id: 890, plan_slug: 'catsco-basic', plan_name: '基础版', source: 'order', state: 'active',
          starts_at: '2026-08-14T00:00:00Z', expires_at: '2026-09-13T00:00:00Z',
        }],
      },
    });

    await renderModal();

    const planChooserButton = findButton('升级套餐');
    expect(planChooserButton).not.toBeUndefined();
    expect(planChooserButton.getAttribute('aria-controls')).toBe('relay-access-plan-chooser');
    expect(planChooserButton.getAttribute('aria-expanded')).toBe('false');
    expect(planChooserButton.querySelector('svg')).toBeNull();
    await clickButton('升级套餐');

    const chooser = container.querySelector('[role="dialog"][aria-label="升级套餐"]');
    expect(chooser).not.toBeNull();
    expect(chooser.id).toBe('relay-access-plan-chooser');
    expect(planChooserButton.getAttribute('aria-expanded')).toBe('true');
    expect(chooser.querySelectorAll('.relay-access-plan-list-chooser .relay-access-plan-row')).toHaveLength(4);
    expect(chooser.textContent).toContain('个人企业');

    const enterpriseTab = chooser.querySelector('[role="tab"][aria-selected="false"]');
    expect(enterpriseTab?.textContent).toContain('企业');
    await act(async () => {
      enterpriseTab.click();
      await Promise.resolve();
    });
    expect(chooser.textContent).toContain('Business Start');
    expect(chooser.textContent).toContain('4,999');
    expect(chooser.querySelector('.relay-access-enterprise-card')).not.toBeNull();

    const personalTab = chooser.querySelector('[role="tab"][aria-selected="false"]');
    await act(async () => {
      personalTab.click();
      await Promise.resolve();
    });
    expect(chooser.querySelectorAll('.relay-access-plan-list-chooser .relay-access-plan-row')).toHaveLength(4);

    const upgradeButton = [...chooser.querySelectorAll('button')].find(button => button.textContent.includes('升级至专业版'));
    expect(upgradeButton).not.toBeUndefined();
    await act(async () => {
      upgradeButton.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="dialog"][aria-label="升级套餐"]')).toBeNull();
    expect(container.querySelector('.relay-access-purchase-confirm')?.textContent).toContain('支付成功后立即切换，旧套餐剩余时间不顺延；新套餐从支付时刻重新计算 30 天，额度按新套餐重置。');
  });

  it('shows a complete, filterable order history without hiding older orders', async () => {
    const orders = [
      { order_no: 'CCORDER01', plan_name: '待支付套餐', amount_fen: 9900, status: 'pending', created_at: '2026-08-10T01:00:00Z' },
      { order_no: 'CCORDER02', plan_name: '已生效套餐 2', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-09T01:00:00Z' },
      { order_no: 'CCORDER03', plan_name: '已生效套餐 3', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-08T01:00:00Z' },
      { order_no: 'CCORDER04', plan_name: '已生效套餐 4', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-07T01:00:00Z' },
      { order_no: 'CCORDER05', plan_name: '已生效套餐 5', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-06T01:00:00Z' },
      { order_no: 'CCORDER06', plan_name: '已生效套餐 6', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-05T01:00:00Z' },
      { order_no: 'CCORDER07', plan_name: '已生效套餐 7', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-04T01:00:00Z' },
      { order_no: 'CCORDER08', plan_name: '已生效套餐 8', amount_fen: 4900, status: 'fulfilled', created_at: '2026-08-03T01:00:00Z' },
      { order_no: 'CCORDER09', plan_name: '已退款套餐', amount_fen: 4900, status: 'refunded', created_at: '2026-08-02T01:00:00Z' },
      { order_no: 'CCORDER10', plan_name: '已关闭套餐', amount_fen: 4900, status: 'closed', created_at: '2026-08-01T01:00:00Z', closed_at: '2026-08-01T02:00:00Z' },
    ];
    api.getCommercialOrders.mockResolvedValue({ orders });

    await renderModal();
    await clickButton('订单记录');

    expect(container.querySelectorAll('.relay-access-order-summary')).toHaveLength(8);
    expect(container.querySelector('.relay-access-billing-toolbar [aria-label="筛选订单"]')).not.toBeNull();
    expect(container.querySelector('#relay-access-orders-panel [aria-label="筛选订单"]')).toBeNull();
    expect(container.textContent).toContain('查看其余 2 条');
    await clickButton('查看其余 2 条');
    expect(container.querySelectorAll('.relay-access-order-summary')).toHaveLength(10);

    await clickButton('待处理');
    expect(findButton('待处理')?.getAttribute('aria-pressed')).toBe('true');
    const pendingRows = container.querySelectorAll('.relay-access-order-summary');
    expect(pendingRows).toHaveLength(1);
    expect(pendingRows[0].textContent).toContain('待支付套餐');
    await clickButton('待支付套餐');
    const expandedPending = container.querySelector('.relay-access-order-row.expanded');
    expect(expandedPending?.querySelector('.relay-access-order-id')?.textContent).toContain('CCORDER01');
    expect(expandedPending?.textContent).toContain('支付方式');
    expect(container.querySelector('.relay-access-checkout:not(.relay-access-order-details)')).toBeNull();
    expect(expandedPending?.querySelectorAll('.relay-access-order-amount')).toHaveLength(1);
    await clickButton('待处理');

    await clickButton('退款 / 关闭');
    expect(findButton('退款 / 关闭')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelectorAll('.relay-access-order-summary')).toHaveLength(2);
    const closedOrder = [...container.querySelectorAll('.relay-access-order-summary')]
      .find(row => row.textContent.includes('已关闭套餐'));
    expect(closedOrder?.querySelector('.relay-access-order-heading')?.textContent).toContain('已关闭');
    await clickButton('已关闭套餐');
    const expandedClosed = container.querySelector('.relay-access-order-row.expanded');
    expect(expandedClosed?.querySelector('.relay-access-order-id')?.getAttribute('title')).toBe('CCORDER10');
    expect(expandedClosed?.textContent).toContain('关闭时间');
    expect(container.textContent).toContain('已退款套餐');
    expect(container.textContent).toContain('已关闭套餐');
  });

  it('keeps copy, cancellation and refreshed status inside the expanded history row', async () => {
    let order = {
      order_no: 'CCHISTORYACTION01', plan_name: '历史订单操作测试', amount_fen: 5900,
      status: 'pending', channel: 'alipay_page', created_at: '2026-11-01T01:00:00Z',
      checkout_url: 'https://openapi.alipay.test/history',
    };
    const otherOrder = { order_no: 'CCHISTORYOTHER', plan_name: '另一笔订单', amount_fen: 9900, status: 'refunded' };
    api.getCommercialOrders.mockImplementation((orderNo) => Promise.resolve(orderNo ? { order } : { orders: [otherOrder, order] }));
    api.cancelCommercialOrder.mockImplementation(async () => {
      order = { ...order, status: 'closed', checkout_url: '', closed_at: '2026-11-01T02:00:00Z' };
      return { order };
    });
    await renderModal();
    await clickButton('订单记录');
    await clickButton('历史订单操作测试');
    const summary = container.querySelector('.relay-access-order-row.expanded .relay-access-order-summary');
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('.relay-access-checkout')).toHaveLength(1);
    await act(async () => {
      container.querySelector('[aria-label="复制订单号"]').click();
      await Promise.resolve();
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(order.order_no);
    await clickButton('取消订单');
    expect(api.cancelCommercialOrder).toHaveBeenCalledWith(order.order_no, { timeoutMs: 25_000 });
    expect(container.querySelector('.relay-access-order-row.expanded')?.textContent).toContain('关闭时间');
    expect(container.querySelector('.relay-access-order-row.expanded .relay-access-order-summary')?.textContent).toContain('已关闭');
    expect(container.querySelector('.relay-access-order-summary')?.textContent).toContain('另一笔订单');
    await clickButton('刷新状态');
    expect(api.getCommercialOrders).toHaveBeenCalledWith(order.order_no, { timeoutMs: 20_000 });
    await clickButton('历史订单操作测试');
    expect(container.querySelector('.relay-access-order-details')).toBeNull();
    expect(summary.getAttribute('aria-expanded')).toBe('false');
  });

  it('labels fallback update timestamps without claiming they are payment or closure times', async () => {
    const order = {
      order_no: 'CCUPDATETIME01', plan_name: '时间字段测试', amount_fen: 5900,
      status: 'refunded', created_at: '2026-11-01T01:00:00Z', updated_at: '2026-11-01T02:00:00Z',
    };
    api.getCommercialOrders.mockResolvedValue({ orders: [order] });
    await renderModal();
    await clickButton('订单记录');
    await clickButton('时间字段测试');
    const details = container.querySelector('.relay-access-order-details');
    expect(details.textContent).toContain('最近更新时间');
    expect(details.textContent).not.toContain('退款时间');
    expect(container.querySelectorAll('.relay-access-order-heading strong')).toHaveLength(1);
    expect(container.querySelectorAll('.relay-access-order-amount')).toHaveLength(1);
    expect(container.querySelectorAll('.relay-access-order-id')).toHaveLength(1);
  });

  it('creates and confirms a gray payment from the user purchase flow', async () => {
    const plan = {
      id: 9,
      slug: 'gray-plan',
      name: '灰度标准包',
      price_fen: 2990,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
      model_budgets: { 'MiniMax-M3': 500 },
    };
    const pendingOrder = {
      order_no: 'CCWEBTEST0001',
      plan_name: plan.name,
      amount_fen: plan.price_fen,
      currency: 'CNY',
      channel: 'test',
      status: 'pending',
      created_at: '2026-07-14T06:00:00Z',
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: true,
      trial_available: false,
      channels: [{ id: 'test', label: '灰度测试支付', test_mode: true }],
      plans: [plan],
    });
    api.createCommercialOrder.mockResolvedValue({ order: pendingOrder });
    api.confirmCommercialTestPayment.mockResolvedValue({
      ok: true,
      order: { ...pendingOrder, status: 'fulfilled' },
      summary: { uid: 38, total_cny: 500, totals_by_model: { 'MiniMax-M3': 500 } },
    });

    await renderModal();
    await openPlanChooser();
    const purchaseButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent.includes('购买'));
    await act(async () => {
      purchaseButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.createCommercialOrder).not.toHaveBeenCalled();
    expect(container.textContent).toContain('确认购买');
    expect(container.querySelector('.relay-access-purchase-confirm')?.textContent).not.toContain('云托管员工到期后保留 15 天');
    await clickButton('确认购买');

    expect(api.createCommercialOrder).toHaveBeenCalledWith(9, 'test', expect.stringMatching(/^order_/), { timeoutMs: 40_000 });
    expect(container.textContent).toContain('待支付');
    const confirmButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent.includes('完成灰度测试支付'));
    const usageCallsBeforeConfirm = api.getRelayUsage.mock.calls.length;
    await act(async () => {
      confirmButton.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.confirmCommercialTestPayment).toHaveBeenCalledWith('CCWEBTEST0001');
    expect(api.getRelayUsage.mock.calls.length).toBeGreaterThan(usageCallsBeforeConfirm);
    expect(container.textContent).toContain('支付成功');
    expect(container.textContent).toContain('套餐已生效');
  });

  it('renders an Alipay page checkout without exposing the test confirmation action', async () => {
    const plan = {
      id: 10,
      slug: 'alipay-plan',
      name: '支付宝灰度包',
      price_fen: 990,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
      model_budgets: { 'MiniMax-M3': 100 },
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: false,
      trial_available: false,
      channels: [{ id: 'alipay_page', label: '支付宝支付', test_mode: false }],
      plans: [plan],
    });
    api.createCommercialOrder.mockResolvedValue({
      order: {
        order_no: 'CCALIPAYWEB0001',
        plan_name: plan.name,
        amount_fen: plan.price_fen,
        currency: 'CNY',
        channel: 'alipay_page',
        status: 'pending',
        checkout_url: 'https://openapi.alipay.test/gateway.do',
        created_at: '2026-07-14T06:00:00Z',
      },
    });
    const paymentWindow = {
      opener: window,
      location: { replace: vi.fn() },
      document: { title: '', body: { textContent: '' } },
      close: vi.fn(),
    };
    window.open.mockReturnValue(paymentWindow);

    await renderModal();
    await openPlanChooser();
    const purchaseButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent.includes('购买'));
    await act(async () => {
      purchaseButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.createCommercialOrder).not.toHaveBeenCalled();
    await clickButton('确认并前往支付宝');

    expect(api.createCommercialOrder).toHaveBeenCalledWith(10, 'alipay_page', expect.stringMatching(/^order_/), { timeoutMs: 40_000 });
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(paymentWindow.location.replace).toHaveBeenCalledWith('https://openapi.alipay.test/gateway.do');
    expect(container.textContent).toContain('支付宝支付 ¥9.9');
    const paymentLink = container.querySelector('.relay-access-payment-redirect a');
    expect(paymentLink?.getAttribute('href')).toBe('https://openapi.alipay.test/gateway.do');
    expect(paymentLink?.getAttribute('target')).toBe('_blank');
    expect(paymentLink?.getAttribute('rel')).toContain('noopener');
    expect(container.textContent).not.toContain('完成灰度测试支付');
    expect(container.textContent).toContain('订单金额');
    expect(container.textContent).toContain('支付方式');
    expect(container.textContent).toContain('创建时间');
    const copyOrderButton = container.querySelector('button[aria-label="复制订单号"]');
    await act(async () => {
      copyOrderButton.click();
      await Promise.resolve();
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('CCALIPAYWEB0001');
  });

  it('keeps a usable payment link when the browser blocks the Alipay popup', async () => {
    const plan = {
      id: 18,
      slug: 'popup-blocked-plan',
      name: '弹窗拦截测试包',
      price_fen: 100,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
    };
    const checkoutURL = 'https://openapi.alipay.test/popup-blocked';
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: false,
      channels: [{ id: 'alipay_page', label: '支付宝支付', test_mode: false }],
      plans: [plan],
    });
    api.createCommercialOrder.mockResolvedValue({
      order: {
        order_no: 'CCPOPUPBLOCKED0001',
        plan_id: plan.id,
        plan_name: plan.name,
        amount_fen: plan.price_fen,
        currency: 'CNY',
        channel: 'alipay_page',
        status: 'pending',
        checkout_url: checkoutURL,
        created_at: new Date().toISOString(),
      },
    });
    window.open.mockReturnValue(null);

    await renderModal();
    await openPlanChooser();
    await clickButton('购买');
    await clickButton('确认并前往支付宝');

    expect(api.createCommercialOrder).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('浏览器拦截了新窗口');
    const paymentLink = container.querySelector('.relay-access-payment-redirect a');
    expect(paymentLink?.getAttribute('href')).toBe(checkoutURL);
    expect(paymentLink?.textContent).toContain('前往支付宝付款');
  });

  it('suppresses rapid duplicate purchase confirmation clicks', async () => {
    const plan = {
      id: 19,
      slug: 'rapid-click-plan',
      name: '连续点击测试包',
      price_fen: 100,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: true,
      channels: [{ id: 'test', label: '灰度测试支付', test_mode: true }],
      plans: [plan],
    });
    let resolveCreate;
    api.createCommercialOrder.mockReturnValue(new Promise((resolve) => {
      resolveCreate = resolve;
    }));

    await renderModal();
    await openPlanChooser();
    await clickButton('购买');
    const confirmButton = findButton('确认购买');
    await act(async () => {
      confirmButton.click();
      confirmButton.click();
      await Promise.resolve();
    });

    expect(api.createCommercialOrder).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCreate({
        order: {
          order_no: 'CCRAPIDCLICK0001', plan_id: plan.id, plan_name: plan.name,
          amount_fen: plan.price_fen, currency: 'CNY', channel: 'test', status: 'pending',
        },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  });

  it('keeps the Alipay label on a pending order after the channel is disabled', async () => {
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: false,
      trial_available: false,
      channels: [],
      plans: [],
    });
    api.getCommercialOrders.mockResolvedValue({
      orders: [{
        order_no: 'CCALIPAYWEB0002',
        plan_name: '历史支付宝订单',
        amount_fen: 990,
        currency: 'CNY',
        channel: 'alipay_page',
        status: 'pending',
        checkout_url: 'https://openapi.alipay.test/gateway.do',
        created_at: '2026-07-14T06:00:00Z',
      }],
    });

    await renderModal();
    expect(container.textContent).toContain('支付宝支付 ¥9.9');
  });

  it('reuses the client request id across modal remount after an uncertain server failure', async () => {
    const plan = {
      id: 11,
      slug: 'network-retry-plan',
      name: '网络重试包',
      price_fen: 990,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: true,
      channels: [{ id: 'test', label: '灰度测试支付', test_mode: true }],
      plans: [plan],
    });
    const networkError = new Error('服务暂时不可用');
    networkError.status = 500;
    api.createCommercialOrder
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce({
        order: {
          order_no: 'CCRETRY0001',
          plan_name: plan.name,
          amount_fen: plan.price_fen,
          channel: 'test',
          status: 'pending',
        },
      });

    await renderModal();
    await openPlanChooser();
    await clickButton('购买');
    await clickButton('确认购买');
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await renderModal();
    await openPlanChooser();
    await clickButton('购买');
    await clickButton('确认购买');

    expect(api.createCommercialOrder).toHaveBeenCalledTimes(2);
    expect(api.createCommercialOrder.mock.calls[0][2]).toBe(api.createCommercialOrder.mock.calls[1][2]);
    expect(api.createCommercialOrder.mock.calls[0][3]).toEqual({ timeoutMs: 40_000 });
  });

  it('keeps the client request id after a successful pending response when order reload fails', async () => {
    const plan = {
      id: 14,
      slug: 'reload-failure-plan',
      name: '重载保护包',
      price_fen: 990,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
    };
    const pending = {
      order_no: 'CCRELOADSAFE0001',
      plan_id: plan.id,
      plan_name: plan.name,
      amount_fen: plan.price_fen,
      channel: 'test',
      status: 'pending',
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: true,
      channels: [{ id: 'test', label: '灰度测试支付', test_mode: true }],
      plans: [plan],
    });
    api.createCommercialOrder.mockResolvedValue({ order: pending });

    await renderModal();
    await openPlanChooser();
    await clickButton('购买');
    await clickButton('确认购买');
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    api.getCommercialOrders.mockRejectedValue(new Error('temporary order list failure'));
    await renderModal();
    await openPlanChooser();
    await clickButton('购买');
    await clickButton('确认购买');

    expect(api.createCommercialOrder).toHaveBeenCalledTimes(2);
    expect(api.createCommercialOrder.mock.calls[0][2]).toBe(api.createCommercialOrder.mock.calls[1][2]);
    expect(container.textContent).toContain('CCRELOADSAFE0001');
  });

  it('opens an existing pending order instead of creating another payable order', async () => {
    const plan = {
      id: 12,
      slug: 'resume-plan',
      name: '恢复订单包',
      price_fen: 1990,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
    };
    const pending = {
      order_no: 'CCRESUME0001',
      plan_id: plan.id,
      plan_name: plan.name,
      amount_fen: plan.price_fen,
      channel: 'alipay_page',
      status: 'pending',
      checkout_url: '',
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: false,
      channels: [{ id: 'alipay_page', label: '支付宝支付', test_mode: false }],
      plans: [plan],
    });
    api.getCommercialOrders.mockResolvedValue({ orders: [pending] });

    await renderModal();
    await openPlanChooser();
    expect(container.textContent).toContain('正在恢复支付宝收银台链接');
    await clickButton('继续支付');

    expect(api.createCommercialOrder).not.toHaveBeenCalled();
    expect(container.textContent).toContain('CCRESUME0001');
  });

  it('shows the payment countdown and lets the user cancel an unpaid order', async () => {
    const plan = {
      id: 16,
      slug: 'cancel-plan',
      name: '可取消套餐',
      price_fen: 39900,
      currency: 'CNY',
      sale_state: 'test',
      duration_days: 30,
    };
    const pending = {
      order_no: 'CCCANCELWEB0001',
      plan_id: plan.id,
      plan_name: plan.name,
      amount_fen: plan.price_fen,
      currency: 'CNY',
      channel: 'alipay_page',
      status: 'pending',
      checkout_url: 'https://openapi.alipay.test/cancel-me',
      expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      created_at: new Date().toISOString(),
    };
    api.getCommercialCatalog.mockResolvedValue({
      enabled: true,
      test_mode: false,
      channels: [{ id: 'alipay_page', label: '支付宝支付', test_mode: false }],
      plans: [plan],
    });
    api.getCommercialOrders.mockResolvedValue({ orders: [pending] });
    api.cancelCommercialOrder.mockResolvedValue({
      ok: true,
      order: { ...pending, status: 'closed', checkout_url: '', closed_at: new Date().toISOString() },
    });

    await renderModal();
    await openPlanChooser();
    await clickButton('继续支付');

    expect(container.textContent).toMatch(/剩余 [45]:\d{2}/);
    expect(container.textContent).toContain('支付剩余时间');
    await clickButton('取消订单');

    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('取消这笔订单'));
    expect(api.cancelCommercialOrder).toHaveBeenCalledWith('CCCANCELWEB0001', { timeoutMs: 25_000 });
    expect(container.textContent).toContain('已关闭');
    expect(container.textContent).not.toContain('支付剩余时间');
  });

  it('actively recovers a recently closed Alipay order when the user opens it', async () => {
    const closed = {
      order_no: 'CCCLOSEDWEB0001',
      plan_id: 13,
      plan_name: '关闭订单恢复包',
      amount_fen: 990,
      channel: 'alipay_page',
      status: 'closed',
      closed_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };
    api.getCommercialOrders.mockImplementation((orderNo) => Promise.resolve(
      orderNo
        ? { order: { ...closed, status: 'fulfilled', paid_at: new Date().toISOString() } }
        : { orders: [closed] },
    ));

    await renderModal();
    await clickButton('订单记录');
    await clickButton('关闭订单恢复包');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getCommercialOrders).toHaveBeenCalledWith('CCCLOSEDWEB0001', {
      signal: expect.any(AbortSignal),
      timeoutMs: 20_000,
    });
    expect(container.textContent).toContain('已生效');
  });

  it('retries a recently closed Alipay order instead of stopping after one unchanged query', async () => {
    vi.useFakeTimers();
    try {
      const closed = {
        order_no: 'CCCLOSEDRETRY0001',
        plan_id: 15,
        plan_name: '关闭订单重试包',
        amount_fen: 990,
        channel: 'alipay_page',
        status: 'closed',
        closed_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      };
      api.getCommercialOrders.mockImplementation((orderNo) => Promise.resolve(
        orderNo ? { order: closed } : { orders: [closed] },
      ));

      await renderModal();
      await clickButton('订单记录');
      await clickButton('关闭订单重试包');
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const orderCalls = () => api.getCommercialOrders.mock.calls.filter(([orderNo]) => orderNo === closed.order_no).length;
      expect(orderCalls()).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(orderCalls()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes fulfilled quota with a controller independent from payment polling', async () => {
    const pending = {
      order_no: 'CCFULFILLEDREFRESH0001',
      plan_id: 16,
      plan_name: '到账刷新包',
      amount_fen: 990,
      channel: 'alipay_page',
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    api.getCommercialOrders.mockImplementation((orderNo) => Promise.resolve(
      orderNo ? { order: { ...pending, status: 'fulfilled' } } : { orders: [pending] },
    ));

    await renderModal();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getRelayCommercial.mock.calls.length).toBeGreaterThanOrEqual(2);
    const refreshOptions = api.getRelayCommercial.mock.calls.at(-1)[0];
    expect(refreshOptions.signal).toBeInstanceOf(AbortSignal);
    expect(refreshOptions.signal.aborted).toBe(false);
    expect(container.textContent).toContain('已生效');
  });
});
