import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { setToken } from '../auth-session';
import { ecsToolPairs } from './ecs-compute';
import EcsTaskCards from './ecs-task-card';

const order = 'ecs_' + 'a'.repeat(26) + '846f32';
const other = 'ecs_' + 'b'.repeat(32);
const rental = (state, jobs = [], quote_id = order) => ({ mode: 'ecs', quote_id, state, jobs,
  machines: [{ spec: { duration_seconds: 600 }, state: state === 'active' ? 'ready' : state === 'settled' ? 'done' : 'planned' }] });
const job = (state, job_id = 'run') => ({ job_id, state, terminal: ['completed', 'failed', 'timeout'].includes(state), machine_index: 0 });
const reply = data => ({ status: 200, json: async () => data });
function turn(action, data) {
  const input = { mode: 'ecs', action, quote_id: action === 'quote' ? undefined : data.quote_id || order, job_id: data.job_id };
  const call = { type: 'tool_use', id: action, name: 'catsco_compute', input };
  const result = { type: 'tool_result', tool_use_id: action, content: { mode: 'ecs', quote_id: order, ...data } };
  return ecsToolPairs([call, result]).get(call);
}
const quote = turn('quote', rental('quoted'));
const confirm = turn('confirm', rental('provisioning'));
const exec = turn('exec', job('queued'));
const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));
let root, el, request;
function render(...turns) {
  act(() => root.render(turns.map((blocks, i) => <EcsTaskCards key={i} blocks={[blocks].flat()} finished />)));
}
function hide(hidden) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}
beforeEach(() => {
  vi.useFakeTimers();
  request = vi.fn();
  vi.stubGlobal('fetch', request);
  el = document.createElement('div');
  root = createRoot(el);
  setToken('owner');
});
afterEach(() => {
  act(() => root.unmount());
  setToken(null);
  delete document.hidden;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('shares a single order read across quote, confirm and exec and stops on settlement', async () => {
  request.mockResolvedValueOnce(reply(rental('active', [job('running')])))
    .mockResolvedValueOnce(reply(rental('active', [{ ...job('failed'), exit_code: 7, artifact_count: 2,
      pending_counts: { files: 1, dirs: 0, output: false } }])))
    .mockResolvedValueOnce(reply(rental('settled')));
  render(quote, confirm, exec, exec);
  expect(el.textContent).not.toMatch(/待确认|报价未下单/);
  await tick(0);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(`/api/ecs-rentals/status?quote_id=${order}&job_id=run`);
  expect(request.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer owner' }, cache: 'no-store' });
  for (const card of el.children) {
    expect(card.textContent).toContain('已就绪');
    expect(card.textContent).toContain('作业运行中');
    expect(card.textContent).not.toMatch(/排队|等待开通/);
  }
  await tick(5000);
  render(quote, confirm, exec, exec, turn('status', rental('provisioning')));
  expect(el.textContent).toContain('作业失败');
  expect(el.textContent).toContain('退出码 7');
  expect(el.textContent).toContain('已归档 2');
  expect(el.textContent).toContain('归档未完成：1 个文件尚未保存。');
  expect(el.textContent).not.toMatch(/作业运行中|排队|等待开通/);
  await tick(120000);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2][0]).not.toContain('job_id');
  expect(el.textContent).toContain('已结算');
});

it('preserves terminal observations despite delayed earlier messages', async () => {
  render([turn('status', rental('settled')), confirm, quote, turn('exec_status', job('timeout')), exec]);
  await tick(60000);
  expect(el.textContent).toContain('已结算');
  expect(el.textContent).toContain('作业超时');
  expect(el.textContent).not.toMatch(/待确认|排队|等待开通/);
  expect(request).not.toHaveBeenCalled();
});

it('ignores mismatched orders, backs off, and does not retry owner denials', async () => {
  request.mockResolvedValueOnce(reply(rental('active', [], other))).mockResolvedValueOnce({ status: 503 })
    .mockResolvedValueOnce(reply(rental('active'))).mockResolvedValueOnce({ status: 403 });
  render(confirm);
  await tick(9999);
  expect(request).toHaveBeenCalledTimes(1);
  expect(el.textContent).toContain('暂时无法更新');
  expect(el.textContent).not.toContain('已就绪');
  await tick(20001);
  expect(el.textContent).toContain('已就绪');
  expect(el.textContent).not.toContain('暂时无法更新');
  await tick(120000);
  expect(request).toHaveBeenCalledTimes(4);
  expect(el.textContent).toContain('已就绪');
  expect(el.textContent).toContain('暂时无法更新');
});

it('aborts pending reads on hide, auth switch and final unmount; ignores late results', async () => {
  let resolve;
  request.mockImplementation(() => new Promise(done => { resolve = done; }));
  hide(true);
  render(confirm, confirm);
  await tick(60000);
  expect(request).not.toHaveBeenCalled();
  hide(false);
  await tick(0);
  render(confirm);
  expect(request.mock.calls[0][1].signal.aborted).toBe(false);
  hide(true);
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  hide(false);
  await tick(1000);
  const late = resolve;
  act(() => setToken('another'));
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  late(reply(rental('active')));
  await tick(1000);
  expect(el.textContent).not.toContain('已就绪');
  expect(request.mock.calls[2][1].headers.Authorization).toBe('Bearer another');
  render();
  expect(request.mock.calls[2][1].signal.aborted).toBe(true);
  await tick(60000);
  expect(request).toHaveBeenCalledTimes(3);
});

it('spaces independent orders, ignores previews, and honors server expiry', async () => {
  request.mockResolvedValueOnce(reply({ ...rental('quoted'), quote_expired: true }))
    .mockResolvedValueOnce(reply(rental('failed', [], other)));
  render(quote, turn('quote', rental('quoted', [], other)), turn('preview', { ...rental('quoted'), quote_id: undefined }));
  await tick(500);
  expect(request).toHaveBeenCalledTimes(1);
  expect(el.textContent).toContain('报价已过期');
  await tick(60000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(el.textContent).toContain('租用失败');
});
