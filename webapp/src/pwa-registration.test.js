import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const updateServiceWorker = vi.fn();
  return {
    registerSW: vi.fn(() => updateServiceWorker),
    updateServiceWorker,
  };
});

vi.mock('virtual:pwa-register', () => ({
  registerSW: mocks.registerSW,
}));

let getPwaUpdateServiceWorker;
let isPwaRefreshPending;
let registerPwaServiceWorker;
let subscribeToPwaRefresh;

beforeEach(async () => {
  vi.resetModules();
  mocks.registerSW.mockClear();
  mocks.updateServiceWorker.mockClear();
  ({
    getPwaUpdateServiceWorker,
    isPwaRefreshPending,
    registerPwaServiceWorker,
    subscribeToPwaRefresh,
  } = await import('./pwa-registration'));
});

test('shares one PWA registration between anonymous and authenticated entry paths', () => {
  const onRefresh = vi.fn();
  const unsubscribe = subscribeToPwaRefresh(onRefresh);
  expect(isPwaRefreshPending()).toBe(false);

  const first = registerPwaServiceWorker();
  const second = registerPwaServiceWorker();

  expect(first).toBeTypeOf('function');
  expect(second).toBe(first);
  expect(getPwaUpdateServiceWorker()).toBe(first);
  expect(mocks.registerSW).toHaveBeenCalledTimes(1);

  const options = mocks.registerSW.mock.calls[0][0];
  expect(options).toMatchObject({ immediate: true });
  expect(options.onOfflineReady).toBeUndefined();
  options.onNeedRefresh();
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(isPwaRefreshPending()).toBe(true);

  unsubscribe();
});

test('activation by another tab waits for this tab to accept', () => {
  const reload = vi.fn();
  const accept = registerPwaServiceWorker(reload);
  const options = mocks.registerSW.mock.calls[0][0];
  options.onNeedRefresh();
  options.onNeedReload();
  expect(reload).not.toHaveBeenCalled();
  accept(true);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('the accepting tab reloads on activation', () => {
  const reload = vi.fn();
  registerPwaServiceWorker(reload)(true);
  expect(mocks.updateServiceWorker).toHaveBeenCalledWith(true);
  expect(reload).not.toHaveBeenCalled();
  mocks.registerSW.mock.calls[0][0].onNeedReload();
  expect(reload).toHaveBeenCalledTimes(1);
});

test('keeps a waiting worker pending until a controller can present the update', () => {
  registerPwaServiceWorker();
  mocks.registerSW.mock.calls[0][0].onNeedRefresh();

  expect(mocks.updateServiceWorker).not.toHaveBeenCalled();

  const onRefresh = vi.fn();
  subscribeToPwaRefresh(onRefresh);
  expect(onRefresh).toHaveBeenCalledTimes(1);
});
