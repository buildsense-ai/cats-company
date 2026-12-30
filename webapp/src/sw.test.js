const { matchPrecache, precacheAndRoute } = vi.hoisted(() => ({
  matchPrecache: vi.fn(),
  precacheAndRoute: vi.fn(),
}));
const registerRoute = vi.fn();

vi.mock('workbox-core', () => ({
  clientsClaim: vi.fn(),
}));

vi.mock('workbox-precaching', () => ({
  cleanupOutdatedCaches: vi.fn(),
  matchPrecache,
  precacheAndRoute,
}));

vi.mock('workbox-routing', () => ({
  registerRoute,
  NavigationRoute: class NavigationRoute {
    constructor(handler, options) {
      this.handler = handler;
      this.options = options;
    }
  },
}));

vi.mock('workbox-strategies', () => ({
  NetworkOnly: class NetworkOnly {
    constructor(options) {
      this.options = options;
    }
  },
}));

describe('service worker API routing', () => {
  beforeEach(() => {
    vi.resetModules();
    registerRoute.mockClear();
    matchPrecache.mockReset();
    precacheAndRoute.mockClear();
    vi.stubGlobal('self', {
      __WB_MANIFEST: [],
      addEventListener: vi.fn(),
      clients: {},
      location: { origin: 'https://app.catsco.cc' },
      skipWaiting: vi.fn(),
    });
    vi.stubGlobal('caches', {
      match: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('identifies the exact waiting entry files without activating the worker', async () => {
    self.__WB_MANIFEST = [
      { url: 'assets/index-new.js' }, 'offline.html', { url: 'assets/index-style.css' },
    ];
    await import('./sw');
    const receive = self.addEventListener.mock.calls.find(([type]) => type === 'message')[1];
    const port = { postMessage: vi.fn() };
    receive({ data: { type: 'CATSCO_ENTRY_VERSION' }, ports: [port] });
    expect(port.postMessage).toHaveBeenCalledWith('index-new.js|index-style.css');
    expect(self.skipWaiting).not.toHaveBeenCalled();
    receive({ data: { type: 'SKIP_WAITING' } });
    expect(self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  test('lets API mutation requests bypass Workbox request cloning', async () => {
    await import('./sw');

    const registeredMethods = registerRoute.mock.calls
      .map((call) => call[2])
      .filter(Boolean);
    expect(registeredMethods).toEqual(['GET']);
  });

  test('leaves authentication and APK downloads out of service worker navigation handling', async () => {
    await import('./sw');

    const navigationRoute = registerRoute.mock.calls
      .map(([route]) => route)
      .find((route) => Array.isArray(route?.options?.denylist));
    const denylist = navigationRoute?.options?.denylist || [];

    expect(denylist.some((pattern) => pattern.test('/downloads/CatsCo-Qingjian-45.apk'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/login'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/login?next=%2Fe%2Finvite-1'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/register/'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/reset-password'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/login///'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/auth/artifact-handoff'))).toBe(true);
    expect(denylist.some((pattern) => pattern.test('/oauth/artifact-grant'))).toBe(true);

    const neverCache = registerRoute.mock.calls[0][0];
    expect(neverCache({ url: new URL('https://app.catsco.cc/auth/artifact-handoff?redirect=https://demo.app.catsco.fun/') })).toBe(true);
    expect(neverCache({ url: new URL('https://app.catsco.cc/oauth/artifact-grant?artifact_id=art_1') })).toBe(true);
  });

  test('uses network-only navigation with an explicit offline fallback', async () => {
    await import('./sw');

    const navigationRoute = registerRoute.mock.calls
      .map(([route]) => route)
      .find((route) => Array.isArray(route?.options?.denylist));

    expect(navigationRoute.handler.constructor.name).toBe('NetworkOnly');
    expect(navigationRoute.handler.options.networkTimeoutSeconds).toBe(4);
    const plugin = navigationRoute.handler.options.plugins[0];
    matchPrecache.mockResolvedValueOnce({ body: 'offline' });
    await expect(plugin.handlerDidError())
      .resolves.toEqual({ body: 'offline' });
    expect(matchPrecache).toHaveBeenCalledWith('/offline.html');
    expect(precacheAndRoute).toHaveBeenCalledTimes(1);
    expect(registerRoute.mock.invocationCallOrder[1])
      .toBeLessThan(precacheAndRoute.mock.invocationCallOrder[0]);
  });

  test('focuses a window already at the notification target without rerouting another tab', async () => {
    const unrelatedWindow = {
      url: 'https://app.catsco.cc/conversations/unrelated',
      navigate: vi.fn(),
      focus: vi.fn(),
    };
    const targetWindow = {
      url: 'https://app.catsco.cc/conversations/notified',
      navigate: vi.fn(),
      focus: vi.fn(),
    };
    self.clients.matchAll = vi.fn().mockResolvedValue([unrelatedWindow, targetWindow]);
    self.clients.openWindow = vi.fn();
    await import('./sw');

    const notificationClick = self.addEventListener.mock.calls
      .find(([type]) => type === 'notificationclick')[1];
    const event = {
      notification: { close: vi.fn(), data: { url: '/conversations/notified' } },
      waitUntil: vi.fn(),
    };
    notificationClick(event);
    await event.waitUntil.mock.calls[0][0];

    expect(unrelatedWindow.navigate).not.toHaveBeenCalled();
    expect(unrelatedWindow.focus).not.toHaveBeenCalled();
    expect(targetWindow.navigate).not.toHaveBeenCalled();
    expect(targetWindow.focus).toHaveBeenCalledTimes(1);
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  test('opens the notification target when no window already has that URL', async () => {
    const unrelatedWindow = {
      url: 'https://app.catsco.cc/conversations/unrelated',
      navigate: vi.fn(),
      focus: vi.fn(),
    };
    self.clients.matchAll = vi.fn().mockResolvedValue([unrelatedWindow]);
    self.clients.openWindow = vi.fn();
    await import('./sw');

    const notificationClick = self.addEventListener.mock.calls
      .find(([type]) => type === 'notificationclick')[1];
    const event = {
      notification: { close: vi.fn(), data: { url: '/conversations/notified' } },
      waitUntil: vi.fn(),
    };
    notificationClick(event);
    await event.waitUntil.mock.calls[0][0];

    expect(unrelatedWindow.navigate).not.toHaveBeenCalled();
    expect(unrelatedWindow.focus).not.toHaveBeenCalled();
    expect(self.clients.openWindow)
      .toHaveBeenCalledWith('https://app.catsco.cc/conversations/notified');
  });
});
