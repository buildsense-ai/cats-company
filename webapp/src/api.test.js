class MockWebSocket {
  static CONNECTING = 0;

  static OPEN = 1;

  static CLOSING = 2;

  static CLOSED = 3;

  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.send = vi.fn();
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  serverClose() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code: 1006 });
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code: 1000 });
  }
}

describe('WebSocket connection recovery', () => {
  let api;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    window.name = '';
    MockWebSocket.instances = [];
    global.WebSocket = MockWebSocket;
    api = await import('./api');
    api.setToken('test-token');
  });

  afterEach(() => {
    api.disconnectWS();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test('only curator turns with an explicit query request web search', async () => {
    const fetch = vi.fn(async () => new Response('{"answer":"ok"}'));
    vi.stubGlobal('fetch', fetch);
    const call = options => api.api.previewBotPrompt(43, 'setting', 'question', undefined, options);
    await call({ searchQuery: 'not a curator', posterJPEG: 'ignored' });
    await call({ curation: true, searchQuery: '' });
    await call({ curation: true, searchQuery: '艺术展' });
    await call({ curation: true, posterJPEG: 'compressed' });
    expect(fetch.mock.calls[0][0]).toMatch(/prompt-preview\?uid=43$/);
    expect(fetch.mock.calls[2][0]).toMatch(/prompt-preview\?uid=43&purpose=curation$/);
    const regular = { prompt: 'setting', question: 'question' };
    expect(fetch.mock.calls.map(([, opts]) => JSON.parse(opts.body))).toEqual([
      regular, regular, { ...regular, search_query: '艺术展' }, { ...regular, poster_jpeg: 'compressed' },
    ]);
  });

  test('bounds a stalled message search request and preserves caller cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    })));
    const timedOut = api.api.getMessageSearch('course2md').catch((error) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await timedOut).toMatchObject({ code: 'REQUEST_TIMEOUT' });

    const controller = new AbortController();
    const cancelled = api.api.getMessageSearch('course2md', 'all', { signal: controller.signal }).catch((error) => error);
    controller.abort();
    expect(await cancelled).toMatchObject({ code: 'REQUEST_ABORTED' });
  });

  test('retains the timeout and cancellation signal when reading assistant capabilities', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    })));
    const timedOut = api.api.getAgentSkills(42, { timeoutMs: 10_000 }).catch(error => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await timedOut).toMatchObject({ code: 'REQUEST_TIMEOUT' });
    const controller = new AbortController();
    const cancelled = api.api.getAgentSkills(42, { signal: controller.signal }).catch(error => error);
    controller.abort();
    expect(await cancelled).toMatchObject({ code: 'REQUEST_ABORTED' });
  });

  test('reuses an open or connecting socket', () => {
    const onMessage = vi.fn();

    expect(api.connectWS(onMessage)).toBe(true);
    expect(api.connectWS(onMessage)).toBe(false);
    expect(MockWebSocket.instances).toHaveLength(1);

    MockWebSocket.instances[0].open();
    expect(api.connectWS(onMessage)).toBe(false);
    vi.advanceTimersByTime(10000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(onMessage).toHaveBeenCalledWith({ _type: 'ws_open' });
  });

  test('notifies onWSMessage subscribers when the socket opens', () => {
    const onMessage = vi.fn();
    const subscriber = vi.fn();
    const unsubscribe = api.onWSMessage(subscriber);

    api.connectWS(onMessage);
    MockWebSocket.instances[0].open();

    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(subscriber).toHaveBeenCalledWith({ _type: 'ws_open' });

    unsubscribe();
  });

  test('strips display-only Skill metadata before updating BotDefinition', () => {
    expect(api.toWritableBotSkillRefs([{
      source: 'skillhub',
      skillId: 'priv_owned',
      version: 'v_1',
      contentHash: 'a'.repeat(64),
      displayName: 'review-helper',
      revisionNumber: 3,
      lastChangedBy: 'lin',
      lastChangedAt: '2026-08-22T02:03:04Z',
      changeSource: 'conversation_mutation',
    }])).toEqual([{
      source: 'skillhub',
      skillId: 'priv_owned',
      version: 'v_1',
      contentHash: 'a'.repeat(64),
    }]);
  });

  test('keeps a SkillHub device request pending after its ack and resolves its result', async () => {
    api.connectWS(vi.fn());
    const socket = MockWebSocket.instances[0];
    socket.open();

    const request = api.requestSkillHubDeviceTool({
      deviceId: 'alice-device',
      ownerUserId: 7,
      toolName: 'skillhub.localWorkspace.get',
      payload: { bot_uid: '42' },
      timeoutMs: 5_000,
    });
    const envelope = JSON.parse(socket.send.mock.calls.at(-1)[0]);
    const settled = vi.fn();
    request.then(settled);

    socket.onmessage({ data: JSON.stringify({
      ctrl: { id: envelope.thin_tool_rpc.id, code: 200, text: 'accepted' },
    }) });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    socket.onmessage({ data: JSON.stringify({
      thin_tool_rpc: {
        type: 'result',
        request_id: envelope.thin_tool_rpc.request_id,
        result: { bot_uid: '42' },
      },
    }) });
    await expect(request).resolves.toEqual({ bot_uid: '42' });
  });

  test('rejects a SkillHub device request when the socket disconnects', async () => {
    api.connectWS(vi.fn());
    const socket = MockWebSocket.instances[0];
    socket.open();
    const request = api.requestSkillHubDeviceTool({
      deviceId: 'alice-device',
      ownerUserId: 7,
      toolName: 'skillhub.localWorkspace.get',
      payload: { bot_uid: '42' },
    });

    socket.serverClose();

    await expect(request).rejects.toMatchObject({ code: 'skillhub_websocket_disconnected' });
  });

  test('rejects a pending SkillHub device request before a forced reconnect replaces its route', async () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);
    MockWebSocket.instances[0].open();
    const request = api.requestSkillHubDeviceTool({
      deviceId: 'alice-device',
      ownerUserId: 7,
      toolName: 'skillhub.localSkill.share',
      payload: { bot_uid: '42' },
    });

    api.reconnectWS(onMessage);

    await expect(request).rejects.toMatchObject({ code: 'skillhub_websocket_disconnected' });
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  test('rejects a pending SkillHub device request on a programmatic disconnect', async () => {
    api.connectWS(vi.fn());
    MockWebSocket.instances[0].open();
    const request = api.requestSkillHubDeviceTool({
      deviceId: 'alice-device',
      ownerUserId: 7,
      toolName: 'skillhub.localSkill.finalize',
      payload: { bot_uid: '42' },
    });

    api.disconnectWS();

    await expect(request).rejects.toMatchObject({ code: 'skillhub_websocket_disconnected' });
  });

  test('times out a SkillHub device request that never returns a result', async () => {
    api.connectWS(vi.fn());
    const socket = MockWebSocket.instances[0];
    socket.open();
    const request = api.requestSkillHubDeviceTool({
      deviceId: 'alice-device',
      ownerUserId: 7,
      toolName: 'skillhub.localWorkspace.get',
      payload: { bot_uid: '42' },
      timeoutMs: 5_000,
    });

    vi.advanceTimersByTime(6_001);

    await expect(request).rejects.toMatchObject({ code: 'skillhub_device_timeout' });
  });

  test('honors a sub-second SkillHub device request budget without an extra grace period', async () => {
    api.connectWS(vi.fn());
    const socket = MockWebSocket.instances[0];
    socket.open();
    const request = api.requestSkillHubDeviceTool({
      deviceId: 'alice-device',
      ownerUserId: 7,
      toolName: 'skillhub.localWorkspace.get',
      payload: { bot_uid: '42' },
      timeoutMs: 250,
    });
    const rejection = request.catch((error) => error);

    await vi.advanceTimersByTimeAsync(249);
    expect(await Promise.race([request.then(() => 'settled', () => 'settled'), Promise.resolve('pending')]))
      .toBe('pending');
    await vi.advanceTimersByTimeAsync(1);

    await expect(rejection).resolves.toMatchObject({ code: 'skillhub_device_timeout' });
  });

  test('sends messaging attention in the handshake and on state changes', () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    api.connectWS(vi.fn());
    const socket = MockWebSocket.instances[0];
    socket.open();

    const handshake = JSON.parse(socket.send.mock.calls[0][0]);
    expect(handshake.hi.visibility).toBe('hidden');
    expect(handshake.hi.focused).toBe(false);
    expect(handshake.hi.active_topic).toBe('');
    expect(handshake.hi.push_subscription_id).toBe('');

    api.sendWSPageVisibility('visible');
    expect(JSON.parse(socket.send.mock.calls.at(-1)[0])).toEqual({
      note: {
        what: 'attention',
        visibility: 'visible',
        focused: false,
        active_topic: '',
        push_subscription_id: '',
      },
    });

    api.sendWSActiveTopic('grp_7');
    api.sendWSPageFocus(true);
    expect(JSON.parse(socket.send.mock.calls.at(-1)[0]).note).toMatchObject({
      what: 'attention',
      active_topic: 'grp_7',
      focused: true,
    });

    api.sendWSPageVisibility('unknown');
    expect(JSON.parse(socket.send.mock.calls.at(-1)[0]).note.visibility).toBe('hidden');
  });

  test('binds Artifact snapshots to the current WebSocket preview session only', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ context_ref: `acr_${'x'.repeat(43)}` }),
    });
    vi.stubGlobal('fetch', fetchMock);
    api.connectWS(vi.fn());
    const firstSocket = MockWebSocket.instances[0];
    firstSocket.open();
    const firstHandshake = JSON.parse(firstSocket.send.mock.calls[0][0]);
    firstSocket.onmessage({ data: JSON.stringify({
      ctrl: {
        id: firstHandshake.hi.id,
        code: 200,
        params: {
          artifact_preview_session: {
            contract_version: 'catsco.artifact-preview-session.v1',
            token: 'first-preview-session',
          },
        },
      },
    }) });

    await api.api.createArtifactContextSnapshot({
      topic_id: 'p2p_7_440',
      artifact_ref: { id: 'lesson-game' },
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      preview_session: {
        contract_version: 'catsco.artifact-preview-session.v1',
        token: 'first-preview-session',
      },
    });

    await api.api.artifactRuntimeRequest({
      contract_version: 'catsco.artifact-runtime-request.v1',
      operation: 'connect',
      topic_id: 'p2p_7_440',
      artifact_ref: { id: 'lesson-game' },
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      preview_session: {
        contract_version: 'catsco.artifact-preview-session.v1',
        token: 'first-preview-session',
      },
    });

    api.reconnectWS(vi.fn());
    const secondSocket = MockWebSocket.instances[1];
    secondSocket.open();
    await api.api.createArtifactContextSnapshot({
      topic_id: 'p2p_7_440',
      artifact_ref: { id: 'lesson-game' },
    });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('preview_session');
  });

  test('derives a stable subscription identity from the push endpoint', async () => {
    const endpoint = 'https://push.example.test/subscription/browser-profile';
    const first = await api.pushSubscriptionIDForEndpoint(endpoint);
    const second = await api.pushSubscriptionIDForEndpoint(endpoint);

    expect(first).toBe(second);
    expect(first).toBe('WUIrC4yppUY8v9TxFnhjVvwOgkISFt0ZOdGvyL0nals');
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await api.pushSubscriptionIDForEndpoint(`${endpoint}-other`)).not.toBe(first);
  });

  const taskTarget = { topic: 'grp_80', source_uid: 42, run_id: 'run-a' };

  function startTaskControl(action = 'stop_task', options) {
    api.connectWS(vi.fn());
    const socket = MockWebSocket.instances[0];
    socket.open();
    const request = api.wsSendTaskControl(taskTarget, action, options);
    const { pub } = JSON.parse(socket.send.mock.calls.at(-1)[0]);
    const receive = (message) => socket.onmessage({ data: JSON.stringify(message) });
    const receipt = (result, overrides) => receive({ data: { topic: taskTarget.topic, from: 'usr42', metadata: {
      stream_event: 'task_control', control: 'task_control_result', stream_id: pub.metadata.stream_id,
      run_id: taskTarget.run_id, result, ...overrides,
    } } });
    const ack = (code = 202, params) => receive({ ctrl: { id: pub.id, code, params: {
      task_control: 'task-control.v1', stream_id: pub.metadata.stream_id, ...params,
    } } });
    return { socket, request, pub, receive, receipt, ack };
  }

  test('legacy stop dispatch still waits for a matching terminal status without an Agent receipt', async () => {
    const onAccepted = vi.fn();
    const { request, ack, receive, socket } = startTaskControl('stop_task', { onAccepted });
    const settled = vi.fn();
    request.then(settled);
    const sentCount = socket.send.mock.calls.length;
    ack(202, { stop_transport: 'stream_cancel' });
    const status = { topic_id: 'grp_80', source_uid: 42, run_id: 'run-a', state: 'cancelled' };
    receive({ task_status: { ...status, topic_id: 'grp_81' } });
    receive({ task_status: { ...status, run_id: 'run-b' } });
    receive({ task_status: { ...status, source_uid: 43 } });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(settled).not.toHaveBeenCalled();
    expect(onAccepted).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenCalledTimes(sentCount);
    receive({ task_status: status });
    await expect(request).resolves.toBe('cancelled');
  });

  test('legacy stop reports an unconfirmed exit if only the dispatch is acknowledged', async () => {
    const { request, ack } = startTaskControl();
    const rejected = expect(request).rejects.toThrow(/尚未确认 Agent 已停止/);
    ack(202, { stop_transport: 'stream_cancel' });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
  });

  test('stop waits for a terminal event for the requested topic, Agent and run', async () => {
    const onAccepted = vi.fn();
    const { request, pub, ack, receipt, receive } = startTaskControl('stop_task', { onAccepted });
    expect(pub).toMatchObject({ topic: 'grp_80', type: 'stream_delta', content: '',
      metadata: { control: 'stop_task', target_bot_uid: 42, run_id: 'run-a' } });
    const settled = vi.fn();
    request.then(settled);
    ack();
    receipt('accepted', { stream_id: 'unrelated' });
    expect(onAccepted).not.toHaveBeenCalled();
    receipt('accepted');
    expect(onAccepted).toHaveBeenCalledTimes(1);
    const status = { topic_id: 'grp_80', source_uid: 42, run_id: 'run-a', state: 'cancelled' };
    receive({ task_status: { ...status, run_id: 'run-b' } });
    receive({ task_status: { ...status, source_uid: 43 } });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    receive({ task_status: status });
    await expect(request).resolves.toBe('cancelled');
  });

  test('follow-up sends only a transient control and waits for consumption', async () => {
    const { request, pub, ack, receipt } = startTaskControl('followup_task', { text: '限定本轮范围' });
    expect(pub).toMatchObject({ content: '', metadata: { control: 'followup_task', followup_text: '限定本轮范围' } });
    ack();
    receipt('accepted');
    receipt('consumed');
    await expect(request).resolves.toBe('consumed');
  });

  test('follow-up expires without turning into an ordinary message', async () => {
    const sendMessage = vi.spyOn(api.api, 'sendMessage').mockResolvedValue({});
    const { request, ack, receipt } = startTaskControl('followup_task', { text: '补充' });
    const rejected = expect(request).rejects.toThrow(/结束/);
    ack();
    receipt('accepted');
    receipt('expired');
    await rejected;
    expect(sendMessage).not.toHaveBeenCalled();
  });

  test('follow-up rejection reports a fallback-safe failure', async () => {
    const { request, ack, receipt } = startTaskControl('followup_task', { text: '补充' });
    const failure = expect(request).rejects.toMatchObject({
      code: 'task_control_rejected', taskControlFallback: true,
    });
    ack();
    receipt('accepted');
    receipt('rejected');
    await failure;
  });

  test('follow-up unsupported Agent is fallback-safe', async () => {
    const { request, ack } = startTaskControl('followup_task', { text: '补充' });
    const failure = expect(request).rejects.toMatchObject({
      code: 'task_control_unsupported', taskControlFallback: true,
    });
    ack(501);
    await failure;
  });

  test('follow-up consumption timeout is not fallback-safe', async () => {
    const { request, ack, receipt } = startTaskControl('followup_task', { text: '补充' });
    const failure = expect(request).rejects.toMatchObject({
      code: 'task_control_unconfirmed', taskControlFallback: false,
    });
    ack();
    receipt('accepted');
    await vi.advanceTimersByTimeAsync(300_000);
    await failure;
  });

  test.each([[403, /无权/], [409, /已结束/], [501, /Agent 版本/], [200, /服务端版本/]])(
    'reports dispatch refusal %d', async (code, expected) => {
      const { request, ack } = startTaskControl();
      const rejected = expect(request).rejects.toThrow(expected);
      ack(code);
      await rejected;
    },
  );

  test('stop reports an unconfirmed exit after Agent acceptance', async () => {
    const { request, ack, receipt } = startTaskControl();
    const rejected = expect(request).rejects.toThrow(/尚未确认退出/);
    ack();
    receipt('accepted');
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
  });

  test('stop reports missing Agent acknowledgement', async () => {
    const { request, ack } = startTaskControl();
    const rejected = expect(request).rejects.toThrow(/尚未收到 Agent/);
    ack();
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
  });

  test('stop reports a disconnect while awaiting the Agent', async () => {
    const { request, socket } = startTaskControl();
    const rejected = expect(request).rejects.toThrow(/连接/);
    socket.serverClose();
    await rejected;
  });

  test('retries quickly with capped backoff after a dropped socket', () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);
    MockWebSocket.instances[0].open();

    MockWebSocket.instances[0].serverClose();
    expect(onMessage).toHaveBeenCalledWith({
      _type: 'ws_close',
      attempt: 1,
      retryInMs: 1000,
    });

    vi.advanceTimersByTime(999);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(MockWebSocket.instances).toHaveLength(2);

    MockWebSocket.instances[1].serverClose();
    expect(onMessage).toHaveBeenCalledWith({
      _type: 'ws_close',
      attempt: 2,
      retryInMs: 2000,
    });
  });

  test('keeps the backoff across sockets that open and drop immediately', () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);
    MockWebSocket.instances[0].open();
    MockWebSocket.instances[0].serverClose();

    vi.advanceTimersByTime(1000);
    const retryingSocket = MockWebSocket.instances[1];
    retryingSocket.open();
    retryingSocket.serverClose();

    expect(onMessage).toHaveBeenLastCalledWith({
      _type: 'ws_close',
      attempt: 2,
      retryInMs: 2000,
    });
  });

  test('abandons a socket stuck while connecting and retries', () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);
    const staleSocket = MockWebSocket.instances[0];

    vi.advanceTimersByTime(9999);
    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(staleSocket.readyState).toBe(MockWebSocket.CLOSED);
    expect(onMessage).toHaveBeenCalledWith({
      _type: 'ws_close',
      attempt: 1,
      retryInMs: 1000,
    });

    vi.advanceTimersByTime(1000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  test('forces a fresh socket when the page resumes', () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);
    const staleSocket = MockWebSocket.instances[0];
    staleSocket.open();

    expect(api.reconnectWS(onMessage)).toBe(true);
    expect(staleSocket.readyState).toBe(MockWebSocket.CLOSED);
    expect(MockWebSocket.instances).toHaveLength(2);

    vi.runOnlyPendingTimers();
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  test('manual disconnect cancels a scheduled retry', () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);
    MockWebSocket.instances[0].serverClose();

    api.disconnectWS();
    vi.runOnlyPendingTimers();

    expect(MockWebSocket.instances).toHaveLength(1);
  });

  test('manual disconnect cancels the connecting-socket watchdog', () => {
    const onMessage = vi.fn();
    api.connectWS(onMessage);

    api.disconnectWS();
    vi.advanceTimersByTime(11000);

    expect(MockWebSocket.instances).toHaveLength(1);
  });

  test('stops reconnecting when the saved session has expired', () => {
    const onMessage = vi.fn();
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    api.setToken(`header.${payload}.signature`);

    expect(api.connectWS(onMessage)).toBe(false);
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(onMessage).toHaveBeenCalledWith({ _type: 'ws_auth_expired' });
  });

  test('uses the captured logout token for push unsubscription', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ subscribed: false }),
    });
    vi.stubGlobal('fetch', fetchMock);
    api.setToken(null);

    const request = api.api.unsubscribePush('https://push.example/sub', 'captured-token');
    await request;

    expect(fetchMock).toHaveBeenCalledWith('/api/push/subscriptions', expect.objectContaining({
      method: 'DELETE',
      headers: expect.objectContaining({ Authorization: 'Bearer captured-token' }),
    }));
  });

  test('strips response-only Skill metadata before updating BotDefinition', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ revision: 4, skills: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await api.api.updateBotDefinitionSkills('42', 3, [{
      source: 'skillhub',
      skillId: 'priv_local1',
      version: 'private-v1',
      contentHash: 'a'.repeat(64),
      displayName: 'read-pdf',
      localName: 'read-pdf',
      localDetails: { path: 'C:\\xiaoba\\skills\\read-pdf' },
    }]);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/bots/definition/skills?uid=42',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          revision: 3,
          skills: [{
            source: 'skillhub',
            skillId: 'priv_local1',
            version: 'private-v1',
            contentHash: 'a'.repeat(64),
          }],
        }),
      }),
    );
  });

  test('can remove every tab registration for the current account endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ subscribed: false }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await api.api.unsubscribeAllPushRegistrations('https://push.example/shared');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      endpoint: 'https://push.example/shared',
      all_registrations: true,
    });
  });

  test('can remove an orphaned server registration without a local endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ subscribed: false }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await api.api.unsubscribePushRegistration('registration-current');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      registration_id: 'registration-current',
    });
  });

  test('publishes session revisions', () => {
    const onAuthChanged = vi.fn();
    window.addEventListener('cc:auth-changed', onAuthChanged);

    api.setToken(null);

    expect(onAuthChanged).toHaveBeenLastCalledWith(expect.objectContaining({
      detail: expect.objectContaining({
        loggedIn: false,
        revision: api.getAuthRevision(),
      }),
    }));
    window.removeEventListener('cc:auth-changed', onAuthChanged);
  });

  test('distinguishes a reissued identical token from the previous session', () => {
    const token = 'same-token';
    api.setToken(token);
    const previousRevision = api.getAuthRevision();

    api.setToken(null);
    api.setToken(token);

    expect(api.isCurrentAuthSession(token, previousRevision)).toBe(false);
    expect(api.isCurrentAuthSession(token, api.getAuthRevision())).toBe(true);
  });

  test('reuses one push generation for renewed tokens of the same account', () => {
    const tokenFor = (userId, nonce) => {
      const payload = btoa(JSON.stringify({ userId, nonce }))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return `header.${payload}.signature`;
    };

    api.setToken(tokenFor(42, 'first'));
    const firstRegistrationID = api.getPushRegistrationID();
    api.setToken(tokenFor(42, 'renewed'));

    expect(api.getPushRegistrationID()).toBe(firstRegistrationID);
    api.setToken(tokenFor(43, 'different-account'));
    expect(api.getPushRegistrationID()).not.toBe(firstRegistrationID);
  });

  test('uses the authenticated account as the push prompt owner', () => {
    const payload = btoa(JSON.stringify({ userId: 42 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    api.setToken(`header.${payload}.signature`);

    expect(api.getPushPromptOwner()).toBe('user:42');
    api.setToken('opaque-token');
    expect(api.getPushPromptOwner()).toBe('');
  });

  test('does not persist a token without a user id as push ownership data', () => {
    api.setToken('opaque-token');

    const firstRegistrationID = api.getPushRegistrationID();

    expect(api.getPushRegistrationID()).not.toBe(firstRegistrationID);
  });

  test('keeps push registration ids scoped to the current tab', () => {
    const payload = btoa(JSON.stringify({ userId: 42 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    api.setToken(`header.${payload}.signature`);

    localStorage.setItem('oc_push_registration_id', 'generation-from-other-tab');
    localStorage.setItem('oc_push_registration_owner', 'user:42');

    expect(api.getPushRegistrationID()).not.toBe('generation-from-other-tab');
  });

  test('keeps a legacy registration id only as a cleanup alias', () => {
    const payload = btoa(JSON.stringify({ userId: 42 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    localStorage.setItem('oc_push_registration_id', 'legacy-registration');
    localStorage.setItem('oc_push_registration_owner', 'user:42');
    api.setToken(`header.${payload}.signature`);

    const tabRegistrationID = api.getPushRegistrationID();

    expect(tabRegistrationID).not.toBe('legacy-registration');
    expect(api.getPushCleanupRegistrationIDs()).toEqual([
      tabRegistrationID,
      'legacy-registration',
    ]);
  });

  test('rotates a tab registration before a new session for the same account', () => {
    const tokenFor = (nonce) => {
      const payload = btoa(JSON.stringify({ userId: 42, nonce }))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return `header.${payload}.signature`;
    };
    api.setToken(tokenFor('first'));
    const firstRegistrationID = api.getPushRegistrationID();

    api.setToken(null);
    api.setToken(tokenFor('second'));

    expect(api.getPushRegistrationID()).not.toBe(firstRegistrationID);
  });

  test('keeps the tab registration id after a page reload', async () => {
    const payload = btoa(JSON.stringify({ userId: 42 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    api.setToken(`header.${payload}.signature`);
    const firstRegistrationID = api.getPushRegistrationID();

    vi.resetModules();
    const peer = await import('./api');

    expect(peer.getPushRegistrationID()).toBe(firstRegistrationID);
    peer.disconnectWS();
  });

  test('keeps a session registration through an OAuth return that resets window.name', async () => {
    const payload = btoa(JSON.stringify({ userId: 42 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    api.setToken(`header.${payload}.signature`);
    const firstRegistrationID = api.getPushRegistrationID();

    window.name = 'feishu-oauth-return';
    vi.resetModules();
    const peer = await import('./api');

    expect(peer.getPushRegistrationID()).toBe(firstRegistrationID);
    peer.disconnectWS();
  });

  test('uses the pre-reload registration id for an immediate logout request', async () => {
    const payload = btoa(JSON.stringify({ userId: 42 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const authenticatedToken = `header.${payload}.signature`;
    api.setToken(authenticatedToken);
    const firstRegistrationID = api.getPushRegistrationID();

    vi.resetModules();
    const peer = await import('./api');
    const logoutRegistrationID = peer.getPushRegistrationID();
    peer.setToken(null);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({}) });
    vi.stubGlobal('fetch', fetchMock);

    await peer.api.unsubscribePush(
      'https://push.example/subscription',
      authenticatedToken,
      logoutRegistrationID,
    );

    expect(logoutRegistrationID).toBe(firstRegistrationID);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      registration_id: firstRegistrationID,
    });
    peer.disconnectWS();
  });

  test('allows a session change to abort push reconciliation requests', async () => {
    const fetchMock = vi.fn().mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    const request = api.api.getPushConfig(controller.signal);
    const rejection = expect(request).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    controller.abort();

    await rejection;
    const requestSignal = fetchMock.mock.calls[0][1].signal;
    expect(requestSignal).not.toBe(controller.signal);
    expect(requestSignal.aborted).toBe(true);
  });

  test('aborts push unsubscription after the cleanup timeout', async () => {
    const fetchMock = vi.fn().mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);

    const request = api.api.unsubscribePush('https://push.example/sub', 'captured-token');
    const rejection = expect(request).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    await vi.advanceTimersByTimeAsync(3000);

    await rejection;
  });
});

describe('message history request controls', () => {
  let api;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    localStorage.clear();
    api = await import('./api');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test('aborts a history request when its timeout expires', async () => {
    global.fetch = vi.fn((url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }));

    const request = api.api.getMessages(
      'p2p_1_2',
      50,
      0,
      true,
      0,
      { timeoutMs: 15000 },
    );
    const rejection = expect(request).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });

    await vi.advanceTimersByTimeAsync(15000);
    await rejection;
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  test('distinguishes caller cancellation from a timeout', async () => {
    global.fetch = vi.fn((url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }));
    const controller = new AbortController();
    const request = api.api.getMessages(
      'p2p_1_2',
      50,
      0,
      true,
      0,
      { signal: controller.signal, timeoutMs: 15000 },
    );
    const rejection = expect(request).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });

    controller.abort();
    await rejection;
  });
});

describe('cloud worker operation request controls', () => {
  let apiModule;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    localStorage.clear();
    apiModule = await import('./api');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test('uses a short acceptance timeout because cloud updates are asynchronous', async () => {
    global.fetch = vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    }));

    const request = apiModule.api.updateCloudWorker('bot-a', { version: '1.4.9' });
    const rejection = expect(request).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
    expect(global.fetch.mock.calls[0][0]).toBe('/api/cloud-workers/bot-a/update?async=1');
    await vi.advanceTimersByTimeAsync(14_999);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
  });

  test('fetches an operation with an encoded id and bounded timeout', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ operation_id: 'op-1', status: 'running' }),
    });
    await apiModule.api.getCloudWorkerOperation('bot/a', 'op/1?x=2');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/cloud-workers/bot%2Fa/operation?id=op%2F1%3Fx%3D2',
      expect.objectContaining({ method: 'GET', signal: expect.any(AbortSignal) }),
    );
  });

  test('opts cloud actions into the asynchronous operation contract', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ status: 'pending', operation_id: 'op-1' }),
    });
    await apiModule.api.rollbackCloudWorker('bot-a', { version: '1.4.8' });
    await apiModule.api.resetCloudWorker('bot-a', { version: '1.4.8' });
    expect(global.fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/cloud-workers/bot-a/rollback?async=1',
      '/api/cloud-workers/bot-a/reset?async=1',
    ]);
  });
});

