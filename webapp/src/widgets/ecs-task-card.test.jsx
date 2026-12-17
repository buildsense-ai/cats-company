import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ChatMessage, { hasWorkingSources } from './chat-message';

const order = 'ecs_' + 'a'.repeat(32);
const other = 'ecs_' + 'b'.repeat(32);
const machine = { spec: { provider: 'aliyun', flavor: 'ecs.gn7i-c8g1.2xlarge', duration_seconds: 180,
  disk_gib: 80, bandwidth_mbps: 10, purchase_mode: 'spot' }, max_units: 409064840, hourly_units: 1462510400 };
const preview = { mode: 'ecs', state: 'quoted', machines: [machine], units_per_credit: 1000000, max_units: 409064840,
  reserve_breakdown: { rental_units: 73125520, startup_units: 243751734, grace_units: 12187586, egress_units: 80000000 } };
const use = (id, action, input = {}) => ({ type: 'tool_use', id, name: 'catsco_compute', input: { mode: 'ecs', action, ...input } });
const result = (id, data, is_error = false) => ({ type: 'tool_result', tool_use_id: id, is_error,
  content: `工具引导\n${JSON.stringify(data)}\n${JSON.stringify(data)}` });
const status = (id, state, quote_id = order, extra = {}) => [use(id, 'status', { quote_id }), result(id, { ...preview, quote_id, state, ...extra })];
const job = (id, state, job_id, extra = {}) => [use(id, 'exec_status', { quote_id: order, job_id }),
  result(id, { mode: 'ecs', quote_id: order, job_id, state, ...extra })];
let el, root;
beforeEach(() => {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
});
function render(content_blocks, props = {}) {
  act(() => root.render(<ChatMessage message={{ id: 101, from_uid: 'usr574', content: '', content_blocks }}
    workingOnly workingComplete senderName="小八" senderIsBot {...props} />));
  return el.querySelector('.cc-ecs');
}
function expandTools() {
  act(() => el.querySelector('.v3-working-toggle').click());
  act(() => el.querySelectorAll('.v3-wpi-tool-header').forEach(button => button.click()));
}

it('pairs out-of-order, repeated preview results into one batch comparison outside process details', () => {
  const first = use('a', 'preview');
  const card = render([{ type: 'assistant_text', text: '冗长的过程说明' }, { ...first, input: JSON.stringify(first.input) },
    use('b', 'preview'), result('b', { ...preview, machines: [machine, machine], max_units: 900000000 }),
    result('a', preview), result('a', preview)]);
  expect(el.querySelectorAll('.cc-ecs')).toHaveLength(1);
  expect(card.querySelectorAll('tbody tr')).toHaveLength(2);
  expect(card.querySelector('tbody tr').textContent).toContain('409.06484 积分');
  expect(card.querySelector('tbody tr:last-child').textContent).toContain('× 2 台');
  expect(card.querySelector('tbody tr:last-child').textContent).toContain('900 积分');
  expect(card.textContent).toContain('仅试算，未下单');
  expect(card.textContent).toContain('3 分钟');
  expect(card.querySelector('details').open).toBe(false);
  expect(card.querySelector('details').textContent).toContain('开通 243.751734 积分');
  expect(el.textContent).not.toContain('冗长');
  expandTools();
  expect(el.textContent).toContain('冗长');
  expect(el.textContent).not.toContain('工具引导');
});

it('keeps the timeline visible with hidden thinking and live metadata, without echoing the tool message', () => {
  const messages = [
    { type: 'tool_use', content: 'catsco_compute', metadata: { id: 'a', input: { mode: 'ecs', action: 'quote' } } },
    { type: 'tool_result', content: result('a', { ...preview, quote_id: order }).content, metadata: { tool_use_id: 'a' } },
  ];
  expect(hasWorkingSources(messages)).toBe(true);
  const card = render([], { workingMessages: messages, message: messages[0], showThinking: false });
  expect(card.querySelector('[role=status]').textContent).toBe('待确认');
  expect(el.textContent).not.toContain('catsco_compute');
  expect(el.querySelector('.v3-working-toggle')).toBeNull();
});

