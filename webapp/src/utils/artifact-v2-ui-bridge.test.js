import {
  ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS,
  ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY,
  ARTIFACT_UI_BRIDGE_PROTOCOL,
  createArtifactV2UiBridgeHost,
  MAX_WEBMCP_PAYLOAD_BYTES,
  readUiBridgeMotionMode,
} from './artifact-v2-ui-bridge.js';

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFixture({ storageInitial = {}, onTakeover, onStateChange } = {}) {
  const wsSent = [];
  const iframePosted = [];
  const listeners = new Set();
  const storageRef = createStorage(storageInitial);
  const contentWindow = {
    postMessage(msg, targetOrigin) {
      iframePosted.push({ msg, targetOrigin });
    },
  };
  const windowRef = {
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
  };
  const host = createArtifactV2UiBridgeHost({
    sendWS: (payload) => wsSent.push(payload),
    windowRef,
    storageRef,
    onTakeover,
    onStateChange,
    connectRetryMs: 10_000,
    maxConnectAttempts: 1,
  });
  const openBinding = {
    contract_version: 'catsco.artifact-open-binding.v1',
    open_ref: 'aob_v2_secret_open_ref_9876543210',
    app_id: 'art_01JXYZ1234567890',
    topic_id: 'p2p_101_365',
    agent_uid: 365,
    app_origin: 'https://sprint-board.app.catsco.fun',
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
  const emitFromIframe = (data, origin = openBinding.app_origin, source = contentWindow) => {
    for (const fn of [...listeners]) {
      fn({ origin, source, data });
    }
  };
  return {
    host,
    wsSent,
    iframePosted,
    contentWindow,
    openBinding,
    storageRef,
    emitFromIframe,
  };
}

describe('createArtifactV2UiBridgeHost', () => {
  it('enforces exact origin, event.source, and 128-bit hex nonce without ever leaking open_ref', () => {
    const f = createFixture();
    const ok = f.host.activate({
      frame: { contentWindow: f.contentWindow },
      openBinding: f.openBinding,
      actorLabel: 'Saturday',
    });
    expect(ok).toBe(true);
    expect(f.iframePosted).toHaveLength(1);
    expect(f.iframePosted[0].targetOrigin).toBe('https://sprint-board.app.catsco.fun');
    expect(f.iframePosted[0].msg.protocol).toBe(ARTIFACT_UI_BRIDGE_PROTOCOL);
    expect(f.iframePosted[0].msg.type).toBe('bridge.connect');
    expect(f.iframePosted[0].msg.motion_mode).toBe('smooth');
    expect(f.iframePosted[0].msg.nonce).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(f.iframePosted[0].msg)).not.toContain('aob_v2_secret_open_ref');

    // Iframe announces after boot -> host mints a fresh 128-bit hex nonce and replies bridge.connect
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.announce',
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
    });
    expect(f.iframePosted).toHaveLength(2);
    const connectMsg = f.iframePosted[1].msg;
    expect(connectMsg.type).toBe('bridge.connect');
    expect(connectMsg.nonce).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(connectMsg)).not.toContain('aob_v2_secret_open_ref');

    // Wrong origin rejected
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce: connectMsg.nonce,
      title: 'Evil',
      url: 'https://evil.example/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    }, 'https://evil.example');
    expect(f.host.ready).toBe(false);
    expect(f.wsSent).toHaveLength(0);

    // Wrong source rejected
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce: connectMsg.nonce,
      title: 'Other Window',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    }, f.openBinding.app_origin, {});
    expect(f.host.ready).toBe(false);
    expect(f.wsSent).toHaveLength(0);

    // Wrong nonce rejected
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce: '0'.repeat(32),
      title: 'Bad Nonce',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });
    expect(f.host.ready).toBe(false);
    expect(f.wsSent).toHaveLength(0);

    // Matching origin, source, and nonce -> ready + tools_sync
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce: connectMsg.nonce,
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });
    expect(f.host.ready).toBe(true);
    expect(f.wsSent).toHaveLength(1);
    expect(f.wsSent[0]).toEqual({
      type: 'tools_sync',
      open_ref: f.openBinding.open_ref,
      tools: ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS,
    });

    // WS reconnect re-syncs tools_sync
    f.host.handleWSOpen();
    expect(f.wsSent).toHaveLength(2);
    expect(f.wsSent[1]).toEqual(f.wsSent[0]);

    f.host.dispose();
  });

  it('bridges tool_call <-> bridge.call / bridge.result, tracks activeOpCount, enforces 48 KiB cap, and sends detach', () => {
    const stateEvents = [];
    const f = createFixture({ onStateChange: (snap) => stateEvents.push(snap) });
    f.host.activate({ frame: { contentWindow: f.contentWindow }, openBinding: f.openBinding });
    const { nonce } = f.iframePosted[0].msg;
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce,
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });

    expect(f.host.activeOpCount).toBe(0);
    expect(f.host.matchesServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_1',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-1',
      name: 'ui.snapshot',
    })).toBe(true);
    expect(f.host.matchesServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_other',
      app_id: 'other-app',
      topic_id: f.openBinding.topic_id,
      call_id: 'call-2',
      name: 'ui.snapshot',
    })).toBe(false);

    // Inbound WS tool_call
    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_v2_1',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-1',
      name: 'ui.act',
      arguments: { action: 'click', ref: 'e4' },
    });
    expect(f.host.activeOpCount).toBe(1);
    expect(f.iframePosted.at(-1)).toEqual({
      targetOrigin: f.openBinding.app_origin,
      msg: {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.call',
        nonce,
        call_id: 'call-1',
        method: 'ui.act',
        params: { action: 'click', ref: 'e4' },
      },
    });

    // Bridge result (ok: true) -> WS tool_result
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.result',
      nonce,
      call_id: 'call-1',
      ok: true,
      data: { action: 'click', snapshot: { title: 'Sprint Board', elements: [] } },
    });
    expect(f.host.activeOpCount).toBe(0);
    expect(f.wsSent.at(-1)).toEqual({
      type: 'tool_result',
      open_ref: f.openBinding.open_ref,
      bridge_id: 'awm_v2_1',
      call_id: 'call-1',
      is_error: false,
      content: [{
        type: 'text',
        text: JSON.stringify({ action: 'click', snapshot: { title: 'Sprint Board', elements: [] } }),
      }],
      structured_content: { action: 'click', snapshot: { title: 'Sprint Board', elements: [] } },
    });

    // Bridge result (ok: false, stale_ref with fresh snapshot)
    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_v2_1',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-stale',
      name: 'ui.act',
      arguments: { action: 'click', ref: 'e99' },
    });
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.result',
      nonce,
      call_id: 'call-stale',
      ok: false,
      error: { code: 'stale_ref', message: 'Element e99 is no longer visible' },
      data: { snapshot: { title: 'Sprint Board', elements: [{ ref: 'e1' }] } },
    });
    expect(f.wsSent.at(-1)).toMatchObject({
      type: 'tool_result',
      open_ref: f.openBinding.open_ref,
      bridge_id: 'awm_v2_1',
      call_id: 'call-stale',
      is_error: true,
      error: { code: 'stale_ref', message: 'Element e99 is no longer visible' },
      structured_content: { snapshot: { title: 'Sprint Board', elements: [{ ref: 'e1' }] } },
    });

    // Oversized result (> 48 KiB UTF-8) converted to bounded result_too_large error
    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_v2_1',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-huge',
      name: 'ui.snapshot',
      arguments: {},
    });
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.result',
      nonce,
      call_id: 'call-huge',
      ok: true,
      data: { payload: '中'.repeat(20_000) },
    });
    const oversizedReply = f.wsSent.at(-1);
    expect(oversizedReply.type).toBe('tool_result');
    expect(oversizedReply.call_id).toBe('call-huge');
    expect(oversizedReply.is_error).toBe(true);
    expect(oversizedReply.error.code).toBe('result_too_large');
    expect(Buffer.byteLength(JSON.stringify(oversizedReply), 'utf8')).toBeLessThan(MAX_WEBMCP_PAYLOAD_BYTES);

    // Deactivate sends detach immediately
    f.host.deactivate('sidebar_closed');
    expect(f.wsSent.at(-1)).toEqual({
      type: 'detach',
      open_ref: f.openBinding.open_ref,
      reason: 'sidebar_closed',
    });
    expect(stateEvents.some((s) => s.activeOpCount === 1)).toBe(true);
    f.host.dispose();
  });

  it('persists motion_mode in localStorage, pushes bridge.config, and handles host & iframe takeover immediately', () => {
    const onTakeover = vi.fn();
    const f = createFixture({
      storageInitial: { [ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY]: 'fast' },
      onTakeover,
    });
    expect(readUiBridgeMotionMode(f.storageRef)).toBe('fast');

    f.host.activate({ frame: { contentWindow: f.contentWindow }, openBinding: f.openBinding });
    expect(f.iframePosted[0].msg.motion_mode).toBe('fast');
    const { nonce } = f.iframePosted[0].msg;
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce,
      title: 'OA Leave',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });

    // Switching motion mode persists to localStorage and pushes bridge.config immediately
    const nextMode = f.host.setMotionMode('smooth');
    expect(nextMode).toBe('smooth');
    expect(f.storageRef.getItem(ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY)).toBe('smooth');
    expect(f.iframePosted.at(-1)).toEqual({
      targetOrigin: f.openBinding.app_origin,
      msg: {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.config',
        nonce,
        motion_mode: 'smooth',
      },
    });

    // Host takeover sends bridge.abort and clears activeOpCount immediately while still forwarding late aborted result
    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_v2_2',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-abort-1',
      name: 'ui.act',
      arguments: { action: 'wait', ms: 5000 },
    });
    expect(f.host.activeOpCount).toBe(1);

    f.host.takeover();
    expect(f.host.activeOpCount).toBe(0);
    expect(f.iframePosted.at(-1)).toEqual({
      targetOrigin: f.openBinding.app_origin,
      msg: {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.abort',
        nonce,
        reason: 'user_takeover',
      },
    });
    expect(onTakeover).toHaveBeenCalledWith({ source: 'host', reason: 'user_takeover' });

    // Late aborted bridge.result from iframe still routes back to Hub cleanly
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.result',
      nonce,
      call_id: 'call-abort-1',
      ok: false,
      error: { code: 'aborted', message: 'Stopped by user takeover' },
    });
    expect(f.wsSent.at(-1)).toMatchObject({
      type: 'tool_result',
      bridge_id: 'awm_v2_2',
      call_id: 'call-abort-1',
      is_error: true,
      error: { code: 'aborted', message: 'Stopped by user takeover' },
    });

    // Inbound bridge.state_changed { event: 'user_takeover' } clears active state and triggers takeover callback
    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_v2_2',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-abort-2',
      name: 'ui.act',
      arguments: { action: 'click', ref: 'e2' },
    });
    expect(f.host.activeOpCount).toBe(1);

    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.state_changed',
      nonce,
      event: 'user_takeover',
    });
    expect(f.host.activeOpCount).toBe(0);
    expect(onTakeover).toHaveBeenCalledWith({ source: 'iframe', reason: 'user_takeover' });

    f.host.dispose();
  });

  it('detaches and fails pending calls when openBinding signal aborts or session deactivates', () => {
    const f = createFixture();
    const ac = new AbortController();
    f.host.activate({
      frame: { contentWindow: f.contentWindow },
      openBinding: f.openBinding,
      signal: ac.signal,
    });
    const { nonce } = f.iframePosted[0].msg;
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce,
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });
    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_v2_3',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-inflight',
      name: 'ui.snapshot',
    });
    expect(f.host.activeOpCount).toBe(1);

    ac.abort();
    expect(f.host.active).toBe(false);
    expect(f.host.activeOpCount).toBe(0);
    expect(f.wsSent.some((m) => m.type === 'tool_result' && m.call_id === 'call-inflight' && m.error?.code === 'page_not_open')).toBe(true);
    expect(f.wsSent.at(-1)).toEqual({
      type: 'detach',
      open_ref: f.openBinding.open_ref,
      reason: 'open_binding_aborted',
    });
    f.host.dispose();
  });

  it('emits state change with activeOpCount=0 when bridge.announce interrupts an in-flight call on full-page navigation', () => {
    const stateEvents = [];
    const f = createFixture({ onStateChange: (snap) => stateEvents.push(snap) });
    f.host.activate({ frame: { contentWindow: f.contentWindow }, openBinding: f.openBinding });
    const { nonce } = f.iframePosted[0].msg;
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce,
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });

    f.host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_nav_1',
      app_id: f.openBinding.app_id,
      topic_id: f.openBinding.topic_id,
      call_id: 'call-nav-1',
      name: 'ui.act',
      arguments: { action: 'click', ref: 'e3' },
    });
    expect(f.host.activeOpCount).toBe(1);
    const eventsBeforeAnnounce = stateEvents.length;

    // Iframe performs full-page reload / navigation mid-action and sends bridge.announce
    f.emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.announce',
      title: 'Sprint Board - Detail',
      url: 'https://sprint-board.app.catsco.fun/detail',
    });

    expect(f.host.activeOpCount).toBe(0);
    expect(f.host.ready).toBe(false);
    expect(f.wsSent.at(-1)).toMatchObject({
      type: 'tool_result',
      call_id: 'call-nav-1',
      is_error: true,
      error: { code: 'page_not_open' },
    });
    expect(stateEvents.length).toBeGreaterThan(eventsBeforeAnnounce);
    expect(stateEvents.at(-1)).toMatchObject({
      active: true,
      ready: false,
      activeOpCount: 0,
      lastEvent: 'announce',
      pageTitle: 'Sprint Board - Detail',
      pageUrl: 'https://sprint-board.app.catsco.fun/detail',
    });

    f.host.dispose();
  });

  it('posts bridge.abort { reason: "host_cancel" } to live iframe BEFORE clearing state and sending WS detach when an op is in-flight', () => {
    const timeline = [];
    const listeners = new Set();
    const contentWindow = {
      postMessage(msg, targetOrigin) {
        timeline.push({ channel: 'iframe', msg, targetOrigin });
      },
    };
    const windowRef = {
      addEventListener(type, fn) {
        if (type === 'message') listeners.add(fn);
      },
      removeEventListener(type, fn) {
        if (type === 'message') listeners.delete(fn);
      },
    };
    const host = createArtifactV2UiBridgeHost({
      sendWS: (payload) => timeline.push({ channel: 'ws', payload }),
      windowRef,
      storageRef: createStorage(),
      connectRetryMs: 10_000,
      maxConnectAttempts: 1,
    });
    const openBinding = {
      contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: 'aob_v2_abort_on_deactivate_ref_1234',
      app_id: 'art_01JXYZ1234567890',
      topic_id: 'p2p_101_365',
      agent_uid: 365,
      app_origin: 'https://sprint-board.app.catsco.fun',
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    };
    const emitFromIframe = (data) => {
      for (const fn of [...listeners]) {
        fn({ origin: openBinding.app_origin, source: contentWindow, data });
      }
    };

    host.activate({ frame: { contentWindow }, openBinding });
    const connectEvent = timeline.find((e) => e.channel === 'iframe' && e.msg.type === 'bridge.connect');
    const { nonce } = connectEvent.msg;
    emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce,
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });

    // Start an in-flight ui.act call
    host.handleServerMessage({
      type: 'tool_call',
      bridge_id: 'awm_park_1',
      app_id: openBinding.app_id,
      topic_id: openBinding.topic_id,
      call_id: 'call-park-1',
      name: 'ui.act',
      arguments: { action: 'click', ref: 'e5' },
    });
    expect(host.activeOpCount).toBe(1);

    const startIdx = timeline.length;
    host.deactivate('v2_sidebar_detached');

    const deactivateEvents = timeline.slice(startIdx);
    const abortIdx = deactivateEvents.findIndex(
      (e) => e.channel === 'iframe' && e.msg.type === 'bridge.abort',
    );
    const detachIdx = deactivateEvents.findIndex(
      (e) => e.channel === 'ws' && e.payload.type === 'detach',
    );
    expect(abortIdx).toBeGreaterThanOrEqual(0);
    expect(detachIdx).toBeGreaterThan(abortIdx);
    expect(deactivateEvents[abortIdx]).toEqual({
      channel: 'iframe',
      targetOrigin: openBinding.app_origin,
      msg: {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.abort',
        nonce,
        reason: 'host_cancel',
      },
    });

    // When idle (no active or pending calls), deactivate should NOT post bridge.abort
    host.activate({ frame: { contentWindow }, openBinding });
    const secondNonce = timeline.filter((e) => e.channel === 'iframe' && e.msg.type === 'bridge.connect').at(-1).msg.nonce;
    emitFromIframe({
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.ready',
      nonce: secondNonce,
      title: 'Sprint Board',
      url: 'https://sprint-board.app.catsco.fun/',
      capabilities: ['ui.snapshot', 'ui.act', 'ui.diagnostics'],
    });
    const idleIdx = timeline.length;
    host.deactivate('sidebar_closed');
    expect(
      timeline.slice(idleIdx).some((e) => e.channel === 'iframe' && e.msg.type === 'bridge.abort'),
    ).toBe(false);

    host.dispose();
  });
});
