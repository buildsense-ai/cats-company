import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_COMPOSE_ACK_TYPE,
  ARTIFACT_COMPOSE_TYPE,
  GATEWAY_ANNOTATION_BRIDGE_CONTRACT,
  GATEWAY_ANNOTATION_REPLY_CONTRACT,
  GATEWAY_ANNOTATIONS_CONTRACT,
  GATEWAY_HOST_CONNECT_TYPE,
  GATEWAY_HOST_REPLY_TYPE,
  GATEWAY_SCREENSHOT_REQUEST_TYPE,
  GATEWAY_SCREENSHOT_RESULT_TYPE,
  GATEWAY_SDK_PAGE_TYPE,
  GATEWAY_SDK_READY_TYPE,
  GATEWAY_SDK_REPLY_ACK_TYPE,
  GATEWAY_SDK_TARGET_TYPE,
  createGatewayAnnotationHost,
  normalizeArtifactCompose,
  normalizeGatewayAnnotationReply,
  normalizeGatewayAnnotationSelection,
  normalizeGatewayAnnotations,
  normalizeGatewayScreenshotResult,
} from './gateway-annotations';

const BRIDGE = GATEWAY_ANNOTATION_BRIDGE_CONTRACT;
const META = GATEWAY_ANNOTATIONS_CONTRACT;

function makeFrame(origin) {
  const posted = [];
  const hostRef = { current: null };
  const contentWindow = {
    postMessage: vi.fn((message, target) => { posted.push({ message, target }); }),
  };
  return {
    frame: { contentWindow },
    contentWindow,
    origin,
    posted,
    connectMessage: () => posted.find((p) => p.message.type === GATEWAY_HOST_CONNECT_TYPE)?.message ?? null,
    modeMessages: () => posted.filter((p) => p.message.type === GATEWAY_SDK_MODE_TYPE).map((p) => p.message),
    allPostedToExactOrigin: () => posted.every((p) => p.target === origin),
    handleWindowMessage(event) {
      hostRef.current?.handleWindowMessage?.(event);
    },
    hostRef,
  };
}

const GATEWAY_SDK_MODE_TYPE = 'catsco.gateway.annotation.mode.v1';

function bindingFor(h) {
  return { frame: h.frame, url: h.origin, agentUid: 101, appId: 'board' };
}

function setup(options = {}) {
  const callbacks = {
    onReady: vi.fn(),
    onSelection: vi.fn(),
    onPageChange: vi.fn(),
    onUnavailable: vi.fn(),
    ...options.callbacks,
  };
  const h = makeFrame(options.origin ?? 'https://agent-101.example.com');
  let revoked = options.binding === undefined ? bindingFor(h) : options.binding;
  const host = createGatewayAnnotationHost({
    getBinding: () => revoked,
    ...callbacks,
  });
  h.hostRef.current = host;
  return { h, host, callbacks, setBinding: (b) => { revoked = b; } };
}

function connectReady(h, host, callbacks, pageOverrides = {}) {
  expect(host.connect()).toBe(true);
  const connect = h.connectMessage();
  expect(connect).not.toBeNull();
  h.handleWindowMessage({
    data: {
      type: GATEWAY_SDK_READY_TYPE,
      contract_version: BRIDGE,
      session_id: connect.session_id,
      request_id: connect.request_id,
      capabilities: ['element', 'text', 'region'],
      page: pageOverrides.page ?? { path: '/board' },
    },
    origin: h.origin,
    source: h.contentWindow,
  });
  return connect;
}

function validSelection(overrides = {}) {
  return {
    id: 'a1', kind: 'element', label: '发布按钮', body: '改成蓝色',
    target: { element_id: 'btn-submit' },
    ...overrides,
  };
}