it('updates the same rental and separates job IDs, without claiming success or delivery', () => {
  const card = render([...status('1', 'quoted'), ...status('2', 'provisioning'), ...status('3', 'active'),
    ...job('4', 'running', 'one'), ...job('5', 'failed', 'two'),
    ...job('6', 'completed', 'one', { terminal: true, exit_code: 0, artifacts: [{ url: 'https://private' }] }),
    ...status('7', 'settled', order, { charged_units: 0, released_units: preview.max_units }), ...status('8', 'awaiting_bill', other)]);
  expect(el.querySelectorAll('.cc-ecs')).toHaveLength(2);
  expect(card.textContent).toContain('已结算');
  expect(card.textContent).toContain('实扣 0 积分');
  expect(card.textContent).toContain('作业失败');
  expect(card.textContent).toContain('结果待核验');
  expect(card.textContent).toContain('已归档 1 个文件，交付待核验');
  expect(card.textContent).not.toMatch(/作业运行中|已交付|成功|待结算|private|%/);
  expect(el.querySelectorAll('.cc-ecs')[1].textContent).toContain('待结算');
});

it('keeps lease reminders separate from compute progress and updates them on extension and expiry', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
    const ready = { ...machine, state: 'ready', ready_at: '2026-01-31T23:59:00Z', due_at: '2026-02-01T00:10:00Z' };
    const card = render(status('t', 'active', order, { machines: [{ ...ready, remind_at: '2026-02-01T00:02:00Z' }] }));
    expect(card.textContent).toContain('1 号机 · 已就绪 · 到期时间');
    expect(card.textContent).not.toContain('临近到期');
    act(() => vi.advanceTimersByTime(120000));
    expect(card.textContent).toContain('保存检查点');
    const extended = { ...ready, due_at: '2026-02-01T00:20:00Z' };
    render(status('s', 'active', order, { machines: [extended] }));
    act(() => vi.advanceTimersByTime(480000));
    expect(card.textContent).not.toMatch(/临近到期|已到回执/);
    act(() => vi.advanceTimersByTime(300000));
    expect(card.textContent).toContain('临近到期');
    act(() => vi.advanceTimersByTime(300000));
    expect(card.textContent).toContain('已到回执中的租期截止时间');
    expect(card.textContent).not.toMatch(/临近到期|剩余计算|预计耗时|已回收|%/);
    render(status('f', 'settled', order, { machines: [extended] }));
    expect(card.textContent).not.toMatch(/已到回执|临近到期/);
  } finally {
    vi.useRealTimers();
  }
});

it('does not use startup, quote, grace or malformed fields for an active lease or costs', () => {
  const secret = 'https://private';
  const card = render(status('s', 'active', order, { startup: { remaining_seconds: 30 }, quote_remaining_seconds: 60,
    max_units: null, estimated_units: -1, units_per_credit: 0, machines: [{ state: 'ready', due_at: secret,
      hard_deadline: '2026-02-01T00:02:00Z', problem: secret, estimated_units: 42 }] }));
  expect(card.textContent).toContain('整批最高预占 未知');
  expect(card.textContent).not.toMatch(/private|到期时间|临近到期|已到回执|剩余|积分|%/);
});

it('distinguishes partial compute cost, batch estimates, holds and actual charges', () => {
  const machines = [{ ...machine, estimated_compute_units: 1250000 }, { ...machine, estimated_units: 2000000 }];
  const card = render(status('p', 'active', order, { machines }));
  expect(card.textContent).toContain('仅计算费预估 1.25 积分');
  expect(card.textContent).toContain('单机预估 2 积分');
  expect(card.textContent).not.toContain('整批预估');
  render(status('b', 'awaiting_bill', order, { estimated_units: 3750000 }));
  expect(card.textContent).toContain('整批最高预占 409.06484 积分');
  expect(card.textContent).toContain('整批预估 3.75 积分（非实扣）');
  render(status('f', 'settled', order, { charged_units: 4000000, released_units: 405064840 }));
  expect(card.textContent).toContain('实扣 4 积分 · 释放预占 405.06484 积分');
  expect(card.textContent).not.toContain('整批预估');
  expect(render(status('m', 'failed')).textContent).toContain('实扣 未知');
});