describe('agent file requests', () => {
  let apiModule;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ files: [] }),
    });
    apiModule = await import('./api');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('includes the current conversation and stable cursor in the query', async () => {
    await apiModule.api.getAgentFiles(440, {
      topicId: 'grp_80',
      beforeId: 820,
      limit: 40,
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/agents/440/files?topic_id=grp_80&limit=40&before_id=820',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  test('includes the timestamp half of the composite file cursor', async () => {
    await apiModule.api.getAgentFiles(440, {
      topicId: 'grp_80',
      beforeId: 820,
      beforeCreatedAt: '2026-08-12T02:20:00.123456Z',
      limit: 40,
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/agents/440/files?topic_id=grp_80&limit=40&before_id=820&before_created_at=2026-08-12T02%3A20%3A00.123456Z',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

describe('local XiaoBa SkillHub bridge', () => {
  let apiModule;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    apiModule = await import('./api');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('exchanges the current CatsCo identity before every local SkillHub share', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ authenticated: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: vi.fn().mockResolvedValue({ ok: true, skill: { id: 'owner/demo' } }),
      });

    await expect(apiModule.api.shareLocalSkill('demo', '218', '85')).resolves.toMatchObject({
      ok: true,
      skill: { id: 'owner/demo' },
    });
    expect(global.fetch.mock.calls.map(([url]) => url)).toEqual([
      '/local-xiaoba/api/skillhub/auth/catsco',
      '/local-xiaoba/api/skillhub/share-local-skill',
    ]);
    expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual({
      skillName: 'demo',
      expectedBotUid: '218',
      expectedUserUid: '85',
    });
  });

  test('forwards explicit confirmation when publishing a new local Skill version', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ authenticated: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: vi.fn().mockResolvedValue({ ok: true, skill: { id: 'owner/demo' } }),
      });

    await apiModule.api.shareLocalSkill('demo', '', '85', { confirmPublish: true });

    expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual({
      skillName: 'demo',
      expectedBotUid: '',
      expectedUserUid: '85',
      confirmPublish: true,
    });
  });

  test('uses the exact human publication plan, confirm, and status routes', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ state: 'commit_accepted' }),
    });
    const entry = `pubentry_${'a'.repeat(32)}`;
    await apiModule.api.planSkillHubPublicationCommit(entry, true);
    await apiModule.api.confirmSkillHubPublicationCommit(entry, 'b'.repeat(64));
    await apiModule.api.getSkillHubPublicationCommitStatus(entry);
    await apiModule.api.getSkillHubPublicationRepairContext(entry);
    expect(global.fetch.mock.calls.map(([url, options]) => [url, options.method])).toEqual([
      [`/api/skillhub/publications/commit/entries/${entry}/plan`, 'POST'],
      [`/api/skillhub/publications/commit/entries/${entry}/confirm`, 'POST'],
      [`/api/skillhub/publications/commit/entries/${entry}/status`, 'GET'],
      [`/api/skillhub/publications/commit/entries/${entry}/repair-context`, 'GET'],
    ]);
    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({
      schemaVersion: 1, confirmVersionPublish: true,
    });
    expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual({
      schemaVersion: 1, confirmationKey: 'b'.repeat(64),
    });
  });

  test('falls back to the compatible local Skill list when Dashboard 1.4.6 returns empty objects', async () => {
    const skills = [{ name: 'deep-research', source: 'user' }];
    global.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue([{}, {}]),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue(skills),
      });

    await expect(apiModule.api.getLocalSkills()).resolves.toEqual(skills);
    expect(global.fetch.mock.calls.map(([url]) => url)).toEqual([
      '/local-xiaoba/api/store',
      '/local-xiaoba/api/skills-all',
    ]);
  });

  test('keeps using the primary local Skill store when it returns named entries', async () => {
    const skills = [{ name: 'agent-browser', source: 'user' }];
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue(skills),
    });

    await expect(apiModule.api.getLocalSkills()).resolves.toEqual(skills);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe('/local-xiaoba/api/store');
  });

  test.each([502, 503, 504])('uses gateway status copy for a local XiaoBa response with HTTP %i', async (status) => {
    const previousFetch = global.fetch;
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status,
      json: vi.fn().mockResolvedValue({ error: '后端暂时无法载入' }),
    });

    try {
      await expect(apiModule.api.getLocalSkills()).rejects.toMatchObject({
        message: '服务暂时不可用，请稍后重试',
        status,
        data: { error: '后端暂时无法载入' },
      });
    } finally {
      global.fetch = previousFetch;
    }
  });

  test('loads all files from the current conversation without an Agent scope', async () => {
    await apiModule.api.getTopicFiles('grp_80', {
      beforeId: 820,
      limit: 40,
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/topics/grp_80/files?limit=40&before_id=820',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  test('passes the timestamp half of the composite file cursor', async () => {
    await apiModule.api.getTopicFiles('grp_80', {
      beforeId: 820,
      beforeCreatedAt: '2026-08-12T02:20:00.123456Z',
      limit: 40,
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/topics/grp_80/files?limit=40&before_id=820&before_created_at=2026-08-12T02%3A20%3A00.123456Z',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  test('publishes an Agent result through the immediate-publish endpoint', async () => {
    await apiModule.api.publishCloudArtifact(440, {
      title: '课堂网页',
      kind: 'html',
      url: 'https://app.example/uploads/files/result.html',
      source_topic_id: 'p2p_7_440',
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/agents/440/artifacts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          title: '课堂网页',
          kind: 'html',
          url: 'https://app.example/uploads/files/result.html',
          source_topic_id: 'p2p_7_440',
        }),
      }),
    );
  });
});