function validMetadata(overrides = {}) {
  return {
    contract_version: META,
    agent_uid: 7,
    app_id: 'board',
    page: { path: '/board', revision: 'r7' },
    annotations: [validSelection()],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('single select mode host validation', () => {
  const evidence = {
    rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, coordinate_space: 'viewport',
    viewport: { width: 1000, height: 1000, scroll_x: 0, scroll_y: 0 },
  };
  function readySelect(capabilities = ['element', 'text', 'region']) {
    const onModeChange = vi.fn();
    const bus = setup({ callbacks: { onModeChange } });
    bus.host.connect();
    const connect = bus.h.connectMessage();
    const send = (payload, overrides = {}) => bus.h.handleWindowMessage({
      data: { contract_version: BRIDGE, session_id: connect.session_id, ...payload },
      origin: bus.h.origin, source: bus.h.contentWindow, ...overrides,
    });
    send({ type: GATEWAY_SDK_READY_TYPE, request_id: connect.request_id, capabilities, page: { path: '/board', revision: 'r1' } });
    expect(bus.host.setMode('select')).toBe(true);
    const target = (kind, extra = {}) => send({ type: GATEWAY_SDK_TARGET_TYPE, page: { path: '/board', revision: 'r1' },
      selection: { id: `a-${kind}`, kind, label: '', target: { ...evidence, ...(kind === 'element' ? { element_id: 'button' } : kind === 'text' ? { text: 'selected' } : {}) } }, ...extra });
    return { ...bus, send, target, onModeChange, connect };
  }

  it('select accepts all declared machine kinds with bbox while explicit mode keeps kind gating', () => {
    const { host, callbacks, target } = readySelect();
    for (const kind of ['element', 'text', 'region']) target(kind);
    expect(callbacks.onSelection.mock.calls.map(([selection]) => selection.kind)).toEqual(['element', 'text', 'region']);
    host.setMode('element'); target('region');
    expect(callbacks.onSelection).toHaveBeenCalledTimes(3);
    host.dispose();
  });

  it('ignores a full-app element from an older SDK but allows an explicitly dragged region', () => {
    const { host, callbacks, target } = readySelect();
    const large = { ...evidence, rect: { x: 0, y: 0.05, width: 1, height: 0.95 } };
    target('element', { selection: { id: 'large-element', kind: 'element', target: { ...large, element_id: 'app-shell' } } });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    target('region', { selection: { id: 'large-region', kind: 'region', target: large } });
    expect(callbacks.onSelection.mock.calls.map(([selection]) => selection.kind)).toEqual(['region']);
    host.dispose();
  });

  it('select requires bbox evidence and declared capability without relaxing historical normalizers', () => {
    const { host, callbacks, target } = readySelect(['element']);
    target('text');
    expect(callbacks.onUnavailable.mock.calls.at(-1)[1]).toBe('capability-mismatch');
    target('element', { selection: { id: 'no-box', kind: 'element', target: { element_id: 'button' } } });
    expect(callbacks.onUnavailable.mock.calls.at(-1)[1]).toBe('bad-selection');
    target('element', { selection: { id: 'bad-box', kind: 'element', target: { ...evidence, element_id: 'button', rect: { x: 0.9, y: 0, width: 0.4, height: 0.1 } } } });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    host.setMode('element');
    target('element', { selection: { id: 'legacy-no-box', kind: 'element', target: { element_id: 'button' } } });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  it('select still rejects stale session/page/frame/origin and open capability swap', () => {
    const { host, callbacks, target, send, h, setBinding, connect } = readySelect();
    target('region', { session_id: 'old-session' });
    target('region', { page: { path: '/other', revision: 'r1' } });
    expect(callbacks.onUnavailable.mock.calls.at(-1)[1]).toBe('page-drift');
    const data = { type: GATEWAY_SDK_TARGET_TYPE, page: { path: '/board', revision: 'r1' }, selection: { id: 'a', kind: 'region', target: evidence } };
    send(data, { origin: 'https://evil.example' }); send(data, { source: {} });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    setBinding({ ...bindingFor(h), openBinding: { open_ref: 'another-open' } });
    target('region', { session_id: connect.session_id });
    expect(host.hasSession()).toBe(false);
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    host.dispose();
  });

  it('SDK Escape exit is restricted to ready select session/page and notifies parent once', () => {
    const { host, send, target, onModeChange, callbacks } = readySelect();
    send({ type: GATEWAY_SDK_MODE_TYPE, mode: 'off', page: { path: '/other', revision: 'r1' } });
    send({ type: GATEWAY_SDK_MODE_TYPE, mode: 'off', session_id: 'old', page: { path: '/board', revision: 'r1' } });
    send({ type: GATEWAY_SDK_MODE_TYPE, mode: 'element', page: { path: '/board', revision: 'r1' } });
    expect(onModeChange).not.toHaveBeenCalled();
    send({ type: GATEWAY_SDK_MODE_TYPE, mode: 'off', page: { path: '/board', revision: 'r1' } });
    send({ type: GATEWAY_SDK_MODE_TYPE, mode: 'off', page: { path: '/board', revision: 'r1' } });
    expect(onModeChange).toHaveBeenCalledExactlyOnceWith('off');
    target('region'); expect(callbacks.onSelection).not.toHaveBeenCalled();
    host.dispose();
  });
});

describe('gateway screenshot result guards', () => {
  function jpeg(width, height) {
    // Minimal baseline JPEG frame: SOI + SOF0(geometry) + EOI, enough for
    // the host's strict marker/geometry validation.
    const bytes = [255, 216, 255, 192, 0, 17, 8, (height >> 8) & 255, height & 255,
      (width >> 8) & 255, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 255, 217];
    return btoa(String.fromCharCode(...bytes));
  }
  const image = (role, width, height, extra = {}) => ({
    role, mime_type: 'image/jpeg', width, height, data_url: `data:image/jpeg;base64,${jpeg(width, height)}`, ...extra,
  });
  const valid = (extra = {}) => ({ screenshots: [image('full', 400, 300), image('crop', 120, 90)], warnings: [], ...extra });

  it('accepts one full/crop pair and re-deduplicates warnings', () => {
    const result = normalizeGatewayScreenshotResult(valid({ warnings: ['video', 'video'] }));
    expect(result.screenshots.map((image) => image.role)).toEqual(['full', 'crop']);
    expect(result.warnings).toEqual(['video']);
    expect(normalizeGatewayScreenshotResult(valid({ warnings: ['sensitive-content-masked'] })).warnings).toEqual(['sensitive-content-masked']);
    expect(normalizeGatewayScreenshotResult(valid({ warnings: ['made-up'] }))).toBeNull();
    expect(normalizeGatewayScreenshotResult(valid({ warnings: Array(17).fill('video') }))).toBeNull();
  });

  it('rejects wrong count/order/role/mime/base64/size/geometry', () => {
    const cases = [
      valid({ screenshots: [image('full', 400, 300)] }),
      valid({ screenshots: [image('crop', 400, 300), image('full', 400, 300)] }),
      valid({ screenshots: [image('full', 400, 300), image('full', 400, 300)] }),
      valid({ screenshots: [image('full', 400, 300), image('crop', 500, 400)] }),
      valid({ screenshots: [image('full', 400, 300), image('crop', 500, 400)] }),
      valid({ screenshots: [image('full', 2049, 300), image('crop', 100, 90)] }),
      valid({ screenshots: [image('full', 400, 300), image('crop', 120, 90, { data_url: 'data:image/jpeg;base64,***' })] }),
      valid({ screenshots: [image('full', 400, 300), image('crop', 120, 90, { mime_type: 'image/png' })] }),
      valid({ screenshots: [image('full', 400.5, 300), image('crop', 120, 90)] }),
    ];
    for (const value of cases) expect(normalizeGatewayScreenshotResult(value)).toBeNull();
  });

  it('rejects a JPEG whose header dimensions contradict the declared geometry', () => {
    const forged = image('full', 400, 300);
    forged.data_url = `data:image/jpeg;base64,${jpeg(640, 480)}`;
    expect(normalizeGatewayScreenshotResult(valid({ screenshots: [forged, image('crop', 120, 90)] }))).toBeNull();
  });

  it('rejects a non-JPEG payload wearing the jpeg mime and data-url prefix', () => {
    const forged = image('full', 400, 300);
    const bytes = new TextEncoder().encode('not-a-jpeg-at-all-nope');
    forged.data_url = `data:image/jpeg;base64,${btoa(String.fromCharCode(...bytes))}`;
    expect(normalizeGatewayScreenshotResult(valid({ screenshots: [forged, image('crop', 120, 90)] }))).toBeNull();
  });
});

describe('host screenshot request guards', () => {
  function jpeg(width, height) {
    return btoa(String.fromCharCode(255, 216, 255, 192, 0, 17, 8, (height >> 8) & 255, height & 255,
      (width >> 8) & 255, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 255, 217));
  }
  const image = (role, width, height) => ({ role, mime_type: 'image/jpeg', width, height,
    data_url: `data:image/jpeg;base64,${jpeg(width, height)}` });

  function readyWithSelection() {
    const viewport = { width: 1000, height: 500, scroll_x: 0, scroll_y: 0 };
    const onPageChange = vi.fn();
    const bus = setup({ callbacks: { onPageChange } });
    bus.host.connect();
    const connect = bus.h.connectMessage();
    const send = (payload) => bus.h.handleWindowMessage({ data: { contract_version: BRIDGE, session_id: connect.session_id, ...payload },
      origin: bus.h.origin, source: bus.h.contentWindow });
    send({ type: GATEWAY_SDK_READY_TYPE, request_id: connect.request_id, screenshot_supported: true,
      capabilities: ['element', 'text', 'region'], page: { path: '/board', revision: 'r1' } });
    bus.host.setMode('select');
    send({ type: GATEWAY_SDK_TARGET_TYPE, page: { path: '/board', revision: 'r1' },
      selection: { id: 'sel-1', kind: 'element', label: '', target: { element_id: 'btn',
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'viewport', viewport } } });
    return { ...bus, connect, send, onPageChange,
      capture: (extra = {}) => bus.host.captureScreenshot({ selectionId: 'sel-1', page: { path: '/board', revision: 'r1' }, ...extra }) };
  }

  it.each(['unsupported-style', 'capture-failed', 'renderer-unavailable'])('preserves a recognized screenshot category (%s) without raw renderer details', async (code) => {
    const f = readyWithSelection();
    const pending = f.capture();
    const settled = pending.catch(error => error);
    const request = f.h.posted.filter(entry => entry.message.type === 'catsco.gateway.annotation.screenshot.request.v1').at(-1).message;
    f.send({ type: 'catsco.gateway.annotation.screenshot.result.v1', request_id: request.request_id,
      selection_id: 'sel-1', page: { path: '/board', revision: 'r1' }, error: { code, message: 'raw CSS or private details' } });
    expect((await settled).code).toBe(code);
    expect((await settled).message).not.toContain('private details');
    f.host.dispose();
  });

  function busyFixture() {
    const f = readyWithSelection();
    const requests = () => f.h.posted.filter(entry => entry.message.type === GATEWAY_SCREENSHOT_REQUEST_TYPE)
      .map(entry => entry.message);
    const respond = (request, fields = { error: { code: 'capture-busy' } }) =>
      f.send({ ...request, type: GATEWAY_SCREENSHOT_RESULT_TYPE, ...fields });
    return { ...f, requests, respond };
  }

  it('waits for a busy renderer and only accepts the latest request for the same selection', async () => {
    vi.useFakeTimers();
    const f = busyFixture();
    try {
      const result = f.capture().catch(error => error);
      const [first] = f.requests();
      f.respond(first);
      f.respond(first);
      expect(f.requests()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(f.requests()).toHaveLength(2);
      const retry = f.requests()[1];
      expect(retry.request_id).not.toEqual(first.request_id);
      expect(retry).toEqual({ ...first, request_id: expect.any(String) });
      f.respond(first, { error: { code: 'capture-failed' } });
      f.respond(retry, { screenshots: [image('full', 1000, 500), image('crop', 232, 132)], warnings: [] });
      await expect(result).resolves.toMatchObject({ request_id: retry.request_id, selection_id: 'sel-1' });
      await vi.advanceTimersByTimeAsync(20000);
      expect(f.requests()).toHaveLength(2);
    } finally { f.host.dispose(); vi.useRealTimers(); }
  });

  it.each(['abort', 'page', 'unbind', 'off', 'escape', 'dispose', 'supersede'])('cancels a busy wait on %s', async reason => {
    vi.useFakeTimers();
    const f = busyFixture();
    try {
      const controller = new AbortController();
      const result = f.capture({ signal: controller.signal }).catch(error => error);
      f.respond(f.requests()[0]);
      if (reason === 'abort') controller.abort();
      if (reason === 'page') f.send({ type: GATEWAY_SDK_PAGE_TYPE, page: { path: '/board', revision: 'r1' } });
      if (reason === 'unbind') f.setBinding(null);
      if (reason === 'off') f.host.setMode('off');
      if (reason === 'escape') f.send({ type: GATEWAY_SDK_MODE_TYPE, mode: 'off', page: { path: '/board', revision: 'r1' } });
      if (reason === 'dispose') f.host.dispose();
      if (reason === 'supersede') f.capture().catch(() => {});
      await vi.advanceTimersByTimeAsync(20000);
      expect((await result).code).toMatch(/^(canceled|stale-document|superseded)$/);
      expect(f.requests()).toHaveLength(reason === 'supersede' ? 2 : 1);
    } finally { f.host.dispose(); vi.useRealTimers(); }
  });

  it('bounds repeated busy replies by the original capture timeout', async () => {
    vi.useFakeTimers();
    const f = busyFixture();
    try {
      const result = f.capture().catch(error => error);
      let count = 0;
      for (let i = 0; i < 200; i++) {
        const sent = f.requests();
        if (sent.length > count) {
          count = sent.length;
          f.respond(sent.at(-1));
        }
        await vi.advanceTimersByTimeAsync(100);
      }
      expect((await result).code).toBe('capture-timeout');
      expect(count).toBeGreaterThan(1);
      expect(count).toBeLessThan(40);
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.requests()).toHaveLength(count);
    } finally { f.host.dispose(); vi.useRealTimers(); }
  });

  it('advertises screenshot support from ready and resolves one validated pair', async () => {
    const f = readyWithSelection();
    expect(f.host.screenshotSupported()).toBe(true);
    const pending = f.capture();
    const request = f.h.posted.filter((entry) => entry.message.type === 'catsco.gateway.annotation.screenshot.request.v1').at(-1);
    expect(request).toBeTruthy();
    expect(request.message).toMatchObject({ contract_version: BRIDGE, session_id: f.connect.session_id, selection_id: 'sel-1', page: { path: '/board', revision: 'r1' } });
    f.h.handleWindowMessage({ data: { type: 'catsco.gateway.annotation.screenshot.result.v1', contract_version: BRIDGE,
      session_id: f.connect.session_id, request_id: request.message.request_id, selection_id: 'sel-1',
      page: { path: '/board', revision: 'r1' }, screenshots: [image('full', 1000, 500), image('crop', 232, 132)],
      warnings: ['cross-origin-image', 'cross-origin-image'] }, origin: f.h.origin, source: f.h.contentWindow });
    const result = await pending;
    expect(result).toMatchObject({ selection_id: 'sel-1', page: { path: '/board', revision: 'r1' }, warnings: ['cross-origin-image'] });
    expect(result.screenshots.map((entry) => entry.role)).toEqual(['full', 'crop']);
    f.host.dispose();
  });

  it('accepts the exact SDK crop geometry for a 1000x500 viewport (float regression)', async () => {
    // rect .1/.1/.2/.2 on a 1000x500 viewport: the SDK computes
    // ceil(0.1*1000 + 0.2*1000 + 16) = 316 and ceil(0.1*500 + 0.2*500 + 16) = 116,
    // so the crop is 232x132. Summing the rect first gives 317/117 and a false reject.
    const f = readyWithSelection();
    const pending = f.capture();
    const request = f.h.posted.filter((entry) => entry.message.type === 'catsco.gateway.annotation.screenshot.request.v1').at(-1);
    f.h.handleWindowMessage({ data: { type: 'catsco.gateway.annotation.screenshot.result.v1', contract_version: BRIDGE,
      session_id: f.connect.session_id, request_id: request.message.request_id, selection_id: 'sel-1',
      page: { path: '/board', revision: 'r1' }, screenshots: [image('full', 1000, 500), image('crop', 232, 132)],
      warnings: [] }, origin: f.h.origin, source: f.h.contentWindow });
    const result = await pending;
    expect(result.screenshots[1]).toMatchObject({ role: 'crop', width: 232, height: 132 });
    f.host.dispose();
  });

  it('rejects mismatched crop geometry and forged JPEG geometry', async () => {
    const f = readyWithSelection();
    const ask = async (screenshots, sessionId = f.connect.session_id) => {
      const pending = f.capture();
      const request = f.h.posted.filter((entry) => entry.message.type === 'catsco.gateway.annotation.screenshot.request.v1').at(-1).message;
      f.h.handleWindowMessage({ data: { type: 'catsco.gateway.annotation.screenshot.result.v1', contract_version: BRIDGE,
        session_id: sessionId, request_id: request.request_id, selection_id: 'sel-1',
        page: { path: '/board', revision: 'r1' }, screenshots, warnings: [] }, origin: f.h.origin, source: f.h.contentWindow });
      return expect(pending).rejects.toThrow('bad-screenshot');
    };
    await ask([image('full', 1000, 500), image('crop', 240, 140)]);
    await ask([image('full', 1000, 500), image('crop', 100, 100)]);
    const forged = image('full', 1000, 500);
    forged.width = 640;
    await ask([forged, image('crop', 233, 133)]);
    f.host.dispose();
  });

  it('ignores a screenshot result replayed from a foreign session', async () => {
    vi.useFakeTimers();
    try {
      const f = readyWithSelection();
      const pending = f.capture();
      const settled = pending.catch((error) => error);
      f.h.handleWindowMessage({ data: { type: 'catsco.gateway.annotation.screenshot.result.v1', contract_version: BRIDGE,
        session_id: 'attacker-session', request_id: f.h.posted.filter((entry) => entry.message.type === 'catsco.gateway.annotation.screenshot.request.v1').at(-1).message.request_id,
        selection_id: 'sel-1', page: { path: '/board', revision: 'r1' },
        screenshots: [image('full', 1000, 500), image('crop', 233, 133)], warnings: [] }, origin: f.h.origin, source: f.h.contentWindow });
      await vi.advanceTimersByTimeAsync(20000);
      await expect(settled).resolves.toBeInstanceOf(Error); expect((await settled).code).toBe('capture-timeout');
      f.host.dispose(); // clears the timeout so nothing rejects after the case
    } finally { vi.useRealTimers(); }
  });

  it('cancels in-flight capture on supersede and page report, and refuses after dispose', async () => {
    const f = readyWithSelection();
    const first = f.capture();
    const second = f.capture();
    await expect(first).rejects.toThrow('superseded');
    f.send({ type: GATEWAY_SDK_PAGE_TYPE, page: { path: '/board', revision: 'r1' } });
    await expect(second).rejects.toThrow('stale-document');
    expect(f.onPageChange).toHaveBeenCalled();
    // The page report voids the selection, so no new capture may start.
    await expect(f.capture()).rejects.toThrow('stale-selection');
    f.host.dispose();
    await expect(f.capture()).rejects.toThrow('stale-document');
    expect(f.h.posted.some((entry) => entry.message.type === 'catsco.gateway.annotation.screenshot.cancel.v1')).toBe(true);
  });

  it('times out and refuses capture without screenshot support', async () => {
    vi.useFakeTimers();
    try {
      const f = readyWithSelection();
      const pending = f.capture();
      const settled = pending.catch((error) => error);
      await vi.advanceTimersByTimeAsync(20000);
      await expect(settled).resolves.toBeInstanceOf(Error); expect((await settled).code).toBe('capture-timeout');
      f.host.dispose(); // no stray timer may outlive the case
    } finally { vi.useRealTimers(); }
    const bus = setup();
    bus.host.connect();
    const connect = bus.h.connectMessage();
    bus.h.handleWindowMessage({ data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id,
      request_id: connect.request_id, capabilities: ['element'], page: { path: '/board' } }, origin: bus.h.origin, source: bus.h.contentWindow });
    expect(bus.host.screenshotSupported()).toBe(false);
    await expect(bus.host.captureScreenshot({ selectionId: 'sel-1', page: { path: '/board' } })).rejects.toThrow('screenshot-unavailable');
    bus.host.dispose();
  });

  it('aborts through the caller signal and rejects a stale selection or page', async () => {
    const f = readyWithSelection();
    const controller = new AbortController();
    const pending = f.capture({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow('canceled');
    await expect(f.host.captureScreenshot({ selectionId: 'other', page: { path: '/board', revision: 'r1' } })).rejects.toThrow('stale-selection');
    await expect(f.host.captureScreenshot({ selectionId: 'sel-1', page: { path: '/board', revision: 'r9' } })).rejects.toThrow('stale-selection');
    f.host.dispose();
  });
});

describe('agent point-back channel (reply.v1)', () => {
  function readyReplyHost(callbacks = {}) {
    const bus = setup({ callbacks });
    bus.host.connect();
    const connect = bus.h.connectMessage();
    bus.h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE,
        session_id: connect.session_id, request_id: connect.request_id,
        capabilities: ['element', 'text', 'region'], page: { path: '/board' },
      },
      origin: bus.h.origin, source: bus.h.contentWindow,
    });
    return { bus, connect };
  }

  it('posts a normalized reply to the bound frame with a fresh request id', () => {
    const { bus, connect } = readyReplyHost();
    // bindingFor() stamps agentUid 101; the reply is only forwarded when
    // the claimed sender IS that agent.
    const sent = bus.host.reply({
      contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT,
      app_id: 'board',
      target: { element_id: 'submit-btn' },
      note: '改这里',
    }, 101);
    expect(sent).toBe(true);
    const reply = bus.h.posted.find((p) => p.message.type === GATEWAY_HOST_REPLY_TYPE);
    expect(reply).toBeTruthy();
    expect(reply.message.session_id).toBe(connect.session_id);
    expect(reply.message.request_id).toBeTruthy();
    expect(reply.message.target).toEqual({ element_id: 'submit-btn' });
    expect(reply.message.note).toBe('改这里');
    expect(bus.h.allPostedToExactOrigin()).toBe(true);
  });

  it('refuses malformed replies, replies for another app, and replies before ready', () => {
    const { bus } = readyReplyHost();
    expect(bus.host.reply({ contract_version: 'v9', app_id: 'board', target: { element_id: 'x' } }, 101)).toBe(false);
    expect(bus.host.reply({ contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT, app_id: 'other-app', target: { element_id: 'x' } }, 101)).toBe(false);
    expect(bus.host.reply({ contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT, app_id: 'board', target: {} }, 101)).toBe(false);
    expect(bus.host.reply(null, 101)).toBe(false);
    expect(bus.h.posted.every((p) => p.message.type !== GATEWAY_HOST_REPLY_TYPE)).toBe(true);

    const disconnected = setup();
    expect(disconnected.host.reply({ contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT, app_id: 'board', target: { element_id: 'x' } }, 101)).toBe(false);
  });

  it('ignores replies from any sender other than the bound agent', () => {
    const { bus } = readyReplyHost();
    const reply = {
      contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT,
      app_id: 'board',
      target: { element_id: 'x' },
    };
    // A human in the same conversation, a different bot, and a malformed
    // sender claim are all refused before the frame sees anything.
    expect(bus.host.reply(reply, 7)).toBe(false);
    expect(bus.host.reply(reply, 999)).toBe(false);
    expect(bus.host.reply(reply, 'not-a-uid')).toBe(false);
    expect(bus.host.reply(reply, 0)).toBe(false);
    expect(bus.host.reply(reply)).toBe(false);
    expect(bus.host.reply(reply, 101)).toBe(true);
    expect(bus.h.posted.filter((p) => p.message.type === GATEWAY_HOST_REPLY_TYPE)).toHaveLength(1);
  });

  it('routes the SDK reply ack to onReplyAck', () => {
    const onReplyAck = vi.fn();
    const { bus } = readyReplyHost({ onReplyAck });
    bus.host.reply({ contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT, app_id: 'board', target: { element_id: 'x' } }, 101);
    const reply = bus.h.posted.find((p) => p.message.type === GATEWAY_HOST_REPLY_TYPE);
    bus.h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_REPLY_ACK_TYPE, contract_version: BRIDGE,
        session_id: bus.h.connectMessage().session_id, request_id: reply.message.request_id,
        resolved: false, reason: 'target-unresolved',
      },
      origin: bus.h.origin, source: bus.h.contentWindow,
    });
    expect(onReplyAck).toHaveBeenCalledWith({
      request_id: reply.message.request_id, resolved: false, reason: 'target-unresolved',
    });
  });

  it('drops reply acks from a stale session', () => {
    const onReplyAck = vi.fn();
    const { bus } = readyReplyHost({ onReplyAck });
    bus.h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_REPLY_ACK_TYPE, contract_version: BRIDGE,
        session_id: 'catsco_stale', request_id: 'r', resolved: true,
      },
      origin: bus.h.origin, source: bus.h.contentWindow,
    });
    expect(onReplyAck).not.toHaveBeenCalled();
  });
});