it.each([
  ['failed', 'process_lost', '进程失联', '检查点'],
  ['collecting', 'artifacts_incomplete', '归档不完整', '避免重复收集'],
  ['failed', 'artifacts_incomplete', '归档不完整', '补收缺失文件'],
  ['running', 'remote_unavailable', '远端暂不可达', '避免重复执行'],
  ['failed', 'insufficient_time', '租期不足', '续租费用'],
  ['timeout', '', '作业超时', '超时设置'],
])('shows safe recovery for %s / %s without inventing delivery', (state, problem, reason, next) => {
  const card = render(job('j', state, 'a', { problem, artifacts: [{ path: 'private' }], logs: 'private' }));
  expect(card.textContent).toContain(reason);
  expect(card.textContent).toContain(next);
  expect(card.textContent).toContain('已归档 1 个文件，交付待核验');
  expect(card.textContent).not.toMatch(/已交付|private|作业运行中|%/);
  if (problem === 'remote_unavailable') expect(card.querySelector('[role=status]').textContent).toBe('作业状态待核验');
});

it('drops stale warnings, hides untrusted fields and handles an explicit empty archive', () => {
  const card = render([...job('1', 'running', 'a', { problem: 'remote_unavailable' }),
    ...job('2', 'completed', 'a', { terminal: true, exit_code: 0, artifacts: [] }),
    ...job('3', 'failed', 'b', { problem: 'private', artifacts: [null, 'private'] })]);
  expect(card.textContent).toContain('暂无已归档文件');
  expect(card.textContent).toContain('请核对退出码');
  expandTools();
  expect(el.textContent).not.toMatch(/private|远端暂不可达|已归档 2|已交付|成功/);
});

it.each([
  [status('t', 'quoted', order, { quote_expired: true }), '报价已过期'],
  [status('t', 'provisioning'), '开通中'], [status('t', 'failed'), '租用失败'],
  [job('t', 'collecting', 'a'), '收集结果中'], [job('t', 'timeout', 'a'), '作业超时'],
  [status('t', 'invalid'), '状态未知'], [[use('t', 'preview'), result('t', preview, true)], '调用失败'],
  [[use('t', 'preview'), result('t', { ...preview, machines: [] })], '状态未知'],
  [[use('t', 'preview'), result('other', preview)], '状态未知'],
  [[use('t', 'preview'), result('t', preview), result('t', { ...preview, max_units: 1 })], '状态未知'],
  [[use('t', 'status', { quote_id: order }), status('t', 'active', other)[1]], '状态未知'],
  [[job('t', 'running', 'a')[0], job('t', 'completed', 'b')[1]], '状态未知'],
])('renders only a verified stage for case %#', (blocks, label) => {
  const card = render(blocks);
  expect(card.querySelector('[role=status]').textContent).toBe(label);
  if (label === '状态未知') expect(card.querySelector('table, [aria-current]')).toBeNull();
});

it('hides command, credential, orphan and malformed fields even with original tool disclosures expanded', () => {
  const secret = 'https://private/<img src=x>';
  render([use('a', 'preview', { description: secret }), result('a', { ...preview, machines: [{ spec: { flavor: secret } }] }),
    use('b', 'credentials'), result('b', { mode: 'ecs', machines: [{ password: secret }] }),
    use('c', 'exec', { command: secret }), result('c', { mode: 'ecs', stdout: secret }), result('orphan', { mode: 'ecs', key: secret })]);
  expandTools();
  expect(el.querySelectorAll('.v3-wpi-tool-details')).toHaveLength(4);
  expect(el.innerHTML).not.toContain('private');
  expect(el.querySelector('.cc-ecs a, .cc-ecs img, .cc-ecs button')).toBeNull();
});