describe('upload transport', () => {
  let apiModule;

  const response = (status, data, raw = JSON.stringify(data)) => ({
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(data),
    text: vi.fn().mockResolvedValue(raw),
  });

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    apiModule = await import('./api');
  });

  afterEach(() => {
    apiModule.disconnectWS();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('sends authenticated composer uploads as the original file body', async () => {
    global.fetch = vi.fn().mockResolvedValue(response(200, {
      file_key: 'stored.jpg',
      name: '试卷 01.jpg',
      size: 5,
      type: 'image',
      url: '/uploads/images/stored.jpg',
    }));
    apiModule.setToken('upload-token');
    const file = new File(['paper'], '试卷 01.jpg', { type: 'image/jpeg' });

    await apiModule.api.uploadFile(file, 'image');

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('/api/upload?type=image&raw=1');
    expect(options.body).toBe(file);
    expect(options.headers).toMatchObject({
      Authorization: 'Bearer upload-token',
      'Content-Type': 'image/jpeg',
      'X-CatsCo-File-Name': encodeURIComponent(file.name),
      'X-CatsCo-File-Size': String(file.size),
    });
  });

  test('retries a phone upload once when the server confirms no complete file was stored', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce(response(400, {
        code: 'upload_incomplete',
        error: 'upload request is incomplete; please retry',
        retryable: true,
      }))
      .mockResolvedValueOnce(response(200, {
        file_key: 'stored.jpg',
        name: 'paper.jpg',
        size: 5,
        type: 'image',
        url: '/uploads/images/stored.jpg',
      }));
    const file = new File(['paper'], 'paper.jpg', { type: 'image/jpeg' });

    await expect(apiModule.api.uploadMobileSessionFile('session-1', file, 'image')).resolves.toMatchObject({
      file_key: 'stored.jpg',
    });

    expect(global.fetch).toHaveBeenCalledTimes(2);
    for (const [url, options] of global.fetch.mock.calls) {
      expect(url).toBe('/api/mobile-upload/sessions/session-1/files?type=image&raw=1');
      expect(options.body).toBe(file);
      expect(options.headers).toMatchObject({
        'Content-Type': 'image/jpeg',
        'X-CatsCo-File-Name': encodeURIComponent(file.name),
        'X-CatsCo-File-Size': String(file.size),
      });
    }
  });

  test('stops after one retry and returns an actionable mobile error', async () => {
    const incomplete = {
      code: 'upload_incomplete',
      error: 'upload request is incomplete; please retry',
      retryable: true,
    };
    global.fetch = vi.fn()
      .mockResolvedValueOnce(response(400, incomplete))
      .mockResolvedValueOnce(response(400, incomplete));
    const file = new File(['paper'], 'paper.jpg', { type: 'image/jpeg' });

    await expect(apiModule.api.uploadMobileSessionFile('session-1', file, 'image')).rejects.toMatchObject({
      code: 'upload_incomplete',
      message: '上传过程中断，请重新选择该文件后重试。',
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  test('does not retry when the upload response body is interrupted', async () => {
    const bodyReadFailure = new TypeError('Load failed');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockRejectedValue(bodyReadFailure),
    });
    const file = new File(['paper'], 'paper.jpg', { type: 'image/jpeg' });

    await expect(apiModule.api.uploadMobileSessionFile('session-1', file, 'image')).rejects.toMatchObject({
      code: 'upload_response_interrupted',
      message: '上传响应中断，无法确认是否成功；请刷新页面查看“已上传”列表，确认后再重试。',
      cause: bodyReadFailure,
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('uses a generic actionable error when a composer upload response is interrupted', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockRejectedValue(new TypeError('Load failed')),
    });
    const file = new File(['paper'], 'paper.jpg', { type: 'image/jpeg' });

    await expect(apiModule.api.uploadFile(file, 'image')).rejects.toMatchObject({
      code: 'upload_response_interrupted',
      message: '上传响应中断，无法确认是否成功；请检查网络后重新选择该文件。',
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('preserves Retry-After on 429 without retrying ordinary uploads', async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response('Too many requests', {
      status: 429, headers: { 'Retry-After': '4' },
    }));
    const file = new File(['paper'], 'paper.jpg', { type: 'image/jpeg' });
    await expect(apiModule.api.uploadImage(file)).rejects.toMatchObject({ status: 429, retryAfter: '4' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('rides out a deploy-length transport outage for a composer upload', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(response(200, {
        file_key: 'stored.pdf',
        name: 'spec.pdf',
        size: 5,
        type: 'file',
        url: '/uploads/files/stored.pdf',
      }));
    const file = new File(['paper'], 'spec.pdf', { type: 'application/pdf' });

    const pending = apiModule.api.uploadFile(file, 'file');
    await vi.advanceTimersByTimeAsync(6500);

    await expect(pending).resolves.toMatchObject({ file_key: 'stored.pdf' });
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  test('gives up after the transport retry budget with the interrupted message', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const file = new File(['paper'], 'spec.pdf', { type: 'application/pdf' });

    const pending = apiModule.api.uploadFile(file, 'file');
    const rejection = expect(pending).rejects.toMatchObject({
      code: 'upload_network_error',
      message: '上传连接中断，请检查网络后重试。',
    });
    await vi.advanceTimersByTimeAsync(30000);

    await rejection;
    expect(global.fetch).toHaveBeenCalledTimes(5);
  });

  test.each([502, 503, 504])('rides out gateway HTTP %i during a rollout, then reports it', async (status) => {
    vi.useFakeTimers();
    global.fetch = vi.fn().mockResolvedValue(response(status, {
      error: '后端服务暂时异常',
    }));
    const file = new File(['paper'], 'paper.jpg', { type: 'image/jpeg' });

    const pending = apiModule.api.uploadFile(file, 'image');
    const rejection = expect(pending).rejects.toMatchObject({
      message: '服务暂时不可用，请稍后重试',
      status,
      data: { error: '后端服务暂时异常' },
    });
    await vi.advanceTimersByTimeAsync(30000);

    await rejection;
    expect(global.fetch).toHaveBeenCalledTimes(5);
  });
});

describe('file version binding transport', () => {
  let apiModule;

  const response = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(data),
    text: vi.fn().mockResolvedValue(JSON.stringify(data)),
  });

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    apiModule = await import('./api');
    apiModule.setToken('binding-token');
  });

  afterEach(() => {
    apiModule.disconnectWS();
    vi.restoreAllMocks();
  });

  test('POSTs the complete binding body to the version-bindings route', async () => {
    const binding = {
      topic_id: 'p2p_7_9', source_message_id: 71, source_attachment_index: 0,
      source_file_key: 'source.pptx', latest_file_key: 'latest.pptx',
      latest_url: '/uploads/files/latest.pptx', latest_name: 'latest.pptx',
      latest_size: 8192, latest_mime_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };
    global.fetch = vi.fn().mockResolvedValue(response(200, { id: 3, ...binding }));

    await expect(apiModule.api.upsertFileVersionBinding(binding)).resolves.toMatchObject({ id: 3 });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('/api/files/version-bindings');
    expect(options.method).toBe('POST');
    expect(options.body).toBe(JSON.stringify(binding));
    expect(options.headers).toMatchObject({
      Authorization: 'Bearer binding-token',
      'Content-Type': 'application/json',
    });
  });

  test('GETs the binding by the source triple', async () => {
    global.fetch = vi.fn().mockResolvedValue(response(200, {
      id: 3, latest_file_key: 'latest.pptx', latest_url: '/uploads/files/latest.pptx',
    }));

    await expect(apiModule.api.getFileVersionBinding({
      topic_id: 'p2p_7_9', source_message_id: 71, source_attachment_index: 0,
    })).resolves.toMatchObject({ latest_file_key: 'latest.pptx' });

    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('/api/files/version-bindings?topic_id=p2p_7_9&source_message_id=71&source_attachment_index=0');
    expect(options.method).toBe('GET');
    expect(options.headers).toMatchObject({ Authorization: 'Bearer binding-token' });
  });

  test('returns null for a 404 binding lookup instead of a fabricated latest version', async () => {
    global.fetch = vi.fn().mockResolvedValue(response(404, { error: 'file_version_binding_not_found' }));
    await expect(apiModule.api.getFileVersionBinding({
      topic_id: 'p2p_7_9', source_message_id: 71, source_attachment_index: 0,
    })).resolves.toBeNull();
  });
});

describe('direct remote response errors', () => {
  let apiModule;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    apiModule = await import('./api');
  });

  afterEach(() => {
    apiModule.disconnectWS();
    vi.restoreAllMocks();
  });

  test.each([502, 503, 504])('uses gateway status copy for friend acceptance with HTTP %i', async (status) => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status,
      json: vi.fn().mockResolvedValue({ error: '后端服务暂时异常' }),
    });

    await expect(apiModule.api.acceptFriendAsBot('api-key', 42)).rejects.toMatchObject({
      message: '服务暂时不可用，请稍后重试',
      status,
      data: { error: '后端服务暂时异常' },
    });
  });

  test('normalizes a friend-acceptance network failure', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(apiModule.api.acceptFriendAsBot('api-key', 42)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      message: '暂时无法连接服务，请稍后重试',
    });
  });
});

