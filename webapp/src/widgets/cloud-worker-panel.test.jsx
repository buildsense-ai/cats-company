import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

import CloudWorkerPanel from './cloud-worker-panel';

describe('CloudWorkerPanel', () => {
  let container;
  let root;

  const quota = { enabled: true, total: 3, used: 1, remaining: 2 };

  const worker = (overrides = {}) => ({
    id: 91,
    uid: 91,
    tenant_name: 'tenant-a',
    display_name: '云端审查助手',
    username: 'bot-cloud-1',
    cloud_status: 'running',
    app_version: '1.4.9',
    cloud_version: '1.4.8',
    cloud_image_id: '79f5b7f4-c06e-4f97-90fa-d69566f23d63',
    deployment_profile: 'private_nat',
    created_time: new Date().toISOString(),
    ...overrides,
  });

  const renderPanel = async (props = {}) => {
    await act(async () => {
      root.render(React.createElement(CloudWorkerPanel, {
        quota,
        quotaError: false,
        workers: [],
        images: [],
        releases: [],
        actioning: null,
        onCreate: vi.fn(),
        onUpdate: vi.fn(),
        onRollback: vi.fn(),
        onReset: vi.fn(),
        onDelete: vi.fn(),
        onSwitchMode: vi.fn(),
        ...props,
      }));
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test('explains a pending worker instead of an exhausted quota', async () => {
    await renderPanel({
      quota: { enabled: true, total: 1, used: 1, remaining: 0 },
      workers: [worker({ runtime_status: 'not_connected' })],
    });
    const waitNote = container.querySelector('.cc-cloud-quota-wait');
    expect(waitNote).not.toBeNull();
    expect(waitNote.textContent).toContain('尚未上线');
    expect(container.querySelector('.cc-cloud-quota-err')).toBeNull();
  });

  test('keeps the exhausted-quota copy when every worker is connected', async () => {
    await renderPanel({
      quota: { enabled: true, total: 1, used: 1, remaining: 0 },
      workers: [worker({ runtime_status: 'connected' })],
    });
    const errNote = container.querySelector('.cc-cloud-quota-err');
    expect(errNote).not.toBeNull();
    expect(errNote.textContent).toContain('创建权益已用完');
    expect(container.querySelector('.cc-cloud-quota-wait')).toBeNull();
  });

  test('treats an established offline worker as normal, not as provisioning', async () => {
    await renderPanel({
      quota: { enabled: true, total: 1, used: 1, remaining: 0 },
      workers: [worker({ runtime_status: 'not_connected', created_time: '2020-01-01T00:00:00Z' })],
    });
    const errNote = container.querySelector('.cc-cloud-quota-err');
    expect(errNote).not.toBeNull();
    expect(errNote.textContent).toContain('创建权益已用完');
    expect(container.querySelector('.cc-cloud-quota-wait')).toBeNull();
  });

  test('keeps reset images scoped to each worker and never falls back across regions', async () => {
    const workers = [worker(), worker({id:92,uid:92,tenant_name:'tenant-b'})];
    await renderPanel({workers, images:[{version:'wrong-region'}], imagesByWorker:{'tenant-a':[{version:'1.5.5'}],'tenant-b':[{version:'1.5.4'}]}});
    let selects = [...container.querySelectorAll('.cc-cloud-image-select')];
    expect([...selects[0].options].map(x=>x.value)).toEqual(['1.5.5']);
    expect([...selects[1].options].map(x=>x.value)).toEqual(['1.5.4']);
    await renderPanel({workers, images:[{version:'wrong-region'}], imagesByWorker:{'tenant-a':[{version:'1.5.5'}]}});
    selects = [...container.querySelectorAll('.cc-cloud-image-select')];
    expect(selects[1].disabled).toBe(true);
    expect(selects[1].value).toBe('');
    expect([...selects[0].options].map(x=>x.value)).toEqual(['1.5.5']);
  });

  test.each([
    ['connected', '已连接'],
    ['not_connected', '未连接，等待上线'],
    [undefined, '暂未确认'],
  ])('shows runtime %s separately from a running VM', async (runtime_status, label) => {
    await renderPanel({ workers: [worker({ runtime_status })] });
    expect(container.textContent).toContain('员工连接');
    expect(container.textContent).toContain(label);
  });

  test('labels a packed worker as shared-machine beta', async () => {
    await renderPanel({ workers: [worker({ backend: 'packed' })] });
    const badge = container.querySelector('.cc-cloud-worker-backend');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain('共享机');
  });

  test('labels a dedicated ECS worker without marking it as shared', async () => {
    await renderPanel({ workers: [worker()] });
    expect(container.querySelector('.cc-cloud-worker-backend').textContent).toBe('独享 ECS');
    expect(container.querySelector('.cc-cloud-worker-name').textContent).not.toContain('共享机');
  });

  test('shows expiry, retention and the no-SSH note for a packed worker', async () => {
    const inTenDays = new Date(Date.now() + 10 * 86400000).toISOString();
    await renderPanel({
      workers: [worker({ backend: 'packed', package_expires_at: inTenDays, retention_days: 7 })],
    });
    const text = container.textContent;
    expect(text).toContain('到期时间');
    // Remaining time is shown in days + hours, never as a rounded-away "-1 天".
    expect(text).toMatch(/还剩 \d+ 天 \d+ 小时/);
    // retention_days is a rule of thumb, not this machine's real deadline.
    expect(text).toContain('停服后通常 7 天');
    expect(text).not.toContain('数据保留截止');
    expect(text).not.toContain('连接方式');
  });
  test.each([[true, 'Cats 自动续费已开启'], [false, 'Cats 自动续费未开启'], [undefined, '续费状态待确认']])('shows the machine deadline and renewal state (%s)', async (enabled, label) => {
    await renderPanel({ workers: [worker({ expiry_mode: 'follow_plan', cats_auto_renew: enabled,
      package_expires_at: new Date(Date.now() + 5 * 86400000).toISOString() })] });
    const image = [...container.querySelectorAll('.cc-cloud-worker-meta > span')]
      .find(row => row.textContent.startsWith('基础镜像'));
    expect(image.nextElementSibling.textContent).toMatch(/机器到期时间.*还剩.*随套餐期限/);
    expect(image.nextElementSibling.textContent).toContain(label);
  });

  test('shows permanent machine access without a countdown', async () => {
    await renderPanel({ workers: [worker({ expiry_mode: 'permanent', cats_auto_renew: true })] });
    expect(container.textContent).toContain('机器到期时间 长期有效');
    expect(container.textContent).not.toContain('Cats 自动续费');
  });

  test('marks an expiry within 7 days as urgent', async () => {
    const inThreeDays = new Date(Date.now() + 3 * 86400000).toISOString();
    await renderPanel({
      workers: [worker({ backend: 'packed', package_expires_at: inThreeDays })],
    });
    const expiryValue = Array.from(container.querySelectorAll('.cc-cloud-worker-meta b'))
      .find((el) => /还剩 \d+ 天 \d+ 小时/.test(el.textContent));
    expect(expiryValue).toBeTruthy();
    // 3 days out is inside the 7-day renewal window, so the value is flagged.
    expect(expiryValue.style.color).not.toBe('');
  });
  test('does not invent an expiry when the lifecycle row is missing', async () => {
    await renderPanel({ workers: [worker({ backend: 'packed' })] });
    expect(container.textContent).not.toContain('到期时间');
    expect(container.textContent).not.toContain('停服后保留');
    expect(container.textContent).not.toContain('数据保留截止');
  });

  test('mixed ECS and shared workers keep separate identities and expiry dates while creation remains available', async () => {
    await renderPanel({ workers: [worker({id:982,username:'ecs',tenant_name:'ecs',backend:'ctyun',package_expires_at:'2030-01-01T00:00:00Z'}),worker({id:1619,username:'shared',tenant_name:'shared',backend:'packed',package_expires_at:'2030-02-01T00:00:00Z'})] });
    const cards=container.querySelectorAll('.cc-cloud-worker');
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('独享 ECS');
    expect(cards[1].textContent).toContain('共享机');
    expect(cards[0].textContent).toContain('2030');
    expect(cards[1].textContent).toContain('2030');
    expect(container.querySelector('.cc-cloud-create-card input')).toBeTruthy();
    expect(container.textContent).toContain('各自保留原配置与期限');
  });

  test('updates connection status when the roster refreshes', async () => {
    await renderPanel({ workers: [worker({ runtime_status: 'not_connected' })] });
    expect(container.textContent).toContain('未连接，等待上线');
    await renderPanel({ workers: [worker({ runtime_status: 'connected' })] });
    expect(container.textContent).toContain('已连接');
    expect(container.textContent).not.toContain('未连接，等待上线');
  });

  test('shows quota usage and remaining capacity', async () => {
    await renderPanel();
    expect(container.textContent).toContain('云托管创建权益');
    expect(container.textContent).toContain('1/3 已使用');
    expect(container.textContent).toContain('还可使用 2 次创建权益');
    const bar = container.querySelector('.cc-cloud-quota-bar i');
    expect(bar).toBeTruthy();
    expect(bar.style.width).toBe('33%');
  });

  test('shows quota fetch error state', async () => {
    await renderPanel({ quotaError: true });
    expect(container.textContent).toContain('云端状态查询失败，请稍后重试');
  });

  test('shows disabled state when cloud hosting is not enabled', async () => {
    await renderPanel({ quota: { enabled: false, total: 0, used: 0, remaining: 0 } });
    expect(container.textContent).toContain('云端部署当前未开放，请联系管理员开通');
  });

  test('blocks creation when quota is exhausted', async () => {
    await renderPanel({ quota: { enabled: true, total: 1, used: 1, remaining: 0 } });
    expect(container.querySelector('.cc-cloud-create-card input')).toBeNull();
    expect(container.textContent).toContain('云托管员工创建权益已用完');
    expect(container.textContent).toContain('购买含共享机器的套餐，或联系管理员单独补发机器权益');
    expect(container.textContent).not.toContain('可创建 0/1');
  });

  test('creates a cloud worker with the entered name', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    await renderPanel({ onCreate });

    const input = container.querySelector('.cc-cloud-create-card input');
    await act(async () => {
      Simulate.change(input, { target: { value: '云端审查助手' } });
    });
    const button = Array.from(container.querySelectorAll('button'))
      .find((el) => el.textContent.includes('创建云托管员工'));
    expect(button.disabled).toBe(false);

    await act(async () => {
      Simulate.click(button);
    });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith('云端审查助手');
    // input cleared after success
    expect(input.value).toBe('');
  });

  test('keeps button disabled while creating', async () => {
    let resolveCreate;
    const onCreate = vi.fn(() => new Promise((resolve) => { resolveCreate = resolve; }));
    await renderPanel({ onCreate });

    const input = container.querySelector('.cc-cloud-create-card input');
    await act(async () => {
      Simulate.change(input, { target: { value: '云端审查助手' } });
    });
    const button = Array.from(container.querySelectorAll('button'))
      .find((el) => el.textContent.includes('创建云托管员工'));
    await act(async () => {
      Simulate.click(button);
    });
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('正在供给云端实例...');

    await act(async () => {
      resolveCreate();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(true); // cleared name -> disabled again
    expect(input.value).toBe('');
  });

  test('shows empty state when no cloud workers exist', async () => {
    await renderPanel();
    expect(container.textContent).toContain('还没有云托管员工');
    expect(container.textContent).toContain('0 个');
  });

  test('renders cloud workers with version and status', async () => {
    await renderPanel({
      workers: [worker()],
    });
    expect(container.textContent).toContain('云端审查助手');
    expect(container.textContent).toContain('@bot-cloud-1');
    expect(container.textContent).toContain('运行中');
    expect(container.textContent).toContain('应用版本 1.4.9');
    expect(container.textContent).toContain('基础镜像 1.4.8');
    expect(container.textContent).not.toContain('镜像 79f5b7f4');
    expect(container.textContent).toContain('1 个');
  });

  test('maps unknown status to fallback label', async () => {
    await renderPanel({
      workers: [worker({ cloud_status: 'weird_state' })],
    });
    expect(container.textContent).toContain('状态未知');
  });

  test('renders an unavailable probe as a settled state instead of loading forever', async () => {
    await renderPanel({
      workers: [worker({
        cloud_status: 'unavailable',
        app_version: '',
        cloud_version: '',
        cloud_image_id: '',
      })],
    });
    expect(container.textContent).toContain('状态暂不可用');
    expect(container.textContent).toContain('暂未读取到版本信息');
    expect(container.textContent).not.toContain('同步中');
  });

  test('labels creating / stopped / missing cloud states distinctly', async () => {
    await renderPanel({
      workers: [
        worker({ cloud_status: 'creating', tenant_name: 'bot-t1' }),
        worker({ cloud_status: 'stopped', tenant_name: 'bot-t2' }),
        worker({ cloud_status: 'missing', tenant_name: 'bot-t3' }),
      ],
    });
    const text = container.textContent;
    expect(text).toContain('实例创建中');
    expect(text).toContain('已停止');
    expect(text).toContain('实例不存在');
  });

  test('explains renewable freezing states and blocks in-instance management', async () => {
    await renderPanel({
      workers: [worker({ cloud_status: 'freezing' })],
      images: [{ version: '1.4.9' }],
      releases: [{ version: '1.4.10' }, { version: '1.4.8' }],
    });
    expect(container.textContent).toContain('冻结保留中');
    expect(container.textContent).toContain('确认可续费的同类机器权益');
    expect(container.textContent).not.toContain('15 天保留期');
    const buttons = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'));
    expect(buttons.find((el) => el.textContent.includes('更新')).disabled).toBe(true);
    expect(buttons.find((el) => el.textContent.includes('回滚')).disabled).toBe(true);
    expect(buttons.find((el) => el.textContent.includes('重置')).disabled).toBe(true);
    expect(container.querySelector('.cc-agent-card-delete')).toBeNull();
  });

  test('uses registered shared identity while provider status is unavailable', async () => {
    await renderPanel({ workers: [worker({ backend: '', deployment_profile: 'packed_shared', cloud_status: 'unavailable' })] });
    expect(container.querySelector('.cc-cloud-worker-backend').textContent).toBe('共享机');
    expect(container.textContent).not.toContain('通过平台连接');
  });

  test.each([false, true])('uses actual retention facts for retained=%s shared workers', async (retain_data) => {
    await renderPanel({ workers: [worker({ deployment_profile: 'packed_shared', cloud_status: 'shelved', retention_days: 7, retain_data })] });
    expect(container.textContent).not.toContain('15 天保留期');
    expect(container.textContent).not.toContain('续费后会自动恢复');
    if (retain_data) {
      // A retained environment is not deleted by expiry, is not free compute
      // while paused, and only an explicit delete removes it.
      expect(container.textContent).toContain('文件和历史记录继续保留');
      expect(container.textContent).toContain('不会因套餐到期自动删除');
      expect(container.textContent).toContain('不等同免费算力');
      expect(container.textContent).toContain('显式删除');
      expect(container.textContent).not.toContain('7 天');
    } else {
      expect(container.textContent).toContain('停服后通常保留 7 天');
    }
  });

  test('shows the real data-retention deadline with non-negative remaining days and hours', async () => {
    const deletesInTwoDays = new Date(Date.now() + 2 * 86400000 + 3 * 3600000).toISOString();
    await renderPanel({
      workers: [worker({
        deployment_profile: 'packed_shared',
        cloud_status: 'shelved',
        package_expires_at: new Date(Date.now() - 86400000).toISOString(),
        delete_after: deletesInTwoDays,
        retention_days: 3,
      })],
    });
    const text = container.textContent;
    expect(text).toContain('数据保留截止');
    expect(text).toMatch(/数据保留截止 \d{4}-\d{2}-\d{2}（还剩 2 天 \d+ 小时）/);
    // An already-passed expiry never renders a negative remaining time.
    expect(text).toContain('机器到期时间');
    expect(text).toContain('（已过期）');
    expect(text).not.toMatch(/还剩 -\d+/);
  });

  test('shows the backend lifecycle state and expiry mode next to the expiry', async () => {
    await renderPanel({
      workers: [worker({
        package_expires_at: '2030-01-01T00:00:00Z',
        lifecycle_state: 'active',
        expiry_mode: 'follow_plan',
      })],
    });
    expect(container.textContent).toContain('计费期内');
    expect(container.textContent).toContain('随套餐期限');
  });

  test('refreshes the remaining time once a minute and cleans the timer up on unmount', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      const expires = '2030-01-04T00:00:00Z';
      await renderPanel({ workers: [worker({ package_expires_at: expires })] });
      expect(container.textContent).toContain('还剩 3 天 0 小时');
      await act(async () => {
        vi.advanceTimersByTime(60 * 60 * 1000);
      });
      expect(container.textContent).toContain('还剩 2 天 23 小时');
      const clearSpy = vi.spyOn(globalThis, 'clearInterval');
      await act(async () => { root.unmount(); });
      expect(clearSpy).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      clearSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  test('marks unsubscribed instances as unrecoverable', async () => {
    await renderPanel({ workers: [worker({ cloud_status: 'unsubscribed', retain_data: true, retention_days: 7 })] });
    expect(container.textContent).toContain('已释放');
    expect(container.textContent).toContain('请联系支持清理旧记录');
    // A deleted/released machine must not keep a retention or renewal promise.
    expect(container.textContent).not.toContain('不会因套餐到期自动删除');
    expect(container.textContent).not.toContain('停服后通常 7 天');
  });

  test('shows expired trial retention and blocks actions while saving stopped', async () => {
    await renderPanel({workers:[worker({cloud_status:'shelve',trial_notice:'试用已到期，请在套餐页付费；数据保留 3 天后释放。'})],images:[{version:'1.4.9'}],releases:[{version:'1.4.10'}]});
    expect(container.textContent).toContain('已暂停，保留数据');
    expect(container.textContent).toContain('数据保留 3 天后释放');
    expect(container.textContent).not.toContain('15 天保留期');
    for (const button of container.querySelectorAll('.cc-cloud-worker-actions button')) {
      if (['更新','回滚','重置'].some(label=>button.textContent.includes(label))) expect(button.disabled).toBe(true);
    }
  });

  test('calls update/rollback/reset callbacks without exposing permanent deletion', async () => {
    const onUpdate = vi.fn();
    const onRollback = vi.fn();
    const onReset = vi.fn();
    const images = [{ version: '1.4.8' }, { version: '1.4.7' }];
    const releases = [{ version: '1.4.10' }, { version: '1.4.9' }, { version: '1.4.8' }];
    await renderPanel({
      workers: [worker()],
      images,
      releases,
      onUpdate,
      onRollback,
      onReset,
    });

    const buttons = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'));
    const updateBtn = buttons.find((el) => el.textContent.includes('更新'));
    const rollbackBtn = buttons.find((el) => el.textContent.includes('回滚'));
    const resetBtn = buttons.find((el) => el.textContent.includes('重置'));

    await act(async () => {
      Simulate.click(updateBtn);
    });
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_name: 'tenant-a' }),
      '1.4.10',
    );

    // rollback defaults to the newest published application release.
    await act(async () => {
      Simulate.click(rollbackBtn);
    });
    expect(onRollback).toHaveBeenCalledTimes(1);
    expect(onRollback).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_name: 'tenant-a' }),
      '1.4.8',
      { fromPanel: true },
    );

    // reset opens the captcha confirmation; verify it before onReset fires
    await act(async () => {
      Simulate.click(resetBtn);
    });
    const code = container.querySelector('.cc-cloud-reset-confirm-code b').textContent;
    const captchaInput = container.querySelector('.cc-cloud-reset-confirm-input input');
    await act(async () => {
      Simulate.change(captchaInput, { target: { value: code } });
    });
    const confirmBtn = Array.from(container.querySelectorAll('.cc-cloud-reset-confirm-input button'))
      .find((el) => el.textContent.includes('确认重置'));
    await act(async () => {
      Simulate.click(confirmBtn);
    });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_name: 'tenant-a' }),
      '1.4.8',
      { verified: true },
    );

    expect(container.querySelector('.cc-agent-card-delete')).toBeNull();
  });

  test('reset requires the displayed captcha before calling onReset', async () => {
    const onReset = vi.fn();
    const images = [{ version: '1.4.8' }];
    await renderPanel({
      workers: [worker()],
      images,
      onReset,
    });

    const resetBtn = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'))
      .find((el) => el.textContent.includes('重置'));
    await act(async () => {
      Simulate.click(resetBtn);
    });

    // 验证码确认区明确标注被重置的机器人
    expect(container.querySelector('.cc-cloud-reset-confirm-title').textContent)
      .toContain('重置「云端审查助手」');
    expect(container.querySelector('.cc-cloud-reset-confirm-title').textContent)
      .toContain('基础镜像 1.4.8');
    expect(container.querySelector('.cc-cloud-reset-confirm-warning').textContent)
      .toContain('二次确认');

    const code = container.querySelector('.cc-cloud-reset-confirm-code b').textContent;
    const captchaInput = container.querySelector('.cc-cloud-reset-confirm-input input');
    const confirmBtn = Array.from(container.querySelectorAll('.cc-cloud-reset-confirm-input button'))
      .find((el) => el.textContent.includes('确认重置'));

    // wrong code -> no call + inline error
    await act(async () => {
      Simulate.change(captchaInput, { target: { value: '0000' } });
    });
    await act(async () => {
      Simulate.click(confirmBtn);
    });
    expect(onReset).not.toHaveBeenCalled();
    expect(container.textContent).toContain('验证码不正确，请重新输入');

    // correct code -> onReset fires with verified flag
    await act(async () => {
      Simulate.change(captchaInput, { target: { value: code } });
    });
    await act(async () => {
      Simulate.click(confirmBtn);
    });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_name: 'tenant-a' }),
      '1.4.8',
      { verified: true },
    );
    // confirmation panel closes after a successful reset
    expect(container.querySelector('.cc-cloud-reset-confirm')).toBeNull();
  });

  test('rollback passes a user-selected version from the dropdown', async () => {
    const onRollback = vi.fn();
    const releases = [{ version: '1.4.9' }, { version: '1.4.8' }, { version: '1.4.7' }];
    await renderPanel({
      workers: [worker()],
      releases,
      onRollback,
    });

    const select = container.querySelector('.cc-cloud-rollback-version-select');
    expect(select.value).toBe('1.4.8');
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['1.4.8', '1.4.7']);

    await act(async () => {
      Simulate.change(select, { target: { value: '1.4.7' } });
    });
    const rollbackBtn = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'))
      .find((el) => el.textContent.includes('回滚'));
    await act(async () => {
      Simulate.click(rollbackBtn);
    });
    expect(onRollback).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_name: 'tenant-a' }),
      '1.4.7',
      { fromPanel: true },
    );
  });

  test('update always passes the explicit newest published release', async () => {
    const onUpdate = vi.fn();
    const releases = [{ version: '1.4.10' }, { version: '1.4.9' }, { version: '1.4.8' }];
    await renderPanel({
      workers: [worker()],
      releases,
      onUpdate,
    });

    const select = container.querySelector('.cc-cloud-update-version-select');
    expect(select.value).toBe('1.4.10');
    const updateBtn = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'))
      .find((el) => el.textContent.includes('更新'));
    await act(async () => {
      Simulate.click(updateBtn);
    });
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_name: 'tenant-a' }),
      '1.4.10',
    );
  });

  test('shows only higher releases for update, lower releases for rollback, and every image for reset', async () => {
    await renderPanel({
      workers: [worker({ app_version: '1.4.9' })],
      releases: [
        { version: '1.5.0' },
        { version: '1.4.10' },
        { version: '1.4.9' },
        { version: '1.4.8' },
        { version: '1.3.12' },
      ],
      images: [{ version: '1.4.9' }, { version: '1.4.8' }],
    });

    const updates = container.querySelector('.cc-cloud-update-version-select');
    const rollbacks = container.querySelector('.cc-cloud-rollback-version-select');
    const images = container.querySelector('.cc-cloud-image-select');
    expect(Array.from(updates.options).map((option) => option.value)).toEqual(['1.5.0', '1.4.10']);
    expect(Array.from(rollbacks.options).map((option) => option.value)).toEqual(['1.4.8', '1.3.12']);
    expect(Array.from(images.options).map((option) => option.value)).toEqual(['1.4.9', '1.4.8']);
  });

  test('disables update and rollback when the current application version is unknown', async () => {
    await renderPanel({
      workers: [worker({ app_version: '' })],
      releases: [{ version: '1.4.9' }, { version: '1.4.8' }],
      images: [{ version: '1.4.8' }],
    });

    expect(container.querySelector('.cc-cloud-update-version-select').disabled).toBe(true);
    expect(container.querySelector('.cc-cloud-rollback-version-select').disabled).toBe(true);
    expect(container.querySelector('.cc-cloud-image-select').disabled).toBe(false);
    expect(container.textContent).toContain('当前版本未知');
  });

  test('rollback is disabled when no application releases are available', async () => {
    await renderPanel({
      workers: [worker()],
      images: [],
      releases: [],
    });
    const rollbackBtn = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'))
      .find((el) => el.textContent.includes('回滚'));
    expect(rollbackBtn.disabled).toBe(true);
    const select = container.querySelector('.cc-cloud-update-version-select');
    expect(select.disabled).toBe(true);
  });

  test('disables only cloud actions explicitly reported as unavailable', async () => {
    await renderPanel({
      workers: [worker()],
      images: [{ version: '1.4.9' }],
      releases: [{ version: '1.4.10' }, { version: '1.4.8' }],
      actions: {
        create: false,
        update: false,
        rollback: true,
        reset: false,
        delete: false,
      },
    });

    expect(container.textContent).toContain('云端创建服务尚未配置');
    expect(container.textContent).toContain('部分云端管理功能暂不可用');
    const buttons = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'));
    const updateBtn = buttons.find((el) => el.textContent.includes('更新'));
    const rollbackBtn = buttons.find((el) => el.textContent.includes('回滚'));
    const resetBtn = buttons.find((el) => el.textContent.includes('重置'));
    const deleteBtn = buttons[buttons.length - 1];
    expect(updateBtn.disabled).toBe(true);
    expect(updateBtn.title).toContain('尚未配置');
    expect(rollbackBtn.disabled).toBe(false);
    expect(resetBtn.disabled).toBe(true);
    expect(deleteBtn.disabled).toBe(true);
    expect(container.querySelector('.cc-cloud-update-version-select').disabled).toBe(true);
    expect(container.querySelector('.cc-cloud-rollback-version-select').disabled).toBe(false);
  });

  test('disables worker actions while the worker is being acted on', async () => {
    await renderPanel({
      workers: [worker()],
      images: [{ version: '1.4.8' }],
      releases: [{ version: '1.4.9' }],
      actioning: 'tenant-a',
    });
    const actionButtons = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'));
    expect(actionButtons.length).toBeGreaterThan(0);
    actionButtons.forEach((btn) => expect(btn.disabled).toBe(true));
  });

  test('shows the exact wait state and blocks actions on every worker', async () => {
    await renderPanel({
      workers: [worker(), worker({ tenant_name: 'tenant-b', id: 92, uid: 92 })],
      images: [{ version: '1.4.8' }],
      releases: [{ version: '1.4.9' }],
      actioning: { name: 'tenant-a', action: 'update' },
    });

    const status = container.querySelector('.cc-cloud-operation-status');
    expect(status).toBeTruthy();
    expect(status.textContent).toContain('正在更新应用');
    expect(status.querySelector('.cc-cloud-operation-progress')).toBeTruthy();
    expect(status.textContent).toContain('保持页面打开');
    expect(container.textContent).toContain('更新中...');
    const actionButtons = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'));
    actionButtons.forEach((button) => expect(button.disabled).toBe(true));
    const selectors = Array.from(container.querySelectorAll('.cc-cloud-version-select, .cc-cloud-image-select'));
    selectors.forEach((select) => expect(select.disabled).toBe(true));
  });

  test('keeps the update banner and disabled actions while the new version is taking effect', async () => {
    await renderPanel({
      workers: [worker()],
      images: [{ version: '1.4.8' }],
      releases: [{ version: '1.4.9' }],
      actioning: { name: 'tenant-a', action: 'update', phase: 'confirming' },
    });

    const status = container.querySelector('.cc-cloud-operation-status');
    expect(status).toBeTruthy();
    expect(status.textContent).toContain('更新完成，正在等待新版本生效');
    expect(status.textContent).toContain('版本号会自动更新');
    expect(status.querySelector('.cc-cloud-operation-progress')).toBeTruthy();
    expect(container.textContent).toContain('更新中...');
    const actionButtons = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'));
    actionButtons.forEach((button) => expect(button.disabled).toBe(true));
  });

  test('shows the categorized failure message inline in the create card', async () => {
    // 面板只显示按错误码分类后的提示（不显示后端具体技术原因）
    const onCreate = vi.fn().mockRejectedValue(new Error('云端资源供给失败，请稍后重试或联系管理员'));
    await renderPanel({ onCreate });

    const input = container.querySelector('.cc-cloud-create-card input');
    await act(async () => {
      Simulate.change(input, { target: { value: '云端审查助手' } });
    });
    const button = Array.from(container.querySelectorAll('button'))
      .find((el) => el.textContent.includes('创建云托管员工'));
    await act(async () => {
      Simulate.click(button);
    });
    expect(container.querySelector('.cc-cloud-create-error')).toBeTruthy();
    expect(container.querySelector('.cc-cloud-create-error').textContent).toContain('云端资源供给失败');
    expect(container.querySelector('.cc-cloud-create-error').textContent).not.toContain('Ecs.Order.ProcFailed');
    // 输入保留，便于用户修改后重试
    expect(input.value).toBe('云端审查助手');
  });

  test('hides the hosting switch when showHostingSwitch is false', async () => {
    await renderPanel({ showHostingSwitch: false });
    expect(container.querySelector('.cc-agent-hosting')).toBeNull();
    // 面板其余部分仍在
    expect(container.textContent).toContain('云托管创建权益');
    expect(container.textContent).toContain('创建云托管员工');
  });

  test('switches back to self-hosted from the panel hosting radio', async () => {
    const onSwitchMode = vi.fn();
    await renderPanel({ onSwitchMode });

    const radios = container.querySelectorAll('.cc-agent-hosting input[name="hosting"]');
    expect(radios.length).toBe(2);
    // managed radio is active
    expect(radios[1].checked).toBe(true);
    // clicking the self-hosted radio asks the modal to switch mode
    await act(async () => {
      Simulate.change(radios[0], { target: { checked: true } });
    });
    expect(onSwitchMode).toHaveBeenCalledTimes(1);
  });
});