describe('normalizeGatewayAnnotationReply', () => {
  const reply = (overrides = {}) => ({
    contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT,
    app_id: 'board',
    target: { element_id: 'submit-btn' },
    ...overrides,
  });

  it('accepts element_id / selector / region targets and optional notes', () => {
    expect(normalizeGatewayAnnotationReply(reply())).toEqual(reply());
    expect(normalizeGatewayAnnotationReply(reply({ target: { selector: '#a > button' } })))
      .toEqual(reply({ target: { selector: '#a > button' } }));
    const region = reply({
      target: { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'viewport' },
      note: '这里',
    });
    expect(normalizeGatewayAnnotationReply(region)).toEqual(region);
  });

  it('rejects bad contracts, bad app ids, anchor-less targets and unknown keys', () => {
    expect(normalizeGatewayAnnotationReply(null)).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ contract_version: 'v9' }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ app_id: 'BAD' }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ target: {} }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ extra: 1 }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ target: { element_id: 'x', css: 'x' } }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({
      target: { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
    }))).toBeNull(); // rect without coordinate_space
    expect(normalizeGatewayAnnotationReply(reply({
      target: { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'page' },
    }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ note: 'n'.repeat(257) }))).toBeNull();
    expect(normalizeGatewayAnnotationReply(reply({ target: { selector: 'a\nb' } }))).toBeNull();
  });
});

