import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createAnnotationUploader, retryAnnotationRequest } from './annotation-send';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('honors the longer retry hint and rechecks the destination before retrying', async () => {
  const request = vi.fn().mockRejectedValueOnce({
    status: 429, retryAfter: '3', data: { retry_after_seconds: 1 },
  }).mockResolvedValue('sent');
  const check = vi.fn();
  const pending = retryAnnotationRequest(request, check);
  await vi.advanceTimersByTimeAsync(2999);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toBe('sent');
  expect(check).toHaveBeenCalledTimes(2);
});

test('stops before the next paced upload if the user changes tasks', async () => {
  const request = vi.fn().mockRejectedValueOnce({ status: 429 }).mockResolvedValue('uploaded');
  const upload = createAnnotationUploader(request);
  const first = upload('full', () => {});
  await vi.advanceTimersByTimeAsync(2000);
  await first;
  let active = true;
  const second = upload('crop', () => { if (!active) throw new Error('task changed'); });
  const stopped = expect(second).rejects.toThrow('task changed');
  active = false;
  await vi.advanceTimersByTimeAsync(2000);
  await stopped;
  expect(request.mock.calls).toEqual([['full'], ['full']]);
});

test.each([{ status: 403 }, { status: 500 }, { status: 429, retryAfter: '60' }, new Error('offline')])(
  'does not automatically repeat failed or long-blocked requests (%o)', async error => {
    const request = vi.fn().mockRejectedValue(error);
    await expect(retryAnnotationRequest(request, () => {})).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  },
);
