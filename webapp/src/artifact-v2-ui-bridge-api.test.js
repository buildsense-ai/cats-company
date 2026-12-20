afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
});

describe('Artifact V2 UI Bridge API transport', () => {
  test('exposes wsSendArtifactWebMcp on api object alongside named export', async () => {
    const { api, wsSendArtifactWebMcp } = await import('./api');
    expect(typeof wsSendArtifactWebMcp).toBe('function');
    expect(api.wsSendArtifactWebMcp).toBe(wsSendArtifactWebMcp);
  });

  test('requestArtifactV2OpenBinding posts to open-binding route and auto-revokes open_ref on auth change', async () => {
    const issued = {
      contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: 'aob_v2_test_open_ref_1234567890abcdef',
      topic_id: 'p2p_7_9',
      agent_uid: 9,
      app_id: 'art_01JXYZ',
      app_origin: 'https://demo.app.catsco.fun',
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    };
    const fetchMock = vi.fn().mockImplementation((url, opts) => {
      if (opts?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => issued,
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ ok: true }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { api, setToken } = await import('./api');
    setToken('jwt-v2-bridge');

    const result = await api.requestArtifactV2OpenBinding('art/special 1', 'p2p_7_9');
    expect(result).toEqual(issued);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/artifact-v2/apps/art%2Fspecial%201/open-binding');
    expect(opts.method).toBe('POST');
    expect(opts.headers.Authorization).toBe('Bearer jwt-v2-bridge');
    expect(JSON.parse(opts.body)).toEqual({ topic_id: 'p2p_7_9' });

    // Auth change triggers automatic DELETE revocation of tracked open_ref
    setToken('');
    await Promise.resolve();
    await Promise.resolve();

    const revokeCall = fetchMock.mock.calls.find(
      ([u, o]) => u === `/api/artifacts/open-bindings/${encodeURIComponent(issued.open_ref)}` && o?.method === 'DELETE',
    );
    expect(revokeCall).toBeTruthy();
    expect(revokeCall[1].headers.Authorization).toBe('Bearer jwt-v2-bridge');
  });
});