describe('normalizeGatewayAnnotationSelection', () => {
  it('rejects unknown target keys instead of silently dropping them', () => {
    expect(normalizeGatewayAnnotationSelection({
      id: 'a1', kind: 'element', label: '发布按钮', target: { element_id: 'btn', extra: 1 },
    })).toBeNull();
  });

  it('accepts rect + viewport evidence on element targets', () => {
    const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
    const viewport = { width: 1024, height: 640, scroll_x: 0, scroll_y: 0 };
    const selection = normalizeGatewayAnnotationSelection({
      id: 'a2', kind: 'element', label: 'x',
      target: { element_id: 'btn', rect, coordinate_space: 'viewport', viewport },
    });
    expect(selection.target.rect).toEqual(rect);
    expect(selection.target.viewport).toEqual(viewport);
  });

  it('accepts bounded nearby_text on element targets and rejects invalid values', () => {
    const selection = normalizeGatewayAnnotationSelection({
      id: 'a3', kind: 'element', label: 'button "提交"',
      target: { element_id: 'btn', nearby_text: '"提交" [after: "导出全部"]' },
    });
    expect(selection.target.nearby_text).toBe('"提交" [after: "导出全部"]');
    // Oversized and control-character-bearing free text are rejected; tabs
    // and newlines stay legal like the other affixes.
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: { element_id: 'b', nearby_text: 'n'.repeat(257) },
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: { element_id: 'b', nearby_text: 'bad\u0007text' },
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: { element_id: 'b', nearby_text: '列\t上下文' },
    })).not.toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: { element_id: 'b', nearby_text: 42 },
    })).toBeNull();
  });

  it('rejects missing/extra/prototype-polluted keys', () => {
    expect(normalizeGatewayAnnotationSelection(null)).toBeNull();
    expect(normalizeGatewayAnnotationSelection(['array'])).toBeNull();
    expect(normalizeGatewayAnnotationSelection({})).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: { element_id: 'b' }, unexpected: 1,
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: { element_id: 'b', href: 'x' },
    })).toBeNull();
    // JSON-borne __proto__ must not survive strict key checks.
    const polluted = JSON.parse('{"id":"a","kind":"element","label":"","target":{"element_id":"b","__proto__":{"x":1}}}');
    expect(normalizeGatewayAnnotationSelection(polluted)).toBeNull();
  });

  it('rejects oversized ids, control-bearing ids, and missing anchors', () => {
    expect(normalizeGatewayAnnotationSelection({
      id: 'a'.repeat(129), kind: 'element', label: '', target: { element_id: 'b' },
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a\nb', kind: 'element', label: '', target: { element_id: 'b' },
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: '', target: {},
    })).toBeNull();
  });

  it('rejects wrong kinds and bad labels', () => {
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'cookie', label: '', target: { element_id: 'b' },
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: 123, target: { element_id: 'b' },
    })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({
      id: 'a', kind: 'element', label: 'x'.repeat(257), target: { element_id: 'b' },
    })).toBeNull();
  });

  it('text kind requires the text anchor and respects size bounds', () => {
    expect(normalizeGatewayAnnotationSelection({
      id: 't1', kind: 'text', label: '选段', target: { text: '示例文本', prefix: '前', suffix: '后' },
    })).toEqual({ id: 't1', kind: 'text', label: '选段', target: { text: '示例文本', prefix: '前', suffix: '后' } });
    expect(normalizeGatewayAnnotationSelection({ id: 't', kind: 'text', label: '', target: { text: '' } })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({ id: 't', kind: 'text', label: '', target: { text: 'b'.repeat(2001) } })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({ id: 't', kind: 'text', label: '', target: { selector: '#foo' } })).toBeNull();
    expect(normalizeGatewayAnnotationSelection({ id: 't', kind: 'text', label: '', target: { text: 'ok', prefix: 'p'.repeat(257) } })).toBeNull();
  });

  it('region requires rect + coordinate_space + viewport; geometry is 0..1 and non-degenerate', () => {
    const viewport = { width: 800, height: 600, scroll_x: 0, scroll_y: 0 };
    expect(normalizeGatewayAnnotationSelection({
      id: 'r1', kind: 'region', label: '',
      target: { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'viewport', viewport },
    })).not.toBeNull();
    const badTargets = [
      { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
      { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'viewport' },
      { rect: { x: 0.95, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'viewport', viewport },
      { rect: { x: 0.1, y: 0.1, width: 0, height: 0.2 }, coordinate_space: 'viewport', viewport },
      { rect: { x: 0.1, y: 0.1, width: -0.2, height: 0.2 }, coordinate_space: 'viewport', viewport },
      { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'page', viewport },
      { rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, coordinate_space: 'viewport', viewport: { width: 800, scroll_x: 0, scroll_y: 0 } },
      { coordinate_space: 'viewport', viewport },
    ];
    for (const target of badTargets) {
      expect(normalizeGatewayAnnotationSelection({ id: 'r', kind: 'region', label: '', target })).toBeNull();
    }
  });
});

