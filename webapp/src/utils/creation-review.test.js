import { afterEach, expect, it, vi } from 'vitest';
import { reviewRequest } from './creation-review';

const session = vi.hoisted(() => ({ revision: 1 }));
vi.mock('../auth-session', () => ({
  getToken: () => '',
  getAuthRevision: () => session.revision,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  session.revision = 1;
});

it('recovers the public gallery from one transient upstream failure', async () => {
  vi.useFakeTimers();
  const request = vi.fn()
    .mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }))
    .mockResolvedValueOnce(Response.json({ items: [{ seq: 3 }] }));
  vi.stubGlobal('fetch', request);
  const result = reviewRequest('gallery');
  await vi.runAllTimersAsync();
  expect((await result).items).toEqual([{ seq: 3 }]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('/qingjian-review/api/gallery', expect.objectContaining({
    method: 'POST', headers: { 'Content-Type': 'application/json' },
  }));
});

it('does not re-send a catalogue read across account changes', async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
  vi.stubGlobal('fetch', request);
  const result = expect(reviewRequest('gallery')).rejects.toThrow('账号已切换');
  session.revision++;
  await vi.runAllTimersAsync();
  await result;
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(['like', 'publish'])('does not retry a failed %s request', async action => {
  const request = vi.fn().mockResolvedValue(new Response('', { status: 502 }));
  vi.stubGlobal('fetch', request);
  await expect(reviewRequest(action)).rejects.toThrow('暂时不可用');
  expect(request).toHaveBeenCalledTimes(1);
});

function streamed() {
  let writer;
  const body = new ReadableStream({ start(controller) { writer = controller; } });
  const response = new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  return writer;
}

it('decodes split UTF-8 and coalesced lines from one gallery request', async () => {
  const writer = streamed();
  const onPreview = vi.fn();
  const first = { partial: true, items: [{ title: '日历' }] };
  const last = { items: [{ title: '日历' }, { title: '来信' }] };
  const bytes = new TextEncoder().encode([JSON.stringify(first),JSON.stringify(last),''].join('\n'));
  const split = bytes.findIndex(b => b > 127) + 1;
  const result = reviewRequest('gallery', {}, { onPreview });
  writer.enqueue(bytes.slice(0, split));
  writer.enqueue(bytes.slice(split));
  writer.close();
  expect(await result).toEqual(last);
  expect(onPreview).toHaveBeenCalledWith(first);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].headers.Accept).toBe('application/x-ndjson');
});

it('never delivers a preview for a superseded account', async () => {
  const writer = streamed();
  const onPreview = vi.fn();
  const result = reviewRequest('gallery', {}, { onPreview });
  session.revision++;
  writer.enqueue(new TextEncoder().encode('{"partial":true,"items":[]}\n'));
  writer.close();
  await expect(result).rejects.toThrow('账号已切换');
  expect(onPreview).not.toHaveBeenCalled();
});

it('treats a truncated stream as retryable instead of a completed list', async () => {
  const writer = streamed();
  const result = reviewRequest('gallery', {}, { onPreview: vi.fn() });
  writer.close();
  await expect(result).rejects.toThrow('没有加载完');
});

it.each(['headers','body'])('bounds waiting for stalled gallery %s', async stage => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn((_url, { signal }) => {
    const wait = () => new Promise((_,reject) => signal.addEventListener('abort',()=>reject(Error('aborted'))));
    return stage === 'headers' ? wait() : { ok:true, headers:new Headers({'content-type':'application/json'}), json:wait };
  }));
  const result = expect(reviewRequest('gallery')).rejects.toThrow('读取造物超时');
  await vi.advanceTimersByTimeAsync(16000);
  await result;
  expect(fetch).toHaveBeenCalledOnce();
});

it('rejects missing gallery data rather than returning to the initial loading state', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(null)));
  await expect(reviewRequest('gallery')).rejects.toThrow('没有加载完');
});

it('aborts a superseded view without replaying a request', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const request = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
  vi.stubGlobal('fetch', request);
  const result = expect(reviewRequest('gallery', {}, { signal: controller.signal })).rejects.toThrow('已取消');
  controller.abort();
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  await vi.runAllTimersAsync();
  await result;
  expect(request).toHaveBeenCalledOnce();
});