it('leaves Slurm in the generic tool disclosure', () => {
  expect(render([use('s', 'preview', { mode: 'slurm' }), result('s', { mode: 'slurm', state: 'quoted' })])).toBeNull();
  expandTools();
  expect(el.textContent).toContain('slurm');
});

const catalogUse = id => use(id, 'catalog', { provider: 'aliyun', catalog_query: { kind: 'gpu' } });
const gpu = { id: 'ecs.a100', gpu_type: 'NVIDIA A100', gpu_count: 2, rental_enabled: false,
  issue: 'rental_not_enabled', compatible_image_ids: [], ram_gb: 128.5 };
const catalog = (flavors = [gpu], extra = {}) => ({ mode: 'ecs', catalog: { provider: 'aliyun', flavors, ...extra } });

it('shows the exact GPU H catalog label without guessing a chip name or exposing arbitrary labels', () => {
  const card = render([catalogUse('a'), result('a', catalog([
    { ...gpu, gpu_type: 'GPU H' }, { ...gpu, id: 'ecs.other', gpu_type: 'GPU H private' },
  ]))]);
  expect([...card.querySelectorAll('tbody strong')].map(x => x.textContent)).toEqual(['规格 1 · GPU H', '规格 2 · 型号未知']);
  expect(card.textContent).not.toMatch(/H20|private/);
});

it('merges paginated discovery by ID and does not infer stock, GPU count, capacity or authorization', () => {
  const enabled = { id: machine.spec.flavor, gpu_type: 'A10', rental_enabled: true, compatible_image_ids: ['private'] };
  const card = render([catalogUse('a'), catalogUse('b'),
    result('b', catalog([gpu, enabled, { id: 'ecs.legacy', gpu_count: 4, compatible_image_ids: ['private'] }], { offset: 20 })),
    result('a', catalog([gpu, { ...enabled, id: 'ecs.empty', compatible_image_ids: [] },
      { ...enabled, id: 'ecs.issue', issue: 'no_compatible_image' }, { id: 'ecs.cpu', vcpu: 8 }],
    { next_offset: 4, matched_flavors: 99, discovery_partial: true, incomplete_region_ids: ['private'] }))]);
  expect(el.querySelectorAll('.cc-ecs')).toHaveLength(1);
  expect(card.querySelector('details').open).toBe(false);
  expect(card.querySelector('ol')).toBeNull();
  for (const text of ['GPU 算力目录', '本轮 5 种规格', '非库存', '未返回不代表无货', '扫描不完整', '分页']) {
    expect(card.textContent).toContain(text);
  }
  act(() => card.querySelector('summary').click());
  expect(card.querySelector('details').open).toBe(true);
  expect([...card.querySelectorAll('tbody tr')].map(row => [...row.cells].map(cell => cell.textContent))).toEqual([
    ['规格 1 · A100内存 128.5 GiB', '2', '仅发现'], ['规格 2 · A10', '未知', '无兼容镜像'],
    ['规格 3 · A10', '未知', '无兼容镜像'], ['规格 4 · A10', '未知', '平台开放'], ['规格 5 · 型号未知', '4', '开放状态未知'],
  ]);
  expandTools();
  expect(el.textContent).not.toMatch(/private|显存|ecs\.|阿里云|aliyun|99|工具引导/i);
});

it('keeps the trial primary and embeds one closed directory after the comparison', () => {
  const card = render([catalogUse('a'), result('a', catalog()), use('p', 'preview'), result('p', preview),
    catalogUse('b'), result('b', catalog())]);
  expect(el.querySelectorAll('.cc-ecs')).toHaveLength(1);
  expect(card.querySelector('[role=status]').textContent).toBe('试算');
  expect(card.querySelector('table').textContent).toContain('409.06484 积分');
  expect(card.querySelectorAll('details')).toHaveLength(2);
  expect(card.querySelector('details:last-child summary').textContent).toContain('GPU 算力目录 · 本轮 1 种规格');
  expect(card.querySelector('details[open]')).toBeNull();
});