describe('media acceleration URL resolution', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('selects the .cn media base for catsco.cn hostnames', async () => {
    vi.resetModules();
    const api = await import('./api');

    expect(api.mediaBaseForHostname('app.catsco.cn')).toBe('https://i.catsco.cn');
    expect(api.mediaBaseForHostname('catsco.cn')).toBe('https://i.catsco.cn');
    expect(api.mediaBaseForHostname('x.app.catsco.cn')).toBe('');
  });

  test('selects the .cc media base only for known cc entry hostnames', async () => {
    vi.resetModules();
    const api = await import('./api');

    expect(api.mediaBaseForHostname('app.catsco.cc')).toBe('https://i.catsco.cc');
    expect(api.mediaBaseForHostname('catsco.cc')).toBe('https://i.catsco.cc');
    expect(api.mediaBaseForHostname('App.Catsco.CC')).toBe('https://i.catsco.cc');
    expect(api.mediaBaseForHostname('')).toBe('');
    expect(api.mediaBaseForHostname(null)).toBe('');
  });

  test('leaves unknown hostnames without a media base', async () => {
    vi.resetModules();
    const api = await import('./api');

    // 测试/预览/本地环境不得指向生产 CDN。
    expect(api.mediaBaseForHostname('localhost')).toBe('');
    expect(api.mediaBaseForHostname('127.0.0.1')).toBe('');
    expect(api.mediaBaseForHostname('preview.catsco.cc')).toBe('');
    expect(api.mediaBaseForHostname('evilcatsco.cc')).toBe('');
    expect(api.mediaBaseForHostname('catsco.cn.evil.com')).toBe('');
    expect(api.mediaBaseForHostname('i.catsco.cc')).toBe('');
  });

  test('keeps relative uploads on the API base while no media base is configured', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', '');
    const api = await import('./api');

    // 开发/未配置环境行为与改动前一致。
    expect(api.resolveMediaURL('/uploads/images/a.jpg')).toBe('/uploads/images/a.jpg');
    expect(api.resolveMediaURL('')).toBe('');
    expect(api.resolveMediaURL('https://app.catsco.cc/uploads/images/b.jpg'))
      .toBe('https://app.catsco.cc/uploads/images/b.jpg');
  });

  test('routes uploads to the configured media base and passes everything else through', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'https://i.catsco.cn/');
    const api = await import('./api');

    expect(api.resolveMediaURL('/uploads/images/a.jpg')).toBe('https://i.catsco.cn/uploads/images/a.jpg');
    expect(api.resolveMediaURL('/uploads/files/b.pdf')).toBe('https://i.catsco.cn/uploads/files/b.pdf');
    expect(api.resolveMediaURL('/pwa-512x512.png')).toBe('/pwa-512x512.png');
    expect(api.resolveMediaURL('https://app.catsco.cc/uploads/images/c.jpg'))
      .toBe('https://app.catsco.cc/uploads/images/c.jpg');
  });

  test('ignores invalid explicit media bases and keeps non-string inputs safe', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'not-a-url');
    const api = await import('./api');
    expect(api.resolveMediaURL('/uploads/images/a.jpg')).toBe('/uploads/images/a.jpg');

    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'http://insecure.example');
    const apiHttp = await import('./api');
    expect(apiHttp.resolveMediaURL('/uploads/images/a.jpg')).toBe('/uploads/images/a.jpg');

    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'https://i.catsco.cc/prefix');
    const apiPath = await import('./api');
    expect(apiPath.resolveMediaURL('/uploads/images/a.jpg')).toBe('/uploads/images/a.jpg');

    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'https://user:pass@i.catsco.cc');
    const apiCreds = await import('./api');
    expect(apiCreds.resolveMediaURL('/uploads/images/a.jpg')).toBe('/uploads/images/a.jpg');

    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'https://i.catsco.cc/?a=1');
    const apiQuery = await import('./api');
    expect(apiQuery.resolveMediaURL('/uploads/images/a.jpg')).toBe('/uploads/images/a.jpg');

    vi.resetModules();
    vi.stubEnv('VITE_MEDIA_BASE', 'https://i.catsco.cc');
    const apiMedia = await import('./api');
    expect(() => apiMedia.resolveMediaURL(123)).not.toThrow();
    expect(apiMedia.resolveMediaURL(123)).toBe('123');
  });
});
