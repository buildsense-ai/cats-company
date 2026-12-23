import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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
let subscribeToPwaUpdateNotice;

beforeEach(async () => {
  vi.resetModules();
  mocks.registerSW.mockClear();
  mocks.updateServiceWorker.mockClear();
  ({
    getPwaUpdateServiceWorker,
    isPwaRefreshPending,
    registerPwaServiceWorker,
    subscribeToPwaRefresh,
    subscribeToPwaUpdateNotice,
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
  mocks.registerSW.mock.calls[0][0].onNeedReload();
  expect(reload).toHaveBeenCalledTimes(1);
});

test('an activation in another tab cannot bypass a subsequent waiting update', () => {
  const reload = vi.fn();
  const accept = registerPwaServiceWorker(reload);
  const options = mocks.registerSW.mock.calls[0][0];
  options.onNeedRefresh();
  options.onNeedReload();
  options.onNeedRefresh();
  accept(true);
  expect(mocks.updateServiceWorker).toHaveBeenCalledWith(true);
  expect(reload).not.toHaveBeenCalled();
  options.onNeedReload();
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

describe('visible update notices', () => {
  let registration;
  let dispose;
  let entry;
  let style;
  let show;
  let refresh;
  let version;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
    entry = document.createElement('script');
    entry.type = 'module';
    entry.src = '/assets/index-A.js?tab=1';
    style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/assets/index-style.css';
    document.head.append(entry, style);
    vi.stubGlobal('MessageChannel', class {
      port1 = { close: vi.fn() };
      port2 = { postMessage: data => this.port1.onmessage({ data }) };
    });
    version = 'index-B.js|index-style.css';
    registration = { waiting: {
      postMessage: vi.fn((_, [port]) => port.postMessage(version)),
    } };
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } });
    registerPwaServiceWorker();
    show = vi.fn();
    dispose = subscribeToPwaUpdateNotice(show);
    refresh = async () => {
      mocks.registerSW.mock.calls[0][0].onNeedRefresh();
      await vi.advanceTimersByTimeAsync(0);
    };
  });

  afterEach(() => {
    dispose();
    entry.remove();
    style.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('a network navigation already using the waiting build needs no banner', async () => {
    version = 'index-A.js|index-style.css';
    const duplicate = style.cloneNode();
    document.head.append(duplicate);
    await refresh();
    duplicate.remove();
    expect(show).not.toHaveBeenCalled();
    expect(mocks.updateServiceWorker).not.toHaveBeenCalled();
    version = 'index-A.js|index-style2.css';
    await refresh();
    expect(show).toHaveBeenCalledTimes(1);
  });

  test('deduplicates across reloads without disabling recovery or later releases', async () => {
    await refresh();
    await refresh();
    expect(show).toHaveBeenCalledTimes(1);
    dispose();
    vi.resetModules();
    const next = await import('./pwa-registration');
    next.registerPwaServiceWorker();
    const notify = mocks.registerSW.mock.calls.at(-1)[0].onNeedRefresh;
    notify();
    dispose = next.subscribeToPwaUpdateNotice(show);
    await vi.advanceTimersByTimeAsync(0);
    expect(show).toHaveBeenCalledTimes(1);
    expect(next.isPwaRefreshPending()).toBe(true);
    version = 'index-C.js|index-style.css';
    notify();
    await vi.advanceTimersByTimeAsync(0);
    expect(show).toHaveBeenCalledTimes(2);
  });

  test('hidden tabs do not consume an update or advertise it after activation', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await refresh();
    expect(show).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    registration.waiting = null;
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(show).not.toHaveBeenCalled();
  });

  test('rechecks the shared record after another tab wins the lock', async () => {
    navigator.locks = {
      request: vi.fn(async (key, claim) => {
        localStorage.setItem(key, version);
        claim();
      }),
    };
    await refresh();
    expect(navigator.locks.request).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
  });

  test('data from a superseded worker cannot claim the next notice', async () => {
    registration.waiting.postMessage.mockImplementation((_, [port]) => {
      setTimeout(() => port.postMessage('index-B.js'), 20);
    });
    await refresh();
    registration.waiting = { postMessage: (_, [port]) => port.postMessage('index-C.js') };
    await refresh();
    await vi.advanceTimersByTimeAsync(20);
    expect(show).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('catsco:pwa:last-notified')).toBe('index-C.js');
  });

  test('waits for a visible tab and tolerates blocked storage', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await refresh();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await refresh();
    expect(show).toHaveBeenCalledTimes(1);
  });

  test('times out a legacy worker only once and ignores late callbacks after unmount', async () => {
    registration.waiting.postMessage.mockImplementation(() => {});
    await refresh();
    await vi.advanceTimersByTimeAsync(1500);
    await refresh();
    await vi.advanceTimersByTimeAsync(1500);
    expect(show).toHaveBeenCalledTimes(1);
    registration.waiting.postMessage.mockImplementation((_, [port]) => {
      setTimeout(() => port.postMessage('index-C.js'), 80);
    });
    await refresh();
    dispose();
    await vi.advanceTimersByTimeAsync(90);
    expect(show).toHaveBeenCalledTimes(1);
  });
});