it('handles pending, failed, partial and empty pages without claiming absence or a rental stage', () => {
  expect(render([catalogUse('a')], { workingComplete: false }).textContent).toContain('等待回执');
  const card = render([catalogUse('a'), result('a', catalog(), true), catalogUse('b'), result('b', catalog([], { offset: 20 }))]);
  expect(card.textContent).toContain('调用失败');
  expect(card.textContent).toContain('本轮未返回 GPU 规格');
  expect(card.textContent).toContain('分页');
  expect(card.textContent).toContain('未返回不代表无货');
  expect(card.querySelector('details, ol')).toBeNull();
  const combined = render([catalogUse('a'), result('a', catalog(), true), use('p', 'preview'), result('p', preview)]);
  expect(combined.querySelectorAll('details')).toHaveLength(1);
  expect(combined.textContent).toContain('GPU 算力目录 · 调用失败');
});

it('requires an Aliyun ECS call and matching result, ignoring invalid rows and arbitrary output', () => {
  for (const input of [{}, { provider: 'ctyun' }, { provider: 'aliyun', mode: 'slurm' },
    { provider: 'aliyun', catalog_query: { kind: 'cpu' } }]) {
    expect(render([use('a', 'catalog', input), result('a', catalog())])).toBeNull();
  }
  for (const data of [{ ...catalog(), mode: 'slurm' }, catalog([gpu], { provider: 'ctyun' }), catalog(null)]) {
    expect(render([catalogUse('a'), result('a', data)]).textContent).toContain('状态未知');
  }
  const secret = 'https://private';
  const card = render([catalogUse('a'), result('a', catalog([null, { ...gpu, id: secret },
    { id: 'ecs.x', gpu_count: 3, gpu_type: secret, issue: secret, rental_enabled: true, compatible_image_ids: [secret] },
    { id: 'ecs.y', gpu_type: 'A10', rental_enabled: true, gpu_count: -1 }], { images: [secret] }))]);
  expandTools();
  expect(el.innerHTML).not.toContain('private');
  expect(card.textContent).not.toMatch(/A100|平台开放|-1/);
  expect(card.textContent).toContain('开放状态未知');
});

it('preserves plan and tool progress around historical ECS calls, without copying their narratives', () => {
  const progress = text => ({ type: 'text', presentation_role: 'process', text });
  render([progress('整理计划'), { type: 'tool_use', name: 'update_plan', id: 'plan',
    input: { plan: [{ step: '核对表格', status: 'in_progress' }] } }, result('plan', {}),
  progress('冗长的目录说明'), catalogUse('a'), result('a', catalog()), progress('检查文件'),
  { type: 'tool_use', name: 'read', id: 'read' }, result('read', {}), progress('检查完成')]);
  expect([...el.querySelectorAll('.cc-process-message')].map(node => node.textContent)).toEqual(['整理计划', '检查文件', '检查完成']);
  expect(el.textContent).toContain('核对表格');
  expect(el.textContent).not.toContain('冗长');
});

it('keeps live progress in a mixed turn with hidden thinking and collapses ECS-only narration', () => {
  const messages = [
    { type: 'text', content: 'AI文本:冗长的目录说明' },
    { type: 'tool_use', content: 'catsco_compute', metadata: { id: 'a', input: JSON.stringify(catalogUse('a').input) } },
    { type: 'tool_result', content: result('a', catalog()).content, metadata: { tool_use_id: 'a' } },
    { type: 'text', content: 'AI文本:后续说明' },
  ];
  expect(hasWorkingSources(messages)).toBe(true);
  const props = { message: messages[0], showThinking: false, workingMessages: messages };
  expect(render([], props).textContent).toContain('仅发现');
  expect(el.querySelector('.cc-process-message')).toBeNull();
  render([], { ...props, workingMessages: [...messages, { type: 'tool_use', content: 'read', metadata: { id: 'b' } }] });
  expect(el.querySelector('.cc-process-message').textContent).toBe('后续说明');
  expect(el.textContent).not.toMatch(/冗长|工具引导|catsco_compute/);
});