describe('normalizeGatewayAnnotations', () => {
  it('normalizes a fully valid payload identically', () => {
    expect(normalizeGatewayAnnotations(validMetadata())).toEqual(validMetadata());
  });

  it('rejects wrong contract version, unknown keys, non-objects', () => {
    expect(normalizeGatewayAnnotations(validMetadata({ contract_version: 'v1' }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ extra: true }))).toBeNull();
    expect(normalizeGatewayAnnotations(null)).toBeNull();
    expect(normalizeGatewayAnnotations('nope')).toBeNull();
  });

  it('rejects invalid agent_uid / app_id / page fields', () => {
    expect(normalizeGatewayAnnotations(validMetadata({ agent_uid: 0 }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ agent_uid: -3 }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ agent_uid: 7.5 }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ app_id: 'BAD ID' }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ app_id: 'a'.repeat(129) }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ page: { path: 'no-slash' } }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ page: { path: '/x?tok=1' } }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ page: { path: '/x#frag' } }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ page: { path: '/x', revision: 'r'.repeat(129) } }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ page: { path: '/x', revision: '' } }))).toBeNull();
  });

  it('rejects >20 annotations and malformed entries; keeps empty arrays', () => {
    const twentyOne = Array.from({ length: 21 }, (_, i) => ({
      id: `a${i}`, kind: 'element', label: '', target: { element_id: 'b' },
    }));
    expect(normalizeGatewayAnnotations(validMetadata({ annotations: twentyOne }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ annotations: [validSelection(), null] }))).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({ annotations: [] })))
      .toEqual({ ...validMetadata(), annotations: [] });
  });

  it('rejects entries without body and duplicate ids', () => {
    const noBody = validMetadata({ annotations: [{ ...validSelection(), body: undefined }] });
    expect(normalizeGatewayAnnotations(noBody)).toBeNull();
    const blankBody = validMetadata({ annotations: [{ ...validSelection(), body: '   ' }] });
    expect(normalizeGatewayAnnotations(blankBody)).toBeNull();
    const oversizedBody = validMetadata({ annotations: [{ ...validSelection(), body: 'x'.repeat(2001) }] });
    expect(normalizeGatewayAnnotations(oversizedBody)).toBeNull();
    const duplicate = validMetadata({ annotations: [validSelection(), validSelection()] });
    expect(normalizeGatewayAnnotations(duplicate)).toBeNull();
    // The bridge-level selection normalizer never carries body.
    expect(normalizeGatewayAnnotationSelection(validSelection())).toBeNull();
  });

  it('rejects totals over 16KiB', () => {
    // Three 2000-codepoint CJK texts are ~6000 UTF-8 bytes each → >16KiB.
    const big = validMetadata({
      annotations: Array.from({ length: 3 }, (_, i) => ({
        id: `b${i}`, kind: 'text', label: 'n', target: { text: '好'.repeat(2000) },
      })),
    });
    expect(normalizeGatewayAnnotations(big)).toBeNull();
  });

  it('accepts totals just under 16KiB', () => {
    const big = validMetadata({
      annotations: [
        { id: 'u1', kind: 'text', label: 'n', body: 'x', target: { text: '好'.repeat(2000) } },
        { id: 'u2', kind: 'text', label: 'n', body: 'x', target: { text: '好'.repeat(1500) } },
      ],
    });
    expect(normalizeGatewayAnnotations(big)).not.toBeNull();
  });
});

