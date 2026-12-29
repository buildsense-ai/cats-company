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