it('shows per-machine resources separately from batch price on preview, quote and status', () => {
  const accelerator = { ...machine, hardware: { vcpu: 8, memory_gib: 30.5, gpu_count: 2, gpu_type: 'NVIDIA A10', gpu_memory_gib: 24 } };
  const cpu = { spec: { flavor: 'c8.large', duration_seconds: 600 }, hardware: { vcpu: 4, memory_gib: 16, gpu_count: 0 } };
  const machines = [accelerator, cpu, accelerator];
  const data = { ...preview, machines, max_units: 900000000 };
  const card = render([use('p', 'preview'), result('p', data), use('q', 'quote'), result('q', { ...data, quote_id: order })]);
  expect(card.querySelector('details').open).toBe(false);
  const rows = card.querySelectorAll('tbody tr');
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.querySelectorAll('.cc-ecs-machine')).toHaveLength(2);
    expect(row.textContent).toContain('1、3 号机 × 2 台 · 租期 3 分钟');
    expect(row.textContent).toContain('2 号机 × 1 台 · 租期 10 分钟');
    expect(row.textContent).toContain('每台 8 核 vCPU · 内存 30.5 GiB · A10 × 2 · 单卡显存 24 GiB');
    expect(row.textContent).toContain('每台 4 核 vCPU · 内存 16 GiB · 无 GPU');
    expect(row.cells[1].textContent).toBe('不等期');
    expect(row.cells[2].textContent).toBe('900 积分');
  }
  const task = render(status('t', 'active', order, { machines }));
  expect(task.querySelector('details').textContent).toContain('单卡显存 24 GiB');
  expect(task.querySelector('.cc-ecs-note').textContent).toContain('2 号机 × 1 台 · 租期 10 分钟');
});

it('keeps lookalike offers separate and never discloses cloud labels in details, errors or tool output', () => {
  const raw = 'Aliyun ecs.gn7i-c8g1.2xlarge cn-hangzhou 天翼云';
  const second = { ...machine, spec: { ...machine.spec, provider: 'ctyun', region_id: 'cn-hangzhou', flavor: 'g8.large' } };
  const machines = [machine, second, { ...second, spec: { ...second.spec, duration_seconds: 3600 } }];
  const card = render([use('p', 'preview'), result('p', { ...preview, machines }),
    use('q', 'preview'), result('q', { ...preview, machines: [second] }),
    catalogUse('c'), result('c', catalog([{ ...gpu, gpu_type: 'Aliyun A100' }])),
    ...status('s', 'failed', order, { problem: raw, machines: [{ ...second, hardware: { gpu_type: 'cn-hangzhou' } }] }),
    use('f', 'status', { quote_id: other }), { type: 'tool_result', tool_use_id: 'f', content: raw, is_error: true }]);
  expect([...card.querySelectorAll('.cc-ecs-comparison tbody strong')].map(n => n.textContent)).toEqual(['方案 1', '方案 2']);
  expect(card.querySelectorAll('.cc-ecs-comparison tbody tr:first-child .cc-ecs-machine')).toHaveLength(3);
  expect(card.textContent).toContain('硬件未知');
  expect(card.textContent).toContain('型号未知');
  expect(card.textContent).toContain('单机上限 409.06484 积分');
  expect(el.textContent).toContain('租用失败');
  expect(el.textContent).toContain('调用失败');
  expandTools();
  expect(el.innerHTML).not.toMatch(/aliyun|ctyun|阿里云|天翼云|ecs\.|g8\.large|cn-hangzhou/i);
});

