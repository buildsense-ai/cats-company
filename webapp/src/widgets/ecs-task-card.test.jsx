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