describe('createGatewayAnnotationHost', () => {
  it('requires getBinding; fails cleanly without one', () => {
    expect(() => createGatewayAnnotationHost({})).toThrow(/getBinding/);
    const { host } = setup({ binding: null });
    expect(host.connect()).toBe(false);
    expect(host.setMode('element')).toBe(false);
    host.dispose();
  });

  it('connect posts a contract-versioned connect to the exact frame origin', () => {
    const { h, host } = setup();
    expect(host.connect()).toBe(true);
    const connect = h.connectMessage();
    expect(connect.type).toBe(GATEWAY_HOST_CONNECT_TYPE);
    expect(connect.contract_version).toBe(BRIDGE);
    expect(typeof connect.session_id).toBe('string');
    expect(connect.session_id.startsWith('catsco_')).toBe(true);
    expect(h.allPostedToExactOrigin()).toBe(true);
  });

  it('unknown setMode is rejected before any post', () => {
    const { h, host } = setup();
    expect(host.setMode('cookie')).toBe(false);
    expect(h.modeMessages()).toEqual([]);
    expect(h.connectMessage()).toBeNull();
  });

  it('setMode before connect lazily connects and posts the mode', () => {
    const { h, host } = setup();
    expect(host.setMode('element')).toBe(true);
    expect(h.connectMessage()).not.toBeNull();
    expect(h.modeMessages().at(-1).mode).toBe('element');
    expect(host.hasSession()).toBe(true);
  });

  it('retransmit re-posts the same handshake without minting a new session', () => {
    const { h, host } = setup();
    expect(host.connect()).toBe(true);
    const first = h.connectMessage();
    expect(h.posted.filter((p) => p.message.type === GATEWAY_HOST_CONNECT_TYPE)).toHaveLength(1);

    // The retry must not open a new session: a second connect() would revoke the
    // live one, so the identical session/request pair is posted again instead.
    expect(host.retransmit()).toBe(true);
    const second = h.connectMessage();
    expect(h.posted.filter((p) => p.message.type === GATEWAY_HOST_CONNECT_TYPE)).toHaveLength(2);
    expect(second.session_id).toBe(first.session_id);
    expect(second.request_id).toBe(first.request_id);
    expect(host.sessionToken).toBe(first.session_id);

    // ...and a later ready still completes that same handshake.
    h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_READY_TYPE,
        contract_version: BRIDGE,
        session_id: first.session_id,
        request_id: first.request_id,
        capabilities: ['element', 'text', 'region'],
        page: { path: '/board' },
      },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(host.hasSession()).toBe(true);
  });

  it('retransmit stops once ready landed and refuses without a session', () => {
    const { h, host, callbacks } = setup();
    // No session yet: nothing to re-post.
    expect(host.retransmit()).toBe(false);
    expect(h.connectMessage()).toBeNull();

    connectReady(h, host, callbacks);
    const before = h.posted.filter((p) => p.message.type === GATEWAY_HOST_CONNECT_TYPE).length;
    expect(host.retransmit()).toBe(true);
    // Already ready: the handshake is complete, so no further post is needed.
    expect(h.posted.filter((p) => p.message.type === GATEWAY_HOST_CONNECT_TYPE)).toHaveLength(before);

    host.dispose();
    expect(host.retransmit()).toBe(false);
  });

  it('accepts a valid ready exactly once and ignores duplicates', () => {
    const { h, host, callbacks } = setup();
    connectReady(h, host, callbacks);
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
    expect(callbacks.onReady).toHaveBeenCalledWith({
      capabilities: ['element', 'text', 'region'],
      page: { path: '/board' },
    });
    connectReady(h, host, callbacks);
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
  });

  it('rejects ready from wrong frame / origin / contract / stale session', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    const good = {
      type: GATEWAY_SDK_READY_TYPE,
      contract_version: BRIDGE,
      session_id: connect.session_id,
      capabilities: ['element'],
      page: { path: '/' },
    };
    h.handleWindowMessage({ data: good, origin: h.origin, source: { postMessage() {} } });
    h.handleWindowMessage({ data: good, origin: 'https://evil.example', source: h.contentWindow });
    h.handleWindowMessage({ data: { ...good, contract_version: 'v9' }, origin: h.origin, source: h.contentWindow });
    h.handleWindowMessage({ data: { ...good, session_id: 'catsco_stale' }, origin: h.origin, source: h.contentWindow });
    h.handleWindowMessage({ data: { ...good, session_id: null }, origin: h.origin, source: h.contentWindow });
    expect(callbacks.onReady).not.toHaveBeenCalled();
  });

  it('empty capabilities are rejected with onUnavailable and revocation', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_READY_TYPE,
        contract_version: BRIDGE,
        session_id: connect.session_id,
        request_id: connect.request_id,
        capabilities: [],
        page: { path: '/' },
      },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onUnavailable).toHaveBeenCalledTimes(1);
    expect(host.hasSession()).toBe(false);
  });

  it('malformed offered page in ready falls back to default; valid later pages still accepted', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: connect.request_id, capabilities: ['element'], page: { path: 'evil' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onReady).toHaveBeenCalled();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_PAGE_TYPE, contract_version: BRIDGE, session_id: connect.session_id, page: { path: '/next', revision: 'r2' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onPageChange).toHaveBeenCalledWith({ path: '/next', revision: 'r2' });
    expect(host.page).toEqual({ path: '/next', revision: 'r2' });
  });

  it('routes valid selections with current page; invalid selections report onUnavailable', () => {
    const { h, host, callbacks } = setup();
    const connect = connectReady(h, host, callbacks);
    expect(host.setMode('element')).toBe(true); // targets need the active mode
    const selection = { id: 'a1', kind: 'element', label: '钮', target: { element_id: 'ok' } };
    h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_TARGET_TYPE,
        contract_version: BRIDGE,
        session_id: connect.session_id,
        page: { path: '/board' },
        selection,
      },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
    expect(callbacks.onSelection).toHaveBeenCalledWith(selection, { path: '/board' });

    h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_TARGET_TYPE,
        contract_version: BRIDGE,
        session_id: connect.session_id,
        page: { path: '/board' },
        selection: { id: 'bad', kind: 'region', label: '', target: { element_id: 'not-region' } },
      },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
    // kind mismatches the active mode → silently ignored, not reported.
    expect(callbacks.onUnavailable).not.toHaveBeenCalled();
  });

  it('connect to a different frame app revokes the old session and refuses stale notices', () => {
    const { h, host, callbacks } = setup();
    const firstConnect = connectReady(h, host, callbacks);
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);

    const other = makeFrame('https://agent-202.example.com');
    const ok = host.connect({
      frame: other.frame,
      url: other.origin,
      agentUid: 202,
      appId: 'sheets',
    });
    expect(ok).toBe(true);
    expect(callbacks.onUnavailable).toHaveBeenCalledTimes(1);
    // Old frame replays its ready with the OLD session token — must be ignored.
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: firstConnect.session_id, capabilities: ['element'], page: { path: '/board' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
    expect(host.sessionToken).not.toBe(firstConnect.session_id);
  });

  it('deactivate revokes the session; subsequent frame messages are ignored', () => {
    const { h, host, callbacks } = setup();
    const connect = connectReady(h, host, callbacks);
    expect(host.deactivate()).toBe(true);
    expect(host.hasSession()).toBe(false);
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_TARGET_TYPE, contract_version: BRIDGE, session_id: connect.session_id, page: { path: '/board' }, selection: validSelection() },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
  });

  it('dispose makes the host permanently inert', () => {
    const { host } = setup();
    host.connect();
    expect(host.hasSession()).toBe(true);
    host.dispose();
    expect(host.hasSession()).toBe(false);
    expect(host.connect()).toBe(false);
    expect(host.setMode('element')).toBe(false);
  });

  it('an aborted binding signal revokes the session', () => {
    const { h, host, callbacks } = setup();
    const controller = new AbortController();
    const binding = { ...bindingFor(h), signal: controller.signal };
    const { host: signalHost, callbacks: signalCallbacks } = setup({ binding });
    signalHost.connect();
    expect(signalHost.hasSession()).toBe(true);
    controller.abort();
    expect(signalHost.hasSession()).toBe(false);
    expect(signalCallbacks.onUnavailable).toHaveBeenCalledWith(expect.any(Object), 'binding-gone');
    // Frame notices after abort are ignored.
    const connect = h.connectMessage();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, capabilities: ['element'], page: { path: '/' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(signalCallbacks.onReady).not.toHaveBeenCalled();
    host.dispose();
  });

  it('valid metadata contract constant is exported for composer parity', () => {
    expect(META).toBe('catsco.gateway-annotations.v1');
  });
});

function acceptAnyBinding() {
  return expect.any(Object);
}