it('never fills missing resources from a model name, sibling or invalid field', () => {
  const machines = [machine, { ...machine, hardware: { vcpu: 8, memory_gib: 16 } },
    { ...machine, hardware: { vcpu: '8', gpu_type: 'https://private', gpu_count: -1, gpu_memory_gib: 0 } },
    { ...machine, hardware: { gpu_type: 'A10', gpu_count: 0 } }];
  const card = render([use('p', 'preview'), result('p', { ...preview, machines })]);
  expect(card.querySelectorAll('tbody .cc-ecs-hardware')).toHaveLength(1);
  expect(card.querySelector('tbody .cc-ecs-hardware').textContent).toBe('每台 8 核 vCPU · 内存 16 GiB');
  expect(card.textContent).not.toMatch(/无 GPU|显存|private|A10/);
});

it('shows single-card VRAM from its own catalog field only', () => {
  const card = render([catalogUse('c'), result('c', catalog([{ ...gpu, vcpu: 16, gpu_memory_gib: 40 }]))]);
  expect(card.textContent).toContain('16 核 vCPU · 内存 128.5 GiB · 单卡显存 40 GiB');
});

const localCall = { type: 'tool_use', id: 'local', name: 'local_compute_resources', input: {} };
const sample = { scope: 'agent_runtime', sampledAt: '2026-01-10T10:00:00Z', cpuLogicalCount: 12,
  totalMemoryBytes: 16 * 1024 ** 3, availableMemoryBytes: 5.5 * 1024 ** 3,
  nvidiaGpus: Array(2).fill({ name: 'RTX 3090', totalMemoryMiB: 24576, freeMemoryMiB: 4096 }) };
const localResult = { type: 'tool_result', tool_use_id: 'local', content: JSON.stringify(sample) };

it('compares one paired runtime sample with successful previews in the same turn only', () => {
  expect(render([localCall, localResult])).toBeNull();
  const card = render([localCall, use('p', 'preview'), result('p', preview), localResult, use('q', 'preview'), result('q', preview)]);
  const rows = card.querySelectorAll('tbody tr');
  expect(rows).toHaveLength(3);
  expect(rows[0].textContent).toContain('12 逻辑核 · 内存总量 16 GiB · 可用内存 5.5 GiB');
  expect(rows[0].textContent).toContain('RTX 3090 × 2 · 单卡显存 24 GiB');
  expect(rows[0].cells[2].textContent).toBe('无需租机');
  expect(rows[1].textContent).toContain('3 分钟');
  expect(card.textContent).not.toMatch(/免费|预计耗时|推荐/);
  expect(render([use('p', 'preview'), result('p', preview)]).textContent).not.toContain('本机');
  expect(render([localCall, localResult, use('q', 'quote'), result('q', { ...preview, quote_id: order })]).textContent).not.toContain('本机');
});

it('keeps only trusted fields on a partial local sample, including on live messages', () => {
  const messages = [
    { type: 'tool_use', content: localCall.name, metadata: { id: 'local', input: {} } },
    { type: 'tool_result', content: JSON.stringify({ ...sample, availableMemoryBytes: null, nvidiaGpus: null }), metadata: { tool_use_id: 'local' } },
    { type: 'tool_use', content: 'catsco_compute', metadata: { id: 'p', input: use('p', 'preview').input } },
    { type: 'tool_result', content: result('p', preview).content, metadata: { tool_use_id: 'p' } },
  ];
  const card = render([], { workingMessages: messages, message: messages[0], showThinking: false });
  expect(card.textContent).toContain('本机');
  expect(card.textContent).not.toMatch(/无 GPU|可用内存/);
});

it('rejects missing, conflicting, failed, mis-scoped and narrative local evidence', () => {
  for (const local of [[localResult], [localCall], [localCall, localCall, localResult], [localCall, localResult, localResult],
    [{ ...localCall, name: 'read' }, localResult], [localCall, { ...localResult, tool_use_id: 'wrong' }],
    [localCall, { ...localResult, is_error: true }], [localCall, { ...localResult, content: `text\n${localResult.content}` }],
    [localCall, { ...localResult, content: JSON.stringify({ ...sample, scope: 'cloud' }) }]]) {
    const card = render([...local, use('p', 'preview'), result('p', preview)]);
    expect(card.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(card.textContent).not.toContain('本机');
  }
});