describe('session lifecycle (reload / stale binding / gated targets)', () => {
  function targetMessage(connect, selection, page) {
    return {
      type: GATEWAY_SDK_TARGET_TYPE,
      contract_version: BRIDGE,
      session_id: connect.session_id,
      page,
      selection,
    };
  }

  it('connect on the same binding mints a NEW token and posts a fresh connect (iframe reload)', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    expect(callbacks.onUnavailable).not.toHaveBeenCalled();

    expect(host.connect()).toBe(true);
    const connects = h.posted.filter((p) => p.message.type === GATEWAY_HOST_CONNECT_TYPE);
    expect(connects).toHaveLength(2);
    const first = connects[0].message;
    const second = connects[1].message;
    expect(second.session_id).not.toBe(first.session_id);
    expect(second.request_id).not.toBe(first.request_id);
    expect(host.sessionToken).toBe(second.session_id);
    expect(callbacks.onUnavailable).toHaveBeenCalledTimes(1); // old session revoked

    // A late ready answering the FIRST connect must not activate the session.
    h.handleWindowMessage({
      data: {
        type: GATEWAY_SDK_READY_TYPE,
        contract_version: BRIDGE,
        session_id: first.session_id,
        request_id: first.request_id,
        capabilities: ['element'],
        page: { path: '/' },
      },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onReady).not.toHaveBeenCalled();
  });

  it('ready must echo the connect request_id', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: 'catsco_other_request', capabilities: ['element'], page: { path: '/' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onReady).not.toHaveBeenCalled();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: connect.request_id, capabilities: ['element'], page: { path: '/' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
  });

  it('messages from a frame that is no longer the current binding are refused', () => {
    const { h, host, callbacks, setBinding } = setup();
    host.connect();
    const connect = h.connectMessage();
    // The consumer's binding moved to a different frame/app.
    const other = makeFrame('https://agent-999.example.com');
    setBinding(bindingFor(other));
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: connect.request_id, capabilities: ['element'], page: { path: '/' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onReady).not.toHaveBeenCalled();
    expect(callbacks.onUnavailable).toHaveBeenCalledWith(expect.anything(), 'binding-changed');
  });

  it('targets are gated by ready state, capability and active mode', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    const elementSelection = { id: 'e1', kind: 'element', label: '', target: { element_id: 'x' } };
    // Before ready: ignored entirely.
    h.handleWindowMessage({ data: targetMessage(connect, elementSelection, { path: '/' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).not.toHaveBeenCalled();

    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: connect.request_id, capabilities: ['element'], page: { path: '/board' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    // Mode off: ignored.
    h.handleWindowMessage({ data: targetMessage(connect, elementSelection, { path: '/board' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).not.toHaveBeenCalled();

    expect(host.setMode('element')).toBe(true);
    // Capability mismatch: text target while only 'element' was declared.
    expect(host.setMode('text')).toBe(true);
    h.handleWindowMessage({
      data: targetMessage(connect, { id: 't1', kind: 'text', label: '', target: { text: '示例' } }, { path: '/board' }),
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    expect(callbacks.onUnavailable).toHaveBeenCalledWith(expect.anything(), 'capability-mismatch');

    // Declared kind in the matching mode: accepted.
    expect(host.setMode('element')).toBe(true);
    h.handleWindowMessage({ data: targetMessage(connect, elementSelection, { path: '/board' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
    expect(callbacks.onSelection).toHaveBeenCalledWith(elementSelection, { path: '/board' });
  });

  it('target page must match the tracked page snapshot (drift refuses the stale anchor)', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: connect.request_id, capabilities: ['element'], page: { path: '/board', revision: 'r1' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(host.setMode('element')).toBe(true);
    const selection = { id: 'e1', kind: 'element', label: '', target: { element_id: 'x' } };

    // Malformed page payload.
    h.handleWindowMessage({ data: targetMessage(connect, selection, { path: 'nope' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    expect(callbacks.onUnavailable).toHaveBeenCalledWith(expect.anything(), 'bad-page');

    // Page drifted ahead of the host's snapshot (no page.v1 yet).
    h.handleWindowMessage({ data: targetMessage(connect, selection, { path: '/next', revision: 'r1' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    expect(callbacks.onUnavailable).toHaveBeenCalledWith(expect.anything(), 'page-drift');

    // Revision drift is also a mismatch.
    h.handleWindowMessage({ data: targetMessage(connect, selection, { path: '/board', revision: 'r2' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).not.toHaveBeenCalled();
    expect(callbacks.onUnavailable).toHaveBeenCalledWith(expect.anything(), 'page-drift');

    // After the frame announces the new page, matching targets are accepted.
    h.handleWindowMessage({ data: { type: GATEWAY_SDK_PAGE_TYPE, contract_version: BRIDGE, session_id: connect.session_id, page: { path: '/board', revision: 'r2' } }, origin: h.origin, source: h.contentWindow });
    expect(callbacks.onPageChange).toHaveBeenCalledWith({ path: '/board', revision: 'r2' });
    h.handleWindowMessage({ data: targetMessage(connect, selection, { path: '/board', revision: 'r2' }), origin: h.origin, source: h.contentWindow });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
  });


  it('duplicate ready for the completed handshake must not roll back page or capability (review round 2 probe)', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    const ready = {
      type: GATEWAY_SDK_READY_TYPE,
      contract_version: BRIDGE,
      session_id: connect.session_id,
      request_id: connect.request_id,
      capabilities: ['element', 'text'],
      page: { path: '/old', revision: 'r1' },
    };
    h.handleWindowMessage({ data: ready, origin: h.origin, source: h.contentWindow });
    h.handleWindowMessage({ data: { type: GATEWAY_SDK_PAGE_TYPE, contract_version: BRIDGE, session_id: connect.session_id, page: { path: '/new', revision: 'r2' } }, origin: h.origin, source: h.contentWindow });
    expect(host.page).toEqual({ path: '/new', revision: 'r2' });
    expect(callbacks.onPageChange).toHaveBeenCalledWith({ path: '/new', revision: 'r2' });

    // Late duplicate ready replaying the OLD page must be a no-op: same
    // session+request, already completed handshake.
    h.handleWindowMessage({ data: ready, origin: h.origin, source: h.contentWindow });
    expect(host.page).toEqual({ path: '/new', revision: 'r2' });
    expect(host.readyCapabilities()).toEqual(['element', 'text']); // not silently mutated
    expect(callbacks.onReady).toHaveBeenCalledTimes(1);
    expect(callbacks.onPageChange).toHaveBeenCalledTimes(1);

    // With host.page and the consumer state aligned on /new/r2, a target for
    // the current page is still accepted and delivered with that exact page.
    expect(host.setMode('element')).toBe(true);
    h.handleWindowMessage({
      data: targetMessage(connect, { id: 'e1', kind: 'element', label: '', target: { element_id: 'x' } }, { path: '/new', revision: 'r2' }),
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
    expect(callbacks.onSelection).toHaveBeenCalledWith(expect.anything(), { path: '/new', revision: 'r2' });
    expect(host.page).toEqual({ path: '/new', revision: 'r2' });
  });


  it('tab is legal free text across text/prefix/suffix/body; other control chars stay rejected', () => {
    const tabSelection = normalizeGatewayAnnotationSelection({
      id: 't1', kind: 'text', label: '表格',
      target: { text: 'before\tafter', prefix: '列\t头', suffix: '行\t尾' },
    });
    expect(tabSelection).not.toBeNull();
    expect(tabSelection.target.text).toContain('\t');

    const tabBody = normalizeGatewayAnnotations(validMetadata({
      annotations: [{ id: 'b1', kind: 'text', label: '', body: '评论\t带制表符', target: { text: '示例' } }],
    }));
    expect(tabBody).not.toBeNull();
    expect(tabBody.annotations[0].body).toContain('\t');

    // Non-break control characters (e.g. \u0001) remain rejected everywhere.
    expect(normalizeGatewayAnnotationSelection({
      id: 't2', kind: 'text', label: '', target: { text: 'bad\u0001char' },
    })).toBeNull();
    expect(normalizeGatewayAnnotations(validMetadata({
      annotations: [{ id: 'b2', kind: 'text', label: '', body: 'bad\u0001body', target: { text: '示例' } }],
    }))).toBeNull();
    // Identifiers still reject tabs.
    expect(normalizeGatewayAnnotationSelection({
      id: 'a\tb', kind: 'element', label: '', target: { element_id: 'x' },
    })).toBeNull();
  });

  it('a page report is a full snapshot: revision can be dropped, not merged', () => {
    const { h, host, callbacks } = setup();
    host.connect();
    const connect = h.connectMessage();
    h.handleWindowMessage({
      data: { type: GATEWAY_SDK_READY_TYPE, contract_version: BRIDGE, session_id: connect.session_id, request_id: connect.request_id, capabilities: ['element'], page: { path: '/board', revision: 'r1' } },
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(host.page).toEqual({ path: '/board', revision: 'r1' });

    // The frame drops its revision (e.g. SDK setRevision(null)): the new
    // snapshot must replace the old one entirely.
    h.handleWindowMessage({ data: { type: GATEWAY_SDK_PAGE_TYPE, contract_version: BRIDGE, session_id: connect.session_id, page: { path: '/board' } }, origin: h.origin, source: h.contentWindow });
    expect(callbacks.onPageChange).toHaveBeenCalledWith({ path: '/board' });
    expect(host.page).toEqual({ path: '/board' });

    expect(host.setMode('element')).toBe(true);
    h.handleWindowMessage({
      data: targetMessage(connect, { id: 'e1', kind: 'element', label: '', target: { element_id: 'x' } }, { path: '/board' }),
      origin: h.origin,
      source: h.contentWindow,
    });
    expect(callbacks.onSelection).toHaveBeenCalledTimes(1); // revision-less target accepted
  });
});


describe('normalizeArtifactCompose', () => {
  it('accepts any non-empty string, including multi-line text', () => {
    expect(normalizeArtifactCompose({ text: 'a' })).toEqual({ text: 'a' });
    expect(normalizeArtifactCompose({ text: 'line1\nline2' })).toEqual({ text: 'line1\nline2' });
  });

  it('keeps the text verbatim: no trimming, no length cap, no template', () => {
    const text = '  \u524d\u540e\u6709\u7a7a\u683c  ';
    expect(normalizeArtifactCompose({ text })).toEqual({ text });
    const long = 'x'.repeat(50000);
    expect(normalizeArtifactCompose({ text: long })).toEqual({ text: long });
  });

  it('rejects empty, whitespace-only, and non-string text', () => {
    expect(normalizeArtifactCompose({ text: '' })).toBeNull();
    expect(normalizeArtifactCompose({ text: '   \n  ' })).toBeNull();
    expect(normalizeArtifactCompose({ text: 42 })).toBeNull();
    expect(normalizeArtifactCompose({})).toBeNull();
  });

  it('rejects non-object payloads', () => {
    expect(normalizeArtifactCompose(null)).toBeNull();
    expect(normalizeArtifactCompose('text')).toBeNull();
    expect(normalizeArtifactCompose(['text'])).toBeNull();
  });
});

describe('compose channel (application -> conversation)', () => {
  const composeAcks = (h) => h.posted
    .filter((p) => p.message.type === ARTIFACT_COMPOSE_ACK_TYPE)
    .map((p) => p.message);

  function composeMessage(connect, text, overrides = {}) {
    return {
      type: ARTIFACT_COMPOSE_TYPE,
      contract_version: BRIDGE,
      session_id: connect.session_id,
      request_id: 'req-1',
      text,
      ...overrides,
    };
  }

  function sendCompose(h, connect, text, overrides = {}) {
    h.handleWindowMessage({
      data: composeMessage(connect, text, overrides),
      origin: h.origin,
      source: h.contentWindow,
    });
  }

  it('hands the text and the binding to the consumer, then acks acceptance', async () => {
    const onCompose = vi.fn(() => ({ ok: true }));
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, '\u5e2e\u6211\u628a\u8fd9\u4efd\u5468\u62a5\u6539\u6210\u7ed9\u5ba2\u6237\u770b\u7684\u7248\u672c');
    await Promise.resolve();
    await Promise.resolve();

    expect(onCompose).toHaveBeenCalledTimes(1);
    expect(onCompose.mock.calls[0][0]).toBe('\u5e2e\u6211\u628a\u8fd9\u4efd\u5468\u62a5\u6539\u6210\u7ed9\u5ba2\u6237\u770b\u7684\u7248\u672c');
    expect(onCompose.mock.calls[0][1]).toMatchObject({ appId: 'board', agentUid: 101 });

    const acks = composeAcks(h);
    expect(acks).toHaveLength(1);
    expect(acks[0]).toMatchObject({
      accepted: true,
      reason: '',
      request_id: 'req-1',
      contract_version: BRIDGE,
      session_id: connect.session_id,
    });
  });

  it('never puts a conversation id in the ack: the frame cannot act on one', async () => {
    const { h, host, callbacks } = setup({ callbacks: { onCompose: () => ({ ok: true }) } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, 'hello');
    await Promise.resolve();
    await Promise.resolve();

    const [ack] = composeAcks(h);
    expect(ack).toBeDefined();
    expect(Object.keys(ack)).not.toContain('topic_id');
    expect(JSON.stringify(ack)).not.toContain('topic');
  });

  it('refuses an empty or whitespace-only text with a reason', async () => {
    const onCompose = vi.fn();
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, '   ');
    await Promise.resolve();
    await Promise.resolve();

    expect(onCompose).not.toHaveBeenCalled();
    expect(composeAcks(h)[0]).toMatchObject({ accepted: false, reason: 'empty_text' });
  });

  it('relays a consumer refusal verbatim so the application can explain it', async () => {
    const onCompose = vi.fn(() => ({ ok: false, reason: 'agent_forbidden' }));
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, 'hello');
    await Promise.resolve();
    await Promise.resolve();

    expect(composeAcks(h)[0]).toMatchObject({ accepted: false, reason: 'agent_forbidden' });
  });

  it('awaits an async consumer before acking', async () => {
    let settle;
    const onCompose = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, 'hello');
    await Promise.resolve();
    expect(composeAcks(h)).toHaveLength(0); // still in flight

    settle({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(composeAcks(h)[0]).toMatchObject({ accepted: true });
  });

  it('reports a throwing consumer as a send failure instead of breaking the dispatcher', async () => {
    const onCompose = vi.fn(() => { throw new Error('boom'); });
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, 'hello');
    await Promise.resolve();
    await Promise.resolve();

    expect(composeAcks(h)[0]).toMatchObject({ accepted: false, reason: 'send_failed' });
  });

  it('refuses a compose before the handshake completed', async () => {
    const onCompose = vi.fn();
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    expect(host.connect()).toBe(true);
    const connect = h.connectMessage();

    sendCompose(h, connect, 'hello');
    await Promise.resolve();
    await Promise.resolve();

    expect(onCompose).not.toHaveBeenCalled();
    expect(composeAcks(h)[0]).toMatchObject({ accepted: false, reason: 'not_connected' });
  });

  it('drops a compose carrying a stale session token', async () => {
    const onCompose = vi.fn(() => ({ ok: true }));
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    sendCompose(h, connect, 'forged', { session_id: 'catsco_not_the_real_token' });
    await Promise.resolve();
    await Promise.resolve();

    expect(onCompose).not.toHaveBeenCalled();
    expect(composeAcks(h)).toHaveLength(0);
  });

  it('drops a compose from a foreign origin', async () => {
    const onCompose = vi.fn(() => ({ ok: true }));
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    const connect = connectReady(h, host, callbacks);

    h.handleWindowMessage({
      data: composeMessage(connect, 'forged'),
      origin: 'https://evil.example.com',
      source: h.contentWindow,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onCompose).not.toHaveBeenCalled();
    expect(composeAcks(h)).toHaveLength(0);
  });

  it('exposes compose() on the host handle for programmatic use', async () => {
    const onCompose = vi.fn(() => ({ ok: true }));
    const { h, host, callbacks } = setup({ callbacks: { onCompose } });
    connectReady(h, host, callbacks);

    host.compose('from the host');
    await Promise.resolve();
    await Promise.resolve();

    expect(onCompose).toHaveBeenCalledTimes(1);
    expect(onCompose.mock.calls[0][0]).toBe('from the host');
  });

  it('leaves the annotation channel untouched', () => {
    const { h, host, callbacks } = setup({ callbacks: { onCompose: () => ({ ok: true }) } });
    connectReady(h, host, callbacks);
    expect(callbacks.onUnavailable).not.toHaveBeenCalled();
    expect(host.readyCapabilities()).toEqual(['element', 'text', 'region']);
  });
});
